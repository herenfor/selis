import { afterEach, describe, expect, it } from "vitest";
import {
  clearDateFormatCacheForTest,
  dateFormatCacheSizeForTest,
  formatCachedDate,
  formatCachedRelativeYearDate,
  getCachedDateTimeFormat,
} from "./dateFormatCache";

describe("dateFormatCache", () => {
  afterEach(() => {
    clearDateFormatCacheForTest();
  });

  it("按 (locale, preset) 复用同一 Intl.DateTimeFormat 单例并在切换语言时隔离", () => {
    const a1 = getCachedDateTimeFormat("zh-CN", "shortDateTime");
    const a2 = getCachedDateTimeFormat("zh-CN", "shortDateTime");
    const b1 = getCachedDateTimeFormat("en-US", "shortDateTime");
    const c1 = getCachedDateTimeFormat("zh-CN", "shelfSameYear");

    expect(a1).toBe(a2);
    expect(a1).not.toBe(b1);
    expect(a1).not.toBe(c1);
    expect(dateFormatCacheSizeForTest()).toBe(3);
  });

  it("支持同年/跨年自适应格式化并输出非空文本", () => {
    const now = Date.UTC(2026, 5, 15, 10, 30);
    const sameYear = Date.UTC(2026, 2, 8, 9, 0);
    const prevYear = Date.UTC(2024, 10, 20, 14, 15);

    const sameText = formatCachedRelativeYearDate(sameYear, "en-US", "shelfSameYear", "shelfOtherYear", now);
    const prevText = formatCachedRelativeYearDate(prevYear, "en-US", "shelfSameYear", "shelfOtherYear", now);
    const shortText = formatCachedDate(sameYear, "zh-CN", "shortDateTime");

    expect(sameText).toContain("8");
    expect(prevText).toContain("2024");
    expect(shortText.length).toBeGreaterThan(0);
  });
});
