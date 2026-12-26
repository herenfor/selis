import { describe, expect, it } from "vitest";
import { customThemeKey } from "../../config/customThemes";
import { parseLocator, parsePortablePreferences } from "./parser";

describe("portable state parser", () => {
  it("accepts the four built-in themes but not device-specific custom themes", () => {
    for (const theme of ["light", "dark", "sepia", "gray"]) {
      expect(parsePortablePreferences({ theme })).toEqual({ theme });
    }
    const theme = customThemeKey({ background: "#ffffff", foreground: "#000000", accent: "#123456" });
    expect(() => parsePortablePreferences({ theme })).toThrow(/unsupported theme/);
  });

  it("limits text anchors to 32 Unicode code points without whitespace", () => {
    const locator = (snippet: string) => ({
      locatorVersion: 1,
      chapterPath: "ch.xhtml",
      spineIndexHint: 0,
      target: { kind: "text", textProfile: "visible-codepoints-no-whitespace-v1", offset: 0, snippet },
    });
    const valid = locator("📖".repeat(32));
    expect(parseLocator(valid)).toEqual(valid);
    expect(() => parseLocator(locator("📖".repeat(33)))).toThrow(/target\.snippet/);
    expect(() => parseLocator(locator("a\u3000b"))).toThrow(/target\.snippet/);
  });
});
