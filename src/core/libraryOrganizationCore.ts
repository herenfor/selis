/**
 * Shared leaf primitives for `LibraryOrganization` CRDT state.
 *
 * Pure data/logic only: zero imports from other modules, React, DOM, or Tauri.
 * Imported unidirectionally by `libraryOrganizationShelves.ts` and
 * `libraryOrganization.ts` to eliminate circular dependencies and duplicated
 * validation/merge helpers.
 */

export const MAX_SAFE_COUNTER = 9_007_199_254_740_991; // Number.MAX_SAFE_INTEGER
export const MAX_FOLDER_NAME_CODE_POINTS = 40;
export const ORGANIZATION_SCHEMA_VERSION = 4 as const;
export const ORGANIZATION_V3_SCHEMA_VERSION = 3 as const;
export const ORGANIZATION_V2_SCHEMA_VERSION = 2 as const;
export const ORGANIZATION_LEGACY_SCHEMA_VERSION = 1 as const;
export const MAX_FOLDER_DEPTH = 5;

export const CLOCK_EXHAUSTED = "本机逻辑时钟已达上限，无法继续保存收藏与文件夹";

export const CANONICAL_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const CONTENT_HASH_RE = /^[0-9a-f]{64}$/;

export interface Stamp {
  readonly counter: number;
  readonly deviceId: string;
}

export interface Register<T> {
  readonly value: T;
  readonly stamp: Stamp;
}

export interface FolderState {
  readonly name: Register<string>;
  /** 父关系；缺失按历史单层数据视为根。根的新事件写明确的 value: null。 */
  readonly parentId?: Register<string | null>;
  /** 永久删除标记：同一 UUID 不允许复活。 */
  readonly deleted?: Stamp;
}

export interface ShelfFolderFields {
  readonly folders?: Readonly<Record<string, FolderState>>;
  readonly bookFolders?: Readonly<Record<string, Register<string | null>>>;
}

export const STAMP_KEYS: ReadonlySet<string> = new Set(["counter", "deviceId"]);
export const REGISTER_KEYS: ReadonlySet<string> = new Set(["value", "stamp"]);
const FOLDER_KEYS: ReadonlySet<string> = new Set(["name", "parentId", "deleted"]);

export function validCanonicalUuid(value: unknown): value is string {
  return typeof value === "string" && CANONICAL_UUID_RE.test(value);
}

export function validContentHash(value: unknown): value is string {
  return typeof value === "string" && CONTENT_HASH_RE.test(value);
}

/**
 * 计算 Unicode 字符（Code point）数量，与 Rust `chars().count()` 和 TS `[...value].length` 对齐。
 * 严禁使用 UTF-16 code units 的 `value.length`。
 */
export function codePointCount(value: string): number {
  return [...value].length;
}

export function validFolderName(name: string): boolean {
  return name.trim() === name && codePointCount(name) >= 1 && codePointCount(name) <= MAX_FOLDER_NAME_CODE_POINTS;
}

/** 本地创建/改名前先 trim 并校验长度，成功后返回修剪后的名称。 */
export function normalizeFolderName(raw: string): string {
  const trimmed = raw.trim();
  const count = codePointCount(trimmed);
  if (count === 0 || count > MAX_FOLDER_NAME_CODE_POINTS) {
    throw new Error(`文件夹名称需为 1-${MAX_FOLDER_NAME_CODE_POINTS} 个字符`);
  }
  return trimmed;
}

export function rejectUnknownKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string,
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new Error(`${label} 包含未知字段: ${key}`);
    }
  }
}

export function validStamp(stamp: unknown): stamp is Stamp {
  if (!stamp || typeof stamp !== "object" || Array.isArray(stamp)) return false;
  const s = stamp as Record<string, unknown>;
  return (
    typeof s.counter === "number"
    && Number.isInteger(s.counter)
    && s.counter >= 1
    && s.counter <= MAX_SAFE_COUNTER
    && validCanonicalUuid(s.deviceId)
  );
}

