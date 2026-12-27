/**
 * Reactive cross-platform Extension Pack store (`IndexedDB` + `localStorage`).
 *
 * Works identically on Windows (WebView2), Android (WebView), Linux, and Browser
 * preview without adding platform-specific native persistence plumbing.
 */
import { useSyncExternalStore } from "react";
import { decodeUtf8, parseExtensionPackZip } from "./manifest";
import { applyExtensionThemeCss, clearExtensionThemeCss } from "./themeRuntime";
import type {
  CardCustomOptionValues,
  CardTemplateKind,
  InstalledExtensionPack,
  ResolvedCardTemplate,
  ResolvedExtensionTheme,
  ResolvedReaderStyle,
  ResolvedReviewPreset,
} from "./types";

const DB_NAME = "selis-extensions-v1";
const DB_STORE = "packs";
const SAFE_MODE_KEY = "selis.extensions.safeMode.v1";
const ACTIVE_THEME_KEY = "selis.extensions.activeTheme.v1";
const CARD_TEMPLATE_KEY_PREFIX = "selis.extensions.cardTemplate.v1.";
const CARD_OPTIONS_KEY = "selis.extensions.cardOptions.v1";

export interface ExtensionsSnapshot {
  readonly hydrated: boolean;
  readonly safeMode: boolean;
  readonly activeThemeKey: string | null;
  readonly packs: readonly InstalledExtensionPack[];
}

interface StoredPackRecord {
  readonly id: string;
  readonly manifest: InstalledExtensionPack["manifest"];
  readonly enabled: boolean;
  readonly installedAt: number;
  readonly totalBytes: number;
  readonly files: Readonly<Record<string, Uint8Array>>;
}

function readLocalFlag(key: string): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function writeLocalFlag(key: string, value: string | null): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

function detectUrlSafeMode(): boolean {
  try {
    if (typeof window === "undefined") return false;
    const params = new URLSearchParams(window.location.search);
    return params.get("safe-mode") === "1" || params.get("safeMode") === "1";
  } catch {
    return false;
  }
}

let state: ExtensionsSnapshot = {
  hydrated: false,
  safeMode: detectUrlSafeMode() || readLocalFlag(SAFE_MODE_KEY) === "1",
  activeThemeKey: readLocalFlag(ACTIVE_THEME_KEY) || null,
  packs: [],
};

const listeners = new Set<() => void>();
let hostDocument: Document | null = null;
let hydratePromise: Promise<void> | null = null;

function emit(): void {
  if (hostDocument) {
    const active = findActiveExtensionTheme(state);
    applyExtensionThemeCss(hostDocument, active, state.safeMode);
  }
  for (const listener of listeners) listener();
}

function setState(next: ExtensionsSnapshot): void {
  state = next;
  emit();
}

