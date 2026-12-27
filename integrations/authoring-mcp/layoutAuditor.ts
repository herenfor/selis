/**
 * Real Chromium + SeLis Reader layout auditor and visual page preview renderer.
 *
 * Boots a reusable ephemeral HTTP server serving SeLis's built frontend (`dist/core`)
 * and a single headless Playwright Chromium instance for the lifetime of the MCP
 * session, allowing upstream EPUB/translation/repair Agents to:
 * - Verify environment readiness via `healthCheck()`;
 * - Run true layout geometry & WCAG dark-mode contrast audits inside SeLis's real paginator;
 * - Capture real PNG page previews returned directly to multimodal Agents.
 */
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { chromium, type Browser, type Page } from "playwright";

export type ViewportPreset = "phone" | "tablet-spread" | "desktop-spread";
export type ReaderThemePreset = "light" | "sepia" | "gray" | "night";
export type ReaderModePreset = "single" | "spread";

export interface LayoutAuditOptions {
  readonly epubPath: string;
  readonly chapter?: number;
  readonly page?: number;
  readonly viewport?: ViewportPreset;
  readonly theme?: ReaderThemePreset;
  readonly mode?: ReaderModePreset;
}

export interface LayoutAuditReport {
  readonly epubPath: string;
  readonly viewport: { readonly preset: ViewportPreset; readonly width: number; readonly height: number };
  readonly theme: ReaderThemePreset;
  readonly mode: ReaderModePreset;
  readonly chapterIndex: number;
  readonly pageNumber: number;
  readonly pageCount: number | null;
  readonly footerLabel: string;
  readonly ok: boolean;
  readonly metrics: {
    readonly overflowingElements: number;
    readonly overflowSamples: readonly string[];
    readonly brokenImages: number;
    readonly brokenImageSrcs: readonly string[];
    readonly lowContrastSamples: readonly { readonly text: string; readonly color: string; readonly background: string; readonly ratio: number }[];
    readonly brightBoxesInDarkTheme: readonly { readonly tag: string; readonly text: string; readonly background: string }[];
    readonly isBlankPage: boolean;
    readonly loadedFonts: readonly string[];
  };
}

export interface PagePreviewResult {
  readonly epubPath: string;
  readonly savedPath: string;
  readonly pngBase64: string;
  readonly width: number;
  readonly height: number;
  readonly viewport: ViewportPreset;
  readonly theme: ReaderThemePreset;
  readonly mode: ReaderModePreset;
  readonly chapterIndex: number;
  readonly pageNumber: number;
  readonly pageCount: number | null;
  readonly footerLabel: string;
}

export interface HealthCheckReport {
  readonly ok: boolean;
  readonly distCoreDir: string;
  readonly distCoreBuilt: boolean;
  readonly chromiumExecutable: string | null;
  readonly chromiumAvailable: boolean;
  readonly hints: readonly string[];
}

const VIEWPORTS: Record<ViewportPreset, { width: number; height: number; defaultMode: ReaderModePreset; mobile: boolean }> = {
  phone: { width: 390, height: 844, defaultMode: "single", mobile: true },
  "tablet-spread": { width: 1180, height: 820, defaultMode: "spread", mobile: false },
  "desktop-spread": { width: 1440, height: 900, defaultMode: "spread", mobile: false },
};

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".bcmap": "application/octet-stream",
};

const THEME_BUTTON_LABELS: Record<ReaderThemePreset, RegExp> = {
  light: /白底|Light/i,
  sepia: /羊皮纸|Sepia/i,
  gray: /深灰|Gray/i,
  night: /暗夜|Night/i,
};

function parsePageCount(footerLabel: string): number | null {
  const match = /\b\d+\s*\/\s*(\d+)\b/.exec(footerLabel);
  if (!match) return null;
  const total = Number(match[1]);
  return Number.isFinite(total) && total > 0 ? total : null;
}

export class SeLisLayoutSession {
  private readonly distDir: string;
  private server: Server | null = null;
  private port = 0;
  private browser: Browser | null = null;

  constructor(repoRoot: string) {
    this.distDir = resolve(repoRoot, "dist/core");
  }

