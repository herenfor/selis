import { describe, expect, it } from "vitest";
import { CATALOGS, EN_FILES, ZH_TW_FILES, en, zhCN, zhTW } from "./catalog";
import { translate } from "./core";
import { NATIVE_ERROR_KEYS, nativeErrorText } from "./nativeErrorText";
import type { Translate } from "./UiLanguageProvider";

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();

describe("UI message catalogs", () => {
  it("names the curl separately from the hardcover flip in every language", () => {
    expect([zhCN, zhTW, en].map(c => c["aa.turn.curl"])).toEqual(["仿真卷页", "仿真捲頁", "Page curl"]);
    for (const catalog of [zhCN, zhTW, en]) {
      expect(catalog["aa.turn.flip"]).not.toBe(catalog["aa.turn.curl"]);
      for (const mode of ["slide", "cover", "flip", "curl", "fade", "none"] as const) {
        expect(catalog[`aa.turn.${mode}.desc`], mode).toBeTruthy();
      }
    }
  });

  it("registers every catalog once, with keys inside its own namespace", () => {
    const namespaces = CATALOGS.map((catalog) => catalog.namespace);
    expect(new Set(namespaces).size).toBe(namespaces.length);
    expect(Object.keys(EN_FILES).sort()).toEqual([...namespaces].sort());
    expect(Object.keys(ZH_TW_FILES).sort()).toEqual([...namespaces].sort());
    let total = 0;
    for (const catalog of CATALOGS) {
      for (const key of Object.keys(catalog.zh)) {
        expect(key.startsWith(`${catalog.namespace}.`), key).toBe(true);
        total += 1;
      }
    }
    expect(Object.keys(zhCN)).toHaveLength(total);
  });

  it("keeps translated files to known keys with the same placeholders", () => {
    for (const files of [EN_FILES, ZH_TW_FILES]) {
      for (const catalog of CATALOGS) {
        const zh = catalog.zh as Record<string, string>;
        for (const [key, text] of Object.entries(files[catalog.namespace])) {
          expect(zh[key], `${catalog.namespace}: unknown key ${key}`).toBeDefined();
          if (text === "") continue; // Untranslated; falls back to Simplified Chinese.
          expect(placeholders(text), key).toEqual(placeholders(zh[key]));
        }
      }
    }
  });

  it("describes the private shelf as password-protected, not encrypted", () => {
    for (const [catalog, protection, encryption] of [
      [zhCN, "密码保护", "不加密"],
      [EN_FILES.shelfMain, "password-protected", "not encrypted"],
      [ZH_TW_FILES.shelfMain, "密碼保護", "未加密"],
    ] as const) {
      expect(catalog["shelfMain.private.setup.hint"]).toContain(protection);
      expect(catalog["shelfMain.private.setup.hint"]).toContain(encryption);
      expect(catalog["shelfMain.private.cooldown"]).toBeTruthy();
      expect(catalog["shelfMain.private.delete.hint"]).toBeTruthy();
    }
  });

  it("translates the manual reading status entry and its five choices in every locale", () => {
    const keys = [
      "shelfMain.category.shelved",
      "shelfMain.readingStatus.manage",
      "shelfMain.readingStatus.auto",
      "shelfMain.readingStatus.reading",
      "shelfMain.readingStatus.unread",
      "shelfMain.readingStatus.finished",
      "shelfMain.readingStatus.shelved",
      "shelfMain.readingStatus.restartHint",
      "shelfMain.dock.status",
      "shelfMain.dock.status.tip",
    ] as const;
    for (const [locale, messages] of [["zh-CN", zhCN], ["en", en], ["zh-TW", zhTW]] as const) {
      for (const key of keys) expect(messages[key], `${locale}: ${key}`).toBeTruthy();
    }
    // The restart hint must promise that annotations survive the reset.
    expect(EN_FILES.shelfMain["shelfMain.readingStatus.restartHint"]).toContain("bookmarks");
  });

  it("translates the custom shelf dialog, scope dropdown and manual actions in every locale", () => {
    const keys = [
      "shelfMain.customShelf.new",
      "shelfMain.customShelf.edit",
      "shelfMain.customShelf.addTo",
      "shelfMain.customShelf.add.hint",
      "shelfMain.customShelf.add.empty",
      "shelfMain.customShelf.add.confirm",
      "shelfMain.customShelf.removeFrom",
      "shelfMain.customShelf.name",
      "shelfMain.customShelf.name.placeholder",
      "shelfMain.customShelf.name.required",
      "shelfMain.customShelf.kind",
      "shelfMain.customShelf.kind.manual",
      "shelfMain.customShelf.kind.smart",
      "shelfMain.customShelf.kind.manualHint",
      "shelfMain.customShelf.match.other",
      "shelfMain.customShelf.rule.status",
      "shelfMain.customShelf.rule.favorites",
      "shelfMain.customShelf.rule.tags",
      "shelfMain.customShelf.rule.authors",
      "shelfMain.customShelf.rule.languages",
      "shelfMain.customShelf.rule.query",
      "shelfMain.customShelf.rule.empty",
      "shelfMain.customShelf.manual.hint",
      "shelfMain.customShelf.manual.search",
      "shelfMain.customShelf.manual.empty",
      "shelfMain.customShelf.delete",
      "shelfMain.customShelf.delete.confirm",
      "shelfMain.customShelf.backToAll",
      "shelfMain.customShelf.editAction",
      "shelfMain.customShelf.current",
      "shelfMain.customShelf.empty",
      "shelfMain.customShelf.emptySmart",
      "shelfMain.dock.shelf",
      "shelfMain.dock.shelf.tip",
      "shelfMenu.customShelf.section",
      "shelfMenu.customShelf.create",
      "shelfMenu.customShelf.empty",
      "shelfMenu.customShelf.kind.manual",
      "shelfMenu.customShelf.kind.smart",
    ] as const;
    for (const [locale, messages] of [["zh-CN", zhCN], ["en", en], ["zh-TW", zhTW]] as const) {
      for (const key of keys) expect(messages[key], `${locale}: ${key}`).toBeTruthy();
    }
    // Removing a book from a manual shelf must never read like deleting the book.
    expect(EN_FILES.shelfMain["shelfMain.customShelf.add.hint"]).toContain("never move");
  });

  it("translates the icon-only mobile chapter jumps and TOC locate control in every locale", () => {
    for (const files of [EN_FILES, ZH_TW_FILES]) {
      expect(files.footer["footer.chapter.previous"]).toBeTruthy();
      expect(files.footer["footer.chapter.next"]).toBeTruthy();
      expect(files.sidebar["sidebar.toc.locate"]).toBeTruthy();
    }
  });

  it("translates both floating-bar dismiss actions and the return prompt setting", () => {
    for (const files of [EN_FILES, ZH_TW_FILES]) {
      expect(files.readerMisc["readerMisc.return.dismiss"]).toBeTruthy();
      expect(files.search["search.nav.exit"]).toBeTruthy();
      expect(files.shelfMenu["shelfMenu.returnPromptAutoHide"]).toBeTruthy();
      expect(files.shelfMenu["shelfMenu.returnPromptAutoHide.detail"]).toBeTruthy();
    }
  });

  it("translates book-end text and common native errors in every locale", () => {
    for (const [locale, messages] of [
      ["zh-CN", zhCN],
      ["en", en],
      ["zh-TW", zhTW],
    ] as const) {
      expect(messages["readerMisc.bookEnd"]).toBeTruthy();
      expect(messages["readerMisc.bookEnd.hint"]).toBeTruthy();
      const t: Translate = (key, ...args) => translate(locale, key, ...args);
      for (const [code, key] of Object.entries(NATIVE_ERROR_KEYS)) {
        const message = messages[key];
        expect(message, `${locale}: ${key}`).toBeTruthy();
        expect(nativeErrorText({ code, message: "raw native detail" }, t)).toBe(message);
      }
      expect(nativeErrorText({ code: "commit_failed" }, t)).toBe(messages["common.error.commitFailed"]);
      expect(nativeErrorText({ code: "invalid_request" }, t)).toBe(messages["common.error.invalidRequest"]);
      expect(nativeErrorText({ code: "stale-basis" }, t)).toBe(messages["common.error.staleState"]);
      expect(nativeErrorText({ code: "invalid-entity" }, t)).toBe(messages["common.error.invalidData"]);
      expect(nativeErrorText("storage-error: raw sqlite detail", t)).toBe(messages["common.error.storage"]);
      expect(nativeErrorText("invalid-data：fontSizePx out of range", t)).toBe(messages["common.error.invalidData"]);
      expect(nativeErrorText({ code: "unknown", message: "invalid-entity：missing binding" }, t)).toBe(
        messages["common.error.invalidData"],
      );
      expect(nativeErrorText({ code: "failed", message: "invalid-epub: 不是有效的 EPUB 文件" }, t)).toBe(
        messages["common.error.invalidEpub"],
      );
      expect(nativeErrorText("backup-version-too-new: 设置备份版本过新", t)).toBe(
        messages["common.error.backupVersionTooNew"],
      );
      expect(nativeErrorText("folder-redirected: 所选目录已重定向，请重新选择", t)).toBe(
        messages["common.error.folderRedirected"],
      );
      expect(nativeErrorText("cache-unsupported-version: 索引数据库版本 999 高于当前支持版本", t)).toBe(
        messages["common.error.cacheUnsupportedVersion"],
      );
      expect(nativeErrorText(new Error("storage_error: raw sqlite detail"), t)).toBe(messages["common.error.storage"]);
      const wrapped = Object.assign(new Error("mobi.disabled: detail"), { code: "unknown" });
      expect(nativeErrorText(wrapped, t)).toBe(messages["notice.kindle.mobiDisabled"]);
    }
    expect(nativeErrorText("busy")).toBe(zhCN["common.error.busy"]);
    expect(nativeErrorText({ code: "unknown", message: "Specific detail" })).toBe("Specific detail");
  });

  it("translates the three-state illustration layout choice in every locale", () => {
    const keys = [
      "aa.illustrationLayout",
      "aa.illustrationLayout.auto",
      "aa.illustrationLayout.inline",
      "aa.illustrationLayout.fullpage",
      "aa.illustrationLayout.hint",
      "shelfSettings.group.readingLayout",
    ] as const;
    for (const [locale, messages] of [["zh-CN", zhCN], ["en", en], ["zh-TW", zhTW]] as const) {
      for (const key of keys) expect(messages[key], `${locale}: ${key}`).toBeTruthy();
    }
    expect(zhCN["aa.illustrationLayout.auto"]).toBe("自动");
    expect(zhCN["aa.illustrationLayout.inline"]).toBe("随文");
    expect(zhCN["aa.illustrationLayout.fullpage"]).toBe("占页");
    expect(EN_FILES.aa["aa.illustrationLayout.auto"]).toBe("Auto");
    expect(EN_FILES.aa["aa.illustrationLayout.inline"]).toBe("Inline");
    expect(EN_FILES.aa["aa.illustrationLayout.fullpage"]).toBe("Full page");
    expect(ZH_TW_FILES.aa["aa.illustrationLayout.fullpage"]).toBe("佔頁");
  });

  it("keeps the render and core layers free of the UI language module", async () => {
    const { readdir, readFile } = await import("node:fs/promises");
    const offenders: string[] = [];
    for (const dir of ["src/render", "src/core"]) {
      for (const entry of await readdir(dir, { recursive: true })) {
        if (!/\.tsx?$/.test(entry) || /\.test\.tsx?$/.test(entry)) continue;
        const source = await readFile(`${dir}/${entry}`, "utf8");
        if (/from\s+["'][^"']*\/localization\//.test(source)) offenders.push(`${dir}/${entry}`);
      }
    }
    // Text drawn inside the book frame is injected by the host (e.g. ChapterPaginator.setEndText).
    expect(offenders).toEqual([]);
  });
});
