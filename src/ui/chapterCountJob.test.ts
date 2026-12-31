import { parseHTML } from "linkedom";
import { describe, expect, it, vi } from "vitest";
import type { Book } from "../core/types";
import { createChapterCountJob, DEFAULT_IDLE_TIMEOUT_MS, type IdleScheduler } from "./chapterCountJob";

function book(): Book {
  return {
    version: 3,
    opfPath: "OEBPS/content.opf",
    metadata: { title: "test", identifier: "test", language: "zh" },
    manifest: new Map([
      ["a", { id: "a", href: "a.xhtml", mediaType: "application/xhtml+xml", properties: [] }],
      ["b", { id: "b", href: "b.xhtml", mediaType: "application/xhtml+xml", properties: [] }],
    ]),
    spine: [
      { idref: "a", linear: true },
      { idref: "b", linear: true },
      { idref: "missing", linear: false },
    ],
    guide: [],
    toc: [],
    resources: new Map(),
    fixedLayout: false,
    issues: [],
    drmProtected: false,
  };
}

function bookWithLinearChapters(count: number): Book {
  const result = book();
  const spine = Array.from({ length: count }, (_, index) => {
    const id = index < 2 ? (index === 0 ? "a" : "b") : `chapter-${index}`;
    if (index >= 2) {
      result.manifest.set(id, {
        id,
        href: `${id}.xhtml`,
        mediaType: "application/xhtml+xml",
        properties: [],
      });
    }
    return { idref: id, linear: true };
  });
  result.spine = spine;
  return result;
}

function scheduler(): { scheduler: IdleScheduler; runNext(): void; size(): number; options: Array<{ timeout?: number }> } {
  let next = 0;
  const pending = new Map<number, () => void>();
  const options: Array<{ timeout?: number }> = [];
  return {
    scheduler: {
      request(callback, requestOptions) {
        const id = ++next;
        pending.set(id, callback);
        options.push(requestOptions ?? {});
        return id;
      },
      cancel(id) {
        pending.delete(id);
      },
    },
    runNext() {
      const first = pending.keys().next().value as number | undefined;
      if (first === undefined) throw new Error("no idle callback");
      const callback = pending.get(first)!;
      pending.delete(first);
      callback();
    },
    size: () => pending.size,
    options,
  };
}

