import { describe, it, expect, vi } from "vitest";
import { zipSync, strToU8 } from "fflate";
import {
  ArchiveClosedError,
  SelectiveEpubArchive,
  WorkerArchiveClient,
  canTransferArchiveBytes,
  createZipArchiveClient,
  takeArchiveBatch,
  outputTransferList,
} from "./selectiveArchive";
import { ChapterPreparationRegistry } from "../render/chapterPreparation";
import { unzipEpub } from "./zip";

describe("ZIP decompression budgets", () => {
  const container = "META-INF/container.xml";
  const limits = { entries: 3, entryBytes: 512, totalBytes: 700 };

  it.each([false, true])("enforces all limits (selective: %s)", (selective) => {
    const extract = (bytes: Uint8Array, paths: string[]) => selective
      ? new SelectiveEpubArchive(bytes, limits).extract(paths)
      : unzipEpub(bytes, limits);
    const base = { [container]: strToU8("<container/>") };
    const entry = new Uint8Array(400);
    expect(() => extract(zipSync({ ...base, a: entry, b: entry, c: entry }), ["a"]))
      .toThrow(/条目数量/);
    expect(() => extract(zipSync({ ...base, a: [new Uint8Array(513), { level: 0 }] }), ["a"]))
      .toThrow(/单个条目/);
    expect(() => extract(zipSync({ ...base, a: entry, b: entry }), ["a", "b"]))
      .toThrow(/总大小/);
    expect(extract(zipSync({ ...base, a: entry }), ["a"]).has("a")).toBe(true);
  });

  it.each([false, true])("rejects an undercounted directory (size also forged: %s)", (shorten) => {
    const data = strToU8("<container/>");
    const bytes = zipSync({ [container]: data, a: data, b: data, c: data });
    const view = new DataView(bytes.buffer);
    const eocd = bytes.length - 22;
    view.setUint16(eocd + 8, 1, true);
    view.setUint16(eocd + 10, 1, true);
    if (shorten) view.setUint32(eocd + 12, 46 + container.length, true);

    expect(() => unzipEpub(bytes, limits)).toThrow(/ZIP 目录无效/);
    expect(() => new SelectiveEpubArchive(bytes, limits)).toThrow(/ZIP 目录无效/);
  });

  it("ignores a ZIP64 locator signature inside an ordinary entry comment", () => {
    const data = strToU8("<container/>");
    const bytes = zipSync({ [container]: [data, { comment: "PK\x06\x07" + "x".repeat(16) }] });

    expect(unzipEpub(bytes).get(container)?.data).toEqual(data);
    expect(new SelectiveEpubArchive(bytes).extract([container]).get(container)).toEqual(data);
  });

  it("checks the extent of a genuine ZIP64 directory", () => {
    const data = strToU8("<container/>");
    const classic = zipSync({ [container]: data, a: data });
    const record = classic.length - 22;
    const locator = record + 56;
    const footer = locator + 20;
    const bytes = new Uint8Array(footer + 22);
    bytes.set(classic.subarray(0, record));
    bytes.set(classic.subarray(record), footer);
    const view = new DataView(bytes.buffer);
    view.setUint32(record, 0x06064b50, true);
    view.setBigUint64(record + 4, 44n, true);
    view.setBigUint64(record + 24, 2n, true);
    view.setBigUint64(record + 32, 2n, true);
    view.setBigUint64(record + 40, BigInt(view.getUint32(footer + 12, true)), true);
    view.setBigUint64(record + 48, BigInt(view.getUint32(footer + 16, true)), true);
    view.setUint32(locator, 0x07064b50, true);
    view.setBigUint64(locator + 8, BigInt(record), true);
    view.setUint32(locator + 16, 1, true);

    expect(unzipEpub(bytes, limits).get(container)?.data).toEqual(data);
    view.setBigUint64(record + 24, 1n, true);
    view.setBigUint64(record + 32, 1n, true);
    expect(() => unzipEpub(bytes, limits)).toThrow(/ZIP 目录无效/);
    expect(() => new SelectiveEpubArchive(bytes, limits)).toThrow(/ZIP 目录无效/);
  });

  it("checks actual Deflate output even when the declared expanded size is zero", () => {
    const bytes = zipSync({ [container]: new Uint8Array(4096) }, { level: 6 });
    const view = new DataView(bytes.buffer);
    const eocd = bytes.length - 22;
    const directory = view.getUint32(eocd + 16, true);
    expect(view.getUint16(directory + 10, true)).toBe(8);
    view.setUint32(directory + 24, 0, true);
    view.setUint32(22, 0, true);

    expect(() => unzipEpub(bytes, limits)).toThrow(/单个条目/);
    const archive = new SelectiveEpubArchive(bytes, limits);
    expect(archive.directory.get(container)?.expandedBytes).toBe(0);
    expect(() => archive.extract([container])).toThrow(/单个条目/);
    expect(unzipEpub(bytes).get(container)?.data).toEqual(new Uint8Array(4096));
  });

  it("accumulates output from multiple Deflate chunks", () => {
    const entry = new Uint8Array(32 * 1024);
    let seed = 1;
    for (let i = 0; i < entry.length; i++) {
      seed = Math.imul(seed, 1664525) + 1013904223;
      entry[i] = seed >>> 24;
    }
    const bytes = zipSync({ [container]: entry }, { level: 6 });
    const archive = new SelectiveEpubArchive(bytes, { ...limits, entryBytes: entry.length, totalBytes: entry.length });
    expect(archive.directory.get(container)!.compressedBytes).toBeGreaterThan(4096);
    expect(archive.extract([container]).get(container)).toEqual(entry);
  });

  it("charges selective reads across batches but does not double-charge rereads", () => {
    const entry = new Uint8Array(400);
    const archive = new SelectiveEpubArchive(zipSync({ a: entry, b: entry }), limits);
    expect(archive.extract(["a"]).get("a")).toEqual(entry);
    expect(archive.extract(["a"]).get("a")).toEqual(entry);
    expect(() => archive.extract(["b"])).toThrow(/总大小/);
  });
});

