/** Resolve only the percentage terms of an engine-computed spacing value.
 * Typed OM has already resolved em/rem and the winning cascade; calc/min/max
 * keep their length terms and are evaluated by the browser after substitution.
 */
export function projectPercentageSpacing(value: string, containingWidth: number, measure: number): string | null {
  if (!value.includes("%") || !Number.isFinite(containingWidth) || !Number.isFinite(measure) ||
      containingWidth <= 0 || measure <= 0 || containingWidth <= measure) return null;
  const projected = value.replace(/([+-]?(?:\d*\.\d+|\d+\.?\d*)(?:e[+-]?\d+)?)%/giu,
    (_, number: string) => `${Number(number) * measure / 100}px`);
  return projected === value ? null : projected;
}

/**
 * 正文直接子的百分比 spacing 以“本轮局部包含宽，且不超过版心上限”为基准。
 * 多栏容器自己的 content width 可能仍是整屏宽，直接子若只靠浏览器原生
 * 百分比会拿整屏宽；这里显式写成本轮单栏/局部宽，避免根宽度混入。
 */
export function projectPercentageSpacingToLocalWidth(
  value: string,
  containingWidth: number,
  measure: number,
): string | null {
  if (!value.includes("%") || !Number.isFinite(containingWidth) || !Number.isFinite(measure) ||
      containingWidth <= 0 || measure <= 0) return null;
  const target = Math.min(containingWidth, measure);
  const projected = value.replace(/([+-]?(?:\d*\.\d+|\d+\.?\d*)(?:e[+-]?\d+)?)%/giu,
    (_, number: string) => `${Number(number) * target / 100}px`);
  return projected === value ? null : projected;
}

interface PercentageSpacingFix {
  el: HTMLElement;
  property: string;
  value: string;
  priority: string;
}

const FULLPAGE_SELECTOR = ".illus, .kuchie, .cover, .duokan-image-fullscreen";

function restorePercentageSpacingFixes(fixes: PercentageSpacingFix[]): void {
  for (const { el, property, value, priority } of fixes.splice(0).reverse()) {
    if (value) el.style.setProperty(property, value, priority);
    else el.style.removeProperty(property);
  }
}

type PercentageProjector = (value: string, containingWidth: number, measure: number) => string | null;

interface PendingPercentageSpacingWrite {
  readonly el: HTMLElement;
  readonly property: string;
  readonly projected: string;
}

function collectPercentageSpacingWrites(
  win: Window,
  pending: PendingPercentageSpacingWrite[],
  el: HTMLElement,
  cs: CSSStyleDeclaration,
  properties: readonly string[],
  containingWidth: number,
  measure: number,
  projector: PercentageProjector,
): void {
  if (cs.writingMode !== "horizontal-tb" || !/^(static|relative)$/u.test(cs.position) || cs.float !== "none") return;
  let map: { get(property: string): { toString(): string } | undefined } | undefined;
  try { map = (el as HTMLElement & { computedStyleMap?(): typeof map }).computedStyleMap?.(); } catch { return; }
  if (!map) return; // An unreadable cascade must not be guessed from matched rules.
  const css = (win as Window & { CSS?: { supports(property: string, value: string): boolean } }).CSS;
  for (const property of properties) {
    const projected = projector(map.get(property)?.toString() ?? "", containingWidth, measure);
    if (projected === null || !css?.supports(property, projected)) continue;
    pending.push({ el, property, projected });
  }
}

function flushPercentageSpacingWrites(
  pending: readonly PendingPercentageSpacingWrite[],
  fixes: PercentageSpacingFix[],
): void {
  for (let i = 0; i < pending.length; i++) {
    const { el, property, projected } = pending[i];
    fixes.push({
      el,
      property,
      value: el.style.getPropertyValue(property),
      priority: el.style.getPropertyPriority(property),
    });
    el.style.setProperty(property, projected, "important");
  }
}

function allChildrenAreFullpage(viewer: HTMLElement): boolean {
  const children = viewer.children;
  if (children.length === 0) return false;
  for (let i = 0; i < children.length; i++) {
    if (!children[i].matches(FULLPAGE_SELECTOR)) return false;
  }
  return true;
}

/**
 * 根盒（html/body）padding 必须先于本轮栏几何处理：它参与确定分页根尺寸。
 * 这里只处理根 padding，不碰正文直接子的百分比 spacing。
 */
export function applyReaderRootPercentageSpacing(doc: Document, viewer: HTMLElement, measure: number): () => void {
  const win = doc.defaultView;
  const fixes: PercentageSpacingFix[] = [];
  if (!win || allChildrenAreFullpage(viewer)) return () => {};
  if (!Number.isFinite(measure) || measure <= 0) return () => {};
  const rootWidth = doc.documentElement.clientWidth;
  const padding = ["padding-top", "padding-bottom", "padding-left", "padding-right"];
  // Phase 1: Pure READ (no inline writes between root and body reads).
  const pending: PendingPercentageSpacingWrite[] = [];
  collectPercentageSpacingWrites(
    win,
    pending,
    doc.documentElement,
    win.getComputedStyle(doc.documentElement),
    padding,
    rootWidth,
    measure,
    projectPercentageSpacing,
  );
  collectPercentageSpacingWrites(
    win,
    pending,
    doc.body,
    win.getComputedStyle(doc.body),
    padding,
    rootWidth,
    measure,
    projectPercentageSpacing,
  );
  // Phase 2: Batched WRITE.
  flushPercentageSpacingWrites(pending, fixes);
  return () => restorePercentageSpacingFixes(fixes);
}