export function subscribeExtensions(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getExtensionsSnapshot(): ExtensionsSnapshot {
  return state;
}

export function useExtensionsState(): ExtensionsSnapshot {
  return useSyncExternalStore(subscribeExtensions, getExtensionsSnapshot, getExtensionsSnapshot);
}

export function makeContributionKey(packId: string, itemId: string): string {
  return `${packId}::${itemId}`;
}

export function listActiveThemes(snap: ExtensionsSnapshot = state): ResolvedExtensionTheme[] {
  if (snap.safeMode) return [];
  const out: ResolvedExtensionTheme[] = [];
  for (const pack of snap.packs) {
    if (!pack.enabled) continue;
    for (const contribution of pack.manifest.contributes.themes) {
      out.push({
        key: makeContributionKey(pack.manifest.id, contribution.id),
        packId: pack.manifest.id,
        packName: pack.manifest.name,
        contribution,
        pack,
      });
    }
  }
  return out;
}

export function findActiveExtensionTheme(snap: ExtensionsSnapshot = state): ResolvedExtensionTheme | null {
  if (snap.safeMode || !snap.activeThemeKey) return null;
  return listActiveThemes(snap).find((t) => t.key === snap.activeThemeKey) ?? null;
}

export function listActiveCardTemplates(
  kind: CardTemplateKind,
  snap: ExtensionsSnapshot = state,
): ResolvedCardTemplate[] {
  if (snap.safeMode) return [];
  const out: ResolvedCardTemplate[] = [];
  for (const pack of snap.packs) {
    if (!pack.enabled) continue;
    for (const contribution of pack.manifest.contributes.cardTemplates) {
      if (!contribution.kinds.includes(kind)) continue;
      out.push({
        key: makeContributionKey(pack.manifest.id, contribution.id),
        packId: pack.manifest.id,
        packName: pack.manifest.name,
        contribution,
        pack,
      });
    }
  }
  return out;
}

export function listActiveReaderStyles(snap: ExtensionsSnapshot = state): ResolvedReaderStyle[] {
  if (snap.safeMode) return [];
  const out: ResolvedReaderStyle[] = [];
  for (const pack of snap.packs) {
    if (!pack.enabled) continue;
    for (const contribution of pack.manifest.contributes.readerStyles) {
      const bytes = pack.files[contribution.entry];
      if (!bytes) continue;
      out.push({
        key: makeContributionKey(pack.manifest.id, contribution.id),
        packId: pack.manifest.id,
        packName: pack.manifest.name,
        contribution,
        cssText: decodeUtf8(bytes),
      });
    }
  }
  return out;
}

export function listActiveReviewPresets(snap: ExtensionsSnapshot = state): ResolvedReviewPreset[] {
  if (snap.safeMode) return [];
  const out: ResolvedReviewPreset[] = [];
  for (const pack of snap.packs) {
    if (!pack.enabled) continue;
    for (const contribution of pack.manifest.contributes.reviewPresets) {
      out.push({
        key: makeContributionKey(pack.manifest.id, contribution.id),
        packId: pack.manifest.id,
        packName: pack.manifest.name,
        contribution,
      });
    }
  }
  return out;
}

export function defaultCardCustomOptions(template: ResolvedCardTemplate): CardCustomOptionValues {
  const out: CardCustomOptionValues = {};
  for (const opt of template.contribution.options) {
    out[opt.key] = opt.default;
  }
  return out;
}

export function loadSelectedCardTemplateKey(kind: CardTemplateKind): string | null {
  const raw = readLocalFlag(`${CARD_TEMPLATE_KEY_PREFIX}${kind}`);
  return raw && raw.trim().length > 0 ? raw.trim() : null;
}

export function saveSelectedCardTemplateKey(kind: CardTemplateKind, key: string | null): void {
  const normalized = key?.trim() || null;
  writeLocalFlag(`${CARD_TEMPLATE_KEY_PREFIX}${kind}`, normalized);
}

export function loadAllCardCustomOptionValues(): Record<string, CardCustomOptionValues> {
  const raw = readLocalFlag(CARD_OPTIONS_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, CardCustomOptionValues> = {};
    for (const [tplKey, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const clean: CardCustomOptionValues = {};
      for (const [k, v] of Object.entries(entry as Record<string, unknown>)) {
        if (typeof v === "string" || typeof v === "boolean" || typeof v === "number") {
          clean[k] = v;
        }
      }
      out[tplKey] = clean;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveCardCustomOptionValues(templateKey: string, values: CardCustomOptionValues): void {
  if (!templateKey) return;
  const all = loadAllCardCustomOptionValues();
  all[templateKey] = values;
  try {
    writeLocalFlag(CARD_OPTIONS_KEY, JSON.stringify(all));
  } catch {
    /* ignore */
  }
}

function pruneSavedCardPreferencesForPack(packId: string): void {
  const prefix = `${packId}::`;
  for (const kind of ["review", "excerpt"] as const) {
    const saved = loadSelectedCardTemplateKey(kind);
    if (saved && saved.startsWith(prefix)) {
      saveSelectedCardTemplateKey(kind, null);
    }
  }
  const all = loadAllCardCustomOptionValues();
  let changed = false;
  for (const key of Object.keys(all)) {
    if (key.startsWith(prefix)) {
      delete all[key];
      changed = true;
    }
  }
  if (changed) {
    writeLocalFlag(CARD_OPTIONS_KEY, Object.keys(all).length ? JSON.stringify(all) : null);
  }
}

// --- IndexedDB storage helpers (graceful in-memory fallback when IDB unavailable, e.g. Node unit tests) ---

function openExtensionsDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(DB_STORE)) {
          db.createObjectStore(DB_STORE, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGetAll(): Promise<InstalledExtensionPack[]> {
  const db = await openExtensionsDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(DB_STORE, "readonly");
      const req = tx.objectStore(DB_STORE).getAll();
      req.onsuccess = () => {
        const records = (req.result as StoredPackRecord[] | undefined) ?? [];
        const packs: InstalledExtensionPack[] = records
          .filter((r) => r && r.manifest && r.files)
          .map((r) => ({
            manifest: r.manifest,
            enabled: r.enabled !== false,
            installedAt: r.installedAt || 0,
            totalBytes: r.totalBytes || 0,
            files: r.files,
          }))
          .sort((a, b) => b.installedAt - a.installedAt);
        resolve(packs);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

async function idbPut(pack: InstalledExtensionPack): Promise<void> {
  const db = await openExtensionsDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(DB_STORE, "readwrite");
      const record: StoredPackRecord = {
        id: pack.manifest.id,
        manifest: pack.manifest,
        enabled: pack.enabled,
        installedAt: pack.installedAt,
        totalBytes: pack.totalBytes,
        files: pack.files,
      };
      tx.objectStore(DB_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbDelete(packId: string): Promise<void> {
  const db = await openExtensionsDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(DB_STORE, "readwrite");
      tx.objectStore(DB_STORE).delete(packId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function hydrateExtensions(): Promise<void> {
  if (state.hydrated) return;
  if (!hydratePromise) {
    hydratePromise = (async () => {
      const packs = await idbGetAll();
      const safeMode = detectUrlSafeMode() || readLocalFlag(SAFE_MODE_KEY) === "1";
      const activeThemeKey = readLocalFlag(ACTIVE_THEME_KEY) || null;
      setState({ hydrated: true, safeMode, activeThemeKey, packs });
    })();
  }
  await hydratePromise;
}

export async function installExtensionZip(zipBytes: Uint8Array): Promise<InstalledExtensionPack> {
  await hydrateExtensions();
  const pack = parseExtensionPackZip(zipBytes);
  await idbPut(pack);
  const nextPacks = [pack, ...state.packs.filter((p) => p.manifest.id !== pack.manifest.id)];
  setState({ ...state, packs: nextPacks });
  return pack;
}

export async function setExtensionEnabled(packId: string, enabled: boolean): Promise<void> {
  await hydrateExtensions();
  const target = state.packs.find((p) => p.manifest.id === packId);
  if (!target || target.enabled === enabled) return;
  const updated: InstalledExtensionPack = { ...target, enabled };
  await idbPut(updated);
  const nextPacks = state.packs.map((p) => (p.manifest.id === packId ? updated : p));
  let nextThemeKey = state.activeThemeKey;
  if (!enabled && nextThemeKey?.startsWith(`${packId}::`)) {
    nextThemeKey = null;
    writeLocalFlag(ACTIVE_THEME_KEY, null);
  }
  setState({ ...state, packs: nextPacks, activeThemeKey: nextThemeKey });
}

export async function removeExtension(packId: string): Promise<void> {
  await hydrateExtensions();
  await idbDelete(packId);
  const nextPacks = state.packs.filter((p) => p.manifest.id !== packId);
  let nextThemeKey = state.activeThemeKey;
  if (nextThemeKey?.startsWith(`${packId}::`)) {
    nextThemeKey = null;
    writeLocalFlag(ACTIVE_THEME_KEY, null);
  }
  pruneSavedCardPreferencesForPack(packId);
  setState({ ...state, packs: nextPacks, activeThemeKey: nextThemeKey });
}

export function setActiveExtensionTheme(themeKey: string | null): void {
  const normalized = themeKey?.trim() || null;
  writeLocalFlag(ACTIVE_THEME_KEY, normalized);
  if (normalized && state.safeMode) {
    writeLocalFlag(SAFE_MODE_KEY, null);
    setState({ ...state, safeMode: false, activeThemeKey: normalized });
    return;
  }
  setState({ ...state, activeThemeKey: normalized });
}

export function setExtensionSafeMode(enabled: boolean): void {
  writeLocalFlag(SAFE_MODE_KEY, enabled ? "1" : null);
  setState({ ...state, safeMode: enabled });
}

/**
 * Boots the extension runtime on app startup:
 * - Binds the host Document for live theme CSS injection;
 * - Registers the emergency Safe Mode hotkey (`Ctrl+Shift+Alt+0`) so a broken
 *   community stylesheet can always be disabled in one keystroke;
 * - Hydrates installed packs asynchronously from IndexedDB.
 */
export function initExtensionsRuntime(doc: Document): () => void {
  hostDocument = doc;
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey && event.shiftKey && event.altKey && (event.key === "0" || event.code === "Digit0")) {
      event.preventDefault();
      setExtensionSafeMode(true);
    }
  };
  doc.addEventListener("keydown", onKeyDown, true);
  void hydrateExtensions();
  return () => {
    doc.removeEventListener("keydown", onKeyDown, true);
    clearExtensionThemeCss(doc);
    if (hostDocument === doc) hostDocument = null;
  };
}

/** Test-only helper to reset in-memory store cleanly between tests. */
export function resetExtensionsStateForTest(): void {
  hydratePromise = null;
  if (hostDocument) clearExtensionThemeCss(hostDocument);
  hostDocument = null;
  state = { hydrated: true, safeMode: false, activeThemeKey: null, packs: [] };
}