describe("SelectiveEpubArchive & ArchiveClient", () => {
  function makeMockEpub(): Uint8Array {
    return zipSync({
      mimetype: strToU8("application/epub+zip"),
      "META-INF/container.xml": strToU8(
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
      ),
      "OEBPS/content.opf": strToU8(
        '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata></metadata><manifest><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>'
      ),
      "OEBPS/ch1.xhtml": strToU8("<html xmlns=\"http://www.w3.org/1999/xhtml\"><body>Hello</body></html>"),
      "OEBPS/large-image.jpg": new Uint8Array(1024 * 100), // 100KB mock image
    });
  }

  it("正确读取目录，且不提前解压未请求的资源", () => {
    const bytes = makeMockEpub();
    const archive = new SelectiveEpubArchive(bytes);

    expect(archive.directory.has("mimetype")).toBe(true);
    expect(archive.directory.has("META-INF/container.xml")).toBe(true);
    expect(archive.directory.has("OEBPS/ch1.xhtml")).toBe(true);
    expect(archive.directory.has("OEBPS/large-image.jpg")).toBe(true);

    // 仅解压指定路径
    const extracted = archive.extract(["OEBPS/ch1.xhtml"]);
    expect(extracted.has("OEBPS/ch1.xhtml")).toBe(true);
    // 未请求的资源不出现在提取结果中
    expect(extracted.has("OEBPS/large-image.jpg")).toBe(false);

    archive.close();
  });

  it("请求不存在的资源时应抛出明确错误", () => {
    const bytes = makeMockEpub();
    const archive = new SelectiveEpubArchive(bytes);

    expect(() => archive.extract(["OEBPS/non-existent.xhtml"])).toThrow(/EPUB 资源不存在/);
    archive.close();
  });

  it("mimetype 内容非法不再由归档层拒绝，交给结构检查提示", () => {
    const brokenBytes = zipSync({
      mimetype: strToU8("text/plain"),
      "META-INF/container.xml": strToU8("<xml/>"),
    });
    const archive = new SelectiveEpubArchive(brokenBytes);
    expect(archive.directory.has("mimetype")).toBe(true);
    archive.close();
  });

  it("takeArchiveBatch 依据展开字节预算分批", () => {
    const bytes = makeMockEpub();
    const archive = new SelectiveEpubArchive(bytes);

    // 预算设为 50KB，遇到 100KB 的大图片应作为独立批次
    const batch1 = takeArchiveBatch(["OEBPS/ch1.xhtml", "OEBPS/large-image.jpg"], archive.directory, 500);
    expect(batch1).toEqual(["OEBPS/ch1.xhtml"]);

    const batch2 = takeArchiveBatch(["OEBPS/large-image.jpg"], archive.directory, 500);
    expect(batch2).toEqual(["OEBPS/large-image.jpg"]);

    archive.close();
  });

  it("outputTransferList 对输出 buffer 去重", () => {
    const u1 = new Uint8Array([1, 2, 3]);
    const u2 = new Uint8Array([4, 5, 6]);
    const map = new Map<string, Uint8Array>([
      ["a", u1],
      ["b", u2],
      ["c", new Uint8Array(u1.buffer, 1, 1)], // 共享同一 ArrayBuffer
    ]);
    const list = outputTransferList(map);
    expect(list.length).toBe(2);
  });
});

