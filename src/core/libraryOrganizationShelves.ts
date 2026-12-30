/**
 * CRDT types, validation, merge, and projection helpers for portable custom &
 * smart shelves inside `LibraryOrganization` (schema v3+, folders in v4).
 *
 * Mirrors `src-tauri/src/library_organization/shelves.rs` 1-to-1.
 */
import type { ManualReadingStatus as ShelfReadingStatus } from "./shelfTypes";
import {
  MAX_SAFE_COUNTER,
  REGISTER_KEYS,
  cmpStr,
  codePointCount,
  maxFolderCounter,
  mergeDeletion,
  mergeMap,
  mergeRegister,
  mergeShelfFolderFields,
  rejectUnknownKeys,
  validCanonicalUuid,
  validContentHash,
  validateShelfFolderFields,
  validateStampObject,
  type FolderState,
  type Register,
  type Stamp,
} from "./libraryOrganizationCore";

export const MAX_CUSTOM_SHELVES = 64;
export const MAX_STORED_CUSTOM_SHELVES = 512;
export const MAX_CUSTOM_SHELF_NAME_CODE_POINTS = 16;
export const MAX_CUSTOM_SHELF_BOOKS = 5000;
export const MAX_CUSTOM_SHELF_RULE_VALUES = 200;
export const MAX_CUSTOM_SHELF_RULE_QUERY_CODE_POINTS = 80;

const READING_STATUSES: readonly ShelfReadingStatus[] = ["reading", "unread", "finished", "shelved"];
const SMART_RULE_KEYS: ReadonlySet<string> = new Set([
  "statuses",
  "favoritesOnly",
  "tags",
  "authors",
  "languages",
  "query",
]);
const SHELF_V3_KEYS: ReadonlySet<string> = new Set([
  "name",
  "kind",
  "rule",
  "books",
  "createdAtMs",
  "deleted",
]);
const SHELF_V4_KEYS: ReadonlySet<string> = new Set([
  "name",
  "kind",
  "rule",
  "books",
  "folders",
  "bookFolders",
  "createdAtMs",
  "deleted",
]);

export type OrganizationCustomShelfKind = "manual" | "smart";

export interface OrganizationSmartShelfRule {
  readonly statuses?: readonly ShelfReadingStatus[];
  readonly favoritesOnly?: true;
  readonly tags?: readonly string[];
  readonly authors?: readonly string[];
  readonly languages?: readonly string[];
  readonly query?: string;
}

export interface CustomShelfState {
  readonly name: Register<string>;
  readonly kind: Register<OrganizationCustomShelfKind>;
  readonly rule?: Register<OrganizationSmartShelfRule>;
  readonly books?: Readonly<Record<string, Register<boolean>>>;
  readonly folders?: Readonly<Record<string, FolderState>>;
  readonly bookFolders?: Readonly<Record<string, Register<string | null>>>;
  readonly createdAtMs?: number;
  readonly deleted?: Stamp;
}

export function validCustomShelfName(name: string): boolean {
  const count = codePointCount(name);
  return name.trim() === name && count >= 1 && count <= MAX_CUSTOM_SHELF_NAME_CODE_POINTS;
}

export function normalizeCustomShelfName(raw: string): string {
  const trimmed = raw.trim();
  const count = codePointCount(trimmed);
  if (count === 0 || count > MAX_CUSTOM_SHELF_NAME_CODE_POINTS) {
    throw new Error(`书架名称需为 1-${MAX_CUSTOM_SHELF_NAME_CODE_POINTS} 个字符`);
  }
  return trimmed;
}

function cleanStrings(values: readonly string[] | undefined, limit: number): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= limit) break;
  }
  return out;
}

