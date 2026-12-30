import type { CurlState } from "./curlGeometry";

export interface CurlRenderer {
  resize(width: number, height: number, dpr: number, maxPixels?: number): void;
  setPageTexture(page: HTMLCanvasElement | ImageBitmap, key: string): boolean | void;
  setTransientPageTexture?(page: HTMLCanvasElement | ImageBitmap): boolean;
  usePageTexture(key: string): boolean;
  clearPageTextures(): void;
  render(state: CurlState): void;
  dispose(): void;
}
