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
    companion: typeof import("../features/ai/companion/storage");
    semantic: typeof import("../features/ai/semantic/browserStore");
  }
}

async function fixture() {
  const page = await browser.newPage();
  await page.route("**/fixture", route => route.fulfill({ contentType: "text/html", body: `<script type="module">
    import * as notes from '/src/ui/deletedNotesBin.ts';
    import * as logs from '/src/ui/readingLetter/readingLogStore.ts';
    import * as companion from '/src/features/ai/companion/storage.ts';
    import * as semantic from '/src/features/ai/semantic/browserStore.ts';
    Object.assign(window, { notes, logs, companion, semantic });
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

it("purges book-scoped browser AI records, their derived segments and letter history before returning", async () => {
  const page = await fixture();
  expect(await page.evaluate(async () => {
    const { companion, semantic, logs } = window;
    const transaction = (db: IDBDatabase, stores: string[], work: (tx: IDBTransaction) => void) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(stores, "readwrite");
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        work(tx);
      });
    const request = <T,>(query: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
      query.onsuccess = () => resolve(query.result);
      query.onerror = () => reject(query.error);
    });
    const hash = "a".repeat(64);
    const hashes = new Set([hash]);
    const companionDb = await companion.openCompanionDatabase();
    const stores = ["exchanges", "segments", "state"];
    const exchange = { id: "public", createdAt: 1, question: "question", answer: "answer", evidence: [] };
    await transaction(companionDb, stores, tx => {
      tx.objectStore("exchanges").put(exchange);
      tx.objectStore("exchanges").put({ ...exchange, id: "context", context: { bookHash: hash } });
      tx.objectStore("exchanges").put({ ...exchange, id: "evidence", evidence: [{ bookHash: hash }] });
      tx.objectStore("exchanges").put({ ...exchange, id: "legacy" });
      tx.objectStore("state").put([{ ...exchange, id: "legacy" }], `history:book:${hash}`);
      tx.objectStore("state").put([exchange, { ...exchange, id: "evidence", evidence: [{ bookHash: hash }] }], "history:library");
      tx.objectStore("segments").put({ id: "public", sources: [{ exchangeId: "public" }], memories: [] });
      tx.objectStore("segments").put({ id: "derived", sources: [{ exchangeId: "context" }], memories: [] });
      tx.objectStore("segments").put({ id: "memory", sources: [], memories: [{ bookHash: hash, sources: [] }] });
    });
    await semantic.purgeSemanticBooks(hashes); // Initialize the same schema the preview uses.
    const semanticDb = await request(indexedDB.open("epub-reader-semantic-preview"));
    const semanticStores = Array.from(semanticDb.objectStoreNames);
    await transaction(semanticDb, semanticStores, tx => {
      for (const store of semanticStores) for (const book of [hash, "other"]) {
        tx.objectStore(store).put({ book, batch: 0, generation: 1, ordinal: 0, chunkId: "chunk" });
      }
    });

    const now = new Date(2026, 0, 1);
    await logs.updateReadingLog(log => logs.markBookFinishedInLog(log, hash, "Private title", "Private author", now));
    await Promise.all([companion.purgeCompanionBooks(hashes), semantic.purgeSemanticBooks(hashes), logs.purgeReadingLog(hashes)]);
    const remaining = (db: IDBDatabase, store: string) => request(db.transaction(store).objectStore(store).getAllKeys());
    return {
      companion: await Promise.all(stores.map(store => remaining(companionDb, store))),
      legacy: await request(companionDb.transaction("state").objectStore("state").get("history:library")),
      semantic: await Promise.all(semanticStores.map(async store =>
        (await request(semanticDb.transaction(store).objectStore(store).getAll())).map(row => row.book))),
      letter: (await logs.updateReadingLog()).bookMeta,
    };
  })).toEqual({
    companion: [["public"], ["public"], ["history:library"]],
    legacy: [{ id: "public", createdAt: 1, question: "question", answer: "answer", evidence: [] }],
    semantic: Array.from({ length: 5 }, () => ["other"]),
    letter: {},
  });
  await page.close();
});
