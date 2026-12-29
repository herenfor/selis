import type { CurlState } from "./curlGeometry";

export type Engine = "analytical" | "mesh";
export interface CurlStats {
  width: number;
  height: number;
  uploadMs: number;
  textureMB: number;
}

export interface CurlRenderer {
  resize(width: number, height: number, dpr: number, maxPixels?: number): void;
  setPageTexture(page: HTMLCanvasElement | ImageBitmap): void;
  render(state: CurlState): void;
  getStats(): CurlStats;
  dispose(): void;
}
