import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { spineItemPath } from "../core/book";
import type { Book } from "../core/types";
import type { AppPlatform } from "../config/appPlatform";
import type { BookContentPermissions } from "../render/bookContent/permissions";
import { bookContentPreferenceStore, type BookContentGrants } from "./bookContentPreferences";

export interface BookContentPermissionControls {
  available: boolean;
  networkEnabled: boolean;
  javascriptEnabled: boolean;
  setNetworkEnabled(enabled: boolean): void;
  setJavascriptEnabled(enabled: boolean): void;
  renderPermissions: BookContentPermissions | undefined;
}

export function useBookContentPermissions(book: Book | null, spineIndex: number, platform: AppPlatform,
  contentHash?: string): BookContentPermissionControls {
  if ((platform !== "windows" && platform !== "android") || (book?.sourceFormat ?? "epub") !== "epub"
    || !/^[a-f0-9]{64}$/.test(contentHash ?? "")) book = null;
  const hash = book ? contentHash : undefined;
  const chapterPath = book ? spineItemPath(book, spineIndex) : undefined;
  const store = useMemo(() => hash ? bookContentPreferenceStore(hash) : undefined, [hash]);
  const persisted = useMemo(() => store?.read(), [store]);
  const grants = useRef(new Map<string, BookContentGrants>());
  const [, setGrantRevision] = useState(0);
  const bookGrant = hash ? grants.current.get(hash) ?? persisted : undefined;
  const networkEnabled = Boolean(bookGrant?.networkEnabled);
  const javascriptEnabled = Boolean(bookGrant?.javascriptEnabled);
  // The grant is book-scoped: turning a page must not abort it or change its
  // identity, while switching to another book aborts the previous book's
  // controller so hidden tabs cannot continue live network fetches.
  const controller = useMemo(() => new AbortController(), [book, hash, networkEnabled, javascriptEnabled]);
  const current = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    current.current = controller;
    return () => { current.current = null; controller.abort(); };
  }, [controller]);

  const update = useCallback((key: "networkEnabled" | "javascriptEnabled", enabled: boolean): void => {
    if (!hash || !store || !persisted || !chapterPath || current.current !== controller) return;
    const existing = grants.current.get(hash) ?? persisted;
    if (existing[key] === enabled) return;
    const next = { ...existing, [key]: enabled };
    store.write(next);
    grants.current.set(hash, next);
    setGrantRevision((n) => n + 1);
  }, [hash, store, persisted, chapterPath, controller]);

  const setNetworkEnabled = useCallback((enabled: boolean) => {
    update("networkEnabled", enabled);
  }, [update]);

  const setJavascriptEnabled = useCallback((enabled: boolean) => {
    update("javascriptEnabled", enabled);
  }, [update]);

  const available = !!book && !!chapterPath;
  const renderPermissions = useMemo(() => (networkEnabled || javascriptEnabled)
    ? { networkEnabled, javascriptEnabled, signal: controller.signal } : undefined,
  [networkEnabled, javascriptEnabled, controller]);
  return useMemo(() => ({
    available,
    networkEnabled,
    javascriptEnabled,
    setNetworkEnabled,
    setJavascriptEnabled,
    renderPermissions,
  }), [available, networkEnabled, javascriptEnabled, setNetworkEnabled, setJavascriptEnabled, renderPermissions]);
}
