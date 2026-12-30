import type { CurlState } from "./curlGeometry";

export interface CurlRenderer {
  resize(width: number, height: number, dpr: number, maxPixels?: number): void;
  setPageTexture(page: HTMLCanvasElement | ImageBitmap, key: string): boolean | void;
  /** The two slots are independent: a cold verso must not evict the recto. */
  setTransientPageTexture?(page: HTMLCanvasElement | ImageBitmap, face?: "earlier" | "later"): boolean;
  usePageTexture(key: string): boolean;
  clearPageTextures(): void;
  render(state: CurlState): void;
  dispose(): void;
}
