import {
  descriptorForEntry,
  loadThumbnailAsset,
  thumbnailTaskQueue,
  type ThumbnailProvider,
} from "../../../ui/thumbnail";
import {
  acquireCoverUrl,
  storeCoverUrl,
  type HeldCoverUrl,
} from "../../../ui/coverUrlCache";
import type { ShelfEntry } from "../../../ui/shelf";
import {
  ARC_ANGLE,
  ARC_RADIUS,
  clamp,
  mix,
  seededRandom,
  splitTitle,
  type SpatialBookModel,
} from "./spatialTypes";

export const ATLAS_CELL_H = 408;
const FRONT_W = 288;
const STRIP_W = 104;
const STRIP_X = 292;

export interface BookArt {
  image: HTMLImageElement | HTMLCanvasElement;
  spineBg: string;
  spineAcc: string;
  ink: string;
  isRealCover: boolean;
}

const CLOTH_PALETTES: ReadonlyArray<readonly [number, number, number]> = [
  [32, 65, 84],
  [126, 51, 39],
  [46, 90, 81],
  [215, 194, 154],
  [68, 56, 84],
  [92, 74, 58],
];

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const el = document.createElement("canvas");
  el.width = w;
  el.height = h;
  return el;
}

function luminance(rgb: readonly [number, number, number]): number {
  const [r, g, b] = rgb.map((v) => (v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function spinePaletteFromRgb(rgb: readonly [number, number, number]): {
  spineBg: string;
  spineAcc: string;
  ink: string;
} {
  const light = luminance(rgb) > 0.22;
  return {
    spineBg: `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`,
    spineAcc: light ? "#81532c" : "#e8c181",
    ink: light ? "#1a1613" : "#f4ebd9",
  };
}

let sampleCtx: CanvasRenderingContext2D | null = null;
function getSampleCtx(): CanvasRenderingContext2D | null {
  if (!sampleCtx) {
    sampleCtx = makeCanvas(12, 18).getContext("2d", { willReadFrequently: true });
  }
  return sampleCtx;
}

/** Sample left binding edge + center median of a real cover to produce a calm editorial cloth spine tint. */
export function extractClothTint(image: HTMLImageElement): [number, number, number] {
  const ctx = getSampleCtx();
  if (!ctx) return [54, 56, 66];
  ctx.drawImage(image, 0, 0, 12, 18);
  const pixels = ctx.getImageData(0, 0, 12, 18).data;
  const color = ([0, 1, 2] as const).map((k) => {
    const values = Array.from({ length: 216 }, (_, i) => pixels[i * 4 + k]);
    const edge = values.filter((_, i) => i % 12 < 3).sort((a, b) => a - b);
    values.sort((a, b) => a - b);
    return mix(values[108], edge[27], 0.62);
  }) as [number, number, number];
  const mean = (color[0] + color[1] + color[2]) / 3;
  const light = luminance(color) > 0.36;
  const base = light ? [224, 214, 195] : [54, 56, 66];
  return [0, 1, 2].map((i) =>
    Math.round(
      clamp(
        base[i] + (color[i] - mean) * 1.19 + (mean - (light ? 192 : 96)) * 0.22,
        light ? 150 : 22,
        light ? 241 : 114,
      ),
    ),
  ) as [number, number, number];
}

/** Paint a V1-style literary cloth cover for books without a cover or while a thumbnail is loading. */
export function paintLinenCover(book: SpatialBookModel): BookArt {
  const rgb = CLOTH_PALETTES[book.seed % CLOTH_PALETTES.length];
  const palette = spinePaletteFromRgb(rgb);
  const plate = makeCanvas(300, 428);
  const c = plate.getContext("2d");
  if (!c) return { image: plate, ...palette, isRealCover: false };

  const rand = seededRandom(book.seed);
  c.fillStyle = palette.spineBg;
  c.fillRect(0, 0, 300, 428);
  c.fillStyle = "rgba(255,255,255,0.045)";
  for (let i = 0; i < 428; i += 3) {
    c.fillRect(0, i, 300, 1);
    c.fillRect(i, 0, 1, 428);
  }
  c.strokeStyle = palette.spineAcc;
  c.lineWidth = 1.6;
  c.strokeRect(14, 14, 272, 400);
  c.lineWidth = 0.8;
  c.strokeRect(19, 19, 262, 390);

  const drawText = (str: string, x: number, y: number, size: number, color: string) => {
    c.font = `600 ${size}px Georgia,"Noto Serif CJK SC","Songti SC",serif`;
    c.fillStyle = color;
    c.textAlign = "center";
    c.fillText(str, x, y, 234);
  };
  drawText("S E L I S   /   藏 书", 150, 54, 11, palette.spineAcc);
  const lines = book.title.split(/[-—：:]/).map((s) => s.trim()).filter(Boolean).slice(0, 2);
  (lines.length ? lines : [book.title]).forEach((line, i) => {
    const trimmed = line.length > 14 ? `${line.slice(0, 13)}…` : line;
    drawText(trimmed, 150, 118 + i * 34, i ? 20 : 34, palette.ink);
  });
  if (book.author) drawText(book.author, 150, 184, 14, palette.spineAcc);

  c.save();
  c.beginPath();
  c.rect(22, 192, 256, 196);
  c.clip();
  c.beginPath();
  c.arc(90 + (book.seed % 4) * 32, 236, 28, 0, 2 * Math.PI);
  c.fillStyle = palette.spineAcc;
  c.fill();
  for (let j = 0; j < 3; j++) {
    c.beginPath();
    c.moveTo(22, 386);
    for (let x = 22; x < 280; x += 3) {
      c.lineTo(
        x,
        268 + j * 34 + 24 * Math.sin(x * 0.026 + book.seed + j * 2) + 8 * Math.cos(x * 0.09 + j) + 5 * rand(),
      );
    }
    c.lineTo(280, 386);
    c.closePath();
    c.fillStyle = palette.spineBg;
    c.fill();
    for (let i = 0; i < 12; i++) {
      c.globalAlpha = 1 - i / 13;
      c.stroke();
      c.translate(0, 2.5);
    }
    c.translate(0, -30);
    c.globalAlpha = 1;
  }
  c.restore();

  c.fillStyle = "#a33d28";
  c.fillRect(236, 354, 32, 32);
  c.strokeStyle = "#efd499";
  c.strokeRect(238, 356, 28, 28);
  drawText("藏", 252, 377, 18, "#f9e6bd");

  return { image: plate, ...palette, isRealCover: false };
}

/** Paint a 408x408 atlas cell: front cover + 1:1 unstretched vertical curved spine + solid cloth swatch. */
export function paintBookTile(
  ctx: CanvasRenderingContext2D,
  book: SpatialBookModel,
  art: BookArt,
): void {
  const { image, spineBg, spineAcc, ink } = art;
  ctx.fillStyle = spineBg;
  ctx.fillRect(0, 0, ATLAS_CELL_H, ATLAS_CELL_H);

  const imgW = image instanceof HTMLImageElement ? image.naturalWidth || image.width : image.width;
  const imgH = image instanceof HTMLImageElement ? image.naturalHeight || image.height : image.height;
  if (imgW > 0 && imgH > 0) {
    const crop = Math.min(imgW / book.aspect, imgH);
    const sw = crop * book.aspect;
    ctx.drawImage(image, (imgW - sw) / 2, (imgH - crop) / 2, sw, crop, 0, 0, FRONT_W, ATLAS_CELL_H);
  }

  const spineArcW = 2 * ARC_ANGLE * ARC_RADIUS * book.d;
  const physical = (ATLAS_CELL_H * spineArcW) / book.h;
  ctx.save();
  ctx.translate(STRIP_X + STRIP_W / 2, 0);
  // Exact 1:1 horizontal compensation prevents text stretch regardless of book thickness.
  ctx.scale((STRIP_W / ATLAS_CELL_H) / (spineArcW / book.h), 1);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = spineAcc;
  for (const y of [17, 24, 383, 390]) {
    ctx.fillRect(-physical * 0.38, y, physical * 0.76, y === 17 || y === 390 ? 3 : 1.5);
  }

  const [name, tag] = splitTitle(book.title);
  const glyphs = [...name.replace(/\s/g, "")];
  if (glyphs.length > 15) glyphs.splice(14, Infinity, "⋮");
  const size = clamp(272 / (Math.max(1, glyphs.length) * 1.18), 14.5, 22);
  const step = size * 1.18;
  ctx.font = `700 ${size}px "Noto Serif CJK SC","Songti SC",Georgia,serif`;
  ctx.fillStyle = ink;
  glyphs.forEach((ch, i) => {
    ctx.save();
    ctx.translate(0, 178 + (i - (glyphs.length - 1) / 2) * step);
    if ("「」『』（）()【】《》—～~-".includes(ch)) ctx.rotate(Math.PI / 2);
    ctx.fillText(ch, 0, 0);
    ctx.restore();
  });

  const badge = Math.min(physical * 0.76, 64);
  ctx.strokeStyle = spineAcc;
  ctx.lineWidth = 1.8;
  if (tag) {
    ctx.strokeRect(-badge / 2, 333, badge, 34);
    ctx.font = `bold ${Math.min(23, (badge - 5) / (tag.length * 0.56))}px Georgia,serif`;
    ctx.fillText(tag, 0, 351);
  } else {
    ctx.stroke(new Path2D("M-14 358L-5 344L0 351L7 339L15 358ZM7 339L4 358M-13 365H13"));
  }
  ctx.restore();
}

function coverCacheKey(entry: ShelfEntry): string {
  return `${entry.id}|${entry.contentHash}|${entry.thumbnailMime ?? ""}|${entry.coverMime ?? ""}`;
}

/**
 * Loads real thumbnails for mounted window books via SeLis's ThumbnailProvider & coverUrlCache,
 * releasing held object URLs and aborting in-flight requests cleanly on eviction or dispose.
 */
export class SpatialCoverLoader {
  private provider: ThumbnailProvider;
  private readonly artCache = new Map<string, BookArt>();
  private readonly heldUrls = new Map<string, HeldCoverUrl>();
  private readonly inflight = new Map<string, AbortController>();
  private readonly onReady: (bookId: string, art: BookArt) => void;
  private disposed = false;

  constructor(provider: ThumbnailProvider, onReady: (bookId: string, art: BookArt) => void) {
    this.provider = provider;
    this.onReady = onReady;
  }

  setProvider(provider: ThumbnailProvider): void {
    this.provider = provider;
  }

  getOrCreateArt(book: SpatialBookModel): BookArt {
    const existing = this.artCache.get(book.id);
    if (existing) return existing;
    const fallback = paintLinenCover(book);
    this.artCache.set(book.id, fallback);
    return fallback;
  }

  /** Synchronize cover requests with the currently mounted <=50-book GPU sliding window. */
  syncWindow(mounted: readonly SpatialBookModel[]): void {
    if (this.disposed) return;
    const activeIds = new Set(mounted.map((b) => b.id));

    for (const id of this.artCache.keys()) if (!activeIds.has(id)) this.artCache.delete(id);
    for (const [id, held] of this.heldUrls) {
      if (activeIds.has(id)) continue;
      held.release();
      this.heldUrls.delete(id);
    }
    for (const [id, ctrl] of this.inflight) {
      if (!activeIds.has(id)) {
        ctrl.abort();
        this.inflight.delete(id);
      }
    }

    for (const book of mounted) {
      const existing = this.artCache.get(book.id);
      if (existing?.isRealCover || !book.available) continue;
      if (this.inflight.has(book.id) || this.heldUrls.has(book.id)) continue;
      this.requestCover(book);
    }
  }

  private requestCover(book: SpatialBookModel): void {
    const key = coverCacheKey(book.entry);
    const cached = acquireCoverUrl(key);
    if (cached) {
      void this.decodeUrl(book, cached);
      return;
    }

    const ctrl = new AbortController();
    this.inflight.set(book.id, ctrl);
    void thumbnailTaskQueue
      .enqueue((signal) => loadThumbnailAsset(this.provider, descriptorForEntry(book.entry), signal), ctrl.signal)
      .then((asset) => {
        if (ctrl.signal.aborted || !asset?.bytes.byteLength) return;
        const url = URL.createObjectURL(
          new Blob([asset.bytes.slice().buffer as ArrayBuffer], {
            type: asset.mime || book.entry.coverMime || "image/jpeg",
          }),
        );
        return this.decodeUrl(book, storeCoverUrl(key, url, asset.bytes.byteLength));
      })
      .catch(() => { /* Keep the linen cover when the thumbnail is unavailable. */ })
      .finally(() => {
        if (this.inflight.get(book.id) === ctrl) this.inflight.delete(book.id);
      });
  }

  private async decodeUrl(book: SpatialBookModel, held: HeldCoverUrl): Promise<void> {
    this.heldUrls.set(book.id, held);
    const img = new Image();
    img.src = held.url;
    try {
      await img.decode();
    } catch {
      if (this.heldUrls.get(book.id) === held) {
        held.release();
        this.heldUrls.delete(book.id);
      }
      return;
    }
    if (this.heldUrls.get(book.id) !== held) return;
    const rgb = extractClothTint(img);
    const art: BookArt = {
      image: img,
      ...spinePaletteFromRgb(rgb),
      isRealCover: true,
    };
    this.artCache.set(book.id, art);
    this.onReady(book.id, art);
  }

  dispose(): void {
    this.disposed = true;
    for (const ctrl of this.inflight.values()) ctrl.abort();
    this.inflight.clear();
    for (const held of this.heldUrls.values()) held.release();
    this.heldUrls.clear();
    this.artCache.clear();
  }
}