export function normalizeOrganizationSmartRule(rule: OrganizationSmartShelfRule | undefined): OrganizationSmartShelfRule {
  const src = rule ?? {};
  const out: {
    statuses?: ShelfReadingStatus[];
    favoritesOnly?: true;
    tags?: string[];
    authors?: string[];
    languages?: string[];
    query?: string;
  } = {};
  const statuses = Array.isArray(src.statuses)
    ? READING_STATUSES.filter((status) => src.statuses!.includes(status))
    : [];
  if (statuses.length > 0) out.statuses = statuses;
  if (src.favoritesOnly === true) out.favoritesOnly = true;
  const tags = cleanStrings(src.tags, MAX_CUSTOM_SHELF_RULE_VALUES);
  if (tags.length > 0) out.tags = tags;
  const authors = cleanStrings(src.authors, MAX_CUSTOM_SHELF_RULE_VALUES);
  if (authors.length > 0) out.authors = authors;
  const languages = cleanStrings(src.languages, MAX_CUSTOM_SHELF_RULE_VALUES);
  if (languages.length > 0) out.languages = languages;
  const trimmedQuery = typeof src.query === "string"
    ? [...src.query.trim()].slice(0, MAX_CUSTOM_SHELF_RULE_QUERY_CODE_POINTS).join("")
    : "";
  if (trimmedQuery) out.query = trimmedQuery;
  return out;
}

function validateRuleStringArray(raw: unknown, label: string): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > MAX_CUSTOM_SHELF_RULE_VALUES) {
    throw new Error(`自定义书架规则 ${label} 无效`);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || item.trim() !== item || !item || seen.has(item)) {
      throw new Error(`自定义书架规则 ${label} 包含无效或重复项`);
    }
    seen.add(item);
    out.push(item);
  }
  return out.length > 0 ? out : undefined;
}

function validateSmartRule(raw: unknown): OrganizationSmartShelfRule {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("自定义书架规则必须为对象");
  }
  const obj = raw as Record<string, unknown>;
  rejectUnknownKeys(obj, SMART_RULE_KEYS, "自定义书架规则");
  let statuses: ShelfReadingStatus[] | undefined;
  if (obj.statuses !== undefined) {
    if (!Array.isArray(obj.statuses)) throw new Error("自定义书架规则 statuses 无效");
    const seen = new Set<string>();
    const list: ShelfReadingStatus[] = [];
    for (const s of obj.statuses) {
      if (typeof s !== "string" || !(READING_STATUSES as readonly string[]).includes(s) || seen.has(s)) {
        throw new Error("自定义书架规则包含无效或重复的阅读状态");
      }
      seen.add(s);
      list.push(s as ShelfReadingStatus);
    }
    if (list.length > 0) statuses = list;
  }
  if (obj.favoritesOnly !== undefined && obj.favoritesOnly !== true) {
    throw new Error("自定义书架规则 favoritesOnly 必须为 true");
  }
  const tags = validateRuleStringArray(obj.tags, "tags");
  const authors = validateRuleStringArray(obj.authors, "authors");
  const languages = validateRuleStringArray(obj.languages, "languages");
  let query: string | undefined;
  if (obj.query !== undefined) {
    if (
      typeof obj.query !== "string"
      || obj.query.trim() !== obj.query
      || !obj.query
      || codePointCount(obj.query) > MAX_CUSTOM_SHELF_RULE_QUERY_CODE_POINTS
    ) {
      throw new Error("自定义书架规则 query 无效");
    }
    query = obj.query;
  }
  return {
    ...(statuses ? { statuses } : {}),
    ...(obj.favoritesOnly === true ? { favoritesOnly: true as const } : {}),
    ...(tags ? { tags } : {}),
    ...(authors ? { authors } : {}),
    ...(languages ? { languages } : {}),
    ...(query ? { query } : {}),
  };
}

