import { parseHTML } from "linkedom";
import { describe, expect, it, vi } from "vitest";
import type { Book } from "../../core/types";
import { ChapterDependencies } from "../../render/chapterDependencies";
import { sanitizeChapter } from "../../render/sanitize";
import { DEFAULT_SETTINGS } from "../../render/settings";
import { OwnedStylesheetUrls, StylesheetCache } from "../../render/stylesheetCache";
import { buildVisibleTextIndex, collectVisibleTextNodes } from "../../render/textAnchor";
import { projectFootnoteDisplayFromPrecomputed } from "../../render/textProjection/footnoteProjection";
import { TextProjectionSession } from "../../render/textProjection/session";
import { createChapterCountJob, type IdleScheduler } from "../../ui/chapterCountJob";
import {
  ChapterPipelineClient,
  ChapterPipelineRuntime,
  countStructuralMarkup,
  isStrictXmlWellFormed,
  type ChapterPipelineRequest,
  type ChapterPipelineResponse,
  type ChapterPipelineWorkerLike,
} from "./index";

function createInMemoryWorkerHarness(options: {
  manualFlush?: boolean;
} = {}) {
  const runtime = new ChapterPipelineRuntime();
  const messageListeners = new Set<(event: { data: ChapterPipelineResponse }) => void>();
  const errorListeners = new Set<(event: { message?: string; error?: unknown }) => void>();
  const sent: ChapterPipelineRequest[] = [];
  const pendingFlushes: Array<() => Promise<void>> = [];
  let terminated = false;

  const worker: ChapterPipelineWorkerLike = {
    postMessage(message: ChapterPipelineRequest) {
      sent.push(message);
      const execute = async () => {
        const response = await runtime.handle(message);
        if (!response || terminated) return;
        for (const listener of messageListeners) listener({ data: response });
      };
      if (options.manualFlush && message.type !== "cancel" && message.type !== "evict-book") {
        pendingFlushes.push(execute);
      } else {
        void Promise.resolve().then(execute);
      }
    },
    addEventListener(type, listener) {
      if (type === "message") {
        messageListeners.add(listener as (event: { data: ChapterPipelineResponse }) => void);
      } else {
        errorListeners.add(listener as (event: { message?: string; error?: unknown }) => void);
      }
    },
    terminate() {
      terminated = true;
    },
  };

  return {
    worker,
    sent,
    pendingFlushes,
    triggerError(message = "worker crashed") {
      for (const listener of errorListeners) listener({ message });
    },
    async flushNext() {
      const next = pendingFlushes.shift();
      if (next) await next();
    },
    async flushAll() {
      while (pendingFlushes.length > 0) {
        const next = pendingFlushes.shift();
        if (next) await next();
      }
    },
  };
}

describe("chapter-pipeline parse5 AST & strict XML checks", () => {
  it("validates strict XML well-formedness accurately", () => {
    expect(
      isStrictXmlWellFormed(
        `<?xml version="1.0" encoding="utf-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml"><head><style>.a>.b{content:"&lt;/style&gt;"}</style></head><body><p>ok<br/><img src="a.png"/></p></body></html>`,
      ),
    ).toBe(true);
    // Duplicate attribute fails strict XML.
    expect(isStrictXmlWellFormed(`<html><body><p id="a" id="b">dup</p></body></html>`)).toBe(false);
    // Unclosed void tag fails strict XML.
    expect(isStrictXmlWellFormed(`<html><body><p>a<br>b</p></body></html>`)).toBe(false);
    // Mismatched tags fail strict XML.
    expect(isStrictXmlWellFormed(`<html><body><p><b>text</p></b></body></html>`)).toBe(false);
    // Bare ampersand fails strict XML.
    expect(isStrictXmlWellFormed(`<html><body><p>a & b</p></body></html>`)).toBe(false);
  });

  it("matches structural chapter counting rules including exclusions, surrogate pairs, and SVG media", () => {
    const html = `
      <html>
        <head><title>不计入标题</title><script src="a.js"/><style>body{color:red}</style></head>
        <body>
          <p>甲😀乙</p>
          <p hidden>隐藏文字</p>
          <p aria-hidden="true">辅助隐藏</p>
          <aside epub:type="footnote"><p>脚注文字</p></aside>
          <note><aside>弹注文字</aside></note>
          <span/>丙
        </body>
      </html>`;
    // Non-whitespace visible code points: 甲, 😀, 乙, 丙 = 4.
    expect(countStructuralMarkup(html)).toBe(4);

    // Media-only chapter: <svg><image/></svg> counts as 1 media unit (1000).
    const mediaOnly = `<html><body><svg viewBox="0 0 10 10"><image xlink:href="p.png"/></svg></body></html>`;
    expect(countStructuralMarkup(mediaOnly)).toBe(1000);
  });
});

