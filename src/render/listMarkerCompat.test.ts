import { describe, expect, it, vi } from "vitest";
import { parseHTML } from "linkedom";
import {
  createListMarkerCompatSession,
  estimateListMarkerWidthPx,
  shouldUseInsideListMarker,
} from "./listMarkerCompat";

describe("estimateListMarkerWidthPx", () => {
  it("returns 0 for list-style-type: none without image", () => {
    expect(
      estimateListMarkerWidthPx({ listStyleType: "none", fontSizePx: 16, itemCount: 100 }),
    ).toBe(0);
    expect(
      estimateListMarkerWidthPx({
        listStyleType: "none",
        listStyleImage: "none",
        fontSizePx: 16,
        itemCount: 10,
      }),
    ).toBe(0);
  });

  it("estimates unordered symbolic bullets and list-style-image markers", () => {
    expect(
      estimateListMarkerWidthPx({ listStyleType: "disc", fontSizePx: 16, itemCount: 500 }),
    ).toBeCloseTo(19.2, 2);
    expect(
      estimateListMarkerWidthPx({ listStyleType: "circle", fontSizePx: 20, itemCount: 5 }),
    ).toBeCloseTo(24, 2);
    expect(
      estimateListMarkerWidthPx({
        listStyleType: "none",
        listStyleImage: 'url("bullet.png")',
        fontSizePx: 16,
        itemCount: 5,
      }),
    ).toBeCloseTo(24, 2);
  });

  it("scales decimal marker width by digit count in O(1), including start and reversed", () => {
    const oneDigit = estimateListMarkerWidthPx({
      listStyleType: "decimal",
      fontSizePx: 16,
      itemCount: 9,
    });
    const twoDigit = estimateListMarkerWidthPx({
      listStyleType: "decimal",
      fontSizePx: 16,
      itemCount: 20,
    });
    const fourDigit = estimateListMarkerWidthPx({
      listStyleType: "decimal",
      fontSizePx: 14.4,
      itemCount: 2239,
    });
    const startThousand = estimateListMarkerWidthPx({
      listStyleType: "decimal",
      fontSizePx: 16,
      itemCount: 5,
      start: 1000,
    });
    const reversedThousand = estimateListMarkerWidthPx({
      listStyleType: "decimal",
      fontSizePx: 16,
      itemCount: 1000,
      reversed: true,
    });
    const reversedIntoNegative = estimateListMarkerWidthPx({
      listStyleType: "decimal",
      fontSizePx: 16,
      itemCount: 20,
      start: 5,
      reversed: true,
    });

    // Normal 1-2 digit lists stay comfortably inside default browser 40px padding.
    expect(oneDigit).toBeLessThan(25);
    expect(twoDigit).toBeLessThan(35);
    // 4-digit TOC markers (~44px at 14.4px) exceed typical 0-30px insets.
    expect(fourDigit).toBeGreaterThan(40);
    expect(startThousand).toBeGreaterThan(45);
    expect(reversedThousand).toBeGreaterThan(45);
    // Reversed from 5 across 20 items reaches -14 (3 chars including minus sign).
    expect(reversedIntoNegative).toBeGreaterThan(twoDigit);
  });

  it("handles decimal-leading-zero, roman, alpha, CJK, and string markers", () => {
    const leadingZero = estimateListMarkerWidthPx({
      listStyleType: "decimal-leading-zero",
      fontSizePx: 16,
      itemCount: 5,
    });
    const roman88 = estimateListMarkerWidthPx({
      listStyleType: "upper-roman",
      fontSizePx: 16,
      itemCount: 88,
    });
    const alphaSingle = estimateListMarkerWidthPx({
      listStyleType: "lower-alpha",
      fontSizePx: 16,
      itemCount: 10,
    });
    const cjkLarge = estimateListMarkerWidthPx({
      listStyleType: "cjk-ideographic",
      fontSizePx: 16,
      itemCount: 120,
    });
    const customString = estimateListMarkerWidthPx({
      listStyleType: '"—— "',
      fontSizePx: 16,
      itemCount: 5,
    });

    expect(leadingZero).toBeCloseTo((2 * 0.6 + 0.65) * 16, 2);
    expect(roman88).toBeGreaterThan(80);
    expect(alphaSingle).toBeLessThan(25);
    expect(cjkLarge).toBeGreaterThan(80);
    expect(customString).toBeGreaterThan(30);
  });
});

