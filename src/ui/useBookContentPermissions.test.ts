import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Book } from "../core/types";
import { createReactDomHarness } from "../test/reactDomHarness";
import { BOOK_CONTENT_CONSENT_VERSION } from "./bookContentPreferences";
import { useBookContentPermissions, type BookContentPermissionControls } from "./useBookContentPermissions";

const KEY = "epub-reader:book-content-permissions";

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

function Host(props: { book: Book; spineIndex?: number; api: { current: BookContentPermissionControls | null } }) {
  const controls = useBookContentPermissions(props.book, props.spineIndex ?? 0, "windows");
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
  it("remembers an enabled switch for the next book", async () => {
    const t = setup();
    try {
      await t.dom.render(createElement(Host, { book: book(), api: t.api }));
      expect(t.current().networkEnabled).toBe(false);
      expect(t.current().javascriptEnabled).toBe(false);

      await t.dom.run(() => t.current().setNetworkEnabled(true));
      expect(t.current().networkEnabled).toBe(true);
      expect(t.current().renderPermissions?.networkEnabled).toBe(true);
      expect(JSON.parse(t.values.get(KEY)!)).toEqual({ consentVersion: BOOK_CONTENT_CONSENT_VERSION, networkEnabled: true, javascriptEnabled: false });

      // A different book starts from the remembered choice instead of resetting to off.
      await t.dom.render(createElement(Host, { book: book(), api: t.api }));
      expect(t.current().networkEnabled).toBe(true);
      expect(t.current().javascriptEnabled).toBe(false);

      await t.dom.run(() => t.current().setJavascriptEnabled(true));
      expect(t.current().javascriptEnabled).toBe(true);
      expect(JSON.parse(t.values.get(KEY)!)).toEqual({ consentVersion: BOOK_CONTENT_CONSENT_VERSION, networkEnabled: true, javascriptEnabled: true });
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
      await t.dom.render(createElement(Host, { book: opened, spineIndex: 0, api: t.api }));
      await t.dom.run(() => t.current().setNetworkEnabled(true));
      const grant = t.current().renderPermissions;
      expect(grant).toBeDefined();

      await t.dom.render(createElement(Host, { book: opened, spineIndex: 1, api: t.api }));
      expect(t.current().renderPermissions).toBe(grant);
      expect(grant!.signal.aborted).toBe(false);
    } finally {
      await t.dom.dispose();
    }
  });

  it("aborts the previous grant when another book opens", async () => {
    const t = setup();
    try {
      await t.dom.render(createElement(Host, { book: book(), api: t.api }));
      await t.dom.run(() => t.current().setNetworkEnabled(true));
      const grant = t.current().renderPermissions;
      expect(grant).toBeDefined();

      await t.dom.render(createElement(Host, { book: book(), api: t.api }));
      expect(grant!.signal.aborted).toBe(true);
      expect(t.current().renderPermissions).not.toBe(grant);
    } finally {
      await t.dom.dispose();
    }
  });

  it("remembers turning a switch back off", async () => {
    const t = setup(JSON.stringify({ consentVersion: BOOK_CONTENT_CONSENT_VERSION, networkEnabled: true, javascriptEnabled: true }));
    try {
      await t.dom.render(createElement(Host, { book: book(), api: t.api }));
      expect(t.current().networkEnabled).toBe(true);
      expect(t.current().javascriptEnabled).toBe(true);

      await t.dom.run(() => t.current().setNetworkEnabled(false));
      expect(t.current().networkEnabled).toBe(false);
      expect(JSON.parse(t.values.get(KEY)!)).toEqual({ consentVersion: BOOK_CONTENT_CONSENT_VERSION, networkEnabled: false, javascriptEnabled: true });
    } finally {
      await t.dom.dispose();
    }
  });

  it("does not reuse a choice saved before the consent dialog", async () => {
    const t = setup(JSON.stringify({ networkEnabled: true, javascriptEnabled: true }));
    try {
      await t.dom.render(createElement(Host, { book: book(), api: t.api }));
      expect(t.current().networkEnabled).toBe(false);
      expect(t.current().javascriptEnabled).toBe(false);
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
      await t.dom.render(createElement(Host, { book: bookB, api: t.api }));
      expect(t.current().networkEnabled).toBe(false);
      expect(t.current().javascriptEnabled).toBe(false);

      // Switch to Book A and enable both network and JS
      await t.dom.render(createElement(Host, { book: bookA, api: t.api }));
      await t.dom.run(() => {
        t.current().setNetworkEnabled(true);
        t.current().setJavascriptEnabled(true);
      });
      const grantA = t.current().renderPermissions;
      expect(grantA?.networkEnabled).toBe(true);
      expect(grantA?.javascriptEnabled).toBe(true);

      // Switch back to kept-alive Book B: Book B stays unauthorized and Book A's signal is aborted
      await t.dom.render(createElement(Host, { book: bookB, api: t.api }));
      expect(grantA!.signal.aborted).toBe(true);
      expect(t.current().networkEnabled).toBe(false);
      expect(t.current().javascriptEnabled).toBe(false);
      expect(t.current().renderPermissions).toBeUndefined();
    } finally {
      await t.dom.dispose();
    }
  });
});
