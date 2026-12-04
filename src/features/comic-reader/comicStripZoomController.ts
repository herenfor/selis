/**
 * 纵向条漫双指缩放 Tier-0 GPU 控制器（P1-03）：
 *
 * 双指捏合期间绝不写 `--comic-strip-zoom`（避免每帧重排最多 96 张漫画页），
 * 仅在 `.comic-strip-layer` 上写入单条合成器 `transform: translate3d(tx, ty, 0) scale(rel)`
 * 锚定双指中心点；手指离开屏幕后再一次性提交目标缩放比例与锚点坐标，由宿主单次落盘布局宽度。
 */
import { COMIC_ZOOM_MAX } from "../../ui/comicZoom";

export interface StripPinchPoint {
  readonly x: number;
  readonly y: number;
}

export interface StripPinchGeometry {
  readonly relativeScale: number;
  readonly targetScale: number;
  readonly tx: number;
  readonly ty: number;
}

export interface StripPinchCommit {
  readonly finalScale: number;
  readonly midX: number;
  readonly midY: number;
}

const MIN_PREVIEW_SCALE = 0.88;

/**
 * 纯几何计算：把缩放起点 `(startScrollLeft + startMid.x, startScrollTop + startMid.y)`
 * 锁定在当前手指中点 `(mid.x, mid.y)` 下方，返回相对 `baseScale` 的合成层平移与缩放。
 */
export function computeStripPinchTransform(params: {
  readonly baseScale: number;
  readonly rawTargetScale: number;
  readonly startScrollLeft: number;
  readonly startScrollTop: number;
  readonly startMid: StripPinchPoint;
  readonly currentMid: StripPinchPoint;
  readonly maxScale?: number;
}): StripPinchGeometry {
  const maxScale = params.maxScale ?? COMIC_ZOOM_MAX;
  const safeBase = Math.max(1, params.baseScale);
  const previewTarget = Math.min(maxScale, Math.max(MIN_PREVIEW_SCALE, params.rawTargetScale));
  const targetScale = Math.min(maxScale, Math.max(1, params.rawTargetScale));
  const relativeScale = previewTarget / safeBase;

  const contentX = params.startScrollLeft + params.startMid.x;
  const contentY = params.startScrollTop + params.startMid.y;
  const tx = params.startScrollLeft + params.currentMid.x - contentX * relativeScale;
  const ty = params.startScrollTop + params.currentMid.y - contentY * relativeScale;

  return { relativeScale, targetScale, tx, ty };
}

interface ActivePinchSession {
  readonly layer: HTMLElement;
  readonly baseScale: number;
  readonly startDistance: number;
  readonly startScrollLeft: number;
  readonly startScrollTop: number;
  readonly startMid: StripPinchPoint;
  currentMid: StripPinchPoint;
  targetScale: number;
  pendingGeometry: StripPinchGeometry | null;
  rafHandle: number | null;
}

export class ComicStripZoomController {
  private session: ActivePinchSession | null = null;

  get active(): boolean {
    return this.session !== null;
  }

  begin(
    layer: HTMLElement,
    track: Pick<HTMLElement, "scrollLeft" | "scrollTop">,
    baseScale: number,
    startMid: StripPinchPoint,
    startDistance: number,
  ): void {
    this.cancel();
    const safeBase = Math.max(1, baseScale);
    layer.style.setProperty("transform-origin", "0 0");
    layer.style.setProperty("will-change", "transform");
    this.session = {
      layer,
      baseScale: safeBase,
      startDistance: Math.max(1, startDistance),
      startScrollLeft: track.scrollLeft,
      startScrollTop: track.scrollTop,
      startMid,
      currentMid: startMid,
      targetScale: safeBase,
      pendingGeometry: null,
      rafHandle: null,
    };
  }

  update(currentMid: StripPinchPoint, distance: number): StripPinchGeometry | null {
    const s = this.session;
    if (!s) return null;
    const rawTargetScale = s.baseScale * (Math.max(1, distance) / s.startDistance);
    const geometry = computeStripPinchTransform({
      baseScale: s.baseScale,
      rawTargetScale,
      startScrollLeft: s.startScrollLeft,
      startScrollTop: s.startScrollTop,
      startMid: s.startMid,
      currentMid,
    });
    s.currentMid = currentMid;
    s.targetScale = geometry.targetScale;
    s.pendingGeometry = geometry;

    if (s.rafHandle === null) {
      this.paint(s.layer, geometry);
      s.pendingGeometry = null;
      if (typeof requestAnimationFrame === "function") {
        s.rafHandle = requestAnimationFrame(() => {
          if (this.session !== s) return;
          s.rafHandle = null;
          if (s.pendingGeometry) {
            this.paint(s.layer, s.pendingGeometry);
            s.pendingGeometry = null;
          }
        });
      }
    }
    return geometry;
  }

  /** 手指抬起：清除 GPU 预览 transform，返回最终待提交的布局缩放与双指中心点。 */
  commit(): StripPinchCommit | null {
    const s = this.session;
    if (!s) return null;
    if (s.rafHandle !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(s.rafHandle);
    }
    s.layer.style.removeProperty("transform");
    s.layer.style.removeProperty("will-change");
    const result: StripPinchCommit = {
      finalScale: s.targetScale,
      midX: s.currentMid.x,
      midY: s.currentMid.y,
    };
    this.session = null;
    return result;
  }

  cancel(): void {
    const s = this.session;
    if (!s) return;
    if (s.rafHandle !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(s.rafHandle);
    }
    s.layer.style.removeProperty("transform");
    s.layer.style.removeProperty("will-change");
    this.session = null;
  }

  private paint(layer: HTMLElement, g: StripPinchGeometry): void {
    layer.style.setProperty("transform", `translate3d(${g.tx}px, ${g.ty}px, 0) scale(${g.relativeScale})`);
  }
}
