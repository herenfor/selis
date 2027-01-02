import { describe, expect, it } from "vitest";
import { SCROLL_MODE_CSS } from "./chapterStyles";

describe("chapterStyles", () => {
  it("uses explicit property transitions instead of transition: all on chapter-end-next-btn", () => {
    expect(SCROLL_MODE_CSS).not.toMatch(/transition(?:-property)?\s*:\s*[^;{}]*(?<![\w-])all(?![\w-])/i);
    const btnRule = SCROLL_MODE_CSS.match(/\.reader-chapter-end\s+\.chapter-end-next-btn\s*\{([^}]+)\}/)?.[1] ?? "";
    expect(btnRule).toContain("background-color");
    expect(btnRule).toContain("border-color");
    expect(btnRule).toContain("color");
    expect(btnRule).toContain("transform");
    expect(btnRule).toContain("opacity");
  });

  it("isolates chapter-end-next-btn :hover inside @media (hover: hover)", () => {
    expect(SCROLL_MODE_CSS).toMatch(/@media\s*\(\s*hover\s*:\s*hover\s*\)\s*\{[\s\S]*?\.chapter-end-next-btn:hover/);
  });
});
