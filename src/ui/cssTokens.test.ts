import { describe, expect, it } from "vitest";

// Every stylesheet and source file as text, so the shared tokens stay the only source of radii and colours.
// Vitest blanks CSS imports (even ?raw), so the glob only lists the paths and the files are read from disk.
const fs: { readFileSync(path: URL, encoding: "utf8"): string } = await import("node:" + "fs");
// Vite shortens ../ui/... to ./... for files in this directory. Keep one budget key per file.
const read = (paths: Record<string, unknown>) =>
  Object.fromEntries(Object.keys(paths).map((path) => [
    path.replace(/^\.\//, "../ui/"),
    fs.readFileSync(new URL(path, import.meta.url), "utf8"),
  ]));
const styles = read(import.meta.glob("../**/*.css"));
const sources = read(import.meta.glob(["../**/*.{ts,tsx}", "!../**/*.test.{ts,tsx}"]));

/** Known literals still to move onto the tokens (ER-0041); this list only shrinks. */
const RADIUS_EXCEPTIONS = new Set<string>();
/** Set where this scan cannot see it: inside the book's iframe, or reserved for a reading font. */
const RUNTIME_VARIABLES = new Set(["--font-reading", "--reader-fill-height"]);

/** Per-file ceilings, not targets. Unlisted stylesheets start at zero. */
const IMPORTANT_BUDGET: Record<string, number> = {
  "../styles.css": 7,
  "../ui/aaPopover.css": 4,
  "../ui/bookmarkRibbons.css": 2,
  "../ui/controls/dropdownMotion.css": 5, // Reserved for UI polish batch 1.
  "../ui/fontSettings.css": 1,
  "../ui/lanSavePanel.css": 4,
  "../ui/panelPaintWarmup.css": 3,
  "../ui/shelfDrag.css": 1,
  "../ui/shelfView/shelfResumeStage.css": 1,
  "../ui/sidebarDrawer.css": 2,
  "../ui/styles/readerAnnotations.css": 1,
  "../ui/styles/readerPanels.css": 18,
  "../ui/styles/readerSearch.css": 3,
  "../ui/styles/readerStage.css": 16,
  "../ui/themeBackground/themeBackground.css": 2,
  "../ui/themeTransition.css": 6,
  "../ui/titleBar.css": 6,
  "../ui/whisperFooter.css": 3,
};

const RAW_HEX_BUDGET: Record<string, number> = {
  "../features/shelf/whatsNew/whatsNew.css": 1,
  "../styles.css": 39,
  "../ui/aaPopover.css": 4,
  "../ui/aboutInfo.css": 2,
  "../ui/appUpdate/appUpdate.css": 2,
  "../ui/bookStructure/bookStructure.css": 5,
  "../ui/bookmarkPagesPopover.css": 2,
  "../ui/cacheStoragePanel.css": 5,
  "../ui/cloudSync/cloudSync.css": 1,
  "../ui/controls/actionButton.css": 6,
  "../ui/controls/controls.css": 6,
  "../ui/controls/customThemeEditor.css": 8,
  "../ui/folderImport/folderImportPanel.css": 10,
  "../ui/guide/readerGuide.css": 6,
  "../ui/highlightMenu.css": 14,
  "../ui/imageViewer.css": 4,
  "../ui/lanSavePanel.css": 9,
  "../ui/nativeImportPanel.css": 1,
  "../ui/readerTapRegions.css": 12,
  "../ui/readestImport/readestImport.css": 2,
  "../ui/readingLetter/readingLetter.css": 9,
  "../ui/saveFileDialogs.css": 1,
  "../ui/scrollEdgeFade.css": 4,
  "../ui/shelfDrag.css": 3,
  "../ui/shelfSettings.css": 4,
  "../ui/shelfView/shelfCardsAndTable.css": 1,
  "../ui/shelfView/shelfNavAndPath.css": 3,
  "../ui/shelfView/shelfResumeStage.css": 1,
  "../ui/sidebarDrawer.css": 1,
  "../ui/textProjection/textProjectionPanel.css": 5,
  "../ui/titleBar.css": 6,
  "../ui/touchSlider.css": 3,
  "../ui/whisperFooter.css": 9,
};

function withoutComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

const HOVER_ISOLATED_STYLESHEETS = [
  "../styles.css",
  "../ui/controls/controls.css",
  "../ui/controls/quietButton.css",
  "../ui/controls/infoTip.css",
  "../ui/controls/undoPill.css",
  "../ui/titleBar.css",
  "../ui/shelfView/shelfCardsAndTable.css",
  "../ui/shelfView/shelfResumeStage.css",
  "../ui/styles/readerPanels.css",
  "../ui/styles/readerSearch.css",
  "../features/byok-ai/byokAi.css",
  "../features/tts/tts.css",
  "../features/book-review/bookReview.css",
] as const;

const TRANSITION_ALL_RE = /transition(?:-property)?\s*:\s*[^;{}]*(?<![\w-])all(?![\w-])/gi;

/**
 * Walks a stylesheet block-by-block (respecting strings and arbitrarily nested
 * @media / @supports / rule blocks) and returns any selector containing `:hover`
 * that is not enclosed in an `@media (...hover: hover...)` query.
 */
function findBareHoverSelectors(css: string): string[] {
  const clean = withoutComments(css);
  const stack: Array<{ isHoverMedia: boolean }> = [];
  const offenders: string[] = [];
  let prelude = "";
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i]!;
    if (quote) {
      if (ch === "\\" && i + 1 < clean.length) {
        prelude += ch + clean[i + 1]!;
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      prelude += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      prelude += ch;
      continue;
    }
    if (ch === "{") {
      const header = prelude.trim().replace(/\s+/g, " ");
      if (header.startsWith("@")) {
        const isHoverMedia =
          /^@media\b/i.test(header) &&
          /\(\s*hover\s*:\s*hover\s*\)/i.test(header) &&
          !/\bnot\s*\(\s*hover\s*:\s*hover\s*\)/i.test(header);
        stack.push({ isHoverMedia });
      } else {
        if (/:hover\b/i.test(header) && !stack.some((frame) => frame.isHoverMedia)) {
          offenders.push(header);
        }
        stack.push({ isHoverMedia: false });
      }
      prelude = "";
      continue;
    }
    if (ch === "}") {
      stack.pop();
      prelude = "";
      continue;
    }
    if (ch === ";") {
      prelude = "";
      continue;
    }
    prelude += ch;
  }
  return offenders;
}

