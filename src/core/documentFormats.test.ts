import { afterEach, describe, it, expect, vi } from "vitest";
import { zipSync, strToU8 } from "fflate";
import { loadSourceBook, naturalCompare, TEXT_PART_CHARS, textEncodingFromPath } from "./documentFormats";
import { disposeBook } from "./book";
import { comicSpreads, comicTurnTarget } from "../ui/comicPages";
import { spineItemPath } from "./book";
import { parsePortableStateV3 } from "./portableState/parser";
import { portableSchemaVersion } from "./portableState/portable-state-types";
import { loadPdfBook } from "./pdf/book";
import { openPdfSource, type PdfSource } from "./pdf/range";

describe("original document formats", () => {
    it("keeps TXT literal, splits long unbroken text at Unicode scalars, and restores its encoding identity", async () => {
        const text = "第一章 开始\r\n<script>alert(1)</script>\r" + "𠮷".repeat(TEXT_PART_CHARS + 10) + "结尾";
        const bytes = strToU8(text), before = bytes.slice();
        const book = await loadSourceBook(bytes, "书.txt");
        expect(bytes).toEqual(before);
        expect(book.sourceFormat).toBe("txt");
        expect(book.spine).toHaveLength(2);
        const path = spineItemPath(book, 0)!;
        expect(textEncodingFromPath(path)).toBe("utf-8");
        const html = new TextDecoder().decode(await book.readResource!(path));
        expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
        expect(html).not.toContain("\r");
        // Even right edge like a typical EPUB; ragged CJK lines read as off-center.
        expect(html).toContain("text-align:justify");
        expect(book.toc[0].label).toBe("第一章 开始");
        disposeBook(book);
        await expect(book.readResource!(path)).rejects.toThrow();
    });
    it("marks only unindented body starts and anchors a heading split across parts", async () => {
        const first = "正文\n　已有缩进\n\nChapter IV: Start\n第一个人回到家\n番外：之后\n";
        const text = first + "x".repeat(TEXT_PART_CHARS - Array.from(first).length - 3) + "\n第十" + "二章 远方\n下一段";
        const book = await loadSourceBook(strToU8(text), "test.txt");
        try {
            const firstPath = spineItemPath(book, 0)!;
            const secondPath = spineItemPath(book, 1)!;
            const read = async (path: string) => new TextDecoder().decode(await book.readResource!(path));
            expect(book.toc.map(entry => entry.label)).toEqual(["Chapter IV: Start", "番外：之后", "第十二章 远方"]);
            expect(book.toc[2].href).toBe(`${firstPath}#t${TEXT_PART_CHARS - 2}`);
            expect(secondPath).toBe(`__reader__/txt/utf-8/s${TEXT_PART_CHARS}.xhtml`);
            const firstHtml = await read(firstPath);
            expect(firstHtml).toContain(`id="t${TEXT_PART_CHARS - 2}" data-txt-chapter-break="true"`);
            expect(firstHtml).toContain('<p data-txt-indent="true">正文</p><p>　已有缩进</p><p><br/></p>');
            expect(await read(secondPath)).toContain('<p>二章 远方</p><p data-txt-indent="true">下一段</p>');
        } finally {
            disposeBook(book);
        }
    });
    it("reads explicit UTF16BE and Windows Chinese text without a BOM", async () => {
        for (const [bytes, encoding, expected] of [[new Uint8Array([0, 65, 0x4e, 0x2d]), "utf-16be", "A中"], [new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]), "gb18030", "中文"]] as const) {
            const book = await loadSourceBook(bytes, "test.txt", {}, encoding);
            expect(new TextDecoder().decode(await book.readResource!(spineItemPath(book, 0)!))).toContain(expected);
            disposeBook(book);
        }
    });
    it.each(["\n", "\r\n"])("detects no-BOM CJK UTF-16 with %j line breaks", async (newline) => {
        const lines = ["中文測試繁體中文書籍𠮷", "春眠不覺曉處處聞啼鳥"];
        const text = lines.join(newline);
        for (const [encoding, littleEndian] of [["utf-16le", true], ["utf-16be", false]] as const) {
            const bytes = new Uint8Array(text.length * 2);
            const view = new DataView(bytes.buffer);
            for (let i = 0; i < text.length; i++) view.setUint16(i * 2, text.charCodeAt(i), littleEndian);
            expect(bytes.filter(b => b === 0).length / bytes.length).toBeLessThan(0.2);
            const book = await loadSourceBook(bytes, "test.txt");
            const path = spineItemPath(book, 0)!;
            expect(textEncodingFromPath(path)).toBe(encoding);
            const html = new TextDecoder().decode(await book.readResource!(path));
            for (const line of lines) expect(html).toContain(line);
            disposeBook(book);
        }
        for (const [encoding, bytes] of [
            ["utf-8", strToU8(`中文${newline}文字`)],
            ["gb18030", new Uint8Array([0xd6, 0xd0, 0xce, 0xc4, ...strToU8(newline), 0xce, 0xc4, 0xd7, 0xd6])],
        ] as const) {
            const book = await loadSourceBook(bytes, "test.txt");
            const path = spineItemPath(book, 0)!;
            expect(textEncodingFromPath(path)).toBe(encoding);
            const html = new TextDecoder().decode(await book.readResource!(path));
            expect(html).toContain("中文");
            expect(html).toContain("文字");
            disposeBook(book);
        }
    });
    it.each(["\n", "\r\n"])("detects no-BOM CJK UTF-16 with a late %j line break", async (newline) => {
        // Split the surrogate pair of 𠮷 across the first two windows.
        const text = "中文".repeat(16383) + "章𠮷" + "繁體".repeat(16384) + newline + "春眠不覺曉";
        for (const [encoding, littleEndian] of [["utf-16le", true], ["utf-16be", false]] as const) {
            const bytes = new Uint8Array(text.length * 2);
            const view = new DataView(bytes.buffer);
            for (let i = 0; i < text.length; i++) view.setUint16(i * 2, text.charCodeAt(i), littleEndian);
            expect(bytes.subarray(0, 2 * 65536).includes(0)).toBe(false);
            const book = await loadSourceBook(bytes, "test.txt");
            const path = spineItemPath(book, book.spine.length - 1)!;
            expect(textEncodingFromPath(path)).toBe(encoding);
            expect(new TextDecoder().decode(await book.readResource!(path))).toContain("春眠不覺曉");
            disposeBook(book);
        }
    });
    it("opens CBZ as naturally ordered source pages and honors optional ComicInfo", async () => {
        const bytes = zipSync({ "pages/10.png": new Uint8Array([10]), "pages/2.png": new Uint8Array([2]), "pages/1.png": new Uint8Array([1]), "__MACOSX/junk.png": new Uint8Array([0]), "ComicInfo.xml": strToU8('<ComicInfo><Title>Test</Title><Manga>YesAndRightToLeft</Manga><Pages><Page Image="2" DoublePage="true"/></Pages></ComicInfo>') });
        const book = await loadSourceBook(bytes, "test.cbz");
        expect(book.comicPages?.map(p => p.path)).toEqual(["pages/1.png", "pages/2.png", "pages/10.png"]);
        expect(book.pageProgression).toBe("rtl");
        expect(book.comicPages?.[2].doublePage).toBe(true);
        expect(comicSpreads(book.comicPages!, 2)).toEqual([[0], [1], [2]]);
        expect(await book.readResource!("pages/2.png")).toEqual(new Uint8Array([2]));
        disposeBook(book);
        // Generic ZIP support must not weaken EPUB validation: the loader still rejects it as an EPUB.
        await expect(loadSourceBook(bytes, "test.epub")).rejects.toMatchObject({ code: "epub.missing-container" });
    });
    it("orders long numeric runs without locale or floating point and keeps spread identity", () => {
        expect(["10", "2", "1", "99999999999999999999", "100000000000000000000"].sort(naturalCompare)).toEqual(["1", "2", "10", "99999999999999999999", "100000000000000000000"]);
        const pages = Array.from({ length: 6 }, () => ({ doublePage: false }));
        expect(comicSpreads(pages, 2)).toEqual([[0], [1, 2], [3, 4], [5]]);
        expect(comicSpreads(pages, 1).flat()).toEqual([0, 1, 2, 3, 4, 5]);
    });
    it("queues rapid comic turns and reverses from a partial visible page", () => {
        expect(comicTurnTarget(0.2, 1, 1, 1)).toBe(2);
        expect(comicTurnTarget(0.2, 2, -1, 1)).toBe(0);
        expect(comicTurnTarget(1.8, 0, 1, -1)).toBe(2);
        expect(comicTurnTarget(2, 2, -1, null)).toBe(1);
    });
    it("marks new source formats without silently upgrading invalid or future save headers", () => {
        const stamp={deviceId:"00000000-0000-4000-8000-000000000001",counter:1};
        const hash="a".repeat(64);
        const books={ [hash]:{metadata:{stamp,value:{title:"Source",creator:"",fileName:"原书.cbz",addedAtMs:1}},progress:{versions:[]},bookmarks:{},notes:{}}};
        const state={schemaVersion:4,books,organization:{schemaVersion:1,books:{},folders:{}}};
        expect(portableSchemaVersion(books)).toBe(4);
        expect(parsePortableStateV3(state).schemaVersion).toBe(4);
        expect(()=>parsePortableStateV3({...state,schemaVersion:3})).toThrow();
        expect(()=>parsePortableStateV3({...state,schemaVersion:Number.MAX_SAFE_INTEGER})).toThrow();
        expect(parsePortableStateV3({...state,schemaVersion:3,books:{}}).schemaVersion).toBe(3);
    });

});

