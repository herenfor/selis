import { beforeEach, describe, expect, it } from "vitest";
import type { Book, ManifestItem, Resource, SpineItem } from "../../core/types";
import {
  BYOK_AI_CACHE_PREFIX,
  MAX_STORED_QA_TURNS,
  cacheSelectionExplain,
  clearAllByokAiCache,
  clearBookQaTurns,
  estimateFullRecapWork,
  getBookQaTurns,
  getCachedSelectionExplain,
  getChapterRecap,
  purgeByokAiBookCache,
  readBookRecapCache,
  saveBookQaTurns,
  saveChapterRecap,
  selectionExplainCacheKey,
} from "./recapCache";

function makeBook(texts: readonly string[]): Book {
  const manifest = new Map<string, ManifestItem>();
  const spine: SpineItem[] = [];
  const resources = new Map<string, Resource>();
  texts.forEach((text, index) => {
    const id = `c${index}`;
    const href = `ch${index + 1}.xhtml`;
    manifest.set(id, { id, href, mediaType: "application/xhtml+xml", properties: [] });
    spine.push({ idref: id, linear: true });
    const path = `OEBPS/${href}`;
    resources.set(path, {
      path,
      data: new TextEncoder().encode(`<html><body><p>${text}</p></body></html>`),
      mediaType: "application/xhtml+xml",
      loaded: true,
    });
  });
  return {
    version: 3,
    opfPath: "OEBPS/content.opf",
    metadata: { title: "测试书", identifier: "urn:test", language: "zh" },
    manifest,
    spine,
    guide: [],
    toc: [],
    resources,
    fixedLayout: false,
    issues: [],
    drmProtected: false,
  };
}

beforeEach(() => {
  clearAllByokAiCache();
});

describe("BYOK AI local recap cache", () => {
  it("estimates Scheme A work from linear chapters and caches per-chapter summaries", () => {
    const book = makeBook(["第一章内容".repeat(20), "第二章内容".repeat(30), "第三章内容".repeat(40)]);
    const initial = estimateFullRecapWork(book, "hash-work", 2);
    expect(initial.totalChapters).toBe(3);
    expect(initial.cachedChapters).toBe(0);
    expect(initial.missingChapters).toBe(3);
    expect(initial.estimatedChars).toBeGreaterThan(0);

    saveChapterRecap("hash-work", 0, { title: "第一章", summary: "第一章摘要", charCount: 120, updatedAtMs: 1 });
    saveChapterRecap("hash-work", 1, { title: "第二章", summary: "第二章摘要", charCount: 180, updatedAtMs: 2 });
    expect(getChapterRecap("hash-work", 1)?.summary).toBe("第二章摘要");

    const after = estimateFullRecapWork(book, "hash-work", 2);
    expect(after.cachedChapters).toBe(2);
    expect(after.missingChapters).toBe(1);
    expect(after.estimatedChars).toBeLessThan(initial.estimatedChars);
  });

  it("limits the full recap estimate to the reader's current progress", () => {
    const book = makeBook(["一", "二", "三", "四"]);
    const estimate = estimateFullRecapWork(book, "hash-progress", 1);
    expect(estimate.totalChapters).toBe(2);
    expect(estimate.missingChapters).toBe(2);
  });

  it("caches selection explanations by selected text and mode", () => {
    const key = selectionExplainCacheKey("神秘老人", "plain");
    expect(key).toBe(selectionExplainCacheKey(" 神秘老人 ", "plain"));
    expect(key).not.toBe(selectionExplainCacheKey("神秘老人", "translate"));
    expect(getCachedSelectionExplain("hash-explain", "神秘老人", "plain")).toBeNull();
    cacheSelectionExplain("hash-explain", "神秘老人", "plain", " 白话解释 ");
    expect(getCachedSelectionExplain("hash-explain", "神秘老人", "plain")).toBe("白话解释");
    expect(getCachedSelectionExplain("hash-explain", "神秘老人", "translate")).toBeNull();
    expect(readBookRecapCache("hash-explain").explains[key]?.answer).toBe("白话解释");
  });

  it("purges a book cache on deletion and clears every book from settings", () => {
    saveChapterRecap("hash-purge", 0, { title: "第一章", summary: "摘要", charCount: 10, updatedAtMs: 1 });
    cacheSelectionExplain("hash-purge", "文字", "person", "这是谁");
    saveChapterRecap("hash-other", 0, { title: "第一章", summary: "另一本", charCount: 10, updatedAtMs: 1 });
    purgeByokAiBookCache(["hash-purge", ""]);
    expect(readBookRecapCache("hash-purge").chapters).toEqual({});
    expect(readBookRecapCache("hash-purge").explains).toEqual({});
    expect(readBookRecapCache("hash-other").chapters["0"]?.summary).toBe("另一本");
    expect(clearAllByokAiCache()).toBeGreaterThanOrEqual(1);
    expect(readBookRecapCache("hash-other").chapters).toEqual({});
    expect(BYOK_AI_CACHE_PREFIX).toContain("byok-ai-cache");
  });

  it("persists per-book Q&A turns intact, caps at 20 turns, and clears without touching chapter recaps", () => {
    saveChapterRecap("hash-qa", 0, { title: "第一章", summary: "保留的摘要", charCount: 80, updatedAtMs: 1 });
    const many = Array.from({ length: MAX_STORED_QA_TURNS + 5 }, (_, i) => ({
      id: `t-${i}`,
      question: `问题 ${i}`,
      answer: `完整回答 ${i}`,
      citations: [],
      trace: [],
      updatedAtMs: i + 1,
    }));
    saveBookQaTurns("hash-qa", many);
    const loaded = getBookQaTurns("hash-qa");
    expect(loaded).toHaveLength(MAX_STORED_QA_TURNS);
    expect(loaded[0].question).toBe("问题 5");
    expect(loaded.at(-1)?.answer).toBe(`完整回答 ${MAX_STORED_QA_TURNS + 4}`);

    clearBookQaTurns("hash-qa");
    expect(getBookQaTurns("hash-qa")).toEqual([]);
    expect(getChapterRecap("hash-qa", 0)?.summary).toBe("保留的摘要");
  });
});