function radiusLiterals(css: string): string[] {
  const found: string[] = [];
  for (const match of css.matchAll(/border(?:-[a-z]+)*-radius\s*:\s*([^;}]+)/g)) {
    const rest = match[1]
      .replace(/!important/g, "")
      // A nested radius derived from its outer one: calc(var(--r-sm) - 2px), or from variables.
      .replace(/calc\(\s*var\(--[\w-]+\)\s*-\s*(?:var\(--[\w-]+\)|\d+(?:\.\d+)?px)\s*\)/g, "")
      .replace(/var\(--[\w-]+\)/g, "")
      .trim();
    for (const token of rest.split(/\s+/).filter(Boolean)) {
      if (!/^(?:0|50%|1px|inherit|unset|\/)$/.test(token)) found.push(match[0].trim());
    }
  }
  return found;
}

describe("design tokens", () => {
  it("reads the whole app", () => {
    expect(Object.keys(styles).length).toBeGreaterThan(30);
    expect(styles["../styles.css"]).toContain("border-radius");
    expect(Object.keys(sources).length).toBeGreaterThan(100);
  });

  it("defines the canonical elevation scale in strictly ascending order", () => {
    const css = withoutComments(styles["../ui/elevationTokens.css"]);
    const root = css.match(/:root\s*\{([^}]*)\}/)?.[1] ?? "";
    const scale = [...root.matchAll(/--z-([\w-]+)\s*:\s*(\d+)\s*;/g)]
      .map(([, name, value]) => [name, Number(value)]);
    expect(scale).toEqual([
      ["reader-base", 1],
      ["reader-overlay", 10],
      ["floating-pill", 30],
      ["sidebar", 40],
      ["popover", 60],
      ["drawer", 70],
      ["modal-backdrop", 90],
      ["modal", 100],
      ["toast", 120],
      ["transition-curtain", 200],
    ]);
  });

  it("does not increase !important usage in any stylesheet", () => {
    for (const [path, css] of Object.entries(styles)) {
      const actual = withoutComments(css).match(/!\s*important\b/gi)?.length ?? 0;
      expect(actual, path).toBeLessThanOrEqual(IMPORTANT_BUDGET[path] ?? 0);
    }
  });

  it("does not add raw hex colors outside token definitions", () => {
    for (const [path, css] of Object.entries(styles)) {
      const properties = withoutComments(css).replace(/--[\w-]+\s*:[^;{}]+/g, "");
      const actual = properties.match(/#[0-9a-fA-F]{3,8}\b/g)?.length ?? 0;
      expect(actual, path).toBeLessThanOrEqual(RAW_HEX_BUDGET[path] ?? 0);
    }
  });

  it("takes every radius from the radius tokens", () => {
    const literals = Object.entries(styles)
      .filter(([path]) => !RADIUS_EXCEPTIONS.has(path))
      .flatMap(([path, css]) => radiusLiterals(css).map((rule) => `${path}: ${rule}`));
    const inline = Object.entries(sources)
      .flatMap(([path, code]) => [...code.matchAll(/borderRadius\s*:\s*["'`]?\d/g)].map(() => `${path}: inline borderRadius`));
    expect([...literals, ...inline]).toEqual([]);
  });

  it("only reads variables that something defines", () => {
    const defined = new Set<string>();
    for (const text of [...Object.values(styles), ...Object.values(sources)]) {
      for (const match of text.matchAll(/(--[\w-]+)\s*:/g)) defined.add(match[1]);
      for (const match of text.matchAll(/["'`](--[\w-]+)["'`]/g)) defined.add(match[1]);
    }
    const missing = new Set<string>();
    for (const [path, text] of [...Object.entries(styles), ...Object.entries(sources)]) {
      for (const match of text.matchAll(/var\(\s*(--[\w-]+)/g)) {
        if (!defined.has(match[1]) && !RUNTIME_VARIABLES.has(match[1])) missing.add(`${path}: ${match[1]}`);
      }
    }
    expect([...missing]).toEqual([]);
  });

  it("defines shared emphasis highlight tokens and forbids square list/nav/menu highlights", () => {
    const tokensCss = withoutComments(styles["../ui/uiTokens.css"]);
    for (const token of [
      "--ui-highlight-radius",
      "--ui-highlight-inset",
      "--ui-highlight-transition",
      "--ui-highlight-hover",
      "--ui-highlight-press",
      "--ui-highlight-selected",
      "--ui-highlight-selected-accent",
    ]) {
      expect(tokensCss, `missing ${token} in uiTokens.css`).toContain(`${token}:`);
    }

    // Collect every class across all stylesheets that declares a non-zero border-radius.
    const roundedClasses = new Set<string>();
    const roundedElementRules = new Set<string>();
    for (const css of Object.values(styles)) {
      const clean = withoutComments(css);
      for (const [, rawSel, body] of clean.matchAll(/([^{}@]+)\{([^{}]+)\}/g)) {
        if (!/border(?:-[a-z]+)*-radius\s*:\s*(?!0(?:\s|;|px))[^;]+/.test(body)) continue;
        for (const part of rawSel.split(",")) {
          const norm = part.trim().replace(/\s+/g, " ");
          for (const cls of norm.match(/\.[a-zA-Z0-9_-]+/g) ?? []) roundedClasses.add(cls);
          const parentBtn = norm.match(/(\.[a-zA-Z0-9_-]+)\s+(?:>\s*)?(button|a|li)\b/);
          if (parentBtn) roundedElementRules.add(`${parentBtn[1]} ${parentBtn[2]}`);
        }
      }
    }

    // Structural exceptions only: HTML <tr> table rows cannot clip border-radius on <tr> itself.
    const SQUARE_HIGHLIGHT_ALLOWLIST = new Set<string>([".shelf-table-row"]);
    const itemRe = /(item|row|option|result|entry|nav|menu|tab|choice|branch|tree|folder|font|chapter|bookmark|note|picker|shelf)$/i;
    const stateRe = /(:hover|\.active|\.is-active|\.selected|\.is-selected|aria-selected|aria-checked|aria-current|\[data-pressed)/;

    const offenders: string[] = [];
    for (const [path, css] of Object.entries(styles)) {
      const clean = withoutComments(css);
      for (const [, rawSel, body] of clean.matchAll(/([^{}@]+)\{([^{}]+)\}/g)) {
        const bgMatch = body.match(/background(?:-color)?\s*:\s*([^;]+)/);
        if (!bgMatch) continue;
        const bg = bgMatch[1].trim();
        if (/^(?:transparent|none|inherit)$/i.test(bg)) continue;

        for (const part of rawSel.split(",")) {
          const sel = part.trim().replace(/\s+/g, " ");
          if (!stateRe.test(sel) || sel.includes("::before") || sel.includes("::after") || sel.includes("::-webkit-")) {
            continue;
          }
          const classes = sel.match(/\.[a-zA-Z0-9_-]+/g) ?? [];
          const itemClasses = classes.filter(
            (cls) => !/^\.(active|is-active|selected|is-selected|disabled|danger|open|is-open)$/.test(cls) && itemRe.test(cls),
          );
          if (itemClasses.length === 0) continue;
          if (itemClasses.some((cls) => SQUARE_HIGHLIGHT_ALLOWLIST.has(cls))) continue;
          const elemMatch = sel.match(/(\.[a-zA-Z0-9_-]+)\s+(?:>\s*)?(button|a|li)\b/);
          const hasRadius =
            itemClasses.some((cls) => roundedClasses.has(cls)) ||
            (elemMatch ? roundedElementRules.has(`${elemMatch[1]} ${elemMatch[2]}`) : false);
          if (!hasRadius) {
            offenders.push(`${path}: "${sel}" paints highlight background without rounded border-radius (use var(--ui-highlight-radius))`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("forbids transition: all in app UI stylesheets and chapterStyles.ts", () => {
    const offenders: string[] = [];
    for (const [path, css] of Object.entries(styles)) {
      const clean = withoutComments(css);
      for (const match of clean.matchAll(TRANSITION_ALL_RE)) {
        offenders.push(`${path}: ${match[0].trim()}`);
      }
    }
    const chapterStylesPath = "../features/chapter-pipeline/chapterStyles.ts";
    const chapterStyles = sources[chapterStylesPath];
    expect(chapterStyles, chapterStylesPath).toBeDefined();
    for (const match of withoutComments(chapterStyles!).matchAll(TRANSITION_ALL_RE)) {
      offenders.push(`${chapterStylesPath}: ${match[0].trim()}`);
    }
    expect(offenders).toEqual([]);
  });

  it("isolates :hover inside @media (hover: hover) across touch-isolated stylesheets and aligns .font-settings-row", () => {
    // Self-check nested @media and string edge cases in the CSS block scanner.
    expect(findBareHoverSelectors(`
      .bare:hover { color: red; }
      .split:hover, .split:focus-visible { color: blue; }
      @media (hover: hover) {
        .ok:hover { color: green; }
        @media (prefers-reduced-motion: reduce) { .nested-ok:hover { transform: none; } }
      }
      @media (prefers-reduced-motion: reduce) and (hover: hover) { .combined-ok:hover { transform: none; } }
      @media not (hover: hover) { .negated:hover { color: orange; } }
      .url-str { background-image: url("data:image/svg+xml,{:hover}"); }
    `)).toEqual([
      ".bare:hover",
      ".split:hover, .split:focus-visible",
      ".negated:hover",
    ]);

    const offenders: string[] = [];
    for (const path of HOVER_ISOLATED_STYLESHEETS) {
      const css = styles[path];
      expect(css, `missing ${path}`).toBeDefined();
      for (const selector of findBareHoverSelectors(css!)) {
        offenders.push(`${path}: ${selector}`);
      }
    }
    expect(offenders).toEqual([]);

    const panelsCss = withoutComments(styles["../ui/styles/readerPanels.css"]);
    const fontRowBase = panelsCss.match(/\.font-settings-row\s*\{([^}]+)\}/)?.[1] ?? "";
    expect(fontRowBase).toContain("var(--ui-highlight-radius)");
    expect(panelsCss).toMatch(/@media\s*\(\s*hover\s*:\s*hover\s*\)\s*\{\s*\.font-settings-row:hover\s*\{[^}]*var\(--ui-highlight-hover\)/);
  });

  it("keeps .shelf-view.busy non-dimming, hoists tap-highlight to base .app, and gives .ui-btn immediate 0ms active feedback", () => {
    const appCss = withoutComments(styles["../styles.css"]);
    const busyBody = appCss.match(/\.shelf-view\.busy\s*\{([^}]+)\}/)?.[1] ?? "";
    expect(busyBody).toContain("pointer-events: none");
    expect(busyBody).not.toContain("opacity");

    const baseAppBlocks = [...appCss.matchAll(/(?:^|[}\s])\.app\s*\{([^}]+)\}/g)].map((m) => m[1]!).join("\n");
    expect(baseAppBlocks).toContain("-webkit-tap-highlight-color: transparent");

    const controlsCss = withoutComments(styles["../ui/controls/controls.css"]);
    const activeBody = controlsCss.match(/\.ui-btn:active:not\(:disabled\)\s*\{([^}]+)\}/)?.[1] ?? "";
    expect(activeBody).toMatch(/transition-duration\s*:\s*0(?:m?s)?\b/);
  });
});