describe("PDF reading", () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        delete (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker;
    });

    function createWorkerStubs() {
        const workers: Array<{
            url: string | URL;
            options?: WorkerOptions;
            terminate: ReturnType<typeof vi.fn>;
            emit(type: "error" | "messageerror", event?: Partial<ErrorEvent>): void;
        }> = [];
        class FakeWorker extends EventTarget {
            url: string | URL;
            options?: WorkerOptions;
            terminate = vi.fn();
            constructor(url: string | URL, options?: WorkerOptions) {
                super();
                this.url = url;
                this.options = options;
                workers.push(this);
            }
            emit(type: "error" | "messageerror", event: Partial<ErrorEvent> = {}) {
                const dispatched = new Event(type);
                if (typeof event.message === "string") {
                    Object.defineProperty(dispatched, "message", { value: event.message });
                }
                this.dispatchEvent(dispatched);
            }
        }
        const pdfWorkerDestroy = vi.fn();
        class FakePDFWorker {
            port?: Worker;
            destroy = pdfWorkerDestroy;
            constructor(params?: { port?: Worker }) {
                this.port = params?.port;
            }
            static create = vi.fn((params?: { port?: Worker }) => new FakePDFWorker(params));
        }
        return { FakeWorker, FakePDFWorker, workers, pdfWorkerDestroy };
    }

    function pdfHarness(boxes: number[][], ranges = false) {
        const blob = new Blob(["image"], { type: "image/png" });
        const createElement = vi.fn(() => ({ toBlob: (done: (value: Blob) => void) => done(blob) }));
        vi.stubGlobal("document", { baseURI: "https://reader.test/", createElement });
        vi.stubGlobal("window", { innerWidth: 800, devicePixelRatio: 1 });
        class Transport {
            deliver?: () => void;
            onDataRange() { this.deliver?.(); }
            requestDataRange(_begin: number, _end: number) {}
        }
        const destroy = vi.fn(async () => {});
        const getDocument = vi.fn(({ range }: { range: Transport }) => ({ destroy, promise: Promise.resolve({
            numPages: boxes.length,
            getOutline: async () => [],
            async getPage(page: number) {
                if (ranges) await new Promise<void>(resolve => {
                    range.deliver = resolve;
                    range.requestDataRange(page * 65536, (page + 1) * 65536);
                });
                return { view: boxes[page - 1], getViewport: () => ({ width: 600, height: 800 }),
                    render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }), cleanup: () => {} };
            },
        }) }));
        const pdf = { getDocument, GlobalWorkerOptions: {}, PDFDataRangeTransport: Transport };
        const source = { length: 3 * 65536, read: vi.fn<PdfSource["read"]>(async (begin, end) => new Uint8Array(end - begin)), close: vi.fn() };
        const open = () => loadPdfBook(source, "test.pdf", async () => pdf as unknown as typeof import("pdfjs-dist"));
        return { open, source, destroy, getDocument, createElement, blob, pdf };
    }

    it("rejects a zero-page PDF and releases its source", async () => {
        const { open, source, destroy } = pdfHarness([]);
        await expect(open()).rejects.toThrow("没有可阅读的页面");
        expect(source.close).toHaveBeenCalledOnce();
        expect(destroy).toHaveBeenCalledOnce();
    });

    it.each([{ box: [0, 0, 0, 800] }, { box: [0, 0, 600, -1] }])("rejects PDF bounds $box before allocating a canvas", async ({ box }) => {
        const { open, source, createElement } = pdfHarness([box]);
        const book = await open();
        await expect(book.pdfPage!(0, new AbortController().signal)).rejects.toThrow("页面尺寸无效");
        expect(createElement).not.toHaveBeenCalled();
        expect(source.close).not.toHaveBeenCalled();
        disposeBook(book);
    });

    it("keeps the range session open after an individual page read fails", async () => {
        const { open, source, destroy, getDocument, blob } = pdfHarness([[0, 0, 600, 800], [0, 0, 600, 800]], true);
        const read = source.read.getMockImplementation()!;
        source.read.mockImplementation((begin, end) => begin === 65536 ? Promise.reject(new Error("range failed")) : read(begin, end));
        const book = await open();
        const signal = new AbortController().signal;
        await expect(book.pdfPage!(0, signal)).rejects.toThrow("range failed");
        expect(source.close).not.toHaveBeenCalled();
        expect(destroy).toHaveBeenCalledOnce();
        await expect(book.pdfPage!(1, signal)).resolves.toBe(blob);
        expect(getDocument).toHaveBeenCalledTimes(2);
        expect(source.read).toHaveBeenCalledWith(131072, 196608);
        disposeBook(book);
        expect(source.close).toHaveBeenCalledOnce();
    });

    it("rejects immediately instead of hanging when the PDF worker crashes during open", async () => {
        const { FakeWorker, FakePDFWorker, workers, pdfWorkerDestroy } = createWorkerStubs();
        vi.stubGlobal("Worker", FakeWorker);
        const { open, source, getDocument, pdf } = pdfHarness([[0, 0, 600, 800]]);
        Object.assign(pdf, { PDFWorker: FakePDFWorker });
        const destroy = vi.fn(() => new Promise<void>(() => {}));
        getDocument.mockImplementationOnce(() => ({
            destroy,
            promise: new Promise(() => {}),
        }));

        const opening = open();
        await vi.waitFor(() => expect(workers).toHaveLength(1));
        expect(workers[0].url).toBe("https://reader.test/pdfjs/pdf.worker.min.mjs");
        expect(workers[0].options).toEqual({ type: "module" });
        expect(FakePDFWorker.create).toHaveBeenCalledWith({ port: workers[0] });

        workers[0].emit("error", { message: "Uncaught TypeError: Promise.try is not a function" });
        await expect(opening).rejects.toThrow("PDF 解析进程异常：Uncaught TypeError: Promise.try is not a function");
        expect(workers[0].terminate).toHaveBeenCalledOnce();
        expect(pdfWorkerDestroy).toHaveBeenCalledOnce();
        expect(source.close).toHaveBeenCalledOnce();
    });

    it("recovers with a fresh worker when a PDF worker crashes during page rendering", async () => {
        const { FakeWorker, FakePDFWorker, workers, pdfWorkerDestroy } = createWorkerStubs();
        vi.stubGlobal("Worker", FakeWorker);
        const { open, source, getDocument, blob, pdf } = pdfHarness([[0, 0, 600, 800], [0, 0, 600, 800]]);
        Object.assign(pdf, { PDFWorker: FakePDFWorker });
        const cancel = vi.fn();
        let attempt = 0;
        getDocument.mockImplementation(() => {
            const currentAttempt = ++attempt;
            return {
                destroy: vi.fn(async () => {}),
                promise: Promise.resolve({
                    numPages: 2,
                    getOutline: async () => [],
                    async getPage() {
                        if (currentAttempt === 1) {
                            return {
                                view: [0, 0, 600, 800],
                                getViewport: () => ({ width: 600, height: 800 }),
                                render: () => ({ promise: new Promise<void>(() => {}), cancel }),
                                cleanup: () => {},
                            };
                        }
                        return {
                            view: [0, 0, 600, 800],
                            getViewport: () => ({ width: 600, height: 800 }),
                            render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
                            cleanup: () => {},
                        };
                    },
                }),
            };
        });

        const book = await open();
        const signal = new AbortController().signal;
        const firstPage = book.pdfPage!(0, signal);
        await vi.waitFor(() => expect(workers).toHaveLength(1));
        await Promise.resolve();
        workers[0].emit("messageerror");

        await expect(firstPage).rejects.toThrow("PDF 解析进程异常，请重试");
        expect(cancel).toHaveBeenCalledOnce();
        expect(workers[0].terminate).toHaveBeenCalledOnce();
        expect(pdfWorkerDestroy).toHaveBeenCalledOnce();
        expect(source.close).not.toHaveBeenCalled();

        await expect(book.pdfPage!(1, signal)).resolves.toBe(blob);
        expect(workers).toHaveLength(2);
        disposeBook(book);
        await vi.waitFor(() => expect(workers[1].terminate).toHaveBeenCalledOnce());
        expect(source.close).toHaveBeenCalledOnce();
    });

    it("rejects with a timeout error and terminates a silently stalled open or page render", async () => {
        vi.useFakeTimers();
        const { FakeWorker, FakePDFWorker, workers } = createWorkerStubs();
        vi.stubGlobal("Worker", FakeWorker);
        const { open, source, getDocument, blob, pdf } = pdfHarness([[0, 0, 600, 800]]);
        Object.assign(pdf, { PDFWorker: FakePDFWorker });

        getDocument.mockImplementationOnce(() => ({
            destroy: vi.fn(() => new Promise<void>(() => {})),
            promise: new Promise(() => {}),
        }));
        const stalledOpen = open();
        const openExpectation = expect(stalledOpen).rejects.toThrow("PDF 打开超时");
        await vi.advanceTimersByTimeAsync(30_000);
        await openExpectation;
        expect(workers[0].terminate).toHaveBeenCalledOnce();
        expect(source.close).toHaveBeenCalledOnce();

        source.close.mockClear();
        const cancel = vi.fn();
        let pageCalls = 0;
        getDocument.mockImplementation(() => ({
            destroy: vi.fn(async () => {}),
            promise: Promise.resolve({
                numPages: 1,
                getOutline: async () => [],
                async getPage() {
                    if (++pageCalls === 1) {
                        return {
                            view: [0, 0, 600, 800],
                            getViewport: () => ({ width: 600, height: 800 }),
                            render: () => ({ promise: new Promise<void>(() => {}), cancel }),
                            cleanup: () => {},
                        };
                    }
                    return {
                        view: [0, 0, 600, 800],
                        getViewport: () => ({ width: 600, height: 800 }),
                        render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
                        cleanup: () => {},
                    };
                },
            }),
        }));

        const book = await open();
        const signal = new AbortController().signal;
        const stalledPage = book.pdfPage!(0, signal);
        const pageExpectation = expect(stalledPage).rejects.toThrow("PDF 页面渲染超时");
        await vi.advanceTimersByTimeAsync(30_000);
        await pageExpectation;
        expect(cancel).toHaveBeenCalledOnce();
        expect(workers[1].terminate).toHaveBeenCalledOnce();
        expect(source.close).not.toHaveBeenCalled();

        await expect(book.pdfPage!(0, signal)).resolves.toBe(blob);
        expect(workers).toHaveLength(3);
        disposeBook(book);
        await vi.advanceTimersByTimeAsync(0);
        expect(workers[2].terminate).toHaveBeenCalledOnce();
    });

    it("polyfills Promise.withResolvers and preloads the main-thread worker on older WebViews", async () => {
        const originalWithResolvers = Object.getOwnPropertyDescriptor(Promise, "withResolvers");
        Reflect.deleteProperty(Promise, "withResolvers");
        try {
            const { FakeWorker, FakePDFWorker, workers } = createWorkerStubs();
            vi.stubGlobal("Worker", FakeWorker);
            const { source, pdf } = pdfHarness([[0, 0, 600, 800]]);
            Object.assign(pdf, { PDFWorker: FakePDFWorker });
            const loadedUrls: string[] = [];
            const book = await loadPdfBook(source, "legacy.pdf", async (url) => {
                loadedUrls.push(url);
                if (url.endsWith("pdf.worker.min.mjs")) {
                    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = { WorkerMessageHandler: {} };
                }
                return pdf as unknown as typeof import("pdfjs-dist");
            });
            const promiseCtor = Promise as PromiseConstructor & {
                withResolvers?: <T>() => {
                    promise: Promise<T>;
                    resolve: (value: T | PromiseLike<T>) => void;
                    reject: (reason?: unknown) => void;
                };
            };
            expect(typeof promiseCtor.withResolvers).toBe("function");
            const deferred = promiseCtor.withResolvers!<number>();
            deferred.resolve(42);
            await expect(deferred.promise).resolves.toBe(42);
            expect(loadedUrls).toEqual([
                "https://reader.test/pdfjs/pdf.min.mjs",
                "https://reader.test/pdfjs/pdf.worker.min.mjs",
            ]);
            expect(workers).toHaveLength(0);
            disposeBook(book);
        } finally {
            if (originalWithResolvers) {
                Object.defineProperty(Promise, "withResolvers", originalWithResolvers);
            }
        }
    });

    it("reads a large PDF range in bounded IPC chunks without closing the session", async () => {
        const size = 33 * 1024 * 1024;
        const invoke = vi.fn(async (command: string, args: { begin: number; end: number }) => {
            if (command === "pdf_range_open") return { sessionId: "pdf", length: 256 * 1024 * 1024 };
            if (command === "pdf_range_read") return new ArrayBuffer(args.end - args.begin);
        });
        vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke } });
        const source = await openPdfSource("hash");
        await expect(source.read(0, source.length)).rejects.toThrow("读取上限");
        expect((await source.read(0, size)).length).toBe(size);
        const reads = invoke.mock.calls.filter(([command]) => command === "pdf_range_read");
        expect(reads.length).toBe(size / (256 * 1024));
        expect(reads.every(([, { begin, end }]) => end - begin === 256 * 1024)).toBe(true);
        expect(invoke.mock.calls.some(([command]) => command === "pdf_range_close")).toBe(false);
        source.close();
    });
});
