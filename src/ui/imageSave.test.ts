import { describe, expect, it, vi } from "vitest";
import type { ImageViewRequest } from "../render/imageActivation";
import {
  buildOriginalImageFileName,
  classifyImageSaveError,
  decodeDataImageUrl,
  detectImageFormat,
  ImageSaveError,
  MAX_ANDROID_GALLERY_IMAGE_BYTES,
  saveOriginalImage,
} from "./imageSave";

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const GIF_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00]);
const WEBP_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50]);
const AVIF_BYTES = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x61, 0x76, 0x69, 0x66, 0x00, 0x00, 0x00, 0x00,
  0x6d, 0x69, 0x66, 0x31, 0x61, 0x76, 0x69, 0x66,
]);
const BMP_BYTES = new Uint8Array([0x42, 0x4d, 0x36, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x36, 0x00, 0x00, 0x00]);
const SVG_BYTES = new TextEncoder().encode('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>');

const baseImage: ImageViewRequest = {
  src: "blob:reader/pic-1",
  alt: "插图",
  naturalWidth: 1200,
  naturalHeight: 800,
  chapterPath: "OEBPS/ch1.xhtml",
};

const labels = {
  dialogTitle: "保存原图",
  filterName: "图片文件",
};

describe("detectImageFormat", () => {
  it("magic bytes 优先于错误或缺失的 MIME 与路径后缀", () => {
    expect(detectImageFormat(PNG_BYTES, { mime: "image/jpeg", path: "bad.jpg" })?.mime).toBe("image/png");
    expect(detectImageFormat(JPEG_BYTES, { mime: "application/octet-stream", path: "cover.bin" })?.extension).toBe("jpg");
    expect(detectImageFormat(GIF_BYTES)?.mime).toBe("image/gif");
    expect(detectImageFormat(WEBP_BYTES)?.mime).toBe("image/webp");
    expect(detectImageFormat(AVIF_BYTES)).toMatchObject({ mime: "image/avif", extension: "avif", androidGalleryNative: false });
    expect(detectImageFormat(BMP_BYTES)).toMatchObject({ mime: "image/bmp", extension: "bmp", androidGalleryNative: false });

    const bomSvg = new Uint8Array([0xef, 0xbb, 0xbf, ...SVG_BYTES]);
    expect(detectImageFormat(bomSvg)).toMatchObject({ mime: "image/svg+xml", extension: "svg", androidGalleryNative: false });
  });

  it("魔数未命中时按 MIME 与路径后缀回退，仍未知则返回 null", () => {
    const unknown = new Uint8Array([0x01, 0x02, 0x03, 0x04]);
    expect(detectImageFormat(unknown, { mime: "image/jpg; charset=binary" })?.mime).toBe("image/jpeg");
    expect(detectImageFormat(unknown, { path: "OEBPS/Images/pic.webp#frag" })?.mime).toBe("image/webp");
    expect(detectImageFormat(unknown)).toBeNull();
  });
});

describe("buildOriginalImageFileName", () => {
  const fixedDate = new Date(2026, 11, 2);

  it("保留书名与书内资源原名，按真实格式校正扩展名并清洗非法字符", () => {
    expect(
      buildOriginalImageFileName({
        bookTitle: "呐喊 / 全集",
        resourcePath: "OEBPS/Images/ch01_cover.jpeg",
        extension: "jpg",
        date: fixedDate,
      }),
    ).toBe("呐喊 全集-ch01_cover.jpg");

    expect(
      buildOriginalImageFileName({
        bookTitle: "呐喊",
        resourcePath: "OEBPS/Images/呐喊-插图1.PNG",
        extension: "png",
        date: fixedDate,
      }),
    ).toBe("呐喊-插图1.png");
  });

  it("无原路径或原名不安全时回退安全文件名，且限制 UTF-8 字节长度低于 Android 上限", () => {
    expect(
      buildOriginalImageFileName({
        bookTitle: "故事新编",
        galleryIndex: 2,
        extension: "webp",
        date: fixedDate,
      }),
    ).toBe("SeLis-故事新编-3-20261202.webp");

    expect(
      buildOriginalImageFileName({
        resourcePath: "OEBPS/Images/..png",
        extension: "png",
        date: fixedDate,
      }),
    ).toBe("SeLis-20261202.png");

    const veryLong = buildOriginalImageFileName({
      bookTitle: "中".repeat(80),
      resourcePath: `OEBPS/Images/${"图".repeat(80)}.jpg`,
      extension: "jpg",
      date: fixedDate,
    });
    expect(new TextEncoder().encode(veryLong).byteLength).toBeLessThan(180);
    expect(veryLong.endsWith(".jpg")).toBe(true);
  });
});

