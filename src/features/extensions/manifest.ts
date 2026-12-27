import { unzipSync } from "fflate";
import type {
  CardOptionChoice,
  CardOptionSpec,
  CardTemplateContribution,
  CardTemplateKind,
  ExtensionManifestV1,
  ExtensionPreviewPalette,
  InstalledExtensionPack,
  ReaderStyleContribution,
  ReviewPresetContribution,
  ThemeContribution,
} from "./types";

export const MAX_EXTENSION_PACK_BYTES = 24 * 1024 * 1024;
export const MAX_EXTENSION_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_EXTENSION_FILES = 128;

const PACK_ID_RE = /^[a-z0-9][a-z0-9._-]{2,63}$/;
const ITEM_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

const MIME_BY_EXT: Record<string, string> = {
  css: "text/css; charset=utf-8",
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  otf: "font/otf",
};

export function extensionAssetMime(filePath: string): string {
  const dot = filePath.lastIndexOf(".");
  if (dot < 0) return "application/octet-stream";
  const ext = filePath.slice(dot + 1).toLowerCase();
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

export function normalizePackRelPath(raw: string): string | null {
  const cleaned = raw.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
  if (!cleaned || cleaned.endsWith("/")) return null;
  const parts = cleaned.split("/");
  const out: string[] = [];
  for (const seg of parts) {
    if (!seg || seg === ".") continue;
    if (seg === "..") return null;
    out.push(seg);
  }
  return out.length ? out.join("/") : null;
}

export function resolvePackRelativePath(fromFile: string, refPath: string): string | null {
  const trimmed = refPath.trim().replace(/^['"]|['"]$/g, "");
  if (!trimmed || /^(?:https?:|data:|blob:|mailto:|#|\/\/)/i.test(trimmed)) return null;
  const cleanRef = trimmed.split(/[?#]/)[0];
  const baseParts = fromFile.split("/").slice(0, -1);
  for (const seg of cleanRef.replace(/\\/g, "/").split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (baseParts.length === 0) return null;
      baseParts.pop();
    } else {
      baseParts.push(seg);
    }
  }
  return baseParts.length ? baseParts.join("/") : null;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function readShortString(v: unknown, maxLen: number): string {
  if (typeof v !== "string") return "";
  return Array.from(v.trim()).slice(0, maxLen).join("");
}

function parsePreview(raw: unknown, fallback: ExtensionPreviewPalette): ExtensionPreviewPalette {
  const obj = asRecord(raw);
  if (!obj) return fallback;
  const pick = (v: unknown, def: string) => (typeof v === "string" && HEX_COLOR_RE.test(v.trim()) ? v.trim() : def);
  return {
    bg: pick(obj.bg, fallback.bg),
    fg: pick(obj.fg, fallback.fg),
    accent: pick(obj.accent, fallback.accent),
  };
}

function parseCardOption(raw: unknown): CardOptionSpec | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const key = typeof obj.key === "string" && /^[a-zA-Z0-9_-]{1,32}$/.test(obj.key) ? obj.key : "";
  const label = readShortString(obj.label, 32);
  const type = obj.type;
  if (!key || !label) return null;
  if (type === "boolean") {
    return { key, label, type, default: Boolean(obj.default) };
  }
  if (type === "text" || type === "color") {
    const def = typeof obj.default === "string" ? obj.default : type === "color" ? "#2c615d" : "";
    return { key, label, type, default: def };
  }
  if (type === "range") {
    const min = typeof obj.min === "number" && Number.isFinite(obj.min) ? obj.min : 0;
    const max = typeof obj.max === "number" && Number.isFinite(obj.max) && obj.max > min ? obj.max : min + 100;
    const step = typeof obj.step === "number" && obj.step > 0 ? obj.step : 1;
    const def = typeof obj.default === "number" && Number.isFinite(obj.default) ? Math.min(max, Math.max(min, obj.default)) : min;
    return { key, label, type, default: def, min, max, step };
  }
  if (type === "select" && Array.isArray(obj.choices)) {
    const choices: CardOptionChoice[] = [];
    for (const item of obj.choices) {
      const c = asRecord(item);
      if (!c) continue;
      const value = readShortString(c.value, 40);
      const cLabel = readShortString(c.label, 32);
      if (value && cLabel) choices.push({ value, label: cLabel });
    }
    if (!choices.length) return null;
    const defRaw = typeof obj.default === "string" ? obj.default : choices[0].value;
    const def = choices.some((c) => c.value === defRaw) ? defRaw : choices[0].value;
    return { key, label, type, default: def, choices };
  }
  return null;
}

export function validateExtensionManifest(
  raw: unknown,
  files: Readonly<Record<string, Uint8Array>>,
): ExtensionManifestV1 {
  const root = asRecord(raw);
  if (!root) throw new Error("manifest.json must be a JSON object");
  if (root.specVersion !== 1) throw new Error("Unsupported extension specVersion (expected 1)");

  const id = typeof root.id === "string" ? root.id.trim().toLowerCase() : "";
  if (!PACK_ID_RE.test(id)) throw new Error("Invalid extension id (use 3-64 lowercase letters, digits, '.', '-', '_')");

  const name = readShortString(root.name, 48);
  if (!name) throw new Error("Extension manifest requires a non-empty name");

  const version = readShortString(root.version, 24) || "1.0.0";
  const author = readShortString(root.author, 48) || undefined;
  const description = readShortString(root.description, 160) || undefined;

  const contrib = asRecord(root.contributes);
  if (!contrib) throw new Error("Extension manifest requires a contributes object");

  const themes: ThemeContribution[] = [];
  if (Array.isArray(contrib.themes)) {
    const seen = new Set<string>();
    for (const item of contrib.themes) {
      const obj = asRecord(item);
      if (!obj) continue;
      const tid = typeof obj.id === "string" ? obj.id.trim().toLowerCase() : "";
      const tName = readShortString(obj.name, 32);
      const entry = typeof obj.entry === "string" ? normalizePackRelPath(obj.entry) : null;
      if (!ITEM_ID_RE.test(tid) || seen.has(tid) || !tName || !entry) continue;
      if (!(entry in files)) throw new Error(`Theme "${tName}" references missing file: ${entry}`);
      seen.add(tid);
      const colorScheme = obj.colorScheme === "dark" ? "dark" : "light";
      const fallbackPreview = colorScheme === "dark"
        ? { bg: "#14161b", fg: "#ece8df", accent: "#c79e54" }
        : { bg: "#f6f2e8", fg: "#1e1d1b", accent: "#2c615d" };
      themes.push({
        id: tid,
        name: tName,
        colorScheme,
        entry,
        preview: parsePreview(obj.preview, fallbackPreview),
      });
    }
  }

  const cardTemplates: CardTemplateContribution[] = [];
  if (Array.isArray(contrib.cardTemplates)) {
    const seen = new Set<string>();
    for (const item of contrib.cardTemplates) {
      const obj = asRecord(item);
      if (!obj) continue;
      const cid = typeof obj.id === "string" ? obj.id.trim().toLowerCase() : "";
      const cName = readShortString(obj.name, 32);
      const entry = typeof obj.entry === "string" ? normalizePackRelPath(obj.entry) : null;
      if (!ITEM_ID_RE.test(cid) || seen.has(cid) || !cName || !entry) continue;
      if (!(entry in files)) throw new Error(`Card template "${cName}" references missing file: ${entry}`);
      const kindsRaw = Array.isArray(obj.kinds) ? obj.kinds : ["review", "excerpt"];
      const kinds = Array.from(
        new Set(kindsRaw.filter((k): k is CardTemplateKind => k === "review" || k === "excerpt")),
      );
      if (!kinds.length) continue;
      seen.add(cid);
      const options: CardOptionSpec[] = [];
      if (Array.isArray(obj.options)) {
        for (const optRaw of obj.options.slice(0, 12)) {
          const parsed = parseCardOption(optRaw);
          if (parsed && !options.some((o) => o.key === parsed.key)) options.push(parsed);
        }
      }
      cardTemplates.push({
        id: cid,
        name: cName,
        kinds,
        entry,
        preview: parsePreview(obj.preview, { bg: "#f6f0e2", fg: "#231f1a", accent: "#9e3b2e" }),
        options,
      });
    }
  }

  const readerStyles: ReaderStyleContribution[] = [];
  if (Array.isArray(contrib.readerStyles)) {
    const seen = new Set<string>();
    for (const item of contrib.readerStyles) {
      const obj = asRecord(item);
      if (!obj) continue;
      const rid = typeof obj.id === "string" ? obj.id.trim().toLowerCase() : "";
      const rName = readShortString(obj.name, 32);
      const entry = typeof obj.entry === "string" ? normalizePackRelPath(obj.entry) : null;
      if (!ITEM_ID_RE.test(rid) || seen.has(rid) || !rName || !entry) continue;
      if (!(entry in files)) throw new Error(`Reader style "${rName}" references missing file: ${entry}`);
      seen.add(rid);
      readerStyles.push({ id: rid, name: rName, entry });
    }
  }

  const reviewPresets: ReviewPresetContribution[] = [];
  if (Array.isArray(contrib.reviewPresets)) {
    const seen = new Set<string>();
    for (const item of contrib.reviewPresets) {
      const obj = asRecord(item);
      if (!obj) continue;
      const pid = typeof obj.id === "string" ? obj.id.trim().toLowerCase() : "";
      const pName = readShortString(obj.name, 24);
      const dims = Array.isArray(obj.dimensions)
        ? obj.dimensions.map((d) => readShortString(d, 14)).filter(Boolean).slice(0, 6)
        : [];
      if (!ITEM_ID_RE.test(pid) || seen.has(pid) || !pName || dims.length < 3) continue;
      seen.add(pid);
      reviewPresets.push({ id: pid, name: pName, dimensions: dims });
    }
  }

  if (!themes.length && !cardTemplates.length && !readerStyles.length && !reviewPresets.length) {
    throw new Error("Extension pack does not contribute any valid themes, cardTemplates, readerStyles, or reviewPresets");
  }

  return {
    specVersion: 1,
    id,
    name,
    version,
    author,
    description,
    contributes: { themes, cardTemplates, readerStyles, reviewPresets },
  };
}

/**
 * Unpacks a `.zip` extension archive (tolerating a single wrapper folder around `manifest.json`),
 * validates size/file limits and manifest schema, and returns a ready-to-store pack.
 */
export function parseExtensionPackZip(zipBytes: Uint8Array, now = Date.now()): InstalledExtensionPack {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(zipBytes);
  } catch {
    throw new Error("Invalid .zip archive");
  }

  const rawPaths = Object.keys(entries).filter((p) => {
    const norm = p.replace(/\\/g, "/");
    return !norm.endsWith("/") && !norm.startsWith("__MACOSX/") && !norm.split("/").some((s) => s === ".DS_Store");
  });

  if (rawPaths.length === 0) throw new Error("Archive is empty");
  if (rawPaths.length > MAX_EXTENSION_FILES) {
    throw new Error(`Archive contains too many files (${rawPaths.length} > ${MAX_EXTENSION_FILES})`);
  }

  // Strip a single top-level wrapper folder when manifest.json lives one level deep.
  let prefix = "";
  const directManifest = rawPaths.find((p) => normalizePackRelPath(p) === "manifest.json");
  if (!directManifest) {
    const nested = rawPaths.find((p) => {
      const n = normalizePackRelPath(p);
      return n !== null && n.split("/").length === 2 && n.endsWith("/manifest.json");
    });
    if (nested) {
      const norm = normalizePackRelPath(nested)!;
      prefix = norm.slice(0, norm.indexOf("/") + 1);
    }
  }

  const files: Record<string, Uint8Array> = {};
  let totalBytes = 0;
  for (const rawPath of rawPaths) {
    let norm = normalizePackRelPath(rawPath);
    if (!norm) continue;
    if (prefix) {
      if (!norm.startsWith(prefix)) continue;
      norm = norm.slice(prefix.length);
      if (!norm) continue;
    }
    const bytes = entries[rawPath];
    if (bytes.byteLength > MAX_EXTENSION_FILE_BYTES) {
      throw new Error(`File "${norm}" exceeds 8 MB limit`);
    }
    totalBytes += bytes.byteLength;
    if (totalBytes > MAX_EXTENSION_PACK_BYTES) {
      throw new Error("Unpacked extension pack exceeds 24 MB limit");
    }
    files[norm] = bytes;
  }

  const manifestBytes = files["manifest.json"];
  if (!manifestBytes) throw new Error("Missing manifest.json at archive root");

  let manifestJson: unknown;
  try {
    manifestJson = JSON.parse(new TextDecoder().decode(manifestBytes));
  } catch {
    throw new Error("manifest.json is not valid JSON");
  }

  const manifest = validateExtensionManifest(manifestJson, files);
  return {
    manifest,
    enabled: true,
    installedAt: now,
    totalBytes,
    files,
  };
}

export function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder("utf-8").decode(bytes);
}

export function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

/**
 * Rewrites relative `url(...)` references inside a CSS stylesheet using a caller-supplied
 * asset resolver (blob URLs for live theme CSS, data URLs for sandboxed card iframes).
 */
export function rewriteCssRelativeUrls(
  cssText: string,
  cssFilePath: string,
  resolveUrl: (assetPath: string) => string | null,
): string {
  return cssText.replace(/url\(\s*([^)]+?)\s*\)/gi, (full, rawTarget: string) => {
    const rel = resolvePackRelativePath(cssFilePath, rawTarget);
    if (!rel) return full;
    const mapped = resolveUrl(rel);
    if (!mapped) return full;
    return `url("${mapped}")`;
  });
}