describe("shouldUseInsideListMarker", () => {
  it("keeps well-indented lists untouched and flips overflowing lists", () => {
    expect(
      shouldUseInsideListMarker({ estimatedMarkerWidthPx: 20, availableInsetPx: 40 }),
    ).toBe(false);
    expect(
      shouldUseInsideListMarker({ estimatedMarkerWidthPx: 30, availableInsetPx: 40 }),
    ).toBe(false);
    expect(
      shouldUseInsideListMarker({ estimatedMarkerWidthPx: 44, availableInsetPx: 0 }),
    ).toBe(true);
    expect(
      shouldUseInsideListMarker({ estimatedMarkerWidthPx: 44, availableInsetPx: 24 }),
    ).toBe(true);
  });
});

function createStyleHarness(
  html: string,
  stylesByEl: Map<Element, Partial<CSSStyleDeclaration>>,
) {
  const { document } = parseHTML(html);
  const viewer = document.getElementById("epub-viewer")!;
  let computedCalls = 0;
  let setPropertyCalls = 0;

  const baseStyle: Partial<CSSStyleDeclaration> = {
    display: "block",
    writingMode: "horizontal-tb",
    direction: "ltr",
    fontSize: "16px",
    listStyleType: "decimal",
    listStylePosition: "outside",
    listStyleImage: "none",
    paddingLeft: "0px",
    paddingRight: "0px",
    paddingTop: "0px",
    paddingBottom: "0px",
    borderLeftWidth: "0px",
    borderRightWidth: "0px",
    borderTopWidth: "0px",
    borderBottomWidth: "0px",
    marginLeft: "0px",
    marginRight: "0px",
    marginTop: "0px",
    marginBottom: "0px",
  };

  const getComputedStyle = vi.fn((el: Element) => {
    computedCalls += 1;
    const tag = el.tagName.toLowerCase();
    const defaults =
      tag === "li"
        ? { ...baseStyle, display: "list-item" }
        : tag === "ul"
          ? { ...baseStyle, listStyleType: "disc", paddingLeft: "40px" }
          : tag === "ol"
            ? { ...baseStyle, listStyleType: "decimal", paddingLeft: "40px" }
            : baseStyle;
    return { ...defaults, ...(stylesByEl.get(el) ?? {}) } as CSSStyleDeclaration;
  });

  // Linkedom omits CSSStyleDeclaration.getPropertyPriority; shim it on list elements.
  for (const listEl of Array.from(viewer.querySelectorAll("ol, ul")) as HTMLElement[]) {
    const rawStyle = listEl.style;
    const priorities = new Map<string, string>();
    Object.defineProperty(listEl, "style", {
      configurable: true,
      value: new Proxy(rawStyle, {
        get(target, prop) {
          if (prop === "getPropertyPriority") {
            return (name: string) => priorities.get(name) ?? "";
          }
          if (prop === "setProperty") {
            return (name: string, value: string, priority = "") => {
              setPropertyCalls += 1;
              priorities.set(name, priority);
              return target.setProperty(name, value, priority);
            };
          }
          if (prop === "removeProperty") {
            return (name: string) => {
              priorities.delete(name);
              return target.removeProperty(name);
            };
          }
          const value = Reflect.get(target, prop);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
    });
  }

  Object.defineProperty(document, "defaultView", {
    configurable: true,
    value: { getComputedStyle },
  });

  return {
    document,
    viewer,
    getComputedStyle,
    getComputedCalls: () => computedCalls,
    getSetPropertyCalls: () => setPropertyCalls,
  };
}

describe("createListMarkerCompatSession", () => {
  it("switches 2,239-item padding-left:0 TOC <ol> to inside in O(1) style calls and restores cleanly", () => {
    const items = Array.from({ length: 2239 }, (_, i) => `<li><a href="c${i}.xhtml">第${i + 1}章</a></li>`).join("");
    const html = `<html><body><div id="epub-viewer"><nav class="reader-top"><ol>${items}</ol></nav></div></body></html>`;
    const styles = new Map<Element, Partial<CSSStyleDeclaration>>();
    const { document, viewer, getComputedCalls } = createStyleHarness(html, styles);
    const nav = viewer.querySelector("nav") as HTMLElement;
    const ol = viewer.querySelector("ol") as HTMLElement;
    const firstLi = ol.children[0] as HTMLElement;
    styles.set(nav, { paddingLeft: "0px", marginLeft: "0px" });
    styles.set(ol, { paddingLeft: "0px", listStyleType: "decimal", listStylePosition: "outside" });
    styles.set(firstLi, { fontSize: "14.4px", listStyleType: "decimal", listStylePosition: "outside" });

    const session = createListMarkerCompatSession();
    session.apply(document, viewer, { columnWidth: 300, measureWidth: 640 });

    expect(ol.style.getPropertyValue("list-style-position")).toBe("inside");
    expect(ol.style.getPropertyPriority("list-style-position")).toBe("important");
    // Strictly O(1): never scans all 2,239 <li> children.
    expect(getComputedCalls()).toBeLessThanOrEqual(5);

    session.restore();
    expect(ol.style.getPropertyValue("list-style-position")).toBe("");
  });

  it("leaves normal well-indented <ul> and 20-item <ol> completely untouched", () => {
    const olItems = Array.from({ length: 20 }, (_, i) => `<li>Item ${i + 1}</li>`).join("");
    const ulItems = `<li>Alpha</li><li>Beta</li>`;
    const html = `<html><body><div id="epub-viewer"><ol id="o">${olItems}</ol><ul id="u">${ulItems}</ul></div></body></html>`;
    const { document, viewer } = createStyleHarness(html, new Map());
    const ol = document.getElementById("o") as HTMLElement;
    const ul = document.getElementById("u") as HTMLElement;

    const session = createListMarkerCompatSession();
    session.apply(document, viewer);

    expect(ol.style.getPropertyValue("list-style-position")).toBe("");
    expect(ul.style.getPropertyValue("list-style-position")).toBe("");
  });

  it("respects nested <ol> ancestor inset, protects well-indented nested lists from CSS inheritance, and restores all pins", () => {
    const smallInner = Array.from({ length: 5 }, (_, i) => `<li>Sub ${i + 1}</li>`).join("");
    const authoredInsideInner = Array.from({ length: 5 }, (_, i) => `<li>Keep ${i + 1}</li>`).join("");
    const bigInner = Array.from({ length: 120 }, (_, i) => `<li>Sub ${i + 1}</li>`).join("");
    const html = `<html><body><div id="epub-viewer"><nav><ol id="outer"><li>A<ol id="inner-small">${smallInner}</ol></li><li>B<ol id="inner-authored" style="list-style-position: inside">${authoredInsideInner}</ol></li><li>C<ol id="inner-big">${bigInner}</ol></li></ol></nav></div></body></html>`;
    const styles = new Map<Element, Partial<CSSStyleDeclaration>>();
    const { document, viewer } = createStyleHarness(html, styles);
    const outer = document.getElementById("outer") as HTMLElement;
    const innerSmall = document.getElementById("inner-small") as HTMLElement;
    const innerAuthored = document.getElementById("inner-authored") as HTMLElement;
    const innerBig = document.getElementById("inner-big") as HTMLElement;
    styles.set(outer, { paddingLeft: "0px" });
    styles.set(innerSmall, { paddingLeft: "24px" });
    styles.set(innerAuthored, { paddingLeft: "24px", listStylePosition: "inside" });
    styles.set(innerBig, { paddingLeft: "24px" });

    const session = createListMarkerCompatSession();
    session.apply(document, viewer);

    expect(outer.style.getPropertyValue("list-style-position")).toBe("inside");
    // 5 items (~20px) fit inside 24px inset -> explicitly pinned `outside !important`
    // so CSS inheritance from outer's `inside !important` does not strip its hanging indent.
    expect(innerSmall.style.getPropertyValue("list-style-position")).toBe("outside");
    expect(innerSmall.style.getPropertyPriority("list-style-position")).toBe("important");
    // Nested list with author-explicit `inside` keeps `inside` untouched.
    expect(innerAuthored.style.getPropertyValue("list-style-position")).toBe("inside");
    expect(innerAuthored.style.getPropertyPriority("list-style-position")).toBe("");
    // 120 items (~39px) exceed 24px inset -> switched to inside.
    expect(innerBig.style.getPropertyValue("list-style-position")).toBe("inside");

    session.restore();
    expect(outer.style.getPropertyValue("list-style-position")).toBe("");
    expect(innerSmall.style.getPropertyValue("list-style-position")).toBe("");
    expect(innerAuthored.style.getPropertyValue("list-style-position")).toBe("inside");
    expect(innerBig.style.getPropertyValue("list-style-position")).toBe("");
  });

  it("supports RTL, vertical-rl, start/reversed attributes, and skips scroll/fixed/none/inside", () => {
    const html = `<html><body><div id="epub-viewer">
      <ol id="rtl" dir="rtl"><li>א</li><li>ב</li></ol>
      <ol id="vert"><li>一</li><li>二</li></ol>
      <ol id="start1k" start="1000"><li>Item</li></ol>
      <ol id="rev" reversed><li>1</li><li>2</li></ol>
      <ol id="none"><li>Hidden marker</li></ol>
      <ol id="already"><li>Inside already</li></ol>
      <ol id="block-li"><li>Block item</li></ol>
    </div></body></html>`;
    const styles = new Map<Element, Partial<CSSStyleDeclaration>>();
    const { document, viewer } = createStyleHarness(html, styles);

    const rtl = document.getElementById("rtl") as HTMLElement;
    const vert = document.getElementById("vert") as HTMLElement;
    const start1k = document.getElementById("start1k") as HTMLElement;
    const rev = document.getElementById("rev") as HTMLElement;
    const none = document.getElementById("none") as HTMLElement;
    const already = document.getElementById("already") as HTMLElement;
    const blockLi = document.getElementById("block-li") as HTMLElement;

    styles.set(rtl, { direction: "rtl", paddingRight: "0px", paddingLeft: "40px" });
    styles.set(rtl.children[0], { direction: "rtl" });
    styles.set(vert, { writingMode: "vertical-rl", paddingTop: "0px", paddingLeft: "40px" });
    styles.set(vert.children[0], { writingMode: "vertical-rl" });
    styles.set(start1k, { paddingLeft: "24px" });
    styles.set(rev, { paddingLeft: "0px" });
    styles.set(none, { paddingLeft: "0px", listStyleType: "none" });
    styles.set(none.children[0], { listStyleType: "none" });
    styles.set(already, { paddingLeft: "0px", listStylePosition: "inside" });
    styles.set(already.children[0], { listStylePosition: "inside" });
    styles.set(blockLi, { paddingLeft: "0px" });
    styles.set(blockLi.children[0], { display: "block" });

    const session = createListMarkerCompatSession();

    // Scroll mode & fixed layout must skip completely.
    session.apply(document, viewer, { scrollMode: true });
    expect(rtl.style.getPropertyValue("list-style-position")).toBe("");
    session.apply(document, viewer, { fixedLayout: true });
    expect(rtl.style.getPropertyValue("list-style-position")).toBe("");

    // Paginated mode applies to overflowing lists only.
    session.apply(document, viewer);
    expect(rtl.style.getPropertyValue("list-style-position")).toBe("inside");
    expect(vert.style.getPropertyValue("list-style-position")).toBe("inside");
    expect(start1k.style.getPropertyValue("list-style-position")).toBe("inside");
    expect(rev.style.getPropertyValue("list-style-position")).toBe("inside");
    expect(none.style.getPropertyValue("list-style-position")).toBe("");
    expect(already.style.getPropertyValue("list-style-position")).toBe("");
    expect(blockLi.style.getPropertyValue("list-style-position")).toBe("");

    // Re-applying preserves original inline restore snapshot cleanly.
    session.apply(document, viewer);
    session.restore();
    expect(rtl.style.getPropertyValue("list-style-position")).toBe("");
    expect(vert.style.getPropertyValue("list-style-position")).toBe("");
  });

  it("restores an existing author inline list-style-position value and priority verbatim", () => {
    const html = `<html><body><div id="epub-viewer"><ol id="ol" style="list-style-position: outside"><li>One</li></ol></div></body></html>`;
    const styles = new Map<Element, Partial<CSSStyleDeclaration>>();
    const { document, viewer } = createStyleHarness(html, styles);
    const ol = document.getElementById("ol") as HTMLElement;
    styles.set(ol, { paddingLeft: "0px" });

    const session = createListMarkerCompatSession();
    session.apply(document, viewer);
    expect(ol.style.getPropertyValue("list-style-position")).toBe("inside");
    expect(ol.style.getPropertyPriority("list-style-position")).toBe("important");

    session.restore();
    expect(ol.style.getPropertyValue("list-style-position")).toBe("outside");
  });

  it("preApply sets inside on huge padding-left:0 <ol> before getComputedStyle and apply() keeps it untouched or reverts false positives", () => {
    const items = Array.from({ length: 200 }, (_, i) => `<li>Item ${i + 1}</li>`).join("");
    const html = `<html><body><div id="epub-viewer"><nav><ol id="toc">${items}</ol></nav></div></body></html>`;
    const styles = new Map<Element, Partial<CSSStyleDeclaration>>();
    const { document, viewer, getComputedCalls, getSetPropertyCalls } = createStyleHarness(html, styles);
    const ol = document.getElementById("toc") as HTMLElement;
    const firstLi = ol.children[0] as HTMLElement;
    styles.set(ol, { paddingLeft: "0px", listStyleType: "decimal", listStylePosition: "inside" });
    styles.set(firstLi, { fontSize: "14.4px", listStyleType: "decimal", listStylePosition: "inside" });

    Object.defineProperty(document, "styleSheets", {
      configurable: true,
      value: [
        {
          cssRules: [
            {
              selectorText: "nav ol",
              style: {
                getPropertyValue: (p: string) => (p === "padding-left" ? "0px" : ""),
              },
            },
          ],
        },
      ],
    });

    const session = createListMarkerCompatSession();
    session.preApply(document, viewer);
    expect(getComputedCalls()).toBe(0);
    expect(session.applied).toBe(true);
    expect(ol.style.getPropertyValue("list-style-position")).toBe("inside");
    expect(getSetPropertyCalls()).toBe(1);

    // apply() confirms the pre-applied list without mutating style a second time.
    session.apply(document, viewer, { columnWidth: 300, measureWidth: 640 });
    expect(session.applied).toBe(true);
    expect(getSetPropertyCalls()).toBe(1);

    // If a subsequent layout gives the list ample padding, apply() reverts it cleanly.
    styles.set(ol, { paddingLeft: "80px", listStyleType: "decimal", listStylePosition: "inside" });
    session.apply(document, viewer, { columnWidth: 300, measureWidth: 640 });
    expect(session.applied).toBe(false);
    expect(ol.style.getPropertyValue("list-style-position")).toBe("");
  });

  it("preApply respects @media conditions, allows vertical padding (padding: 8px 0), reverts when ancestor already inherits inside, and handles sideways-lr", () => {
    const items = Array.from({ length: 150 }, (_, i) => `<li>Item ${i + 1}</li>`).join("");
    const html = `<html><body><div id="epub-viewer"><nav id="n"><ol id="toc">${items}</ol></nav><ol id="sideways-ltr"><li>A</li></ol><ol id="sideways-rtl"><li>B</li></ol></div></body></html>`;
    const styles = new Map<Element, Partial<CSSStyleDeclaration>>();
    const { document, viewer } = createStyleHarness(html, styles);
    const nav = document.getElementById("n") as HTMLElement;
    const ol = document.getElementById("toc") as HTMLElement;
    const swLtr = document.getElementById("sideways-ltr") as HTMLElement;
    const swRtl = document.getElementById("sideways-rtl") as HTMLElement;

    // Inactive @media rule with padding-left: 0 must NOT trigger preApply; active rule with padding-top: 8px + padding-left: 0px MUST trigger.
    (document.defaultView as any).matchMedia = (q: string) => ({ matches: q.includes("min-width: 100px") });
    Object.defineProperty(document, "styleSheets", {
      configurable: true,
      value: [
        {
          cssRules: [
            {
              type: 4,
              media: { mediaText: "(max-width: 10px)" },
              cssRules: [
                {
                  type: 1,
                  selectorText: "#toc",
                  style: { getPropertyValue: (p: string) => (p === "padding-left" ? "0px" : "") },
                },
              ],
            },
          ],
        },
      ],
    });

    const session = createListMarkerCompatSession();
    session.preApply(document, viewer);
    expect(ol.style.getPropertyValue("list-style-position")).toBe("");

    // Now provide an active @media rule with `padding: 8px 0` (non-zero top/bottom, zero left).
    Object.defineProperty(document, "styleSheets", {
      configurable: true,
      value: [
        {
          cssRules: [
            {
              type: 4,
              media: { mediaText: "(min-width: 100px)" },
              cssRules: [
                {
                  type: 1,
                  selectorText: "#toc",
                  style: {
                    getPropertyValue: (p: string) =>
                      p === "padding-top" || p === "padding-bottom"
                        ? "8px"
                        : p === "padding-left" || p === "padding-right"
                          ? "0px"
                          : "",
                  },
                },
              ],
            },
          ],
        },
      ],
    });
    session.preApply(document, viewer);
    expect(ol.style.getPropertyValue("list-style-position")).toBe("inside");

    // If `nav` already authored `list-style-position: inside`, apply() reverts the speculative pin on `ol`.
    styles.set(nav, { listStylePosition: "inside" });
    styles.set(ol, { paddingLeft: "0px", listStylePosition: "inside" });
    styles.set(ol.children[0], { listStylePosition: "inside" });
    // Sideways-lr: LTR inline-start edge is bottom (0px -> flip), RTL inline-start edge is top (40px -> keep outside).
    styles.set(swLtr, { writingMode: "sideways-lr", direction: "ltr", paddingTop: "40px", paddingBottom: "0px" });
    styles.set(swLtr.children[0], { writingMode: "sideways-lr", direction: "ltr" });
    styles.set(swRtl, { writingMode: "sideways-lr", direction: "rtl", paddingTop: "40px", paddingBottom: "0px" });
    styles.set(swRtl.children[0], { writingMode: "sideways-lr", direction: "rtl" });

    session.apply(document, viewer);
    expect(ol.style.getPropertyValue("list-style-position")).toBe("");
    expect(swLtr.style.getPropertyValue("list-style-position")).toBe("inside");
    expect(swRtl.style.getPropertyValue("list-style-position")).toBe("");
  });
});