export function validateCustomShelves(
  raw: unknown,
  allowShelves: boolean,
  allowShelfFolders: boolean,
): Record<string, CustomShelfState> | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("自定义书架字段 shelves 必须为对象");
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  if (!allowShelves && entries.length > 0) {
    throw new Error("旧版本组织数据不能包含自定义书架");
  }
  if (entries.length > MAX_STORED_CUSTOM_SHELVES) {
    throw new Error("自定义书架数量超出安全上限");
  }
  const allowedShelfKeys = allowShelfFolders ? SHELF_V4_KEYS : SHELF_V3_KEYS;
  const clean: Record<string, CustomShelfState> = {};
  for (const [shelfId, shelfRaw] of entries) {
    if (!validCanonicalUuid(shelfId)) throw new Error(`自定义书架含有无效 ID: ${shelfId}`);
    if (!shelfRaw || typeof shelfRaw !== "object" || Array.isArray(shelfRaw)) {
      throw new Error(`自定义书架 ${shelfId} 格式无效`);
    }
    const s = shelfRaw as Record<string, unknown>;
    if (!allowShelfFolders && (Object.prototype.hasOwnProperty.call(s, "folders") || Object.prototype.hasOwnProperty.call(s, "bookFolders"))) {
      throw new Error("旧版本组织数据不能包含自定义书架文件夹");
    }
    rejectUnknownKeys(s, allowedShelfKeys, `自定义书架 ${shelfId}`);
    if (Object.prototype.hasOwnProperty.call(s, "deleted") && s.deleted === null) {
      throw new Error(`自定义书架 ${shelfId} 的 deleted 不能为 null`);
    }
    if (Object.prototype.hasOwnProperty.call(s, "rule") && s.rule === null) {
      throw new Error(`自定义书架 ${shelfId} 的 rule 不能为 null`);
    }
    if (Object.prototype.hasOwnProperty.call(s, "books") && s.books === null) {
      throw new Error(`自定义书架 ${shelfId} 的 books 不能为 null`);
    }
    if (Object.prototype.hasOwnProperty.call(s, "folders") && s.folders === null) {
      throw new Error(`自定义书架 ${shelfId} 的 folders 不能为 null`);
    }
    if (Object.prototype.hasOwnProperty.call(s, "bookFolders") && s.bookFolders === null) {
      throw new Error(`自定义书架 ${shelfId} 的 bookFolders 不能为 null`);
    }

    const nameReg = s.name as Record<string, unknown> | undefined;
    if (!nameReg || typeof nameReg !== "object" || Array.isArray(nameReg)) {
      throw new Error(`自定义书架 ${shelfId} 名称无效`);
    }
    rejectUnknownKeys(nameReg, REGISTER_KEYS, `自定义书架 ${shelfId}.name`);
    if (typeof nameReg.value !== "string" || !validCustomShelfName(nameReg.value)) {
      throw new Error(`自定义书架 ${shelfId} 名称无效`);
    }
    const nameStamp = validateStampObject(nameReg.stamp, `自定义书架 ${shelfId}.name`);

    const kindReg = s.kind as Record<string, unknown> | undefined;
    if (!kindReg || typeof kindReg !== "object" || Array.isArray(kindReg)) {
      throw new Error(`自定义书架 ${shelfId} 类型无效`);
    }
    rejectUnknownKeys(kindReg, REGISTER_KEYS, `自定义书架 ${shelfId}.kind`);
    if (kindReg.value !== "manual" && kindReg.value !== "smart") {
      throw new Error(`自定义书架 ${shelfId} 类型无效`);
    }
    const kindStamp = validateStampObject(kindReg.stamp, `自定义书架 ${shelfId}.kind`);

    let ruleReg: Register<OrganizationSmartShelfRule> | undefined;
    if (s.rule !== undefined) {
      if (!s.rule || typeof s.rule !== "object" || Array.isArray(s.rule)) {
        throw new Error(`自定义书架 ${shelfId} 规则时钟无效`);
      }
      const r = s.rule as Record<string, unknown>;
      rejectUnknownKeys(r, REGISTER_KEYS, `自定义书架 ${shelfId}.rule`);
      ruleReg = {
        value: validateSmartRule(r.value),
        stamp: validateStampObject(r.stamp, `自定义书架 ${shelfId}.rule`),
      };
    }

    let booksMap: Record<string, Register<boolean>> | undefined;
    if (s.books !== undefined) {
      if (!s.books || typeof s.books !== "object" || Array.isArray(s.books)) {
        throw new Error(`自定义书架 ${shelfId} 书籍列表无效`);
      }
      const bookEntries = Object.entries(s.books as Record<string, unknown>);
      if (bookEntries.length > MAX_CUSTOM_SHELF_BOOKS) {
        throw new Error(`自定义书架 ${shelfId} 书籍数量超出上限`);
      }
      if (bookEntries.length > 0) {
        booksMap = {};
        for (const [hash, regRaw] of bookEntries) {
          if (!validContentHash(hash)) throw new Error(`自定义书架含有无效书籍指纹: ${hash}`);
          if (!regRaw || typeof regRaw !== "object" || Array.isArray(regRaw)) {
            throw new Error(`自定义书架书籍成员无效: ${hash}`);
          }
          const reg = regRaw as Record<string, unknown>;
          rejectUnknownKeys(reg, REGISTER_KEYS, `自定义书架 ${shelfId}.books.${hash}`);
          if (typeof reg.value !== "boolean") {
            throw new Error(`自定义书架书籍成员无效: ${hash}`);
          }
          booksMap[hash] = {
            value: reg.value,
            stamp: validateStampObject(reg.stamp, `自定义书架 ${shelfId}.books.${hash}`),
          };
        }
      }
    }

    let createdAtMs = 0;
    if (s.createdAtMs !== undefined) {
      if (typeof s.createdAtMs !== "number" || !Number.isInteger(s.createdAtMs) || s.createdAtMs < 0 || s.createdAtMs > MAX_SAFE_COUNTER) {
        throw new Error(`自定义书架 ${shelfId} 创建时间无效`);
      }
      createdAtMs = s.createdAtMs;
    }

    let deleted: Stamp | undefined;
    if (s.deleted !== undefined) {
      deleted = validateStampObject(s.deleted, `自定义书架 ${shelfId} 删除时钟`);
    }

    const folderFields = allowShelfFolders
      ? validateShelfFolderFields(s.folders, s.bookFolders)
      : {};

    clean[shelfId] = {
      name: { value: nameReg.value, stamp: nameStamp },
      kind: { value: kindReg.value, stamp: kindStamp },
      ...(ruleReg ? { rule: ruleReg } : {}),
      ...(booksMap ? { books: booksMap } : {}),
      ...folderFields,
      createdAtMs,
      ...(deleted ? { deleted } : {}),
    };
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

export function mergeCustomShelfState(a: CustomShelfState, b: CustomShelfState): CustomShelfState {
  const name = mergeRegister(a.name, b.name, cmpStr)!;
  const kind = mergeRegister(a.kind, b.kind, cmpStr)!;
  const rule = mergeRegister(
    a.rule,
    b.rule,
    (l, r) => cmpStr(JSON.stringify(l), JSON.stringify(r)),
  );
  const books = mergeMap(
    a.books ?? {},
    b.books ?? {},
    (left, right) => mergeRegister(left, right, (l, r) => (l === r ? 0 : l ? 1 : -1))!,
  );
  const ca = a.createdAtMs ?? 0;
  const cb = b.createdAtMs ?? 0;
  const createdAtMs = ca === 0 ? cb : cb === 0 ? ca : Math.min(ca, cb);
  const deleted = mergeDeletion(a.deleted, b.deleted);
  return {
    name,
    kind,
    ...(rule ? { rule } : {}),
    ...(Object.keys(books).length > 0 ? { books } : {}),
    ...mergeShelfFolderFields(a, b),
    createdAtMs,
    ...(deleted ? { deleted } : {}),
  };
}

export function maxShelfCounter(shelves: Readonly<Record<string, CustomShelfState>> | undefined): number {
  if (!shelves) return 0;
  let max = 0;
  for (const shelf of Object.values(shelves)) {
    max = Math.max(max, shelf.name.stamp.counter, shelf.kind.stamp.counter);
    if (shelf.rule) max = Math.max(max, shelf.rule.stamp.counter);
    if (shelf.books) {
      for (const reg of Object.values(shelf.books)) {
        max = Math.max(max, reg.stamp.counter);
      }
    }
    if (shelf.deleted) max = Math.max(max, shelf.deleted.counter);
    max = Math.max(max, maxFolderCounter(shelf.folders));
    for (const assignment of Object.values(shelf.bookFolders ?? {})) {
      max = Math.max(max, assignment.stamp.counter);
    }
  }
  return max;
}

export function liveCustomShelfCount(shelves: Readonly<Record<string, CustomShelfState>> | undefined): number {
  if (!shelves) return 0;
  return Object.values(shelves).filter((shelf) => !shelf.deleted).length;
}