describe("ChapterPreparationRegistry", () => {
  it("同一目标复用 pending 并提升优先级", async () => {
    const released: string[] = [];
    const registry = new ChapterPreparationRegistry<string>((val) => released.push(val));

    let prepareCount = 0;
    let finishPrepare!: (val: string) => void;
    const preparePromise = new Promise<string>((resolve) => {
      finishPrepare = resolve;
    });

    const p1 = registry.request("ch1.xhtml", 2, (ctx) => {
      prepareCount++;
      return preparePromise.then((val) => {
        expect(ctx.priority()).toBe(0); // 应该已被提升为 0
        return val;
      });
    });

    // 等待 microtask 触发 prepare 执行
    await Promise.resolve();

    // 此时前台以高优先级 0 再次请求同一章节
    const p2 = registry.request("ch1.xhtml", 0, () => Promise.resolve("other"));

    // 复用同一个 Promise，不触发第二次 prepare
    expect(prepareCount).toBe(1);
    expect(p1).toBe(p2);

    finishPrepare("done-ch1");
    const result = await p1;
    expect(result).toBe("done-ch1");
    expect(registry.isReady("ch1.xhtml")).toBe(true);
  });

  it("已失效/取消的准备任务晚到结果会被 release 释放", async () => {
    const released: string[] = [];
    const registry = new ChapterPreparationRegistry<string>((val) => released.push(val));

    let finishPrepare!: (val: string) => void;
    const preparePromise = new Promise<string>((resolve) => {
      finishPrepare = resolve;
    });

    const p = registry.request("ch2.xhtml", 1, () => preparePromise);
    // 等待 prepare 真正开始执行
    await Promise.resolve();

    // 布局发生重排或重置，取消旧任务
    registry.reset();

    // 晚完成
    finishPrepare("late-ch2");

    await expect(p).rejects.toThrow();
    // 确保晚到结果被 release 销毁
    expect(released).toContain("late-ch2");
  });

  it("takeReady 转交所有权，retainReady 降为缓存", () => {
    const released: string[] = [];
    const registry = new ChapterPreparationRegistry<string>((val) => released.push(val));

    expect(registry.retainReady("ch3.xhtml", "val-ch3")).toBe(true);
    expect(registry.isReady("ch3.xhtml")).toBe(true);

    // takeReady 成功交出所有权
    const taken = registry.takeReady("ch3.xhtml", "val-ch3");
    expect(taken).toBe("val-ch3");
    expect(registry.isReady("ch3.xhtml")).toBe(false);

    // 再次 reset 不会释放已被宿主接管的 value
    registry.reset();
    expect(released).not.toContain("val-ch3");
  });
});

describe("ArchiveClient close convergence", () => {
  it("rejects pending worker requests with a unified closed error", async () => {
    const worker = {
      postMessage: vi.fn(),
      terminate: vi.fn(),
      onmessage: null,
      onerror: null,
    } as unknown as Worker;
    const client = new WorkerArchiveClient(worker, []);
    const pending = client.extract(["OEBPS/late.xhtml"]);
    expect(worker.postMessage).toHaveBeenCalledWith({
      id: 1,
      type: "extract",
      paths: ["OEBPS/late.xhtml"],
    });

    client.close();
    await expect(pending).rejects.toThrow(ArchiveClosedError);
    await expect(pending).rejects.toThrow("归档已关闭");
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it("transfers [bytes.buffer] only when transfer:true and bytes owns the whole ArrayBuffer", async () => {
    const owned = new Uint8Array([1, 2, 3, 4]);
    const slice = owned.subarray(1, 3);
    expect(canTransferArchiveBytes(owned)).toBe(true);
    expect(canTransferArchiveBytes(slice)).toBe(false);

    const calls: Array<{ data: unknown; transfer?: unknown[] }> = [];
    class FakeWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: ErrorEvent) => void) | null = null;
      constructor() {
        queueMicrotask(() => {
          this.onmessage?.({ data: { type: "ready" } } as MessageEvent);
        });
      }
      postMessage(data: unknown, transfer?: unknown[]) {
        calls.push({ data, transfer });
        queueMicrotask(() => {
          this.onmessage?.({ data: { id: 0, type: "init:ok", directory: [] } } as MessageEvent);
        });
      }
      terminate() {}
    }
    vi.stubGlobal("Worker", FakeWorker);
    try {
      const copyClient = await createZipArchiveClient(new Uint8Array([1, 2]), { transfer: false });
      copyClient.close();
      const buf = new Uint8Array([1, 2, 3, 4]);
      const moveClient = await createZipArchiveClient(buf, { transfer: true });
      moveClient.close();
      const initCalls = calls.filter((c) => (c.data as { type?: string })?.type === "init");
      expect(initCalls[0].transfer).toBeUndefined();
      expect(initCalls[1].transfer).toEqual([buf.buffer]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not detach bytes.buffer when a transfer:true Worker fails asynchronously before ready", async () => {
    const zipBytes = zipSync({
      "OEBPS/ch1.xhtml": strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><body>Hello</body></html>'),
    });
    const originalLength = zipBytes.byteLength;
    let postedInit = false;

    class BrokenModuleWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: ErrorEvent) => void) | null = null;
      constructor() {
        queueMicrotask(() => {
          this.onerror?.({ message: "module worker failed to load" } as ErrorEvent);
        });
      }
      postMessage(_data: unknown, _transfer?: unknown[]) {
        postedInit = true;
      }
      terminate() {}
    }

    vi.stubGlobal("Worker", BrokenModuleWorker);
    try {
      const client = await createZipArchiveClient(zipBytes, { transfer: true });
      expect(postedInit).toBe(false);
      expect(zipBytes.byteLength).toBe(originalLength);
      const extracted = await client.extract(["OEBPS/ch1.xhtml"]);
      expect(new TextDecoder().decode(extracted.get("OEBPS/ch1.xhtml")!)).toContain("Hello");
      client.close();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
