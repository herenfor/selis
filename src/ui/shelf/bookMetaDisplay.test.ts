import { describe, expect, it } from "vitest";
import { translate } from "../localization/core";
import type { Translate } from "../localization/UiLanguageProvider";
import type { ShelfEntry } from "./types";
import {
  buildShelfVirtualGroups, compareSeriesEntries, creatorRoleName, creatorRoleShort, entryCreators,
  extractTitleVolumeNumber, formatEntryCreators, formatSeriesLabel, normalizeSeriesName, UNKNOWN_SHELF_AUTHOR,
} from "./bookMetaDisplay";

const zh: Translate = (key, ...args) => translate("zh-CN", key, ...args);
const en: Translate = (key, ...args) => translate("en", key, ...args);
const tw: Translate = (key, ...args) => translate("zh-TW", key, ...args);

function book(title: string, name?: string, positionNum?: number): ShelfEntry {
  return {
    id: title, title, creator: "", fileName: title, fileSize: 100, coverMime: "", addedAtMs: 1, lastReadAtMs: 0,
    spineIndex: 0, page: 0, progressPct: 0, anchorIndex: null, anchorRatio: null, isNew: false,
    richMeta: { creators: [], series: name ? { name, source: "epub3", positionNum, positionRaw: positionNum == null ? "q" : String(positionNum) } : undefined },
  };
}

describe("creator labels", () => {
  it("uses rich creators first, otherwise splits only the legacy separator", () => {
    const entry = { ...book("A"), creator: "A. Smith · B, Jr." };
    expect(entryCreators(entry)).toEqual([{ name: "A. Smith" }, { name: "B, Jr." }]);
    expect(formatEntryCreators(entry, zh)).toBe("A. Smith · B, Jr.");
    entry.richMeta = { creators: [{ name: "甲", role: "aut" }] };
    expect(formatEntryCreators(entry, zh)).toBe("甲");
    entry.richMeta.creators.push({ name: "乙", role: "ill" }, { name: "丙", role: "trl" }, { name: "丁", role: "xyz" });
    expect(formatEntryCreators(entry, zh)).toBe("甲 · 乙（绘） · 丙（译） · 丁");
    expect(formatEntryCreators(entry, tw)).toBe("甲 · 乙（繪） · 丙（譯） · 丁");
    expect(formatEntryCreators(entry, en)).toBe("甲 · 乙 (Illus.) · 丙 (Trans.) · 丁");
    entry.richMeta.creators = [{ name: "Ann", role: "edt" }];
    expect(formatEntryCreators(entry, en)).toBe("Ann (Ed.)");
  });

  it("provides short and full labels without inventing roles", () => {
    const roles = ["aut", "ill", "trl", "edt", "adp", "crr", "bnd", "plt", "pbl", "other"];
    expect(roles.map(code => creatorRoleShort(code, zh))).toEqual([undefined, "绘", "译", "编", "改编", "校", "装", "制", "出版", undefined]);
    expect(roles.map(code => creatorRoleName(code, zh))).toEqual(["作者", "插画", "译者", "编辑", "改编", "校对", "装帧", "制作", "出版社", undefined]);
  });
});