export function validateStampObject(raw: unknown, label: string): Stamp {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${label} 含有无效的逻辑时钟`);
  }
  const s = raw as Record<string, unknown>;
  rejectUnknownKeys(s, STAMP_KEYS, `${label}.stamp`);
  if (!validStamp(s)) {
    throw new Error(`${label} 含有无效的逻辑时钟`);
  }
  return { counter: s.counter, deviceId: s.deviceId };
}

/** deviceId 是小写规范 UUID，按 ASCII 字节顺序比较，不能用 localeCompare。 */
export function compareStamp(a: Stamp, b: Stamp): number {
  if (a.counter !== b.counter) return a.counter < b.counter ? -1 : 1;
  return a.deviceId === b.deviceId ? 0 : a.deviceId < b.deviceId ? -1 : 1;
}

export function cmpStr(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

function cmpScalar<T extends string | boolean | null>(left: T, right: T): number {
  if (left === right) return 0;
  if (left === null) return -1;
  if (right === null) return 1;
  return left > right ? 1 : -1;
}

export function mergeRegister<T>(
  a: Register<T> | undefined,
  b: Register<T> | undefined,
  cmpValue: (left: T, right: T) => number,
): Register<T> | undefined {
  if (!a) return b;
  if (!b) return a;
  const order = compareStamp(a.stamp, b.stamp);
  if (order !== 0) return order > 0 ? a : b;
  return cmpValue(a.value, b.value) >= 0 ? a : b;
}

export function mergeScalarRegister<T extends string | boolean | null>(
  a: Register<T> | undefined,
  b: Register<T> | undefined,
): Register<T> | undefined {
  return mergeRegister(a, b, cmpScalar);
}

export function mergeDeletion(a: Stamp | undefined, b: Stamp | undefined): Stamp | undefined {
  if (!a) return b;
  if (!b) return a;
  return compareStamp(a, b) >= 0 ? a : b;
}

export function mergeFolder(a: FolderState, b: FolderState): FolderState {
  const parentId = mergeScalarRegister(a.parentId, b.parentId);
  const deleted = mergeDeletion(a.deleted, b.deleted);
  return {
    name: mergeScalarRegister(a.name, b.name)!,
    ...(parentId ? { parentId } : {}),
    ...(deleted ? { deleted } : {}),
  };
}

export function mergeMap<T>(
  a: Readonly<Record<string, T>>,
  b: Readonly<Record<string, T>>,
  merge: (left: T, right: T) => T,
): Record<string, T> {
  const result: Record<string, T> = {};
  for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    const left = a[key];
    const right = b[key];
    if (left !== undefined && right !== undefined) {
      result[key] = merge(left, right);
    } else if (left !== undefined) {
      result[key] = left;
    } else if (right !== undefined) {
      result[key] = right;
    }
  }
  return result;
}

export function maxFolderCounter(folders: Readonly<Record<string, FolderState>> | undefined): number {
  if (!folders) return 0;
  let maximum = 0;
  for (const folder of Object.values(folders)) {
    maximum = Math.max(
      maximum,
      folder.name.stamp.counter,
      folder.parentId?.stamp.counter ?? 0,
      folder.deleted?.counter ?? 0,
    );
  }
  return maximum;
}

export function validateFolders(raw: unknown, legacy: boolean): Record<string, FolderState> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("收藏与文件夹数据缺少有效的 folders 字典");
  }

  const cleanFolders: Record<string, FolderState> = {};
  for (const [folderId, folderRaw] of Object.entries(raw)) {
    if (!validCanonicalUuid(folderId)) {
      throw new Error(`收藏与文件夹数据含有无效的文件夹 ID: ${folderId}`);
    }
    if (!folderRaw || typeof folderRaw !== "object" || Array.isArray(folderRaw)) {
      throw new Error(`文件夹 ${folderId} 格式无效`);
    }
    const f = folderRaw as Record<string, unknown>;
    rejectUnknownKeys(f, FOLDER_KEYS, `文件夹 ${folderId}`);
    // 检查字段是否有非法显式 null（R1 规则）
    if (Object.prototype.hasOwnProperty.call(f, "deleted") && f.deleted === null) {
      throw new Error(`文件夹 ${folderId} 的 deleted 字段不能为 null`);
    }
    if (!f.name || typeof f.name !== "object" || Array.isArray(f.name)) {
      throw new Error(`文件夹 ${folderId} 缺少有效的 name 寄存器`);
    }
    if (legacy && Object.prototype.hasOwnProperty.call(f, "parentId")) {
      throw new Error(`版本 1 的文件夹 ${folderId} 不能包含 parentId`);
    }
    if (Object.prototype.hasOwnProperty.call(f, "parentId") && f.parentId === null) {
      throw new Error(`文件夹 ${folderId} 的 parentId 字段不能为 null`);
    }
    const nameReg = f.name as Record<string, unknown>;
    rejectUnknownKeys(nameReg, REGISTER_KEYS, `文件夹 ${folderId}.name`);
    if (typeof nameReg.value !== "string" || !validFolderName(nameReg.value)) {
      throw new Error(`文件夹 ${folderId} 含有无效的名称`);
    }
    const nameStamp = validateStampObject(nameReg.stamp, `文件夹 ${folderId}`);

    let parentReg: Register<string | null> | undefined;
    if (f.parentId !== undefined) {
      if (!f.parentId || typeof f.parentId !== "object" || Array.isArray(f.parentId)) {
        throw new Error(`文件夹 ${folderId} 的 parentId 寄存器无效`);
      }
      const parent = f.parentId as Record<string, unknown>;
      rejectUnknownKeys(parent, REGISTER_KEYS, `文件夹 ${folderId}.parentId`);
      if (!Object.prototype.hasOwnProperty.call(parent, "value")) {
        throw new Error(`文件夹 ${folderId} 的 parentId 缺少 value`);
      }
      if (parent.value !== null && !validCanonicalUuid(parent.value)) {
        throw new Error(`文件夹 ${folderId} 的 parentId.value 必须为有效 UUID 或 null`);
      }
      parentReg = {
        value: parent.value as string | null,
        stamp: validateStampObject(parent.stamp, `文件夹 ${folderId} 的 parentId`),
      };
    }

    let deletedStamp: Stamp | undefined;
    if (f.deleted !== undefined) {
      deletedStamp = validateStampObject(f.deleted, `文件夹 ${folderId} 的删除标记`);
    }

    cleanFolders[folderId] = {
      name: {
        value: nameReg.value,
        stamp: nameStamp,
      },
      ...(parentReg ? { parentId: parentReg } : {}),
      ...(deletedStamp ? { deleted: deletedStamp } : {}),
    };
  }

  return cleanFolders;
}

export function validateFolderAssignment(raw: unknown, hash: string): Register<string | null> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`书籍 ${hash} 的 folderId 寄存器无效`);
  }
  const fld = raw as Record<string, unknown>;
  rejectUnknownKeys(fld, REGISTER_KEYS, `书籍 ${hash}.folderId`);
  if (!Object.prototype.hasOwnProperty.call(fld, "value")) {
    throw new Error(`书籍 ${hash} 的 folderId 缺少 value`);
  }
  if (fld.value !== null && !validCanonicalUuid(fld.value)) {
    throw new Error(`书籍 ${hash} 的 folderId.value 必须为有效 UUID 或 null`);
  }
  return { value: fld.value, stamp: validateStampObject(fld.stamp, `书籍 ${hash} 的 folderId`) };
}

export function validateShelfFolderFields(rawFolders: unknown, rawAssignments: unknown): ShelfFolderFields {
  const folders = rawFolders === undefined ? {} : validateFolders(rawFolders, false);
  const bookFolders: Record<string, Register<string | null>> = {};
  if (rawAssignments !== undefined) {
    if (!rawAssignments || typeof rawAssignments !== "object" || Array.isArray(rawAssignments)) {
      throw new Error("自定义书架的 bookFolders 必须为对象");
    }
    for (const [hash, value] of Object.entries(rawAssignments)) {
      if (!validContentHash(hash)) throw new Error(`自定义书架含有无效书籍指纹: ${hash}`);
      bookFolders[hash] = validateFolderAssignment(value, hash);
    }
  }
  return {
    ...(Object.keys(folders).length ? { folders } : {}),
    ...(Object.keys(bookFolders).length ? { bookFolders } : {}),
  };
}

export function mergeShelfFolderFields(a: ShelfFolderFields, b: ShelfFolderFields): ShelfFolderFields {
  const folders = mergeMap(a.folders ?? {}, b.folders ?? {}, mergeFolder);
  const bookFolders = mergeMap(
    a.bookFolders ?? {},
    b.bookFolders ?? {},
    (left, right) => mergeScalarRegister(left, right)!,
  );
  return {
    ...(Object.keys(folders).length ? { folders } : {}),
    ...(Object.keys(bookFolders).length ? { bookFolders } : {}),
  };
}
