import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Book, ManifestItem, Resource, SpineItem } from "../../core/types";
import type { ShelfStore } from "../../ui/shelf";
import { SHELF_SPACES, enterShelfSpace, leaveShelfSpace } from "../../ui/shelfSpaces";
import {
  BYOK_AI_CACHE_PREFIX,
  MAX_MEMORY_BOOKS,
  MAX_RECAP_CHAPTER_INPUT_CHARS,
  MAX_STORED_EXPLAINS_PER_BOOK,
  MAX_STORED_QA_TURNS,
  MAX_STORED_RECAPS,
  MAX_TOTAL_BYOK_CACHE_BYTES,
  appendBookRecapHistory,
  cacheSelectionExplain,
  clearAllByokAiCache,
  clearBookQaTurns,
  clearBookRecapHistory,
  estimateFullRecapWork,
  getBookQaTurns,
  getBookRecapHistory,
  getByokAiCacheStats,
  getCachedSelectionExplain,
  getChapterRecap,
  purgeByokAiBookCache,
  readBookRecapCache,
  saveBookQaTurns,
  saveChapterRecap,
  selectionExplainCacheKey,
  stripMarkupForEstimate,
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

function createFakeLocalStorage(maxChars = Infinity): Storage {
  const proto = {
    getItem(this: Record<string, string>, key: string): string | null {
      return Object.prototype.hasOwnProperty.call(this, key) ? this[key] : null;
    },
    setItem(this: Record<string, string>, key: string, value: string): void {
      const next = String(value);
      if (Number.isFinite(maxChars)) {
        let total = next.length;
        for (const existingKey of Object.keys(this)) {
          if (existingKey !== key) total += this[existingKey].length;
        }
        if (total > maxChars) {
          const err = new Error("quota exceeded");
          err.name = "QuotaExceededError";
          throw err;
        }
      }
      this[key] = next;
    },
    removeItem(this: Record<string, string>, key: string): void {
      delete this[key];
    },
    clear(this: Record<string, string>): void {
      for (const existingKey of Object.keys(this)) delete this[existingKey];
    },
    key(this: Record<string, string>, index: number): string | null {
      return Object.keys(this)[index] ?? null;
    },
    get length(): number {
      return Object.keys(this).length;
    },
  };
  return Object.create(proto) as Storage;
}

function withFakeLocalStorage<T>(fn: (storage: Storage) => T, maxChars = Infinity): T {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const fake = createFakeLocalStorage(maxChars);
  Object.defineProperty(globalThis, "localStorage", {
    value: fake,
    configurable: true,
    writable: true,
  });
  clearAllByokAiCache();
  try {
    return fn(fake);
  } finally {
    clearAllByokAiCache();
    if (prevDescriptor) Object.defineProperty(globalThis, "localStorage", prevDescriptor);
    else delete (globalThis as { localStorage?: Storage }).localStorage;
  }
}

beforeEach(() => {
  clearAllByokAiCache();
});

afterEach(async () => {
  await leaveShelfSpace();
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

  it("removes the storage key completely when clearing Q&A leaves no recaps or explains", () => {
    withFakeLocalStorage((storage) => {
      saveBookQaTurns("hash-empty", [{
        id: "t-1",
        question: "这人是谁？",
        answer: "她是主角。",
        citations: [],
        trace: [],
        updatedAtMs: 100,
      }]);
      const storageKey = `${BYOK_AI_CACHE_PREFIX}hash-empty`;
      expect(storage.getItem(storageKey)).not.toBeNull();
      expect(getByokAiCacheStats().bookCount).toBe(1);

      clearBookQaTurns("hash-empty");
      expect(storage.getItem(storageKey)).toBeNull();
      expect(getByokAiCacheStats().bookCount).toBe(0);
      expect(getByokAiCacheStats().memoryBookCount).toBe(0);
    });
  });

  it("caps per-book selection explains to the newest entries", () => {
    const total = MAX_STORED_EXPLAINS_PER_BOOK + 12;
    for (let i = 0; i < total; i += 1) {
      cacheSelectionExplain("hash-explains", `词条-${i}`, "plain", `解释-${i}`);
    }
    const cache = readBookRecapCache("hash-explains");
    expect(Object.keys(cache.explains)).toHaveLength(MAX_STORED_EXPLAINS_PER_BOOK);
    expect(getCachedSelectionExplain("hash-explains", "词条-0", "plain")).toBeNull();
    expect(getCachedSelectionExplain("hash-explains", `词条-${total - 1}`, "plain")).toBe(`解释-${total - 1}`);
  });

  it("bounds the RAM mirror to MAX_MEMORY_BOOKS when localStorage is backed while keeping evicted books readable", () => {
    withFakeLocalStorage((storage) => {
      const totalBooks = MAX_MEMORY_BOOKS + 3;
      for (let i = 0; i < totalBooks; i += 1) {
        saveChapterRecap(`hash-lru-${i}`, 0, {
          title: "第一章",
          summary: `书 ${i} 的摘要`,
          charCount: 100,
          updatedAtMs: i + 1,
        });
      }
      const stats = getByokAiCacheStats();
      expect(stats.bookCount).toBe(totalBooks);
      expect(stats.memoryBookCount).toBe(MAX_MEMORY_BOOKS);
      expect(storage.getItem(`${BYOK_AI_CACHE_PREFIX}hash-lru-0`)).not.toBeNull();

      // Reading the oldest book pulls it back from localStorage while keeping RAM bounded.
      expect(getChapterRecap("hash-lru-0", 0)?.summary).toBe("书 0 的摘要");
      expect(getByokAiCacheStats().memoryBookCount).toBe(MAX_MEMORY_BOOKS);
    });
  });

  it("evicts oldest inactive books when total cache exceeds MAX_TOTAL_BYOK_CACHE_BYTES", () => {
    withFakeLocalStorage(() => {
      const bigSummary = "A".repeat(420_000);
      saveChapterRecap("book-oldest", 0, { title: "1", summary: bigSummary, charCount: 420_000, updatedAtMs: 10 });
      saveChapterRecap("book-middle", 0, { title: "1", summary: bigSummary, charCount: 420_000, updatedAtMs: 20 });
      saveChapterRecap("book-recent", 0, { title: "1", summary: bigSummary, charCount: 420_000, updatedAtMs: 30 });
      saveChapterRecap("book-newest", 0, { title: "1", summary: bigSummary, charCount: 420_000, updatedAtMs: 40 });

      expect(getByokAiCacheStats().totalBytes).toBeLessThanOrEqual(MAX_TOTAL_BYOK_CACHE_BYTES);
      expect(getChapterRecap("book-oldest", 0)).toBeNull();
      expect(getChapterRecap("book-newest", 0)?.summary).toBe(bigSummary);
      expect(getChapterRecap("book-recent", 0)?.summary).toBe(bigSummary);
    });
  });

  it("evicts oldest inactive books and retries when localStorage hits QuotaExceededError", () => {
    withFakeLocalStorage((storage) => {
      const payload = "B".repeat(3_500);
      saveChapterRecap("quota-old", 0, { title: "1", summary: payload, charCount: 3_500, updatedAtMs: 1 });
      saveChapterRecap("quota-mid", 0, { title: "1", summary: payload, charCount: 3_500, updatedAtMs: 2 });
      saveChapterRecap("quota-new", 0, { title: "1", summary: payload, charCount: 3_500, updatedAtMs: 3 });

      expect(storage.getItem(`${BYOK_AI_CACHE_PREFIX}quota-old`)).toBeNull();
      expect(storage.getItem(`${BYOK_AI_CACHE_PREFIX}quota-new`)).not.toBeNull();
      expect(getChapterRecap("quota-new", 0)?.summary).toBe(payload);
    }, 8_000);
  });

  it("keeps private-shelf AI cache strictly in ephemeral memory and drops it on leaveShelfSpace", async () => {
    const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const fake = createFakeLocalStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: fake,
      configurable: true,
      writable: true,
    });
    try {
      clearAllByokAiCache();
      enterShelfSpace({
        token: "private-session",
        store: {} as ShelfStore,
        space: SHELF_SPACES.private,
        close: async () => {},
      });
      saveChapterRecap("private-book", 0, { title: "秘章", summary: "仅本次会话可见", charCount: 50, updatedAtMs: 1 });
      saveBookQaTurns("private-book", [{
        id: "p-1",
        question: "隐私问题",
        answer: "隐私回答",
        citations: [],
        trace: [],
        updatedAtMs: 2,
      }]);
      expect(getChapterRecap("private-book", 0)?.summary).toBe("仅本次会话可见");
      expect(getBookQaTurns("private-book")).toHaveLength(1);
      expect(fake.getItem(`${BYOK_AI_CACHE_PREFIX}private-book`)).toBeNull();
      expect(getByokAiCacheStats().memoryBookCount).toBe(0);

      await leaveShelfSpace();
      expect(getChapterRecap("private-book", 0)).toBeNull();
      expect(getBookQaTurns("private-book")).toEqual([]);
      expect(fake.getItem(`${BYOK_AI_CACHE_PREFIX}private-book`)).toBeNull();
    } finally {
      await leaveShelfSpace();
      clearAllByokAiCache();
      if (prevDescriptor) Object.defineProperty(globalThis, "localStorage", prevDescriptor);
      else delete (globalThis as { localStorage?: Storage }).localStorage;
    }
  });

  it("persists up to 20 per-book recap history entries and deletes empty keys when cleared", () => {
    withFakeLocalStorage((storage) => {
      for (let i = 0; i < MAX_STORED_RECAPS + 4; i += 1) {
        appendBookRecapHistory("hash-recap-hist", {
          id: `r-${i}`,
          kind: i % 2 === 0 ? "quick" : "full",
          upToSpineIndex: i,
          chapterTitle: `第 ${i + 1} 章`,
          text: `前情提要内容 ${i}`,
          createdAtMs: i + 10,
        });
      }
      const history = getBookRecapHistory("hash-recap-hist");
      expect(history).toHaveLength(MAX_STORED_RECAPS);
      expect(history[0]?.id).toBe("r-4");
      expect(history.at(-1)?.text).toBe(`前情提要内容 ${MAX_STORED_RECAPS + 3}`);

      clearBookRecapHistory("hash-recap-hist");
      expect(getBookRecapHistory("hash-recap-hist")).toEqual([]);
      expect(storage.getItem(`${BYOK_AI_CACHE_PREFIX}hash-recap-hist`)).toBeNull();
    });
  });

  it("strips head/ruby/tags in char estimates, skips image-only pages, and caps per-chapter estimate to prompt limit", () => {
    const html = `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>不应该算进正文字数的长标题</title></head><body><p><ruby>漢字<rt>かんじ</rt></ruby>&nbsp;正文</p></body></html>`;
    expect(stripMarkupForEstimate(html)).toBe("漢字正文");

    const imageOnly = makeBook(["", "甲".repeat(MAX_RECAP_CHAPTER_INPUT_CHARS + 5_000)]);
    imageOnly.resources.set("OEBPS/ch1.xhtml", {
      path: "OEBPS/ch1.xhtml",
      data: new TextEncoder().encode("<html><head><title>Cover</title></head><body><img src='cover.jpg'/></body></html>"),
      mediaType: "application/xhtml+xml",
      loaded: true,
    });
    const est = estimateFullRecapWork(imageOnly, "hash-est", 1);
    expect(est.totalChapters).toBe(1);
    expect(est.missingChapters).toBe(1);
    expect(est.estimatedChars).toBe(MAX_RECAP_CHAPTER_INPUT_CHARS);
  });
});