  healthCheck(): HealthCheckReport {
    const distCoreBuilt = existsSync(join(this.distDir, "index.html"));
    let chromiumExecutable: string | null = null;
    let chromiumAvailable = false;
    try {
      const exe = chromium.executablePath();
      chromiumExecutable = exe || null;
      chromiumAvailable = Boolean(exe && existsSync(exe));
    } catch {
      chromiumExecutable = null;
      chromiumAvailable = false;
    }
    const hints: string[] = [];
    if (!distCoreBuilt) {
      hints.push('Run "pnpm build:core" in the SeLis repository root to build dist/core before using audit_layout or render_page_preview.');
    }
    if (!chromiumAvailable) {
      hints.push('Playwright Chromium binary not found. Run "pnpm exec playwright install chromium".');
    }
    return {
      ok: distCoreBuilt && chromiumAvailable,
      distCoreDir: this.distDir,
      distCoreBuilt,
      chromiumExecutable,
      chromiumAvailable,
      hints,
    };
  }

  private async ensureReady(): Promise<void> {
    if (!existsSync(join(this.distDir, "index.html"))) {
      throw new Error(
        `Built frontend not found at ${this.distDir}. Run "pnpm build:core" once before using layout audit or visual preview tools.`,
      );
    }
    if (!this.server) {
      await new Promise<void>((resolveReady, rejectReady) => {
        const srv = createServer((req, res) => {
          const urlPath = (req.url || "/").split("?")[0];
          const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
          const full = resolve(this.distDir, rel);
          if (!full.startsWith(this.distDir) || !existsSync(full) || !statSync(full).isFile()) {
            res.writeHead(404);
            res.end("Not Found");
            return;
          }
          const mime = MIME_TYPES[extname(full).toLowerCase()] ?? "application/octet-stream";
          res.writeHead(200, { "Content-Type": mime });
          res.end(readFileSync(full));
        });
        srv.on("error", rejectReady);
        srv.listen(0, "127.0.0.1", () => {
          const addr = srv.address();
          this.port = typeof addr === "object" && addr ? addr.port : 0;
          this.server = srv;
          resolveReady();
        });
      });
    }
    if (!this.browser) {
      this.browser = await chromium.launch({ headless: true });
    }
  }

  async dispose(): Promise<void> {
    if (this.browser) {
      await this.browser.close().catch(() => undefined);
      this.browser = null;
    }
    if (this.server) {
      await new Promise<void>((r) => this.server!.close(() => r()));
      this.server = null;
    }
  }

  private async collectFailureDiagnostics(
    page: Page,
    consoleErrors: readonly string[],
    httpErrors: readonly string[],
  ): Promise<string> {
    let url = "";
    let domSummary = "";
    try {
      url = page.url();
      domSummary = (await page.evaluate(`(() => {
        const cards = document.querySelectorAll(".shelf-card").length;
        const iframes = document.querySelectorAll("iframe").length;
        const alerts = Array.from(document.querySelectorAll('[role="alert"], [role="status"]'))
          .map(e => (e.textContent || "").trim())
          .filter(Boolean)
          .slice(0, 4);
        const body = (document.body?.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 220);
        return JSON.stringify({ shelfCards: cards, iframes, alerts, bodySample: body });
      })()`)) as string;
    } catch {
      domSummary = "(page closed or inaccessible)";
    }
    const parts = [
      `url=${url}`,
      `dom=${domSummary}`,
      consoleErrors.length ? `consoleErrors=${JSON.stringify(consoleErrors.slice(0, 6))}` : "consoleErrors=[]",
      httpErrors.length ? `httpErrors=${JSON.stringify(httpErrors.slice(0, 6))}` : "httpErrors=[]",
    ];
    return parts.join(" | ");
  }