/**
 * 正文直接子的百分比 spacing 要在本轮 SpreadGeometry（单栏/局部内容宽）建立后
 * 处理。containingWidth 是这些直接子的真实包含块内容宽：分页直接子为物理栏
 * 宽，滚动直接子为 viewer 扣掉水平 padding 后的内容宽。嵌套盒仍由浏览器按
 * 自己的父盒解析，不在这里全局替换。
 */
export function applyReaderBodyPercentageSpacing(
  doc: Document,
  viewer: HTMLElement,
  containingWidth: number,
  measure: number,
): () => void {
  const win = doc.defaultView;
  const fixes: PercentageSpacingFix[] = [];
  if (!win || allChildrenAreFullpage(viewer)) return () => {};
  if (!Number.isFinite(containingWidth) || containingWidth <= 0 || !Number.isFinite(measure) || measure <= 0) {
    return () => {};
  }
  const properties = ["margin-top", "margin-bottom", "padding-top", "padding-bottom", "padding-left", "padding-right"];
  // Phase 1: Pure READ across all direct children (zero writes inside loop).
  const pending: PendingPercentageSpacingWrite[] = [];
  const children = viewer.children;
  for (let i = 0; i < children.length; i++) {
    const el = children[i] as HTMLElement;
    if (!el.classList.contains("reader-top") || el.matches(FULLPAGE_SELECTOR)) continue;
    const cs = win.getComputedStyle(el);
    if (parseFloat(cs.width) > measure + 0.5) continue; // Explicit breakout/full-width layouts.
    collectPercentageSpacingWrites(
      win,
      pending,
      el,
      cs,
      properties,
      containingWidth,
      measure,
      projectPercentageSpacingToLocalWidth,
    );
  }
  // Phase 2: Single batched WRITE pass.
  flushPercentageSpacingWrites(pending, fixes);
  return () => restorePercentageSpacingFixes(fixes);
}

export interface PercentageSpacingSession {
  /**
   * Install the root-padding pass for the current measure.  A previous handle is
   * replaced without being restored first, matching the paginator's existing
   * measure ordering.  `enabled` false installs a no-op handle, preserving the
   * vertical-mode guard that skipped the root pass.
   */
  applyRoot(doc: Document, viewer: HTMLElement, measure: number, enabled?: boolean): void;
  /** Append the direct-child pass to the current root handle. */
  applyBody(doc: Document, viewer: HTMLElement, containingWidth: number, measure: number): void;
  /** Restore both passes, if any.  Safe to call repeatedly. */
  restore(): void;
}

/**
 * Holds the two-phase percentage-spacing transaction so the paginator only owns
 * one field.  `applyRoot` and `applyBody` run at their existing fixed measure
 * positions; `restore` unwinds body first, then root.
 */
export function createPercentageSpacingSession(): PercentageSpacingSession {
  let restoreHandle: () => void = () => {};
  return {
    applyRoot(doc, viewer, measure, enabled = true) {
      restoreHandle = enabled ? applyReaderRootPercentageSpacing(doc, viewer, measure) : () => {};
    },
    applyBody(doc, viewer, containingWidth, measure) {
      const restoreBody = applyReaderBodyPercentageSpacing(doc, viewer, containingWidth, measure);
      const restoreRoot = restoreHandle;
      restoreHandle = () => {
        restoreBody();
        restoreRoot();
      };
    },
    restore() {
      restoreHandle();
      restoreHandle = () => {};
    },
  };
}

/**
 * 兼容旧调用的一步式入口。产品测量必须使用上面两个分阶段函数，避免在
 * 本轮 SpreadGeometry 建立前用整屏/body 宽处理正文直接子。
 * @deprecated 仅保留给旧调用方与定向诊断，不要在新接线中使用。
 */
export function applyReaderPercentageSpacing(
  doc: Document,
  viewer: HTMLElement,
  measure: number,
  bodyContainingWidth?: number,
): () => void {
  const restoreRoot = applyReaderRootPercentageSpacing(doc, viewer, measure);
  const bodyStyle = doc.defaultView?.getComputedStyle(doc.body);
  const bodyWidth = bodyContainingWidth ?? Math.max(
    0,
    doc.body.clientWidth - (parseFloat(bodyStyle?.paddingLeft ?? "") || 0) - (parseFloat(bodyStyle?.paddingRight ?? "") || 0),
  );
  const restoreBody = applyReaderBodyPercentageSpacing(doc, viewer, bodyWidth, measure);
  return () => {
    restoreBody();
    restoreRoot();
  };
}
