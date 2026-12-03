import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";
import {
  DARK_THEME_CANDIDATE,
  DARK_THEME_MARKER,
  applyDarkThemeContrast,
  revertDarkThemeContrast,
  compositeRgba,
  contrastRatio,
  parseRgba,
  type DarkThemeComputedStyle,
  type DarkThemeStyleAdapter,
  type DarkThemeContrastRecord,
} from "./darkThemeContrast";

function style(overrides: Partial<DarkThemeComputedStyle> = {}): DarkThemeComputedStyle {
  return {
    color: "rgb(212, 212, 212)",
    backgroundColor: "rgba(0, 0, 0, 0)",
    backgroundImage: "none",
    opacity: "1",
    ...overrides,
  };
}

function adapter(styles: Map<Element, DarkThemeComputedStyle>, onRead?: () => void): DarkThemeStyleAdapter {
  return {
    getComputedStyle: (element) => {
      onRead?.();
      return styles.get(element) ?? style();
    },
    setColor: (element, color) => {
      const current = styles.get(element) ?? style();
      styles.set(element, { ...current, color });
    },
    mark: (element) => element.setAttribute("data-reader-dark-contrast", "1"),
  };
}

describe("dark theme contrast repair", () => {
  it("parses RGB/alpha and composites translucent foreground over background", () => {
    expect(parseRgba("rgb(212, 212, 212)")).toEqual({ r: 212, g: 212, b: 212, a: 1 });
    expect(parseRgba("rgba(255, 255, 255, 0.8)")?.a).toBe(0.8);
    const result = compositeRgba(
      parseRgba("rgba(255, 255, 255, 0.8)")!,
      parseRgba("rgb(30, 30, 30)")!,
    );
    expect(Math.round(result.r)).toBe(210);
    expect(contrastRatio(parseRgba(DARK_THEME_CANDIDATE)!, result)).toBeGreaterThan(4.5);
  });

  it("only repairs the dark theme when the candidate materially improves contrast", () => {
    const { document } = parseHTML("<html><body><div id='box'><p>text</p></div></body></html>");
    const body = document.body;
    const box = document.querySelector("#box")!;
    const paragraph = document.querySelector("p")!;
    const styles = new Map<Element, DarkThemeComputedStyle>([
      [body, style({ backgroundColor: "rgb(30, 30, 30)" })],
      [box, style({ backgroundColor: "rgba(255, 255, 255, 0.8)" })],
      [paragraph, style()],
    ]);
    const count = applyDarkThemeContrast(document as unknown as Document, { theme: "dark", adapter: adapter(styles) });
    expect(count).toBe(2);
    expect(box.getAttribute("data-reader-dark-contrast")).toBe("1");
    expect(paragraph.getAttribute("data-reader-dark-contrast")).toBe("1");
    expect(styles.get(box)?.color).toBe(DARK_THEME_CANDIDATE);
    expect(applyDarkThemeContrast(document as unknown as Document, { theme: "light", adapter: adapter(styles) })).toBe(0);
    expect(applyDarkThemeContrast(document as unknown as Document, { theme: "sepia", adapter: adapter(styles) })).toBe(0);
  });

  it("repairs the gray theme when light background reduces contrast of gray foreground", () => {
    const { document } = parseHTML("<html><body><div id='box'><p>text</p></div></body></html>");
    const body = document.body;
    const box = document.querySelector("#box")!;
    const paragraph = document.querySelector("p")!;
    const styles = new Map<Element, DarkThemeComputedStyle>([
      [body, style({ backgroundColor: "rgb(45, 45, 48)" })],
      [box, style({ backgroundColor: "rgba(255, 255, 255, 0.85)" })],
      [paragraph, style({ color: "rgb(212, 212, 216)" })],
    ]);
    const count = applyDarkThemeContrast(document as unknown as Document, { theme: "gray", adapter: adapter(styles) });
    expect(count).toBe(2);
    expect(box.getAttribute("data-reader-dark-contrast")).toBe("1");
    expect(paragraph.getAttribute("data-reader-dark-contrast")).toBe("1");
    expect(styles.get(paragraph)?.color).toBe(DARK_THEME_CANDIDATE);
  });

  it("reads each element style once during a top-down traversal", () => {
    const { document } = parseHTML(
      "<html><body><div><p>one</p><section><span>two</span></section></div></body></html>",
    );
    const body = document.body;
    const styles = new Map<Element, DarkThemeComputedStyle>([[body, style({ backgroundColor: "rgb(30, 30, 30)" })]]);
    let reads = 0;
    applyDarkThemeContrast(document as unknown as Document, { theme: "dark", adapter: adapter(styles, () => reads++) });
    expect(reads).toBe(document.body.querySelectorAll("*").length + 2); // html + body and descendants
  });

  it("repairs opaque neutral dark author text for dark and gray backgrounds", () => {
    const darkDoc = parseHTML(
      "<html><body><p id='text'>正文</p></body></html>"
    ).document;
    const darkParagraph = darkDoc.querySelector("#text")!;
    const darkStyles = new Map<Element, DarkThemeComputedStyle>([
      [darkDoc.body, style({ backgroundColor: "rgb(30, 30, 30)" })],
      [darkParagraph, style({ color: "rgb(43, 43, 43)" })],
    ]);
    expect(
      applyDarkThemeContrast(darkDoc as unknown as Document, {
        theme: "dark",
        adapter: adapter(darkStyles),
      })
    ).toBe(1);
    expect(darkStyles.get(darkParagraph)?.color).toBe("#d4d4d4");
    expect(darkParagraph.getAttribute("data-reader-dark-contrast")).toBe("1");

    const grayDoc = parseHTML(
      "<html><body><p id='text'>正文</p></body></html>"
    ).document;
    const grayParagraph = grayDoc.querySelector("#text")!;
    const grayStyles = new Map<Element, DarkThemeComputedStyle>([
      [grayDoc.body, style({ backgroundColor: "rgb(45, 45, 48)" })],
      [grayParagraph, style({ color: "rgb(43, 43, 43)" })],
    ]);
    expect(
      applyDarkThemeContrast(grayDoc as unknown as Document, {
        theme: "gray",
        adapter: adapter(grayStyles),
      })
    ).toBe(1);
    expect(grayStyles.get(grayParagraph)?.color).toBe("#d4d4d8");
    expect(grayParagraph.getAttribute("data-reader-dark-contrast")).toBe("1");
  });

  it("conservatively skips user colors, non-neutral/translucent text, background images and opacity", () => {
    const { document } = parseHTML(
      "<html><body><p id='user'>user</p><p id='colored'>colored</p><p id='faded'>faded</p><p id='image'>image</p></body></html>"
    );
    const body = document.body;
    const user = document.querySelector("#user")!;
    const colored = document.querySelector("#colored")!;
    const faded = document.querySelector("#faded")!;
    const image = document.querySelector("#image")!;
    const styles = new Map<Element, DarkThemeComputedStyle>([
      [body, style({ backgroundColor: "rgb(30, 30, 30)" })],
      [user, style({ color: "rgb(100, 100, 100)" })],
      [colored, style({ color: "rgb(180, 40, 40)" })],
      [faded, style({ color: "rgba(100, 100, 100, 0.8)" })],
      [image, style({ backgroundColor: "rgb(255, 255, 255)", backgroundImage: "url(cover.png)" })],
    ]);
    const count = applyDarkThemeContrast(document as unknown as Document, {
      theme: "dark",
      adapter: adapter(styles),
      userOwnsColor: (element) => element === user,
    });
    expect(count).toBe(0);
    expect(user.hasAttribute("data-reader-dark-contrast")).toBe(false);
    expect(colored.hasAttribute("data-reader-dark-contrast")).toBe(false);
    expect(faded.hasAttribute("data-reader-dark-contrast")).toBe(false);
    expect(image.hasAttribute("data-reader-dark-contrast")).toBe(false);
  });

  it("records modifications and completely reverts inline style, priority and marker", () => {
    const { document } = parseHTML(
      '<html><body><p id="plain">plain</p><p id="has-style" style="color: rgb(30, 30, 30); font-weight: bold">styled</p></body></html>'
    );
    const plain = document.querySelector("#plain") as HTMLElement;
    const styled = document.querySelector("#has-style") as HTMLElement;

    const styles = new Map<Element, DarkThemeComputedStyle>([
      [document.body, style({ backgroundColor: "rgb(30, 30, 30)" })],
      [plain, style({ color: "rgb(40, 40, 40)" })],
      [styled, style({ color: "rgb(40, 40, 40)" })],
    ]);

    const records: DarkThemeContrastRecord[] = [];
    const count = applyDarkThemeContrast(document as unknown as Document, {
      theme: "dark",
      adapter: adapter(styles),
      records,
    });
    expect(count).toBe(2);
    expect(records).toHaveLength(2);
    expect(plain.getAttribute(DARK_THEME_MARKER)).toBe("1");
    expect(styled.getAttribute(DARK_THEME_MARKER)).toBe("1");
    expect(styles.get(plain)?.color).toBe("#d4d4d4");
    expect(styles.get(styled)?.color).toBe("#d4d4d4");

    // 撤销修补
    const customAdapter = adapter(styles);
    const reverted = revertDarkThemeContrast(records, customAdapter);
    expect(reverted).toBe(2);
    expect(plain.hasAttribute(DARK_THEME_MARKER)).toBe(false);
    expect(styled.hasAttribute(DARK_THEME_MARKER)).toBe(false);
    expect(styled.style.color).toBe("rgb(30, 30, 30)");
    expect(styled.style.fontWeight).toBe("bold");
    expect(plain.getAttribute("style") ?? "").toBe("");
  });

  it("does not overwrite external new color if modified during session", () => {
    const { document } = parseHTML('<html><body><p id="target">text</p></body></html>');
    const target = document.querySelector("#target") as HTMLElement;

    const styles = new Map<Element, DarkThemeComputedStyle>([
      [document.body, style({ backgroundColor: "rgb(30, 30, 30)" })],
      [target, style({ color: "rgb(40, 40, 40)" })],
    ]);

    const records: DarkThemeContrastRecord[] = [];
    applyDarkThemeContrast(document as unknown as Document, {
      theme: "dark",
      adapter: adapter(styles),
      records,
    });
    expect(records).toHaveLength(1);
    expect(target.getAttribute(DARK_THEME_MARKER)).toBe("1");

    // 外部中途修改颜色为 blue
    target.style.color = "blue";
    styles.set(target, style({ color: "blue" }));

    // 撤销时不覆盖外部新值，仅清除 marker
    const reverted = revertDarkThemeContrast(records, adapter(styles));
    expect(reverted).toBe(0); // 未恢复旧值
    expect(target.style.color).toBe("blue"); // 保留外部值
    expect(target.hasAttribute(DARK_THEME_MARKER)).toBe(false); // marker 移除
  });

  it("batches all getComputedStyle reads before the first DOM write (zero interleaved thrashing)", () => {
    const { document } = parseHTML(
      '<html><body><div id="a"><p id="b">one</p><p id="c">two</p><p id="d">three</p></div></body></html>',
    );
    const body = document.body;
    const b = document.querySelector("#b")!;
    const c = document.querySelector("#c")!;
    const d = document.querySelector("#d")!;
    const styles = new Map<Element, DarkThemeComputedStyle>([
      [body, style({ backgroundColor: "rgb(30, 30, 30)" })],
      [b, style({ color: "rgb(20, 20, 20)" })],
      [c, style({ color: "rgb(35, 35, 35)" })],
      [d, style({ color: "rgb(50, 50, 50)" })],
    ]);

    const events: string[] = [];
    const trackingAdapter: DarkThemeStyleAdapter = {
      getComputedStyle: (el) => {
        events.push("read");
        return styles.get(el) ?? style();
      },
      setColor: (el, color) => {
        events.push("write");
        styles.set(el, { ...(styles.get(el) ?? style()), color });
      },
      mark: (el) => {
        events.push("mark");
        el.setAttribute(DARK_THEME_MARKER, "1");
      },
    };

    const count = applyDarkThemeContrast(document as unknown as Document, {
      theme: "dark",
      adapter: trackingAdapter,
    });
    expect(count).toBe(3);
    const firstWriteIndex = events.findIndex((e) => e === "write" || e === "mark");
    const lastReadIndex = events.lastIndexOf("read");
    expect(firstWriteIndex).toBeGreaterThan(0);
    expect(lastReadIndex).toBeLessThan(firstWriteIndex);
  });

  it("narrows real-DOM inspection to inline/legacy/author-rule candidates and skips hundreds of plain nodes", () => {
    const plainParagraphs = Array.from({ length: 180 }, (_, idx) => `<p class="plain">row ${idx}</p>`).join("");
    const { document } = parseHTML(
      `<html><head></head><body>${plainParagraphs}` +
        `<p id="dark-inline" style="color: #111111">dark inline</p>` +
        `<p id="indent-only" style="text-indent: 2em">indent only</p>` +
        `<font id="legacy-dark" color="#000000">legacy font</font>` +
        `<p id="author-dark" class="book-dark">author rule</p>` +
        `<div id="light-box" class="callout"><span id="light-box-text">callout text</span></div>` +
      `</body></html>`,
    );
    const body = document.body;
    const darkInline = document.querySelector("#dark-inline") as HTMLElement;
    const indentOnly = document.querySelector("#indent-only") as HTMLElement;
    const legacyDark = document.querySelector("#legacy-dark") as HTMLElement;
    const authorDark = document.querySelector("#author-dark") as HTMLElement;
    const lightBox = document.querySelector("#light-box") as HTMLElement;
    const lightBoxText = document.querySelector("#light-box-text") as HTMLElement;

    // Provide a mock CSSOM styleSheet representing author rules (without touching reader sheets)
    // and a real-DOM defaultView.getComputedStyle spy.
    Object.defineProperty(document, "styleSheets", {
      configurable: true,
      value: [
        {
          ownerNode: null,
          cssRules: [
            {
              selectorText: ".book-dark",
              style: { getPropertyValue: (p: string) => (p === "color" ? "#111111" : "") },
            },
            {
              selectorText: ".callout",
              style: { getPropertyValue: (p: string) => (p === "background-color" ? "#ffffff" : "") },
            },
          ],
        },
      ],
    });

    const computedMap = new Map<Element, DarkThemeComputedStyle>([
      [document.documentElement, style({ backgroundColor: "rgb(30, 30, 30)" })],
      [body, style({ backgroundColor: "rgb(30, 30, 30)", color: "rgb(212, 212, 212)" })],
      [darkInline, style({ color: "rgb(17, 17, 17)" })],
      [indentOnly, style({ color: "rgb(212, 212, 212)" })],
      [legacyDark, style({ color: "rgb(0, 0, 0)" })],
      [authorDark, style({ color: "rgb(17, 17, 17)" })],
      [lightBox, style({ backgroundColor: "rgb(255, 255, 255)", color: "rgb(212, 212, 212)" })],
      [lightBoxText, style({ color: "rgb(212, 212, 212)" })],
    ]);

    let reads = 0;
    let firstWriteSeen = false;
    let readAfterWrite = false;
    Object.defineProperty(document, "defaultView", {
      configurable: true,
      value: {
        getComputedStyle: (el: Element) => {
          reads++;
          if (firstWriteSeen) readAfterWrite = true;
          return computedMap.get(el) ?? style();
        },
      },
    });
    const origSetAttr = darkInline.setAttribute.bind(darkInline);
    darkInline.setAttribute = (k: string, v: string) => {
      if (k === DARK_THEME_MARKER) firstWriteSeen = true;
      origSetAttr(k, v);
    };

    const records: DarkThemeContrastRecord[] = [];
    const fixed = applyDarkThemeContrast(document as unknown as Document, {
      theme: "dark",
      records,
    });

    // Repaired: darkInline, legacyDark, authorDark, lightBox (lightBoxText inherits lightBox's #1a1a1a!).
    expect(fixed).toBe(4);
    expect(readAfterWrite).toBe(false);
    // Out of 185+ elements, candidate narrowing only inspected html + body + 4 candidates + 1 child!
    expect(reads).toBeLessThan(15);
    expect(darkInline.getAttribute(DARK_THEME_MARKER)).toBe("1");
    expect(legacyDark.getAttribute(DARK_THEME_MARKER)).toBe("1");
    expect(authorDark.getAttribute(DARK_THEME_MARKER)).toBe("1");
    expect(lightBox.getAttribute(DARK_THEME_MARKER)).toBe("1");
    expect(indentOnly.hasAttribute(DARK_THEME_MARKER)).toBe(false);
    expect(lightBoxText.hasAttribute(DARK_THEME_MARKER)).toBe(false);
    expect(lightBox.style.color).toBe(DARK_THEME_CANDIDATE);
    expect(darkInline.style.color).toBe("#d4d4d4");

    // Full revert restores original inline styles and removes markers.
    const reverted = revertDarkThemeContrast(records);
    expect(reverted).toBe(4);
    expect(darkInline.hasAttribute(DARK_THEME_MARKER)).toBe(false);
    expect(darkInline.style.color).toBe("#111111");
    expect(lightBox.hasAttribute(DARK_THEME_MARKER)).toBe(false);
    expect(lightBox.style.color).toBe("");
  });

  it("handles CSS nesting rules, CSSImportRule recursion, and full-tree white-box child inheritance safely", () => {
    const { document } = parseHTML(`
      <html><body>
        <article id="art">暗底黑字祖先<aside id="box">白底继承子框</aside></article>
        <p id="nested">嵌套黑字</p>
      </body></html>
    `);
    const article = document.getElementById("art")!;
    const aside = document.getElementById("box")!;
    const nested = document.getElementById("nested")!;

    // 1) CSS Nesting & CSSImportRule in document.styleSheets trigger full walk (zero skipped dark text)
    const importedRule = {
      selectorText: "#art",
      style: { getPropertyValue: (p: string) => (p === "color" ? "#000" : "") },
    };
    const outerNestedRule = {
      selectorText: "article",
      style: { getPropertyValue: () => "" },
      cssRules: [
        {
          selectorText: "& .nested",
          style: { getPropertyValue: (p: string) => (p === "color" ? "#000" : "") },
        },
      ],
    };
    const fakeSheet = {
      ownerNode: null,
      cssRules: [
        { type: 3, styleSheet: { cssRules: [importedRule] } },
        outerNestedRule,
      ],
    };
    Object.defineProperty(document, "styleSheets", { value: [fakeSheet], configurable: true });

    const styles = new Map<Element, { color: string; backgroundColor: string }>([
      [document.documentElement, { color: "rgb(212, 212, 212)", backgroundColor: "rgb(18, 18, 18)" }],
      [document.body, { color: "rgb(212, 212, 212)", backgroundColor: "rgb(18, 18, 18)" }],
      [article, { color: "rgb(0, 0, 0)", backgroundColor: "rgba(0, 0, 0, 0)" }],
      // aside 继承 article 的 rgb(0, 0, 0)，但在白底上；article 修成浅色后 aside 也必须修回深字！
      [aside, { color: "rgb(0, 0, 0)", backgroundColor: "rgb(255, 255, 255)" }],
      [nested, { color: "rgb(0, 0, 0)", backgroundColor: "rgba(0, 0, 0, 0)" }],
    ]);

    Object.defineProperty(document, "defaultView", {
      value: {
        getComputedStyle: (el: Element) => {
          const s = styles.get(el) ?? { color: "rgb(212, 212, 212)", backgroundColor: "rgba(0, 0, 0, 0)" };
          return {
            color: s.color,
            backgroundColor: s.backgroundColor,
            backgroundImage: "none",
            opacity: "1",
            display: "block",
            visibility: "visible",
          };
        },
      },
      configurable: true,
    });

    const records: DarkThemeContrastRecord[] = [];
    const fixed = applyDarkThemeContrast(document, { theme: "dark", records });
    expect(fixed).toBe(3);
    expect(article.style.color).toBe("#d4d4d4");
    expect(aside.style.color).toBe(DARK_THEME_CANDIDATE);
    expect(nested.style.color).toBe("#d4d4d4");
  });
});
