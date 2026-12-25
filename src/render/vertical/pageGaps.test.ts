import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import { createServer, type ViteDevServer } from "vite";
const loadNode = (path: string): Promise<any> => import(/* @vite-ignore */ path);

let browser: Browser, server: ViteDevServer, cache: string, url: string;
beforeAll(async () => {
  const fs = await loadNode("node:fs/promises"), os = await loadNode("node:os");
  cache = await fs.mkdtemp(os.tmpdir() + "/vertical-page-gaps-");
  server = await createServer({ configFile: false, root: decodeURIComponent(new URL("../../../", import.meta.url).pathname), cacheDir: cache,
    optimizeDeps: { noDiscovery: true, entries: [] },
    server: { host: "127.0.0.1", port: 0, watch: null }, plugins: [{ name: "fixture",
      configureServer(s) { s.middlewares.use((req, res, next) => {
        if ((req as { url?: string }).url !== "/fixture") return next();
        res.setHeader("Content-Type", "text/html"); res.end("<!doctype html><body></body>");
      }); },
    }] });
  await server.listen(); url = server.resolvedUrls!.local[0];
  browser = await chromium.launch({ headless: true });
});
afterAll(async () => { await browser?.close(); await server?.close(); if (cache) await (await loadNode("node:fs/promises")).rm(cache, { recursive: true, force: true }); });

async function fixture(kind: "text" | "atomic" | "projection") {
  const page = await browser.newPage({ viewport: { width: 384, height: 798 } });
  try {
    await page.goto(`${url}fixture`);
    return await page.evaluate(async (kind) => {
      // Served by Vite, not imported into the Node test realm: real line boxes.
      const load = new Function("path", "return import(path)") as (path: string) => Promise<any>;
      const { VerticalPageGaps } = await load("/src/render/vertical/pageGaps.ts");
      const { buildVisibleTextIndex } = await load("/src/render/textAnchor.ts");
      const { TextProjectionSession } = await load("/src/render/textProjection/session.ts");
      const { compileTextProjection } = await load("/src/render/textProjection/compile.ts");
      document.documentElement.style.cssText = "overflow:hidden";
      document.body.style.cssText = "margin:0;background:#111;color:#eee;overflow:hidden";
      const viewer = document.createElement("div"); document.body.append(viewer);
      viewer.style.cssText = "position:relative;box-sizing:border-box;width:384px;height:798px;padding:42px 32px 68px;writing-mode:vertical-rl;font-size:16px;line-height:1.8;overflow:auto;scrollbar-width:none";
      const text = "天地玄黃宇宙洪荒日月盈昃辰宿列張寒來暑往秋收冬藏閏餘成歲律呂調陽雲騰致雨露結為霜が😀";
      for (let i = 0; i < 30; i++) {
        const p = document.createElement("p"); p.style.cssText = "margin:0 1em 0 0";
        p.textContent = "　" + text.repeat(8); viewer.append(p);
      }
      if (kind === "atomic") {
        const p = viewer.children[8];
        p.innerHTML = (`<ruby>天地<rt>てんち</rt></ruby><span style="text-combine-upright:all">12</span>${"甲".repeat(40)}`).repeat(25);
        const image = document.createElement("img"); image.style.cssText = "width:300px;height:500px";
        image.src = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="500"><rect width="300" height="500" fill="red"/></svg>');
        viewer.children[16].before(image); await image.decode();
      }
      const originalNodes = Array.from(viewer.childNodes).flatMap(p => Array.from(p.childNodes));
      const originalMarkup = viewer.innerHTML;
      const projection = kind === "projection" ? new TextProjectionSession() : null;
      if (projection) await projection.apply(originalNodes.filter(n => n.nodeType === 3),
        await compileTextProjection({ mode: "original", rules: [
          { id: "expand", enabled: true, from: "天地", to: "天與地" },
          { id: "delete", enabled: true, from: "洪", to: "" },
        ] }));
      const before = buildVisibleTextIndex(document, viewer, projection);
      const originalText = before.text;
      const originalSelection = before.originalTextForOffsets(200, 1500);
      const gaps = new VerticalPageGaps();
      const layouts = [];
      // A font and viewport change must start from the same authored nodes.
      for (const [width, font] of [[384, 16], [460, 20]] as const) {
        gaps.dispose(); viewer.scrollLeft = 0;
        viewer.style.width = `${width}px`; viewer.style.fontSize = `${font}px`;
        const result = gaps.apply(viewer, "vertical-rl", width, 32, 32, projection);
        // The production viewport supplies its existing absolute tail spacer
        // so the final short leaf can reach an exact screen offset.
        const tail = document.createElement("div"); tail.setAttribute("data-reader", "tail-spacer");
        tail.setAttribute("aria-hidden", "true");
        tail.style.cssText = `position:absolute;right:${result.pages * width - 1}px;top:0;width:1px;height:1px`;
        viewer.append(tail);
        const index = buildVisibleTextIndex(document, viewer, projection);
        const cuts = [];
        for (let k = 0; k < (result.pages ?? 0); k++) {
          viewer.scrollLeft = -k * width;
          for (const range of index.collectTextRanges(document)) for (const r of Array.from(range.getClientRects()) as DOMRect[]) {
            if (r.width > 0 && r.right > .5 && r.left < width - .5 && (r.left < 31.5 || r.right > width - 31.5)) cuts.push(k);
          }
        }
        layouts.push({ ...result, cuts: Array.from(new Set(cuts)), sameSource: index.text === originalText,
          originalSelection: index.originalTextForOffsets(200, 1500) === originalSelection,
          legacyIndexes: originalNodes.filter(n => n.nodeType === 1).every(n => index.elementIndex(n) === before.elementIndex(n)),
          bodyClip: document.body.style.clipPath });
        tail.remove();
      }
      gaps.dispose();
      if (projection) projection.restore(originalNodes.filter(n => n.nodeType === 3));
      return { layouts, restoredMarkup: viewer.innerHTML === originalMarkup,
        restoredNodes: originalNodes.every(n => viewer.contains(n)), remainingSeams: viewer.querySelectorAll("[data-reader-page-gap]").length };
    }, kind);
  } finally { await page.close(); }
}