describe("incremental chapter count job", () => {
  it("does one chapter per slice and excludes structural hidden/footnote text", () => {
    const clock = scheduler();
    const current = vi.fn(() => true);
    const counts: Array<[number, number]> = [];
    const b = book();
    const texts = new Map([
      ["OEBPS/a.xhtml", '<p>甲😀乙</p><p hidden>隐藏</p><script>bad</script><aside epub:type="footnote">脚注</aside>'],
      ["OEBPS/b.xhtml", "第二章"],
    ]);
    createChapterCountJob({
      book: b,
      server: { textFor: (path) => texts.get(path) },
      generation: 4,
      maxPerSlice: 1,
      scheduler: clock.scheduler,
      isCurrent: current,
      parse: (text) => parseHTML(`<html><body>${text}</body></html>`).document as unknown as Document,
      onCount: (index, value) => counts.push([index, value]),
    });
    expect(clock.size()).toBe(1);
    expect(clock.options).toEqual([{ timeout: DEFAULT_IDLE_TIMEOUT_MS }]);
    clock.runNext();
    expect(counts).toEqual([[0, 3]]);
    expect(clock.size()).toBe(1);
    clock.runNext();
    expect(counts).toEqual([[0, 3], [1, 3]]);
    expect(clock.size()).toBe(0);
  });

  it("Q5: skips a slice while the reader is busy and counts once it is idle", () => {
    const clock = scheduler();
    const counts: Array<[number, number]> = [];
    let busy = true;
    createChapterCountJob({
      book: book(),
      server: { textFor: () => "第一章" },
      generation: 1,
      maxPerSlice: 1,
      scheduler: clock.scheduler,
      shouldYield: () => busy,
      parse: (text) => parseHTML(`<html><body>${text}</body></html>`).document as unknown as Document,
      onCount: (index, value) => counts.push([index, value]),
    });
    clock.runNext();
    clock.runNext();
    expect(counts).toEqual([]);
    expect(clock.size()).toBe(1);
    busy = false;
    clock.runNext();
    expect(counts).toEqual([[0, 3]]);
  });

  it("keeps missing resources as error/unknown and aborts stale A→B work", () => {
    const clock = scheduler();
    const counts: Array<[number, number]> = [];
    let live = true;
    const job = createChapterCountJob({
      book: book(),
      server: { textFor: () => undefined },
      generation: 9,
      scheduler: clock.scheduler,
      isCurrent: () => live,
      onCount: (index, value) => counts.push([index, value]),
    });
    job.cancel();
    expect(clock.size()).toBe(0);
    expect(counts).toEqual([]);

    const second = createChapterCountJob({
      book: book(),
      server: { textFor: () => undefined },
      generation: 10,
      scheduler: clock.scheduler,
      isCurrent: () => live,
      onCount: (index, value) => counts.push([index, value]),
    });
    live = false;
    clock.runNext();
    expect(counts).toEqual([]);
    second.cancel();
  });

  it("turns parser failures into error/unknown plus a diagnostic issue", () => {
    const clock = scheduler();
    const issues: string[] = [];
    const counts: Array<[number, number]> = [];
    const errors: number[] = [];
    createChapterCountJob({
      book: book(),
      server: { textFor: () => "<broken>" },
      generation: 1,
      maxPerSlice: 1,
      scheduler: clock.scheduler,
      parse: () => { throw new Error("bad html"); },
      onCount: (index, value) => counts.push([index, value]),
      onError: (index) => errors.push(index),
      onIssue: (issue) => issues.push(issue),
    });
    clock.runNext();
    expect(counts).toEqual([]);
    expect(errors).toEqual([0]);
    expect(issues[0]).toContain("chapter 0");
  });

  it("gives a media-only chapter a bounded positive structural weight", () => {
    const clock = scheduler();
    const counts: Array<[number, number]> = [];
    const b = book();
    createChapterCountJob({
      book: b,
      server: { textFor: (path) => path.endsWith("a.xhtml") ? '<svg><image href="x"/></svg>' : "" },
      generation: 11,
      scheduler: clock.scheduler,
      maxPerSlice: 1,
      parse: (text) => parseHTML(`<html><body>${text}</body></html>`).document as unknown as Document,
      onCount: (index, value) => counts.push([index, value]),
    });
    clock.runNext();
    expect(counts).toEqual([[0, 1000]]);
  });

  it("counts from the same self-closing normalization as the rendered chapter", () => {
    // Real Chrome/WebView2 154 parses this raw markup as text/html with an
    // empty body (text 0, media 0); XML and the normalized markup keep it.
    // linkedom does not swallow the body, so assert what the parser receives.
    const clock = scheduler();
    const counts: Array<[number, number]> = [];
    const seen: string[] = [];
    const raw = '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>p-003</title>' +
      '<link rel="stylesheet" href="a.css"/><script type="text/javascript" src="../Misc/a.js"/></head>' +
      '<body><p>彩页说明</p><img src="p.jpg" alt=""/><span/>后续</body></html>';
    createChapterCountJob({
      book: book(),
      server: { textFor: (path) => path.endsWith("a.xhtml") ? raw : "第二章" },
      generation: 13,
      maxPerSlice: 1,
      scheduler: clock.scheduler,
      parse: (text) => {
        seen.push(text);
        return parseHTML(text).document as unknown as Document;
      },
      onCount: (index, value) => counts.push([index, value]),
    });
    clock.runNext();
    expect(seen[0]).toContain('<script type="text/javascript" src="../Misc/a.js"></script>');
    expect(seen[0]).toContain("<span></span>后续");
    // Void elements keep their original form.
    expect(seen[0]).toContain('<link rel="stylesheet" href="a.css"/>');
    expect(seen[0]).toContain('<img src="p.jpg" alt=""/>');
    expect(counts).toEqual([[0, 6]]);
  });

  it("skips cached chapters and submits one bounded batch per default slice", () => {
    const clock = scheduler();
    const batches: Array<Array<[number, number]>> = [];
    const b = bookWithLinearChapters(6);
    createChapterCountJob({
      book: b,
      server: { textFor: () => "正文" },
      generation: 12,
      scheduler: clock.scheduler,
      parse: (text) => parseHTML(`<html><body>${text}</body></html>`).document as unknown as Document,
      skipIndices: new Set([0]),
      onCount: () => undefined,
      onCounts: (values) => batches.push(values),
    });
    expect(clock.options).toEqual([{ timeout: DEFAULT_IDLE_TIMEOUT_MS }]);
    clock.runNext();
    expect(batches).toEqual([[[1, 2], [2, 2], [3, 2], [4, 2]]]);
    expect(clock.size()).toBe(1);
    clock.runNext();
    expect(batches).toEqual([[[1, 2], [2, 2], [3, 2], [4, 2]], [[5, 2]]]);
    expect(clock.size()).toBe(0);
  });

  it("batches up to 4 async reads into one Worker countBatch and yields immediately mid-slice when busy", async () => {
    const clock = scheduler();
    const batches: Array<Array<[number, number]>> = [];
    const workerCalls: number[][] = [];
    const b = bookWithLinearChapters(6);
    let busy = false;
    let reads = 0;

    const fakePipeline = {
      hasWorker: true,
      countBatch: vi.fn(async ({ items }: { items: Array<{ index: number; html: string }> }) => {
        workerCalls.push(items.map((item) => item.index));
        return items.map((item) => ({ index: item.index, value: item.html.length }));
      }),
    } as unknown as import("../features/chapter-pipeline").ChapterPipelineClient;

    const job = createChapterCountJob({
      book: b,
      server: {
        textFor: () => undefined,
        readTextFor: async (path) => {
          reads += 1;
          return path;
        },
      },
      generation: 20,
      scheduler: clock.scheduler,
      pipeline: fakePipeline,
      shouldYield: () => busy,
      onCount: () => undefined,
      onCounts: (values) => batches.push(values),
    });

    // Slice 1: idle -> reads 4 chapters and dispatches a single Worker batch of 4.
    clock.runNext();
    await vi.waitFor(() => {
      expect(batches).toHaveLength(1);
    });
    expect(workerCalls).toEqual([[0, 1, 2, 3]]);
    expect(reads).toBe(4);

    // Slice 2: becomes busy right after chapter 4 resolves -> stops before reading chapter 5!
    const job2Batches: Array<Array<[number, number]>> = [];
    const job2WorkerCalls: number[][] = [];
    job.cancel();

    const clock2 = scheduler();
    let busy2 = false;
    const fakePipeline2 = {
      hasWorker: true,
      countBatch: vi.fn(async ({ items }: { items: Array<{ index: number; html: string }> }) => {
        job2WorkerCalls.push(items.map((item) => item.index));
        return items.map((item) => ({ index: item.index, value: 10 }));
      }),
    } as unknown as import("../features/chapter-pipeline").ChapterPipelineClient;

    createChapterCountJob({
      book: b,
      server: {
        textFor: () => undefined,
        readTextFor: async (path) => {
          // Flip busy while the first chapter of the slice is read.
          busy2 = true;
          return path;
        },
      },
      generation: 21,
      scheduler: clock2.scheduler,
      pipeline: fakePipeline2,
      shouldYield: () => busy2,
      onCount: () => undefined,
      onCounts: (values) => job2Batches.push(values),
    });

    clock2.runNext();
    await vi.waitFor(() => {
      expect(job2Batches).toHaveLength(1);
    });
    expect(job2WorkerCalls).toEqual([[0]]);
  });

  it("backs off via yieldBackoffMs when shouldYield is true and clears timers on cancel()", () => {
    vi.useFakeTimers();
    try {
      const clock = scheduler();
      const counts: Array<[number, number]> = [];
      let busy = true;
      const job = createChapterCountJob({
        book: book(),
        server: { textFor: () => "第一章" },
        generation: 30,
        maxPerSlice: 1,
        yieldBackoffMs: 250,
        scheduler: clock.scheduler,
        shouldYield: () => busy,
        parse: (text) => parseHTML(`<html><body>${text}</body></html>`).document as unknown as Document,
        onCount: (index, value) => counts.push([index, value]),
      });

      // Idle fires while busy -> enters 250ms backoff instead of spinning scheduler.request.
      clock.runNext();
      expect(clock.size()).toBe(0);
      expect(counts).toEqual([]);

      vi.advanceTimersByTime(249);
      expect(clock.size()).toBe(0);
      vi.advanceTimersByTime(1);
      expect(clock.size()).toBe(1);

      // Become idle and count chapter 0.
      busy = false;
      clock.runNext();
      expect(counts).toEqual([[0, 3]]);

      // Become busy again and cancel during backoff -> no dangling timers.
      busy = true;
      clock.runNext();
      expect(clock.size()).toBe(0);
      expect(vi.getTimerCount()).toBe(1);
      job.cancel();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