describe("series order", () => {
  it("normalizes series names but never displays dirty raw positions", () => {
    expect(normalizeSeriesName(" Ａ 白　夜\u200bかな ")).toBe("A 白夜かな");
    expect(formatSeriesLabel({ name: "白夜", positionRaw: "q", source: "calibre" })).toBe("白夜");
    expect(formatSeriesLabel({ name: "白夜", positionNum: 0, source: "calibre" })).toBe("白夜 #0");
    for (const positionNum of [-1, NaN, Infinity]) {
      expect(formatSeriesLabel({ name: "白夜", positionNum, source: "epub3" })).toBe("白夜");
    }
  });

  it.each([
    ["VOL. 12.5 #1", 12.5], ["vol7", 7], ["# 2.5 第1集", 2.5], ["第 4.5 册", 4.5],
    ["第九卷", 9], ["第十话", 10], ["第十二部", 12], ["第三十五篇", 35], ["第两百零七集", 207],
    ["第九百九十九卷", 999], ["白夜 13", 13], ["白夜.02", 2], ["白夜_2.5", 2.5], ["白夜（４）", 4],
    ["白夜[25]", 25], ["白夜【3】", 3],
  ] as const)("extracts %s", (title, expected) => expect(extractTitleVolumeNumber(title)).toBe(expected));

  it("strips the series prefix first and ignores years, dates, versions and embedded digits", () => {
    expect(extractTitleVolumeNumber("Vol. 10 白夜 第三卷", "Vol. 10 白夜")).toBe(3);
    expect(extractTitleVolumeNumber("国王的求婚 06 银灰的妖精", "国王的求婚")).toBe(6);
    expect(extractTitleVolumeNumber("男女之间存在纯友情吗？（不，不存在！）3", "男女之间存在纯友情吗？（不，不存在！）")).toBe(3);
    for (const title of ["白夜2023", "白夜 (2024)", "白夜 20240101", "白夜 2024.01.03", "白夜 v1.2.3", "白夜1.0.12", "白夜 Vol.1.2.3", "白夜12", "白夜 q"]) {
      expect(extractTitleVolumeNumber(title)).toBeUndefined();
    }
  });

  it("compares series keys before volume numbers and breaks matching title ties in favor of series", () => {
    const titles = ["下", "上", "中", "后篇", "前篇", "第三卷", "Vol.10"];
    const books = titles.map(title => book(title, "A2"));
    books.push(book("A2"), book("Vol.99", "Ａ2", 1), book("#2", "A2", NaN), book("A1"), book("A10"));
    expect(books.sort(compareSeriesEntries).map(e => e.title)).toEqual([
      "A1", "Vol.99", "#2", "第三卷", "Vol.10", "上", "中", "下", "前篇", "后篇", "A2", "A10",
    ]);
  });
});

describe("virtual groups", () => {
  it("interleaves singletons and groups by the requested key, keeping the books in volume order", () => {
    const late = { ...book("Z", "白 夜", 2), progressPct: 90, lastReadAtMs: 10 };
    const early = { ...book("Y", "白夜", 1), addedAtMs: 3 };
    const single = { ...book("A", "Solo", 2), addedAtMs: 6, progressPct: 20 };
    const plain = { ...book("B"), addedAtMs: 5, progressPct: 50 };
    const books = [late, single, plain, early];
    const group = { kind: "group", groupBy: "series", key: "白夜", name: "白夜", books: [early, late] };
    const a = { kind: "book", entry: single }, b = { kind: "book", entry: plain };
    expect(buildShelfVirtualGroups(books, "series", "recent")).toEqual([group, a, b]);
    expect(buildShelfVirtualGroups(books, "series", "added")).toEqual([a, b, group]);
    expect(buildShelfVirtualGroups(books, "series", "progress")).toEqual([group, b, a]);
    expect(buildShelfVirtualGroups(books, "series", "title")).toEqual([group, a, b]);
    expect(buildShelfVirtualGroups(books, "series", "series")).toEqual([group, b, a]);
  });

  it("counts a co-authored book once per person and collects non-author roles", () => {
    const a = book("A"), b = book("B"), c = book("C");
    a.richMeta = { creators: [{ name: "A", role: "aut" }, { name: "小 明", role: "ill" }, { name: "小明", role: "trl" }] };
    b.creator = "小明 · B";
    const groups = buildShelfVirtualGroups([a, b, c], "author", "title");
    expect(groups).toHaveLength(4);
    expect(groups).toContainEqual({ kind: "group", groupBy: "author", key: "小明", name: "小明", badges: ["ill", "trl"], books: [a, b] });
    expect(groups).toContainEqual(expect.objectContaining({ name: UNKNOWN_SHELF_AUTHOR, books: [c] }));
  });

  it("groups only by custom tags, never subjects or missing tags", () => {
    const a = book("A"), b = book("B");
    a.richMeta = { creators: [], subjects: ["Novel"] };
    expect(buildShelfVirtualGroups([a, b], "tag", "title")).toEqual([]);
    a.tags = ["X", "Y", "X"];
    b.tags = ["X"];
    expect(buildShelfVirtualGroups([b, a], "tag", "title")).toMatchObject([
      { kind: "group", groupBy: "tag", name: "X", books: [a, b] }, { name: "Y", books: [a] },
    ]);
  });
});