describe("decodeDataImageUrl", () => {
  it("支持 base64 与 URL 编码的 data: 图片", () => {
    const b64 = btoa(String.fromCharCode(...PNG_BYTES));
    const decoded = decodeDataImageUrl(`data:image/png;base64,${b64}`);
    expect(decoded?.mime).toBe("image/png");
    expect(Array.from(decoded!.bytes)).toEqual(Array.from(PNG_BYTES));

    const svgData = decodeDataImageUrl("data:image/svg+xml,%3Csvg%20width%3D%2210%22%3E%3C%2Fsvg%3E");
    expect(svgData?.mime).toBe("image/svg+xml");
    expect(new TextDecoder().decode(svgData!.bytes)).toBe('<svg width="10"></svg>');
  });
});

describe("saveOriginalImage", () => {
  it("Android：书内 JPEG/WebP 原图原字节直通 save_image_to_gallery，不触发转码或 fetch", async () => {
    const saveToGallery = vi.fn().mockResolvedValue(undefined);
    const rasterizeToPng = vi.fn();
    const fetchBlob = vi.fn();

    const result = await saveOriginalImage(baseImage, {
      surface: "android",
      bookTitle: "呐喊",
      lookupResource: () => ({
        path: "OEBPS/Images/plate01.jpeg",
        blob: new Blob([JPEG_BYTES], { type: "application/octet-stream" }),
        mediaType: "application/octet-stream",
      }),
      labels,
      adapters: { saveToGallery, rasterizeToPng, fetchBlob },
    });

    expect(result).toEqual({
      status: "saved",
      target: "gallery",
      fileName: "呐喊-plate01.jpg",
      convertedToPng: false,
    });
    expect(rasterizeToPng).not.toHaveBeenCalled();
    expect(fetchBlob).not.toHaveBeenCalled();
    expect(saveToGallery).toHaveBeenCalledTimes(1);
    const [blob, fileName, mime] = saveToGallery.mock.calls[0] as [Blob, string, string];
    expect(fileName).toBe("呐喊-plate01.jpg");
    expect(mime).toBe("image/jpeg");
    expect(Array.from(new Uint8Array(await blob.arrayBuffer()))).toEqual(Array.from(JPEG_BYTES));
  });

  it("Android：SVG 等非相册白名单格式兜底转 PNG 后再存相册", async () => {
    const saveToGallery = vi.fn().mockResolvedValue(undefined);
    const rasterizeToPng = vi.fn().mockResolvedValue(new Blob([PNG_BYTES], { type: "image/png" }));

    const result = await saveOriginalImage(baseImage, {
      surface: "android",
      bookTitle: "图谱",
      lookupResource: () => ({
        path: "OEBPS/Images/diagram.svg",
        blob: new Blob([SVG_BYTES], { type: "image/svg+xml" }),
      }),
      labels,
      adapters: { saveToGallery, rasterizeToPng },
    });

    expect(result).toEqual({
      status: "saved",
      target: "gallery",
      fileName: "图谱-diagram.png",
      convertedToPng: true,
    });
    expect(rasterizeToPng).toHaveBeenCalledTimes(1);
    expect(saveToGallery).toHaveBeenCalledWith(expect.any(Blob), "图谱-diagram.png", "image/png");
  });

  it("Android：超 64 MiB 返回 too_large，权限拒绝映射为 permission 错误码", async () => {
    const saveToGallery = vi.fn();
    const oversized = { size: MAX_ANDROID_GALLERY_IMAGE_BYTES + 1, arrayBuffer: async () => new ArrayBuffer(0) } as unknown as Blob;
    const rasterizeToPng = vi.fn().mockResolvedValue(oversized);

    await expect(
      saveOriginalImage(baseImage, {
        surface: "android",
        lookupResource: () => ({
          path: "OEBPS/Images/big.svg",
          blob: new Blob([SVG_BYTES], { type: "image/svg+xml" }),
        }),
        labels,
        adapters: { saveToGallery, rasterizeToPng },
      }),
    ).rejects.toMatchObject({ code: "too_large" });
    expect(saveToGallery).not.toHaveBeenCalled();

    saveToGallery.mockRejectedValueOnce("permission");
    await expect(
      saveOriginalImage(baseImage, {
        surface: "android",
        lookupResource: () => ({
          path: "OEBPS/Images/p.png",
          blob: new Blob([PNG_BYTES], { type: "image/png" }),
        }),
        labels,
        adapters: { saveToGallery },
      }),
    ).rejects.toMatchObject({ code: "permission" });
  });

  it("Desktop：原字节保存（含 SVG）并正确处理取消对话框；Browser 走下载", async () => {
    const saveToFile = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    const savedSvg = await saveOriginalImage(baseImage, {
      surface: "desktop",
      bookTitle: "图谱",
      lookupResource: () => ({
        path: "OEBPS/Images/diagram.svg",
        blob: new Blob([SVG_BYTES], { type: "image/svg+xml" }),
      }),
      labels,
      adapters: { saveToFile },
    });
    expect(savedSvg).toEqual({ status: "saved", target: "file", fileName: "图谱-diagram.svg", convertedToPng: false });
    expect(saveToFile).toHaveBeenNthCalledWith(1, expect.any(Blob), "图谱-diagram.svg", "desktop", {
      title: "保存原图",
      filter: "图片文件",
      extensions: ["svg"],
    });

    const cancelled = await saveOriginalImage(baseImage, {
      surface: "desktop",
      lookupResource: () => ({
        path: "OEBPS/Images/p.jpg",
        blob: new Blob([JPEG_BYTES], { type: "image/jpeg" }),
      }),
      labels,
      adapters: { saveToFile },
    });
    expect(cancelled).toEqual({ status: "cancelled" });
    expect(saveToFile).toHaveBeenNthCalledWith(2, expect.any(Blob), "p.jpg", "desktop", {
      title: "保存原图",
      filter: "图片文件",
      extensions: ["jpg", "jpeg"],
    });

    const downloaded = await saveOriginalImage(baseImage, {
      surface: "browser",
      lookupResource: undefined,
      labels,
      date: new Date(2026, 11, 2),
      adapters: {
        saveToFile,
        fetchBlob: async () => new Blob([WEBP_BYTES]),
      },
    });
    expect(downloaded).toEqual({ status: "saved", target: "download", fileName: "SeLis-20261202.webp", convertedToPng: false });
  });

  it("拒绝非 blob:/data: 的外链 URL，防止绕过资源策略发起网络请求", async () => {
    const fetchBlob = vi.fn();
    await expect(
      saveOriginalImage(
        { ...baseImage, src: "https://example.com/evil.png" },
        { surface: "desktop", labels, adapters: { fetchBlob } },
      ),
    ).rejects.toBeInstanceOf(ImageSaveError);
    expect(fetchBlob).not.toHaveBeenCalled();
    expect(classifyImageSaveError("unavailable").code).toBe("unavailable");
  });
});