describe("vertical reader-owned page seams", () => {
  it("anchors a last page whose only group is narrower than the rounding tolerance", async () => {
    const page = await browser.newPage();
    try {
      await page.goto(`${url}fixture`);
      const result = await page.evaluate(async () => {
        const load = new Function("path", "return import(path)") as (path: string) => Promise<any>;
        const { VerticalPageGaps } = await load("/src/render/vertical/pageGaps.ts");
        const viewer = document.createElement("div");
        viewer.style.cssText = "position:relative;width:100px;height:100px;writing-mode:vertical-rl";
        viewer.innerHTML = '<svg style="width:20px;height:20px"></svg>' +
          '<svg id="tail" style="position:absolute;right:100.125px;width:10px;height:20px;transform:scaleX(.0005);transform-origin:right"></svg>';
        document.body.append(viewer);
        const width = viewer.querySelector("#tail")!.getBoundingClientRect().width;
        return { width, layout: new VerticalPageGaps().apply(viewer, "vertical-rl", 100, 0, 0) };
      });
      expect(result.width).toBeGreaterThan(0);
      expect(result.width).toBeLessThanOrEqual(.01);
      expect(result.layout).toEqual({ kind: "ready", pages: 2, seams: 1 });
    } finally { await page.close(); }
  });

  it.each(["text", "atomic", "projection"] as const)("keeps complete columns, canonical identities and reversible DOM across reflows (%s)", async kind => {
    const result = await fixture(kind);
    for (const layout of result.layouts) {
      expect(layout.kind).toBe("ready"); expect(layout.seams).toBeGreaterThan(0);
      expect(layout.cuts, JSON.stringify(layout)).toEqual([]); expect(layout.sameSource).toBe(true);
      expect(layout.originalSelection).toBe(true); expect(layout.legacyIndexes).toBe(true);
      expect(layout.bodyClip).toBe("");
    }
    expect(result.restoredMarkup).toBe(true); expect(result.restoredNodes).toBe(true);
    expect(result.remainingSeams).toBe(0);
  });

  it("paginates landscape vertical-rl into two-page spreads (見開き) with clean center gutter and handles tight line-height & authored margins", async () => {
    const page = await browser.newPage({ viewport: { width: 1204, height: 753 } });
    try {
      await page.goto(`${url}fixture`);
      const result = await page.evaluate(async () => {
        const load = new Function("path", "return import(path)") as (path: string) => Promise<any>;
        const { VerticalPageGaps } = await load("/src/render/vertical/pageGaps.ts");
        const { buildVisibleTextIndex } = await load("/src/render/textAnchor.ts");
        const { resolveSpreadReadingArea, foldSpreadIntoPages } = await load("/src/render/spreadReadingArea.ts");
        document.documentElement.style.cssText = "overflow:hidden";
        document.body.style.cssText = "margin:0;background:#fff;color:#111;overflow:hidden";
        const viewer = document.createElement("div"); document.body.append(viewer);

        const screenW = 1204, screenH = 753, fontSize = 18;
        const area = resolveSpreadReadingArea({
          availableWidth: screenW, fontSizePx: fontSize, viewerInsetLeft: 0, viewerInsetRight: 0,
        })!;
        const folded = foldSpreadIntoPages(area, { fullWidth: screenW, fontSizePx: fontSize })!;
        const padL = folded.paddingLeftPx, padR = folded.paddingRightPx;
        const leafW = folded.geometry.columnWidth, leafStep = folded.geometry.columnStep;
        const gutterLeft = padL + leafW, gutterRight = screenW - padR - leafW;

        viewer.style.cssText = `position:relative;box-sizing:border-box;width:${screenW}px;height:${screenH}px;padding:36px ${padR}px 72px ${padL}px;writing-mode:vertical-rl;font-size:${fontSize}px;line-height:1.25;overflow:auto;scrollbar-width:none`;
        const sample = "文化祭振替休日明けの学校は、まだ文化祭の熱気と興奮が生徒から抜け切っていないのか、やや浮ついたような雰囲気だった。";
        for (let i = 0; i < 24; i++) {
          const p = document.createElement("p");
          // Include authored wide margin / scene break in the middle of the chapter.
          p.style.cssText = i === 10 ? "margin:0 0 0 180px" : "margin:0 0.6em 0 0";
          p.innerHTML = i === 5
            ? `　<ruby>真昼<rt>まひる</rt></ruby>と<span style="text-combine-upright:all">12</span>月の約束。` + sample.repeat(4)
            : "　" + sample.repeat(5);
          viewer.append(p);
        }
        const img = document.createElement("img");
        img.style.cssText = `max-width:${leafW}px;max-height:540px;width:360px;height:480px;display:block`;
        img.src = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="360" height="480"><rect width="360" height="480" fill="#468"/></svg>');
        viewer.children[14].before(img);
        await img.decode();

        const originalMarkup = viewer.innerHTML;
        const gaps = new VerticalPageGaps();
        const layout = gaps.apply(viewer, "vertical-rl", screenW, padL, padR, null, { width: leafW, step: leafStep });
        const spreadCount = Math.ceil((layout.pages ?? 0) / 2);
        const tail = document.createElement("div"); tail.setAttribute("data-reader", "tail-spacer");
        tail.style.cssText = `position:absolute;right:${spreadCount * screenW - 1}px;top:0;width:1px;height:1px`;
        viewer.append(tail);

        const index = buildVisibleTextIndex(document, viewer);
        const marginCuts: number[] = [];
        const gutterIntrusions: number[] = [];
        const spreadLeafCounts: Array<{ rightLeaf: number; leftLeaf: number }> = [];
        for (let s = 0; s < spreadCount; s++) {
          viewer.scrollLeft = -s * screenW;
          let rightLeaf = 0, leftLeaf = 0;
          for (const range of index.collectTextRanges(document)) {
            for (const r of Array.from(range.getClientRects()) as DOMRect[]) {
              if (r.width <= 0 || r.right <= 0.5 || r.left >= screenW - 0.5) continue;
              if (r.left < padL - 0.75 || r.right > screenW - padR + 0.75) marginCuts.push(s);
              if (r.right > gutterLeft + 0.75 && r.left < gutterRight - 0.75) gutterIntrusions.push(s);
              if (r.left >= gutterRight - 1) rightLeaf++;
              else if (r.right <= gutterLeft + 1) leftLeaf++;
            }
          }
          spreadLeafCounts.push({ rightLeaf, leftLeaf });
        }
        tail.remove();
        gaps.dispose();
        return {
          layout,
          spreadCount,
          leafW: Math.round(leafW),
          gutterWidth: Math.round(gutterRight - gutterLeft),
          marginCuts: Array.from(new Set(marginCuts)),
          gutterIntrusions: Array.from(new Set(gutterIntrusions)),
          spreadLeafCounts,
          restored: viewer.innerHTML === originalMarkup,
        };
      });
      expect(result.layout.kind).toBe("ready");
      expect(result.spreadCount).toBeGreaterThanOrEqual(3);
      expect(result.gutterWidth).toBeGreaterThanOrEqual(80);
      expect(result.marginCuts, JSON.stringify(result)).toEqual([]);
      expect(result.gutterIntrusions, JSON.stringify(result)).toEqual([]);
      // Spread 0 must populate BOTH right leaf and left leaf.
      expect(result.spreadLeafCounts[0].rightLeaf).toBeGreaterThan(0);
      expect(result.spreadLeafCounts[0].leftLeaf).toBeGreaterThan(0);
      expect(result.restored).toBe(true);
    } finally { await page.close(); }
  });

  it("paginates vertical-lr two-page spreads cleanly from left to right", async () => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 640 } });
    try {
      await page.goto(`${url}fixture`);
      const result = await page.evaluate(async () => {
        const load = new Function("path", "return import(path)") as (path: string) => Promise<any>;
        const { VerticalPageGaps } = await load("/src/render/vertical/pageGaps.ts");
        const { buildVisibleTextIndex } = await load("/src/render/textAnchor.ts");
        document.documentElement.style.cssText = "overflow:hidden";
        document.body.style.cssText = "margin:0;overflow:hidden";
        const viewer = document.createElement("div"); document.body.append(viewer);
        const screenW = 1000, padL = 50, padR = 50, leafW = 400, leafStep = 500;
        viewer.style.cssText = `position:relative;box-sizing:border-box;width:${screenW}px;height:640px;padding:36px ${padR}px 64px ${padL}px;writing-mode:vertical-lr;font-size:18px;line-height:1.6;overflow:auto;scrollbar-width:none`;
        const sample = "天地玄黃宇宙洪荒日月盈昃辰宿列張寒來暑往秋收冬藏閏餘成歲律呂調陽。";
        for (let i = 0; i < 16; i++) {
          const p = document.createElement("p"); p.style.cssText = "margin:0 0 0 0.8em";
          p.textContent = sample.repeat(4); viewer.append(p);
        }
        const gaps = new VerticalPageGaps();
        const layout = gaps.apply(viewer, "vertical-lr", screenW, padL, padR, null, { width: leafW, step: leafStep });
        const spreadCount = Math.ceil((layout.pages ?? 0) / 2);
        const tail = document.createElement("div"); tail.setAttribute("data-reader", "tail-spacer");
        tail.style.cssText = `position:absolute;left:${spreadCount * screenW - 1}px;top:0;width:1px;height:1px`;
        viewer.append(tail);
        const index = buildVisibleTextIndex(document, viewer);
        const cuts: number[] = [];
        for (let s = 0; s < spreadCount; s++) {
          viewer.scrollLeft = s * screenW;
          for (const range of index.collectTextRanges(document)) {
            for (const r of Array.from(range.getClientRects()) as DOMRect[]) {
              if (r.width <= 0 || r.right <= 0.5 || r.left >= screenW - 0.5) continue;
              if (r.left < padL - 0.75 || r.right > screenW - padR + 0.75) cuts.push(s);
              if (r.right > padL + leafW + 0.75 && r.left < screenW - padR - leafW - 0.75) cuts.push(s);
            }
          }
        }
        tail.remove(); gaps.dispose();
        return { layout, spreadCount, cuts: Array.from(new Set(cuts)) };
      });
      expect(result.layout.kind).toBe("ready");
      expect(result.spreadCount).toBeGreaterThanOrEqual(2);
      expect(result.cuts, JSON.stringify(result)).toEqual([]);
    } finally { await page.close(); }
  });
});
