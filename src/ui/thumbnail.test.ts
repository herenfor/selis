import { describe, expect, it, vi } from "vitest";
import {
  ThumbnailTaskQueue,
  deriveThumbnail,
  sniffImageDimensions,
  thumbnailMimeFor,
  thumbnailSize,
} from "./thumbnail";

describe("thumbnailSize", () => {
  it("keeps aspect ratio and stays inside 240×360", () => {
    expect(thumbnailSize(1200, 800)).toEqual({ width: 240, height: 160 });
    expect(thumbnailSize(800, 1200)).toEqual({ width: 240, height: 360 });
    expect(thumbnailSize(100, 100)).toEqual({ width: 100, height: 100 });
    expect(thumbnailSize(0, 100)).toBeNull();
  });
});

describe("thumbnailMimeFor", () => {
  it("uses JPEG for JPEG sources and WebP otherwise", () => {
    expect(thumbnailMimeFor("image/jpeg")).toBe("image/jpeg");
    expect(thumbnailMimeFor("image/png")).toBe("image/webp");
  });
});

function buildSyntheticJpeg(width: number, height: number, orientation?: number, littleEndian = true): Uint8Array {
  const chunks: number[] = [0xff, 0xd8]; // SOI
  if (orientation !== undefined) {
    // APP1 EXIF segment: length(2) + "Exif\0\0"(6) + TIFF(8) + IFD0 count(2) + 1 entry(12) + nextIFD(4) = 34 bytes
    const segLen = 34;
    chunks.push(0xff, 0xe1, (segLen >> 8) & 0xff, segLen & 0xff);
    chunks.push(0x45, 0x78, 0x69, 0x66, 0x00, 0x00); // Exif\0\0
    const tiff = new Uint8Array(26);
    const view = new DataView(tiff.buffer);
    if (littleEndian) {
      tiff[0] = 0x49;
      tiff[1] = 0x49;
    } else {
      tiff[0] = 0x4d;
      tiff[1] = 0x4d;
    }
    view.setUint16(2, 0x002a, littleEndian);
    view.setUint32(4, 8, littleEndian); // IFD0 starts at byte 8
    view.setUint16(8, 1, littleEndian); // 1 entry
    view.setUint16(10, 0x0112, littleEndian); // Orientation tag
    view.setUint16(12, 3, littleEndian); // SHORT
    view.setUint32(14, 1, littleEndian); // count = 1
    view.setUint16(18, orientation, littleEndian);
    view.setUint32(22, 0, littleEndian); // next IFD = 0
    chunks.push(...tiff);
  }
  // SOF0 segment: length=11 (2 + 1 precision + 2 height + 2 width + 1 components + 3 comp)
  chunks.push(
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9, // EOI
  );
  return new Uint8Array(chunks);
}

describe("sniffImageDimensions EXIF orientation", () => {
  it("applies EXIF Orientation 5-8 dimension swap for little-endian and big-endian JPEGs", () => {
    expect(sniffImageDimensions(buildSyntheticJpeg(800, 400, 1, true))).toEqual({ width: 800, height: 400 });
    expect(sniffImageDimensions(buildSyntheticJpeg(800, 400, 6, true))).toEqual({ width: 400, height: 800 });
    expect(sniffImageDimensions(buildSyntheticJpeg(800, 400, 8, false))).toEqual({ width: 400, height: 800 });
    expect(sniffImageDimensions(buildSyntheticJpeg(800, 400, 3, false))).toEqual({ width: 800, height: 400 });
  });
});

describe("deriveThumbnail", () => {
  it("decodes SVG through the isolated image path instead of rejecting its MIME", async () => {
    const createObjectURL = vi.fn(() => "blob:cover");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });

    class FakeImage {
      naturalWidth = 100;
      naturalHeight = 200;
      src = "";
      async decode(): Promise<void> {
        // Blob URL image decoding is the isolation boundary under test.
      }
    }
    vi.stubGlobal("Image", FakeImage);

    const drawImage = vi.fn();
    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({ drawImage })),
      toBlob(callback: BlobCallback, mime?: string): void {
        callback(new Blob(["derived"], { type: mime }));
      },
    };
    vi.stubGlobal("document", { createElement: vi.fn(() => canvas) });

    const result = await deriveThumbnail({
      bytes: new Uint8Array([60, 115, 118, 103, 62]),
      mime: "image/svg+xml",
    });

    expect(result?.mime).toBe("image/webp");
    expect(result?.bytes.byteLength).toBeGreaterThan(0);
    expect(canvas.width).toBe(100);
    expect(canvas.height).toBe(200);
    expect(drawImage).toHaveBeenCalledOnce();
    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:cover");
    vi.unstubAllGlobals();
  });
});

describe("ThumbnailTaskQueue", () => {
  it("never runs more than four tasks at once", async () => {
    const queue = new ThumbnailTaskQueue(4);
    let active = 0;
    let maximum = 0;
    const tasks = Array.from({ length: 12 }, (_, index) =>
      queue.enqueue(
        async () => {
          active += 1;
          maximum = Math.max(maximum, active);
          await new Promise((resolve) => setTimeout(resolve, index % 2));
          active -= 1;
          return index;
        }
      )
    );
    await expect(Promise.all(tasks)).resolves.toHaveLength(12);
    expect(maximum).toBe(4);
    expect(queue.activeCount).toBe(0);
    expect(queue.pendingCount).toBe(0);
  });

  it("cancels queued work before it starts", async () => {
    const queue = new ThumbnailTaskQueue(1);
    const release = defer();
    const first = queue.enqueue(async () => {
      await release.promise;
    });
    const controller = new AbortController();
    const secondTask = vi.fn(async () => "never");
    const second = queue.enqueue(secondTask, controller.signal);
    controller.abort();
    await expect(second).rejects.toMatchObject({ name: "AbortError" });
    release.resolve();
    await first;
    expect(secondTask).not.toHaveBeenCalled();
  });
});

function defer(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