describe("chapter-pipeline Worker 4-in-1 AST reuse & stylesheet caching", () => {
  it("sanitizes the reused Worker AST and keeps legacy background and SVG image dependencies", async () => {
    const harness = createInMemoryWorkerHarness();
    const client = new ChapterPipelineClient({ workerFactory: () => harness.worker });
    const path = "Text/chapter.xhtml";
    const html = `<html><head><title></title><style>.box { &amp;:hover { color: red } }</style></head>
      <body background="bg.png"><p><a id="p1"></a><a href="j&#x09;avascript:blocked">Link</a></p>
      <noembed><!--<img onerror=1>--></noembed><svg><filter><feImage href="shape.svg#item"/></filter>
        <use href="shape.svg#item"/><set attributeName="href"/></svg><!--end--></body></html>`;

    try {
      const worker = { client, bookSessionId: "sanitizer-worker" };
      const analysis = await client.analyzeChapter({ ...worker, path, html, strictXml: false });
      const dependencies = new Set(analysis.refs.map(ref => `Text/${ref.href.split("#")[0]}`));
      const result = await sanitizeChapter(html, {
        basePath: path, strictXml: false, urlFor: path => `blob:test/${path}`, settings: DEFAULT_SETTINGS,
        workerPipeline: { ...worker, dependencies },
      });
      expect(dependencies).toEqual(new Set(["Text/bg.png", "Text/shape.svg"]));
      expect(harness.sent.map(message => message.type)).toEqual(["analyze", "sanitize"]);
      expect(result.html).toContain("<title></title>");
      expect(result.html).toContain('<a id="p1"></a>');
      expect(result.html).toContain(".box { &:hover");
      expect(result.html).toContain('background="blob:test/Text/bg.png"');
      expect(result.html).toContain('<feImage href="blob:test/Text/shape.svg#item"></feImage>');
      expect(result.html).not.toMatch(/<!--|<noembed|onerror|<set\b|javascript:/i);
    } finally {
      client.dispose();
    }
  });

  it("analyzes, sanitizes (reusing AST + adopting CSS into StylesheetCache), and counts via Worker", async () => {
    const harness = createInMemoryWorkerHarness();
    const client = new ChapterPipelineClient({ workerFactory: () => harness.worker });
    const bookSessionId = "book-test-1";
    const chapterPath = "OEBPS/Text/ch1.xhtml";
    const cssPath = "OEBPS/Styles/main.css";
    const html = `<html xmlns="http://www.w3.org/1999/xhtml"><head>
      <link rel="stylesheet" href="../Styles/main.css"/>
    </head><body>
      <p class="box">阅读器正文</p>
      <img src="../Images/pic.png"/>
    </body></html>`;
    const cssText = `@font-face{font-family:"Used";src:url(../Fonts/used.ttf)}
      @font-face{font-family:"Unused";src:url(../Fonts/unused.ttf)}
      p.box{font-family:"Used";width:80%;background:url(../Images/bg.png)}`;

    const texts = new Map<string, string>([
      [chapterPath, html],
      [cssPath, cssText],
    ]);
    const resources = new Map(
      [chapterPath, cssPath, "OEBPS/Images/pic.png", "OEBPS/Images/bg.png", "OEBPS/Fonts/used.ttf", "OEBPS/Fonts/unused.ttf"].map(
        (p) => [p, { path: p, mediaType: "", data: new Uint8Array(4), loaded: true }],
      ),
    );
    const book = { version: 2, resources } as unknown as Book;
    const deps = new ChapterDependencies(book, (p) => texts.get(p), {
      bookSessionId,
      pipeline: client,
    });

    const collected = await deps.collect(chapterPath);
    expect(collected.has("OEBPS/Fonts/used.ttf")).toBe(true);
    expect(collected.has("OEBPS/Fonts/unused.ttf")).toBe(false);
    expect(deps.structuralCount(chapterPath)).toBe(5);
    expect(harness.sent.map((m) => m.type)).toEqual(["analyze"]);

    const urlFor = (p: string) => (resources.has(p) ? `blob:res/${p}` : undefined);
    const cache = new StylesheetCache((p) => texts.get(p), urlFor);
    const owner = new OwnedStylesheetUrls();
    const closure = deps.knownClosure(chapterPath)!;

    const first = await sanitizeChapter(html, {
      basePath: chapterPath,
      strictXml: true,
      urlFor,
      getText: (p) => texts.get(p),
      settings: DEFAULT_SETTINGS,
      workerPipeline: {
        client,
        bookSessionId,
        dependencies: closure.dependencies,
        stylesheets: closure.stylesheets,
        peekStylesheet: (p) => {
          const lease = cache.peek(p);
          return lease ? owner.share(lease) : undefined;
        },
        storeStylesheet: (p, rewritten) => {
          const lease = cache.store(p, rewritten);
          return lease ? owner.share(lease) : undefined;
        },
      },
    });

    expect(first.downgraded).toBe(false);
    expect(first.structuralCount).toBe(5);
    expect(first.html).toContain('src="blob:res/OEBPS/Images/pic.png"');
    // Stylesheet was rewritten in Worker and adopted into main-thread StylesheetCache.
    expect(cache.stats.entries).toBe(1);
    const sharedLease = cache.peek(cssPath)!;
    expect(first.html).toContain(`href="${sharedLease.url}"`);
    const cachedCssContent = await (await fetch(sharedLease.url)).text();
    expect(cachedCssContent).toContain('url("blob:res/OEBPS/Images/bg.png")');
    expect(cachedCssContent).toContain("min(80%, 32rem)");
    sharedLease.release();

    // Second sanitize hits StylesheetCache via peek and sends cached URL to Worker.
    const second = await sanitizeChapter(html, {
      basePath: chapterPath,
      strictXml: true,
      urlFor,
      getText: (p) => texts.get(p),
      settings: DEFAULT_SETTINGS,
      workerPipeline: {
        client,
        bookSessionId,
        dependencies: closure.dependencies,
        stylesheets: closure.stylesheets,
        peekStylesheet: (p) => {
          const lease = cache.peek(p);
          return lease ? owner.share(lease) : undefined;
        },
        storeStylesheet: (p, rewritten) => {
          const lease = cache.store(p, rewritten);
          return lease ? owner.share(lease) : undefined;
        },
      },
    });
    expect(second.html).toContain(`href="${sharedLease.url}"`);

    // Background count-batch hits Worker's countCache even without re-sending HTML.
    const batch = await client.countBatch({
      bookSessionId,
      items: [{ index: 0, path: chapterPath }],
    });
    expect(batch).toEqual([{ index: 0, value: 5 }]);

    client.evictBook(bookSessionId);
    expect(harness.sent.some((m) => m.type === "evict-book")).toBe(true);
    owner.revokeAll();
    cache.clear();
    client.dispose();
  });
});

