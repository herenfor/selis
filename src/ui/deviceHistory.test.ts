import { afterAll, beforeAll, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer, browser: Browser;
beforeAll(async () => {
  server = await createServer({ configFile: false, logLevel: "error", cacheDir: "node_modules/.vite-history-test",
    optimizeDeps: { entries: [], include: ["react"] }, server: { host: "127.0.0.1", port: 0, watch: null } });
  await server.listen();
  browser = await chromium.launch();
});
afterAll(async () => { await browser?.close(); await server?.close(); });

declare global {
  interface Window {
    notes: typeof import("./deletedNotesBin");
    logs: typeof import("./readingLetter/readingLogStore");
  }
}

async function fixture() {
  const page = await browser.newPage();
  await page.route("**/fixture", route => route.fulfill({ contentType: "text/html", body: `<script type="module">
    import * as notes from '/src/ui/deletedNotesBin.ts';
    import * as logs from '/src/ui/readingLetter/readingLogStore.ts';
    Object.assign(window, { notes, logs });
  </script>` }));
  await page.goto(`${server.resolvedUrls!.local[0]}fixture`);
  return page;
}

it("migrates both histories, serializes concurrent changes and restores them after reload", async () => {
  const page = await fixture();
  await page.evaluate(async () => {
    const { notes, logs } = window;
    const note = { id: "first", spineIndex: 0, chapterPath: "1.xhtml", startTextOffset: 0, endTextOffset: 1,
      selectedText: "x", startTextSnippet: "x", endTextSnippet: "x", content: "", createdAtMs: 1, updatedAtMs: 1 };
    localStorage.setItem("epub-reader:deleted-notes", JSON.stringify(notes.withDeletedNote({}, "book", note, 1)));
    const input = { bookKey: "book", title: "Title", creator: "Author", seconds: 5, now: new Date(2026, 0, 1) };
    localStorage.setItem(logs.READING_LOG_STORAGE_KEY, JSON.stringify(logs.recordReadingDelta(logs.emptyReadingLog(), input)));
    await Promise.all([
      notes.updateDeletedNotes(bin => notes.withDeletedNote(bin, "book", { ...note, id: "second" }, 2)),
      logs.updateReadingLog(log => logs.recordReadingDelta(log, input)),
      logs.updateReadingLog(log => logs.markBookFinishedInLog(log, "book", "Title", "Author", input.now)),
    ]);
  });
  await page.reload();
  expect(await page.evaluate(async () => {
    const log = await window.logs.updateReadingLog();
    return { ids: (await window.notes.updateDeletedNotes()).book.map(({ note }) => note.id),
      seconds: log.days["2026-01-01"].books.book, finished: log.bookMeta.book.finishedMonth, localKeys: Object.keys(localStorage) };
  })).toEqual({ ids: ["second", "first"], seconds: 10, finished: "2026-01", localKeys: [] });
  await page.close();
});

it("keeps the original localStorage data when the migration transaction aborts", async () => {
  const page = await fixture();
  expect(await page.evaluate(async () => {
    const { logs } = window;
    const legacy = logs.markBookFinishedInLog(logs.emptyReadingLog(), "book", "Title", "Author", new Date(2026, 0, 1));
    const raw = JSON.stringify(legacy);
    localStorage.setItem(logs.READING_LOG_STORAGE_KEY, raw);
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      this.transaction.abort();
      return request;
    };
    return (await logs.updateReadingLog()).bookMeta.book.title === "Title" && localStorage.getItem(logs.READING_LOG_STORAGE_KEY) === raw;
  })).toBe(true);
  await page.close();
});

it("does not seed IndexedDB or delete unread history when a legacy read is blocked", async () => {
  const page = await fixture();
  expect(await page.evaluate(async () => {
    const logs = window.logs;
    const raw = JSON.stringify(logs.markBookFinishedInLog(logs.emptyReadingLog(), "book", "Title", "", new Date(2026, 0, 1)));
    localStorage.setItem(logs.READING_LOG_STORAGE_KEY, raw);
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = () => { throw new DOMException("Blocked", "SecurityError"); };
    const session = await logs.updateReadingLog(log => logs.markBookFinishedInLog(log, "temp", "Temp", "", new Date(2026, 0, 2)));
    return { titles: Object.keys(session.bookMeta), retained: get.call(localStorage, logs.READING_LOG_STORAGE_KEY) === raw };
  })).toEqual({ titles: ["temp"], retained: true });

  await page.reload(); // Fresh session with working storage must still be able to migrate the original.
  expect(await page.evaluate(async () => {
    const logs = window.logs;
    const result = await logs.updateReadingLog();
    return { titles: Object.keys(result.bookMeta), legacy: localStorage.getItem(logs.READING_LOG_STORAGE_KEY) };
  })).toEqual({ titles: ["book"], legacy: null });
  await page.close();
});