  private async openInReader(opts: LayoutAuditOptions) {
    const absEpub = resolve(opts.epubPath);
    if (!existsSync(absEpub)) {
      throw new Error(`EPUB file not found: ${absEpub}`);
    }
    await this.ensureReady();
    const preset: ViewportPreset = opts.viewport ?? "desktop-spread";
    const vp = VIEWPORTS[preset] ?? VIEWPORTS["desktop-spread"];
    const theme: ReaderThemePreset = opts.theme ?? "light";
    const mode: ReaderModePreset = opts.mode ?? vp.defaultMode;
    const chapterIndex = Math.max(0, Math.floor(opts.chapter ?? 0));
    const pageNumber = Math.max(1, Math.floor(opts.page ?? 1));

    const ctx = await this.browser!.newContext({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: vp.mobile ? 2 : 1.5,
      hasTouch: vp.mobile,
      isMobile: vp.mobile,
      locale: "zh-CN",
    });

    const page = await ctx.newPage();
    const consoleErrors: string[] = [];
    const httpErrors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") consoleErrors.push(m.text());
    });
    page.on("pageerror", (err) => consoleErrors.push(`pageerror: ${err.message}`));
    page.on("response", (res) => {
      if (res.status() >= 400) httpErrors.push(`${res.status()} ${res.url()}`);
    });

    try {
      await page.goto(`http://127.0.0.1:${this.port}/`, { waitUntil: "networkidle" });
      await page.waitForTimeout(350);

      // Dismiss What's New dialog if shown
      const wn = page.locator(".whats-new-layer button").first();
      if (await wn.count()) await wn.click().catch(() => undefined);
      await page.waitForTimeout(150);

      // Explicitly target the book file importer (accept includes ".epub"),
      // avoiding any other file input (such as extension pack .zip inputs).
      const bookInput = page.locator('input[type="file"][accept*=".epub"]').first();
      await bookInput.waitFor({ state: "attached", timeout: 10000 });
      await bookInput.setInputFiles(absEpub);
      await page.waitForSelector(".shelf-card", { timeout: 25000 });
      await page.waitForTimeout(500);

      // Open book
      await page.locator(".shelf-card").first().click();
      await page.waitForSelector("iframe", { timeout: 20000 });
      await page.waitForTimeout(900);

      // Apply theme & reading mode via Aa popover cleanly
      if (vp.mobile) {
        await page.touchscreen.tap(Math.round(vp.width / 2), Math.round(vp.height / 2));
        await page.waitForTimeout(380);
        const aaBtn = page.locator("button").filter({ hasText: /排版|Aa|外观/ }).last();
        if (await aaBtn.count()) {
          await aaBtn.click();
          await page.waitForTimeout(380);
        }
      } else {
        await page.mouse.move(Math.round(vp.width / 2), 10);
        await page.waitForTimeout(300);
        const aaBtn = page.locator(".titlebar-appearance-btn, button:has(.titlebar-aa-text)").first();
        if (await aaBtn.count()) {
          await aaBtn.click();
          await page.waitForTimeout(350);
        }
      }

      const themeBtn = page.locator(".aa-popover:not(.is-warm) button").filter({ hasText: THEME_BUTTON_LABELS[theme] }).first();
      if (await themeBtn.count()) {
        await themeBtn.click();
        await page.waitForTimeout(300);
      }
      if (!vp.mobile) {
        const modeBtn = page.locator(".aa-popover:not(.is-warm) button").filter({ hasText: mode === "spread" ? /^双页$/ : /^单页$/ }).first();
        if (await modeBtn.count()) {
          await modeBtn.click();
          await page.waitForTimeout(320);
        }
      }
      await page.keyboard.press("Escape");
      await page.waitForTimeout(320);

      // Jump to requested chapter via TOC if chapterIndex > 0
      if (chapterIndex > 0) {
        if (vp.mobile) {
          const tocBtn = page.locator("button").filter({ hasText: /导览|目录/ }).first();
          if (await tocBtn.count()) await tocBtn.click();
        } else {
          await page.mouse.move(Math.round(vp.width / 2), 10);
          await page.waitForTimeout(200);
          await page.locator(".titlebar-toc-btn").first().click();
        }
        await page.waitForTimeout(350);
        const tocItems = page.locator(".sidebar-drawer .sidebar-toc-item:not(.disabled)");
        const count = await tocItems.count();
        if (count > 0) {
          await tocItems.nth(Math.min(chapterIndex, count - 1)).click();
          await page.waitForTimeout(700);
        }
        await page.keyboard.press("Escape");
        await page.waitForTimeout(300);
      }

      // Turn to requested page (> 1)
      for (let p = 1; p < pageNumber; p++) {
        await page.keyboard.press("ArrowRight");
        await page.waitForTimeout(320);
      }

      // Move cursor / dismiss mobile chrome so preview captures clean reading canvas
      if (vp.mobile) {
        const toolsVisible = await page.evaluate(() => document.querySelector(".app")?.getAttribute("data-tools-visible"));
        if (toolsVisible === "true") {
          await page.touchscreen.tap(Math.round(vp.width / 2), Math.round(vp.height / 2));
          await page.waitForTimeout(300);
        }
      } else {
        await page.mouse.move(24, Math.round(vp.height / 2));
      }
      await page.waitForTimeout(450);

      return { ctx, page, preset, vp, theme, mode, chapterIndex, pageNumber };
    } catch (err) {
      const diag = await this.collectFailureDiagnostics(page, consoleErrors, httpErrors);
      await ctx.close().catch(() => undefined);
      const baseMsg = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to open EPUB in SeLis reader (${opts.epubPath}): ${baseMsg}\nDiagnostics: ${diag}`);
    }
  }

  async auditLayout(opts: LayoutAuditOptions): Promise<LayoutAuditReport> {
    const { ctx, page, preset, vp, theme, mode, chapterIndex, pageNumber } = await this.openInReader(opts);
    try {
      const footerLabel = await page.evaluate(() => {
        const el = document.querySelector(".whisper-footer, .reader-footer, .whisper-pill");
        return el?.textContent?.replace(/\s+/g, " ").trim() ?? "";
      });

      // Probe the active visible reader iframe for layout overflow, broken images, blank page, and WCAG contrast.
      // Evaluated as a plain script string so esbuild/tsx `keepNames` helper (`__name`) is never injected into the browser context.
      const metrics = (await page.evaluate(`(() => {
        const iframes = Array.from(document.querySelectorAll("iframe"));
        let bestDoc = null;
        let bestFrame = null;
        for (const f of iframes) {
          const r = f.getBoundingClientRect();
          if (r.width > 120 && r.height > 120 && f.contentDocument && f.contentDocument.body) {
            bestDoc = f.contentDocument;
            bestFrame = f;
            break;
          }
        }
        if (!bestDoc || !bestFrame) {
          return {
            overflowingElements: 0,
            overflowSamples: [],
            brokenImages: 0,
            brokenImageSrcs: [],
            lowContrastSamples: [],
            brightBoxesInDarkTheme: [],
            isBlankPage: true,
            loadedFonts: [],
          };
        }

        const win = bestDoc.defaultView;
        const frameRect = bestFrame.getBoundingClientRect();
        const pageRight = frameRect.width + 2;

        const brokenImageSrcs = [];
        for (const img of Array.from(bestDoc.querySelectorAll("img"))) {
          if (img.complete && img.naturalWidth === 0) {
            brokenImageSrcs.push(img.getAttribute("src") || "(empty)");
          }
        }

        const overflowSamples = [];
        for (const el of Array.from(bestDoc.querySelectorAll("table, pre, img, div, p"))) {
          const cs = win.getComputedStyle(el);
          if (cs.display === "none" || cs.visibility === "hidden") continue;
          const r = el.getBoundingClientRect();
          if (r.width > pageRight && overflowSamples.length < 8) {
            overflowSamples.push(el.tagName.toLowerCase() + ": width=" + Math.round(r.width) + "px > viewport=" + Math.round(frameRect.width) + "px");
          }
        }

        function parseRgb(str) {
          const m = /rgba?\\(\\s*([\\d.]+)\\s*,\\s*([\\d.]+)\\s*,\\s*([\\d.]+)(?:\\s*,\\s*([\\d.]+))?\\s*\\)/.exec(str);
          if (!m) return null;
          return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
        }
        function lum(r, g, b) {
          const c = [r, g, b].map(function (v) {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
          });
          return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
        }
        function contrast(a, b) {
          const l1 = lum(a[0], a[1], a[2]);
          const l2 = lum(b[0], b[1], b[2]);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        }
        function effectiveBg(el) {
          let cur = el;
          while (cur) {
            const bg = parseRgb(win.getComputedStyle(cur).backgroundColor);
            if (bg && bg[3] > 0.1) return [bg[0], bg[1], bg[2]];
            cur = cur.parentElement;
          }
          const outerCandidates = [
            document.querySelector(".reader-stage"),
            document.querySelector(".app"),
            document.body,
          ];
          for (const cand of outerCandidates) {
            if (!cand) continue;
            const bg = parseRgb(getComputedStyle(cand).backgroundColor);
            if (bg && bg[3] > 0.1) return [bg[0], bg[1], bg[2]];
          }
          return [255, 255, 255];
        }

        const isDarkTheme = ${JSON.stringify(theme === "night" || theme === "gray")};
        const lowContrastSamples = [];
        const brightBoxesInDarkTheme = [];
        let visibleTextLen = 0;
        for (const el of Array.from(bestDoc.querySelectorAll("p, h1, h2, h3, li, blockquote, td, th"))) {
          const txt = (el.textContent || "").trim();
          if (!txt) continue;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          visibleTextLen += txt.length;
          const fg = parseRgb(win.getComputedStyle(el).color);
          const ownBg = parseRgb(win.getComputedStyle(el).backgroundColor);
          if (isDarkTheme && ownBg && ownBg[3] > 0.3 && lum(ownBg[0], ownBg[1], ownBg[2]) > 0.72 && brightBoxesInDarkTheme.length < 6) {
            brightBoxesInDarkTheme.push({
              tag: el.tagName.toLowerCase(),
              text: txt.slice(0, 40),
              background: "rgb(" + ownBg[0] + "," + ownBg[1] + "," + ownBg[2] + ")",
            });
          }
          const bg = effectiveBg(el);
          if (fg) {
            const ratio = Math.round(contrast([fg[0], fg[1], fg[2]], bg) * 100) / 100;
            if (ratio < 3.0 && lowContrastSamples.length < 6) {
              lowContrastSamples.push({
                text: txt.slice(0, 48),
                color: "rgb(" + fg[0] + "," + fg[1] + "," + fg[2] + ")",
                background: "rgb(" + bg[0] + "," + bg[1] + "," + bg[2] + ")",
                ratio: ratio,
              });
            }
          }
        }

        const hasVisibleImages = Array.from(bestDoc.querySelectorAll("img, svg")).some(function (el) {
          const r = el.getBoundingClientRect();
          return r.width > 16 && r.height > 16;
        });

        const loadedFonts = Array.from(bestDoc.fonts || [])
          .filter(function (f) { return f.status === "loaded"; })
          .map(function (f) { return f.family; });

        return {
          overflowingElements: overflowSamples.length,
          overflowSamples: overflowSamples,
          brokenImages: brokenImageSrcs.length,
          brokenImageSrcs: brokenImageSrcs,
          lowContrastSamples: lowContrastSamples,
          brightBoxesInDarkTheme: brightBoxesInDarkTheme,
          isBlankPage: visibleTextLen === 0 && !hasVisibleImages,
          loadedFonts: Array.from(new Set(loadedFonts)),
        };
      })()`)) as LayoutAuditReport["metrics"];

      const ok =
        metrics.overflowingElements === 0 &&
        metrics.brokenImages === 0 &&
        metrics.lowContrastSamples.length === 0 &&
        metrics.brightBoxesInDarkTheme.length === 0 &&
        !metrics.isBlankPage;

      return {
        epubPath: opts.epubPath,
        viewport: { preset, width: vp.width, height: vp.height },
        theme,
        mode,
        chapterIndex,
        pageNumber,
        pageCount: parsePageCount(footerLabel),
        footerLabel,
        ok,
        metrics,
      };
    } finally {
      await ctx.close();
    }
  }

  async renderPagePreview(opts: LayoutAuditOptions & { readonly outputPath?: string }): Promise<PagePreviewResult> {
    const { ctx, page, preset, vp, theme, mode, chapterIndex, pageNumber } = await this.openInReader(opts);
    try {
      const outDir = join(tmpdir(), "selis-authoring-previews");
      mkdirSync(outDir, { recursive: true });
      const savedPath = opts.outputPath
        ? resolve(opts.outputPath)
        : join(outDir, `preview-${preset}-${theme}-ch${chapterIndex}-p${pageNumber}-${Date.now()}.png`);
      const pngBuffer = await page.screenshot({ path: savedPath, type: "png" });
      const footerLabel = await page.evaluate(() => {
        const el = document.querySelector(".whisper-footer, .reader-footer, .whisper-pill");
        return el?.textContent?.replace(/\s+/g, " ").trim() ?? "";
      });
      return {
        epubPath: opts.epubPath,
        savedPath,
        pngBase64: pngBuffer.toString("base64"),
        width: vp.width,
        height: vp.height,
        viewport: preset,
        theme,
        mode,
        chapterIndex,
        pageNumber,
        pageCount: parsePageCount(footerLabel),
        footerLabel,
      };
    } finally {
      await ctx.close();
    }
  }
}