describe("chapter-pipeline precomputed text projection & anchor integrity", () => {
  it("keeps HTML canonical unmutated, hydrates TextProjectionSession, preserves deletion/multi-stage/split anchors and footnotes", async () => {
    const harness = createInMemoryWorkerHarness();
    const client = new ChapterPipelineClient({ workerFactory: () => harness.worker });
    const html = `<html><body>
      <p id="p1">甲删乙丙AB</p>
      <p id="p2">原文不变</p>
      <code>甲删乙</code>
      <aside id="fn1" epub:type="footnote"><p>脚注甲删乙</p></aside>
    </body></html>`;

    // Two-stage style rule test: deletion + non-identity replacement
    const preferences = {
      mode: "original" as const,
      rules: [
        { id: "r1", from: "删", to: "", enabled: true },
        { id: "r2", from: "AB", to: "XYZ", enabled: true },
      ],
    };

    const sanitized = await sanitizeChapter(html, {
      basePath: "OEBPS/ch1.xhtml",
      strictXml: false,
      urlFor: () => undefined,
      settings: DEFAULT_SETTINGS,
      textProjection: preferences,
      workerPipeline: {
        client,
        bookSessionId: "book-proj",
        dependencies: new Set(["OEBPS/ch1.xhtml"]),
        stylesheets: new Set(),
      },
    });

    // CRITICAL INVARIANT: HTML itself stays 100% canonical unmutated!
    expect(sanitized.html).toContain("甲删乙丙AB");
    expect(sanitized.html).not.toContain("甲乙丙XYZ");
    expect(sanitized.precomputedProjection).toBeDefined();
    expect(sanitized.precomputedProjection!.entries["原文不变"]).toBeNull();
    expect(sanitized.precomputedProjection!.entries["甲删乙丙AB"]?.display).toBe("甲乙丙XYZ");
    // Footnote text was also precomputed in the same Worker AST pass.
    expect(sanitized.precomputedProjection!.entries["脚注甲删乙"]?.display).toBe("脚注甲乙");

    // Hydrate live DOM TextProjectionSession from precomputed runs.
    const { document } = parseHTML(sanitized.html);
    const doc = document as unknown as Document;
    const viewer = doc.getElementById("epub-viewer")!;
    const p1 = doc.getElementById("p1")!;
    const p2 = doc.getElementById("p2")!;
    const code = doc.querySelector("code")!;
    const aside = doc.getElementById("fn1")!;

    const nodes = collectVisibleTextNodes(doc, viewer).filter(
      (node) => node.parentElement?.tagName.toLowerCase() !== "code",
    );
    const session = new TextProjectionSession();
    const resolveMissing = vi.fn(async (missing: readonly string[]) => {
      return (await client.projectTexts(preferences, missing)).entries;
    });
    await session.applyPrecomputed(nodes, sanitized.precomputedProjection!, resolveMissing);

    expect(resolveMissing).not.toHaveBeenCalled();
    expect(p1.textContent).toBe("甲乙丙XYZ");
    expect(p2.textContent).toBe("原文不变");
    expect(code.textContent).toBe("甲删乙"); // Excluded tag untouched
    expect(aside.textContent).toBe("脚注甲删乙"); // Live footnote target stays canonical

    // Canonical anchor index reads original source text via NodeProjection.
    const index = buildVisibleTextIndex(doc, viewer, session);
    expect(index.text.startsWith("甲删乙丙AB")).toBe(true);
    const p1Node = p1.firstChild as Text;
    const proj = session.projectionForNode(p1Node)!;
    expect(proj.original).toBe("甲删乙丙AB");
    expect(proj.display).toBe("甲乙丙XYZ");
    // Deletion boundary bias: display offset 1 (between 甲 and 乙) excludes deleted "删".
    expect(proj.toSource(1, "start")).toBe(2);
    expect(proj.toSource(1, "end")).toBe(1);
    // Replacement interior ("XYZ") collapses to replacement edges.
    expect(proj.toSource(4, "start")).toBe(4);
    expect(proj.toSource(4, "end")).toBe(6);

    // Identity node still records a projection so incremental customCss checks know it was visited.
    expect(session.projectionForNode(p2.firstChild as Text)?.original).toBe("原文不变");

    // Footnote popover projects synchronously without compiling OpenCC on main thread.
    const footnoteDisplay = projectFootnoteDisplayFromPrecomputed(
      { text: "脚注甲删乙", target: aside as HTMLElement },
      sanitized.precomputedProjection!,
      doc,
    );
    expect(footnoteDisplay).toEqual({ text: "脚注甲乙" });

    // Rare cache miss triggers a single batched fallback resolution.
    const dynamicP = doc.createElement("p");
    dynamicP.textContent = "后显删字";
    viewer.appendChild(dynamicP);
    await session.applyPrecomputed(
      [dynamicP.firstChild as Text],
      sanitized.precomputedProjection!,
      resolveMissing,
    );
    expect(resolveMissing).toHaveBeenCalledTimes(1);
    expect(resolveMissing).toHaveBeenCalledWith(["后显删字"]);
    expect(dynamicP.textContent).toBe("后显字");

    client.dispose();
  });

  it("preserves non-identity stage runs on multi-stage round-trips (OpenCC + custom rule)", async () => {
    const harness = createInMemoryWorkerHarness();
    const client = new ChapterPipelineClient({ workerFactory: () => harness.worker });
    // OpenCC simplified converts 體 -> 体; custom rule reverts 体 -> 體.
    // Final string equals original, yet stage runs are non-identity and must be preserved!
    const result = await client.projectTexts(
      {
        mode: "simplified",
        rules: [{ id: "revert", from: "體", to: "體", enabled: false }, { id: "back", from: "体", to: "體", enabled: true }],
      },
      ["體"],
    );
    expect(result.entries["體"]).not.toBeNull();
    expect(result.entries["體"]?.display).toBe("體");
    expect(result.entries["體"]?.stageRuns.length).toBe(2);
    client.dispose();
  });
});

