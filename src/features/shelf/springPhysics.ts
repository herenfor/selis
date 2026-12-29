/**
 * 书架动效共享弹簧物理、合成层读取与临时样式工具。
 * 供侧边栏切换、抽屉手势回弹、侧栏/状态栏弹性滑移指示线复用。
 */

export interface SpringParams {
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
  readonly durationMs: number;
}

export interface TransformSnapshot {
  readonly tx: number;
  readonly ty: number;
  readonly sx: number;
  readonly sy: number;
}

export type StyleRestore = () => void;

const TAIL_FADE_START = 0.82;

/** 计算弹簧阻尼比 ζ = c / (2 * sqrt(k * m))。 */
export function springDampingRatio(params: Pick<SpringParams, "stiffness" | "damping" | "mass">): number {
  return params.damping / (2 * Math.sqrt(Math.max(1e-6, params.stiffness * params.mass)));
}

/** 解析求值二阶质量-弹簧-阻尼系统在 `tSec` 处的归一化阶跃响应 `p(t)`（起点 0，稳态 1）。 */
export function evaluateSpringValue(params: SpringParams, tSec: number, initialVelocityNorm = 0): number {
  if (!(tSec > 0)) return 0;
  const { stiffness: k, damping: c, mass: m } = params;
  const w0 = Math.sqrt(Math.max(1e-6, k / m));
  const zeta = c / (2 * Math.sqrt(Math.max(1e-6, k * m)));
  const v0 = Math.max(-12, Math.min(12, Number.isFinite(initialVelocityNorm) ? initialVelocityNorm : 0));

  let residual: number;
  if (zeta < 1 - 1e-6) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    residual = Math.exp(-zeta * w0 * tSec) * (-Math.cos(wd * tSec) + ((v0 - zeta * w0) / wd) * Math.sin(wd * tSec));
  } else if (zeta > 1 + 1e-6) {
    const root = Math.sqrt(zeta * zeta - 1);
    const r1 = -w0 * (zeta - root);
    const r2 = -w0 * (zeta + root);
    const c1 = (v0 + r2) / (r1 - r2);
    residual = c1 * Math.exp(r1 * tSec) + (-1 - c1) * Math.exp(r2 * tSec);
  } else {
    residual = (-1 + (v0 - w0) * tSec) * Math.exp(-w0 * tSec);
  }
  return 1 + residual;
}

/** 按 120Hz 密度采样物理弹簧曲线，末尾 18% 平滑 Hermite 收敛至 1。 */
export function sampleSpringCurve(params: SpringParams, segments?: number, initialVelocityNorm = 0): number[] {
  const count = segments ?? Math.max(48, Math.min(120, Math.ceil(params.durationMs / 4)));
  const durationSec = Math.max(0.001, params.durationMs / 1000);
  const values = new Array<number>(count + 1);
  values[0] = 0;
  for (let i = 1; i < count; i++) {
    const u = i / count;
    const raw = evaluateSpringValue(params, u * durationSec, initialVelocityNorm);
    if (u > TAIL_FADE_START) {
      const s = (u - TAIL_FADE_START) / (1 - TAIL_FADE_START);
      values[i] = 1 + (raw - 1) * (1 - s * s * (3 - 2 * s));
    } else {
      values[i] = raw;
    }
  }
  values[count] = 1;
  return values;
}

export function safeComputedStyle(el: Element | null): CSSStyleDeclaration | null {
  if (!el || typeof window === "undefined" || typeof window.getComputedStyle !== "function") return null;
  return window.getComputedStyle(el);
}

function parseSnapshot(tx: number, ty: number, sx: number, sy: number): TransformSnapshot {
  return {
    tx: Number.isFinite(tx) ? tx : 0,
    ty: Number.isFinite(ty) ? ty : 0,
    sx: Number.isFinite(sx) && sx > 0 ? sx : 1,
    sy: Number.isFinite(sy) && sy > 0 ? sy : 1,
  };
}

/** 读取节点当前合成层实时平移与缩放（优先 `DOMMatrixReadOnly`，回退 `matrix`/`matrix3d`）。 */
export function readCurrentTransform(el: HTMLElement | null): TransformSnapshot | null {
  const raw = safeComputedStyle(el)?.transform;
  if (!raw || raw === "none") return null;
  if (typeof DOMMatrixReadOnly === "function") {
    try {
      const m = new DOMMatrixReadOnly(raw);
      return parseSnapshot(m.m41, m.m42, m.m11, m.m22);
    } catch {
      // Fall through to matrix regex parsing.
    }
  }
  const match = raw.match(/matrix(3d)?\(([^)]+)\)/);
  if (!match) return null;
  const n = match[2].split(",").map((part) => Number.parseFloat(part.trim()));
  if (match[1] && n.length >= 16) return parseSnapshot(n[12], n[13], n[0], n[5]);
  if (!match[1] && n.length >= 6) return parseSnapshot(n[4], n[5], n[0], n[3]);
  return null;
}

export function readCurrentOpacity(el: HTMLElement | null, fallback: number): number {
  const parsed = Number.parseFloat(safeComputedStyle(el)?.opacity ?? "");
  return Number.isFinite(parsed) ? Math.max(0, Math.min(1, parsed)) : fallback;
}

/** 同步对齐一组 WAAPI 动画的 `startTime`，消除跨元素相位撕裂。 */
export function syncAnimationStartTimes(animations: readonly Animation[]): void {
  let anchorTime: CSSNumberish | number | null = null;
  for (let i = 0; i < animations.length; i++) {
    const current = animations[i].timeline?.currentTime;
    if (current !== null && current !== undefined) {
      anchorTime = current;
      break;
    }
  }
  if (anchorTime === null) return;
  for (let i = 0; i < animations.length; i++) {
    try {
      animations[i].startTime = anchorTime;
    } catch {
      /* Read-only timeline startTime in synthetic mocks. */
    }
  }
}

export function saveInlineProperty(el: HTMLElement, prop: string): StyleRestore {
  const prev = el.style.getPropertyValue(prop);
  const priority = typeof el.style.getPropertyPriority === "function" ? el.style.getPropertyPriority(prop) : "";
  return () => {
    if (prev) el.style.setProperty(prop, prev, priority);
    else el.style.removeProperty(prop);
  };
}

export function setTempStyle(restores: StyleRestore[], el: HTMLElement, prop: string, value: string): void {
  restores.push(saveInlineProperty(el, prop));
  el.style.setProperty(prop, value);
}

export function setTempStyles(restores: StyleRestore[], el: HTMLElement, styles: Readonly<Record<string, string>>): void {
  for (const [prop, value] of Object.entries(styles)) setTempStyle(restores, el, prop, value);
}

export function restoreAllStyles(restores: readonly StyleRestore[]): void {
  for (let i = restores.length - 1; i >= 0; i--) restores[i]();
}

export function onAnimationSettled(anim: Animation, cb: () => void): void {
  if (anim.finished && typeof anim.finished.then === "function") {
    void anim.finished.then(cb, cb);
  } else {
    anim.onfinish = cb;
    anim.oncancel = cb;
  }
}

export function awaitAllAnimations(anims: readonly Animation[], cb: () => void): void {
  void Promise.all(anims.map((a) => (a.finished ? a.finished.catch(() => {}) : Promise.resolve()))).then(cb);
}

export function cancelAnimationSafe(anim: Animation | null | undefined): void {
  if (!anim) return;
  try {
    anim.cancel();
  } catch {
    /* Already cancelled or synthetic mock. */
  }
}
