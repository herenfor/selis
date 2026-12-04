import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { spineItemPath } from "../core/book";
import type { Book } from "../core/types";
import type { AppPlatform } from "../config/appPlatform";
import type { BookContentPermissions } from "../render/bookContent/permissions";
import { readBookContentDefaults, writeBookContentDefaults, type BookContentDefaults } from "./bookContentPreferences";

interface BookGrantState {
  networkEnabled: boolean;
  javascriptEnabled: boolean;
}

export interface BookContentPermissionControls {
  available: boolean;
  networkEnabled: boolean;
  javascriptEnabled: boolean;
  setNetworkEnabled(enabled: boolean): void;
  setJavascriptEnabled(enabled: boolean): void;
  renderPermissions: BookContentPermissions | undefined;
}

export function useBookContentPermissions(book: Book | null, spineIndex: number, platform: AppPlatform): BookContentPermissionControls {
  if ((platform !== "windows" && platform !== "android") || (book?.sourceFormat ?? "epub") !== "epub") book = null;
  const chapterPath = book ? spineItemPath(book, spineIndex) : undefined;
  // Remembered last choice seeds every newly opened book; each opened Book
  // keeps its own independent grant record so switching keep-alive tabs never
  // leaks one book's authorization onto another book.
  const [defaults, setDefaults] = useState<BookContentDefaults>(readBookContentDefaults);
  const defaultsRef = useRef(defaults);
  const grantsByBookRef = useRef<WeakMap<Book, BookGrantState>>(new WeakMap());
  const [, setGrantRevision] = useState(0);

  let bookGrant: BookGrantState | null = null;
  if (book) {
    bookGrant = grantsByBookRef.current.get(book) ?? null;
    if (!bookGrant) {
      bookGrant = {
        networkEnabled: defaultsRef.current.networkEnabled,
        javascriptEnabled: defaultsRef.current.javascriptEnabled,
      };
      grantsByBookRef.current.set(book, bookGrant);
    }
  }
  const networkEnabled = Boolean(bookGrant?.networkEnabled);
  const javascriptEnabled = Boolean(bookGrant?.javascriptEnabled);
  // The grant is book-scoped: turning a page must not abort it or change its
  // identity, while switching to another book aborts the previous book's
  // controller so hidden tabs cannot continue live network fetches.
  const controller = useMemo(() => new AbortController(), [book, networkEnabled, javascriptEnabled]);
  const current = useRef(book);
  useLayoutEffect(() => {
    current.current = book;
    return () => { current.current = null; };
  }, [book]);
  useLayoutEffect(() => () => controller.abort(), [controller]);

  const update = useCallback((key: "networkEnabled" | "javascriptEnabled", enabled: boolean): void => {
    if (!book || !chapterPath || current.current !== book) return;
    // Persist the latest choice so the next newly opened book starts with it.
    const nextDefaults = { ...defaultsRef.current, [key]: enabled };
    defaultsRef.current = nextDefaults;
    writeBookContentDefaults(nextDefaults);
    setDefaults(nextDefaults);
    const existing = grantsByBookRef.current.get(book) ?? {
      networkEnabled: nextDefaults.networkEnabled,
      javascriptEnabled: nextDefaults.javascriptEnabled,
    };
    if (existing[key] === enabled) return;
    grantsByBookRef.current.set(book, { ...existing, [key]: enabled });
    setGrantRevision((n) => n + 1);
  }, [book, chapterPath]);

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