describe("chapter-pipeline priority preemption, cancellation, fallback, and chapterCountJob", () => {
  it("preempts queued background count-batch with foreground analyze and cancels cleanly", async () => {
    const harness = createInMemoryWorkerHarness({ manualFlush: true });
    const client = new ChapterPipelineClient({ workerFactory: () => harness.worker });

    const bg1 = client.countBatch({ items: [{ index: 0, html: "<p>一</p>" }] });
    const cancelController = new AbortController();
    const bg2 = client.countBatch({
      items: [{ index: 1, html: "<p>二</p>" }],
      signal: cancelController.signal,
    });
    const fg = client.analyzeChapter({ path: "ch.xhtml", html: "<p>前台</p>", strictXml: false });

    // Only bg1 (1 background batch) + fg (preempting bg2) are dispatched so far; bg2 waits.
    expect(harness.sent.map((m) => m.type)).toEqual(["count-batch", "analyze"]);

    // Cancelling queued bg2 rejects immediately without ever posting it.
    cancelController.abort();
    await expect(bg2).rejects.toMatchObject({ name: "AbortError" });

    await harness.flushAll();
    expect(await bg1).toEqual([{ index: 0, value: 1 }]);
    expect((await fg).structuralCount).toBe(2);
    expect(harness.sent.filter((m) => m.type === "count-batch")).toHaveLength(1);

    client.dispose();
  });

  it("falls back to in-process runtime when Worker fails before first response", async () => {
    const harness = createInMemoryWorkerHarness({ manualFlush: true });
    const client = new ChapterPipelineClient({ workerFactory: () => harness.worker });

    const pending = client.analyzeChapter({ path: "a.xhtml", html: "<p>回退测试</p>", strictXml: false });
    harness.triggerError("module worker blocked");
    const result = await pending;
    expect(result.structuralCount).toBe(4);
    expect(client.hasWorker).toBe(false);
    client.dispose();
  });

  it("offloads createChapterCountJob slices to the chapter-pipeline Worker and honors cancel()", async () => {
    const harness = createInMemoryWorkerHarness();
    const client = new ChapterPipelineClient({ workerFactory: () => harness.worker });
    const pendingTasks: Array<() => void> = [];
    const scheduler: IdleScheduler = {
      request(cb) {
        pendingTasks.push(cb);
        return pendingTasks.length;
      },
      cancel() {},
    };
    const book: Book = {
      version: 3,
      opfPath: "OEBPS/content.opf",
      metadata: { title: "t", identifier: "t", language: "zh" },
      manifest: new Map([
        ["a", { id: "a", href: "a.xhtml", mediaType: "application/xhtml+xml", properties: [] }],
        ["b", { id: "b", href: "b.xhtml", mediaType: "application/xhtml+xml", properties: [] }],
      ]),
      spine: [
        { idref: "a", linear: true },
        { idref: "b", linear: true },
      ],
      guide: [],
      toc: [],
      resources: new Map(),
      fixedLayout: false,
      issues: [],
      drmProtected: false,
    };
    const batches: Array<Array<[number, number]>> = [];
    const job = createChapterCountJob({
      book,
      server: {
        bookSessionId: "book-count-1",
        cachedStructuralCount: (p) => (p.endsWith("a.xhtml") ? 42 : undefined),
        textFor: (p) => (p.endsWith("b.xhtml") ? "<html><body><p>第二章正文</p></body></html>" : undefined),
      },
      generation: 1,
      scheduler,
      pipeline: client,
      onCount: () => {},
      onCounts: (values) => batches.push(values),
    });

    pendingTasks.shift()?.();
    await vi.waitFor(() => {
      expect(batches).toEqual([[[0, 42], [1, 5]]]);
    });
    // Chapter a hit cachedStructuralCount; only chapter b was sent to Worker count-batch.
    const countCall = harness.sent.find((m) => m.type === "count-batch");
    expect(countCall && countCall.type === "count-batch" ? countCall.items.map((i) => i.index) : []).toEqual([1]);

    job.cancel();
    client.dispose();
  });

  it("rewrites shared stylesheets when a later chapter exposes a previously unavailable protocol font (P2-01 #01)", async () => {
    const harness = createInMemoryWorkerHarness();
    const client = new ChapterPipelineClient({ workerFactory: () => harness.worker });
    const sharedCss = `@font-face{font-family:"Rare";src:url(../Fonts/rare.ttf)} p{font-family:"Rare"}`;
    const ch1Html = `<html xmlns="http://www.w3.org/1999/xhtml"><head><link rel="stylesheet" href="../Styles/main.css"/></head><body><p>Ch1</p></body></html>`;
    const ch2Html = `<html xmlns="http://www.w3.org/1999/xhtml"><head><link rel="stylesheet" href="../Styles/main.css"/></head><body><p>Ch2</p></body></html>`;
    const rareFontUrl = "http://selis.localhost/archive/sid-1/i/9/rare.ttf";

    const owner = new OwnedStylesheetUrls();
    const cache = new StylesheetCache(
      (path) => (path === "OEBPS/Styles/main.css" ? sharedCss : undefined),
      () => undefined,
    );
    const runSanitize = async (chapterPath: string, html: string, hasRareFont: boolean) => {
      const dependencies = hasRareFont
        ? new Set(["OEBPS/Styles/main.css", "OEBPS/Fonts/rare.ttf"])
        : new Set(["OEBPS/Styles/main.css"]);
      const protocolUrls: Record<string, string> = hasRareFont
        ? { "OEBPS/Fonts/rare.ttf": rareFontUrl }
        : {};
      return sanitizeChapter(html, {
        basePath: chapterPath,
        strictXml: true,
        urlFor: (p) => protocolUrls[p],
        getText: (p) => (p === "OEBPS/Styles/main.css" ? sharedCss : undefined),
        protocolScopePrefix: "http://selis.localhost/archive/sid-1/",
        settings: DEFAULT_SETTINGS,
        workerPipeline: {
          client,
          bookSessionId: "book-css-1",
          dependencies,
          stylesheets: new Set(["OEBPS/Styles/main.css"]),
          peekStylesheet: (path, availableUrlFor) => {
            const lease = cache.peek(path, { availableUrlFor });
            return lease ? owner.share(lease) : undefined;
          },
          storeStylesheet: (path, rewritten, availableUrlFor) => {
            const lease = cache.store(path, rewritten, { availableUrlFor });
            return lease ? owner.share(lease) : undefined;
          },
        },
      });
    };

    try {
      // Chapter 1 runs without rare.ttf available; stylesheet cache stores unresolvedResources=["OEBPS/Fonts/rare.ttf"].
      const res1 = await runSanitize("OEBPS/Text/ch1.xhtml", ch1Html, false);
      const lease1 = cache.peek("OEBPS/Styles/main.css")!;
      expect(res1.html).toContain(`href="${lease1.url}"`);
      expect(await (await fetch(lease1.url)).text()).not.toContain(rareFontUrl);
      lease1.release();

      // Chapter 2 exposes rare.ttf via protocol URL; shared cache must invalidate & rewrite with the resolved font URL.
      const res2 = await runSanitize("OEBPS/Text/ch2.xhtml", ch2Html, true);
      const lease2 = cache.peek("OEBPS/Styles/main.css")!;
      expect(res2.html).toContain(`href="${lease2.url}"`);
      expect(await (await fetch(lease2.url)).text()).toContain(rareFontUrl);
      lease2.release();
    } finally {
      owner.revokeAll();
      cache.clear();
      client.dispose();
    }
  });

  it("decodes XML entities in strict XHTML <style> while keeping CDATA literal and scales linearly on large XHTML (P2-01 #02/#04)", async () => {
    const harness = createInMemoryWorkerHarness();
    const client = new ChapterPipelineClient({ workerFactory: () => harness.worker });
    const xhtml = `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head>
      <style>
        .bg { background-image: url("cover&amp;art.png"); }
        <![CDATA[.raw { content: "keep&amp;literal"; }]]>
      </style>
    </head><body><p class="bg">ok</p></body></html>`;
    const result = await sanitizeChapter(xhtml, {
      basePath: "OEBPS/ch1.xhtml",
      strictXml: true,
      urlFor: (p) => (p === "OEBPS/cover&art.png" ? "blob:resolved-amp" : undefined),
      getText: () => undefined,
      settings: DEFAULT_SETTINGS,
      workerPipeline: {
        client,
        bookSessionId: "book-xml-style",
        dependencies: new Set(["OEBPS/cover&art.png"]),
      },
    });
    expect(result.html).toContain("blob:resolved-amp");
    expect(result.html).toContain('content: "keep&amp;literal"');

    // Linear-time entity-free scan across 5,000 paragraphs.
    const bigXhtml = `<html xmlns="http://www.w3.org/1999/xhtml"><body>${"<p>plain text without entities</p>".repeat(5000)}</body></html>`;
    expect(isStrictXmlWellFormed(bigXhtml)).toBe(true);
    client.dispose();
  });

  it("falls back to in-process runtime if replacement Worker crashes before confirming startup (P2-01 #03)", async () => {
    let spawnCount = 0;
    const harnesses: Array<ReturnType<typeof createInMemoryWorkerHarness>> = [];
    const client = new ChapterPipelineClient({
      workerFactory: () => {
        spawnCount += 1;
        const h = createInMemoryWorkerHarness({ manualFlush: spawnCount === 2 });
        harnesses.push(h);
        return h.worker;
      },
    });

    // Worker #1 confirms startup normally.
    const first = await client.analyzeChapter({ path: "c1.xhtml", html: "<p>一二</p>", strictXml: false });
    expect(first.structuralCount).toBe(2);
    expect(client.hasWorker).toBe(true);

    // Worker #1 crashes at runtime; next call spawns replacement Worker #2.
    harnesses[0].triggerError("runtime crash");
    const secondPromise = client.analyzeChapter({ path: "c2.xhtml", html: "<p>三四五</p>", strictXml: false });
    expect(spawnCount).toBe(2);

    // Replacement Worker #2 crashes before any message -> must flip to in-process fallback permanently.
    harnesses[1].triggerError("replacement startup failed");
    const second = await secondPromise;
    expect(second.structuralCount).toBe(3);
    expect(client.hasWorker).toBe(false);
    expect(spawnCount).toBe(2);
    client.dispose();
  });

  it("projects img[zy-footnote] attributes and ignores late cancel on already-finished requests (P2-01 #05/#06)", async () => {
    const runtime = new ChapterPipelineRuntime();
    const res = await runtime.handle({
      protocol: 1,
      requestId: 101,
      type: "sanitize",
      path: "OEBPS/ch1.xhtml",
      html: `<html xmlns="http://www.w3.org/1999/xhtml"><body><note><p>正文<sup><a href="#n1"><img alt="note" zy-footnote="繁體  註釋"/></a></sup></p><aside id="n1"></aside></note></body></html>`,
      input: {
        basePath: "OEBPS/ch1.xhtml",
        strictXml: true,
        settings: DEFAULT_SETTINGS,
        resourceUrls: {},
        cssTexts: {},
        cachedStylesheets: {},
        textProjection: { mode: "simplified", rules: [] },
      },
    });
    expect(res?.type).toBe("sanitize:ok");
    if (res?.type === "sanitize:ok") {
      expect(res.result.precomputedProjection?.entries["繁體 註釋"]?.display).toBe("繁体 注释");
    }

    // Late cancel for an already-completed request must not leak into runtime's cancelled Set.
    await runtime.handle({ protocol: 1, requestId: 101, type: "cancel" });
    const cancelledSet = (runtime as unknown as { cancelled: Set<number> }).cancelled;
    expect(cancelledSet.size).toBe(0);
  });
});
