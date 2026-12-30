import type { CurlState } from "./curlGeometry";

export type TextureQuality = "dom" | "native";

export interface PageTextureUploadOptions {
  readonly quality?: TextureQuality;
  /** When false (off-frame background upload), preserve active unit bindings. */
  readonly bind?: boolean;
}

export interface CurlRenderer {
  resize(width: number, height: number, dpr: number, maxPixels?: number): void;
  setPageTexture(
    page: HTMLCanvasElement | ImageBitmap,
    key: string,
    options?: PageTextureUploadOptions,
  ): boolean | void;
  /** The two slots are independent: a cold verso must not evict the recto. */
  setTransientPageTexture?(page: HTMLCanvasElement | ImageBitmap, face?: "earlier" | "later"): boolean;
  /** Pure non-binding cache probe. Never mutates GL texture units. */
  hasPageTexture?(key: string, minQuality?: TextureQuality): boolean;
  /** Pure non-binding LRU recency refresh. Never mutates GL texture units. */
  touchPageTexture?(key: string): boolean;
  usePageTexture(key: string, face?: "earlier" | "later"): boolean;
  pinPageTextures?(keys: readonly string[]): void;
  unpinPageTextures?(): void;
  evictPageTexturesByPrefix?(prefix: string): void;
  clearPageTextures(): void;
  warmPipelines?(spread?: boolean): boolean;
  render(state: CurlState): void;
  dispose(): void;
}
