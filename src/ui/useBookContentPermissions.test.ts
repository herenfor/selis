import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Book } from "../core/types";
import { createReactDomHarness } from "../test/reactDomHarness";
import { BOOK_CONTENT_CONSENT_VERSION } from "./bookContentPreferences";
import { useBookContentPermissions, type BookContentPermissionControls } from "./useBookContentPermissions";

const KEY = "epub-reader:book-content-permissions";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

function book(): Book {
  return {
    version: 3,
    opfPath: "OEBPS/content.opf",
    metadata: { title: "test", identifier: "test", language: "zh" },
    manifest: new Map([
      ["c1", { id: "c1", href: "c1.xhtml", mediaType: "application/xhtml+xml", properties: [] }],
      ["c2", { id: "c2", href: "c2.xhtml", mediaType: "application/xhtml+xml", properties: [] }],
    ]),
    spine: [{ idref: "c1", linear: true }, { idref: "c2", linear: true }],
    guide: [],
    toc: [],
    resources: new Map(),
    fixedLayout: false,
    issues: [],
    drmProtected: false,
  };
}

function Host(props: { book: Book; hash?: string; spineIndex?: number; api: { current: BookContentPermissionControls | null } }) {
  const controls = useBookContentPermissions(props.book, props.spineIndex ?? 0, "windows", props.hash);
  props.api.current = controls;
  return createElement("div");
}

function setup(initial?: string) {
  const values = new Map<string, string>();
  if (initial !== undefined) values.set(KEY, initial);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  const dom = createReactDomHarness();
  const api: { current: BookContentPermissionControls | null } = { current: null };
  return { dom, values, api, current: () => api.current! };
}

describe("useBookContentPermissions", () => {
  it("remembers switches only for the same content hash", async () => {
    const t = setup();
    try {
      await t.dom.render(createElement(Host, { book: book(), hash: HASH_A, api: t.api }));
      expect(t.current().networkEnabled).toBe(false);
      expect(t.current().javascriptEnabled).toBe(false);

      await t.dom.run(() => t.current().setNetworkEnabled(true));
      expect(t.current().networkEnabled).toBe(true);
      expect(t.current().renderPermissions?.networkEnabled).toBe(true);
      await t.dom.run(() => t.current().setJavascriptEnabled(true));
      expect(t.values.has(KEY)).toBe(false);
      expect(JSON.parse(t.values.get(`${KEY}:${HASH_A}`)!)).toEqual({ consentVersion: BOOK_CONTENT_CONSENT_VERSION, networkEnabled: true, javascriptEnabled: true });

      await t.dom.render(createElement(Host, { book: book(), hash: HASH_B, api: t.api }));
      expect(t.current().networkEnabled).toBe(false);
      expect(t.current().javascriptEnabled).toBe(false);

      await t.dom.render(null);
      await t.dom.render(createElement(Host, { book: book(), hash: HASH_A, api: t.api }));
      expect(t.current().networkEnabled).toBe(true);
      expect(t.current().javascriptEnabled).toBe(true);
    } finally {
      await t.dom.dispose();
    }
  });

  it("keeps one grant across the chapters of the same book", async () => {
    // 跨页的另一半、预加载层和接缝章节都会用同一份授权渲染；翻页不能中止它，
    // 否则相邻章节的图片会被当成未授权而丢弃。
    const t = setup();
    const opened = book();
    try {
      await t.dom.render(createElement(Host, { book: opened, hash: HASH_A, spineIndex: 0, api: t.api }));
      await t.dom.run(() => t.current().setNetworkEnabled(true));
      const grant = t.current().renderPermissions;
      expect(grant).toBeDefined();

      await t.dom.render(createElement(Host, { book: opened, hash: HASH_A, spineIndex: 1, api: t.api }));
      expect(t.current().renderPermissions).toBe(grant);
      expect(grant!.signal.aborted).toBe(false);
    } finally {
      await t.dom.dispose();
    }
  });

  it("aborts the previous grant when another book opens", async () => {
    const t = setup();
    try {
      await t.dom.render(createElement(Host, { book: book(), hash: HASH_A, api: t.api }));
      await t.dom.run(() => t.current().setNetworkEnabled(true));
      const grant = t.current().renderPermissions;
      expect(grant).toBeDefined();

      await t.dom.render(createElement(Host, { book: book(), hash: HASH_B, api: t.api }));
      expect(grant!.signal.aborted).toBe(true);
      expect(t.current().renderPermissions).not.toBe(grant);
    } finally {
      await t.dom.dispose();
    }
  });

  it("remembers turning a switch back off", async () => {
    const t = setup();
    const key = `${KEY}:${HASH_A}`;
    t.values.set(key, JSON.stringify({ consentVersion: BOOK_CONTENT_CONSENT_VERSION, networkEnabled: true, javascriptEnabled: true }));
    try {
      await t.dom.render(createElement(Host, { book: book(), hash: HASH_A, api: t.api }));
      expect(t.current().networkEnabled).toBe(true);
      expect(t.current().javascriptEnabled).toBe(true);

      await t.dom.run(() => t.current().setNetworkEnabled(false));
      expect(t.current().networkEnabled).toBe(false);
      expect(JSON.parse(t.values.get(key)!)).toEqual({ consentVersion: BOOK_CONTENT_CONSENT_VERSION, networkEnabled: false, javascriptEnabled: true });
    } finally {
      await t.dom.dispose();
    }
  });

  it("ignores even versioned legacy global grants and cannot grant without a hash", async () => {
    const t = setup(JSON.stringify({ consentVersion: BOOK_CONTENT_CONSENT_VERSION, networkEnabled: true, javascriptEnabled: true }));
    try {
      await t.dom.render(createElement(Host, { book: book(), hash: HASH_A, api: t.api }));
      expect(t.current().networkEnabled).toBe(false);
      expect(t.current().javascriptEnabled).toBe(false);
      await t.dom.render(createElement(Host, { book: book(), api: t.api }));
      await t.dom.run(() => t.current().setNetworkEnabled(true));
      expect(t.current().renderPermissions).toBeUndefined();
    } finally {
      await t.dom.dispose();
    }
  });

  it("isolates per-book grants so enabling network/JS on Book A never leaks back onto kept-alive Book B", async () => {
    const t = setup();
    const bookA = book();
    const bookB = book();
    try {
      // Open Book B first with permissions off
      await t.dom.render(createElement(Host, { book: bookB, hash: HASH_B, api: t.api }));
      expect(t.current().networkEnabled).toBe(false);
      expect(t.current().javascriptEnabled).toBe(false);

      // Switch to Book A and enable both network and JS
      await t.dom.render(createElement(Host, { book: bookA, hash: HASH_A, api: t.api }));
      await t.dom.run(() => {
        t.current().setNetworkEnabled(true);
        t.current().setJavascriptEnabled(true);
      });
      const grantA = t.current().renderPermissions;
      expect(grantA?.networkEnabled).toBe(true);
      expect(grantA?.javascriptEnabled).toBe(true);

      // Switch back to kept-alive Book B: Book B stays unauthorized and Book A's signal is aborted
      await t.dom.render(createElement(Host, { book: bookB, hash: HASH_B, api: t.api }));
      expect(grantA!.signal.aborted).toBe(true);
      expect(t.current().networkEnabled).toBe(false);
      expect(t.current().javascriptEnabled).toBe(false);
      expect(t.current().renderPermissions).toBeUndefined();
    } finally {
      await t.dom.dispose();
    }
  });
});
