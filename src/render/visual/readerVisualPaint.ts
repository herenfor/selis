import {
  type ColorAssistKind,
  type ReaderPaintHandle,
  type ReaderVisualPreferences,
} from "./readerVisualPreferences";
import {
  applyColorMatrixToRgba,
  buildNativeCssFilter,
  composeColorMatrices,
  composeColorMatrixChain,
  composeSRGBColorMatrix,
  formatColorMatrix,
  formatFilterNumber,
  grayscaleColorMatrixValues,
  invertColorMatrixValues,
  multiplyColorMatrices,
  parseColorMatrix,
  saturationColorMatrixValues,
} from "./colorMatrix";

declare module "./readerVisualPreferences" {
  interface ReaderPaintHandle {
    setInteractiveDegraded(active: boolean): void;
  }
}

export type { ReaderPaintHandle };
export {
  applyColorMatrixToRgba,
  buildNativeCssFilter,
  composeColorMatrices,
  composeColorMatrixChain,
  composeSRGBColorMatrix,
  formatColorMatrix,
  multiplyColorMatrices,
  parseColorMatrix,
};

export type ColorAssistMatrixProvider = (
  kind: Exclude<ColorAssistKind, "off">,
  strength: number,
) => string | null;

export interface ReaderVisualFilterNode {
  element: "feColorMatrix" | "feConvolveMatrix";
  attributes: Record<string, string>;
}

export interface AttachReaderPaintOptions {
  compareOriginal?: boolean;
  interactiveDegraded?: boolean;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const FILTER_CLASS = "reader-visual-filter-defs";
const OVERLAY_CLASS = "reader-visual-dim-overlay";

let nextFilterId = 0;
let colorAssistMatrixProvider: ColorAssistMatrixProvider | null = null;

/**
 * FX-2 registers its fused 4x5 matrix here. The matrix is emitted as the first
 * SVG filter primitive and is the only node that declares linearRGB.
 */
export function setColorAssistMatrixProvider(provider: ColorAssistMatrixProvider | null): void {
  colorAssistMatrixProvider = provider;
}

/** W3C CSS filter saturate() matrix. */
export function saturationFilterMatrix(saturation: number): string {
  return formatColorMatrix(saturationColorMatrixValues(saturation));
}

/** W3C CSS filter grayscale() matrix. */
export function grayscaleFilterMatrix(grayscale: number): string {
  return formatColorMatrix(grayscaleColorMatrixValues(grayscale));
}

/** RGB slope=-1/intercept=1, alpha identity. */
export function invertFilterMatrix(): string {
  return formatColorMatrix(invertColorMatrixValues());
}

/** Unsharp-style 3x3 kernel: [0,-q,0,-q,1+4q,-q,0,-q,0]. */
export function sharpenFilterKernel(sharpen: number): string {
  const q = sharpen;
  return [0, -q, 0, -q, 1 + 4 * q, -q, 0, -q, 0].map(formatFilterNumber).join(" ");
}

function activeColorAssistMatrix(preferences: ReaderVisualPreferences): string | null {
  const kind = preferences.colorAssist.kind;
  const strength = preferences.colorAssist.strength;
  if (kind === "off" || !(strength > 0) || !colorAssistMatrixProvider) return null;
  try {
    return colorAssistMatrixProvider(kind, strength);
  } catch {
    return null;
  }
}

function sameReaderVisualPreferences(
  a: ReaderVisualPreferences,
  b: ReaderVisualPreferences,
): boolean {
  return (
    a.enabled === b.enabled &&
    a.invert === b.invert &&
    a.grayscale === b.grayscale &&
    a.saturation === b.saturation &&
    a.sharpen === b.sharpen &&
    a.dim === b.dim &&
    a.colorAssist.kind === b.colorAssist.kind &&
    a.colorAssist.strength === b.colorAssist.strength
  );
}

/**
 * Build the ordered SVG primitive list shared by every viewport when SVG
 * filtering is required (`colorAssist` linearRGB or `effectiveSharpen > 0`).
 * Emits at most 3 primitives:
 *   1. [optional] FX-2 linearRGB matrix
 *   2. [optional] single fused sRGB matrix (`saturation -> grayscale -> invert`)
 *   3. [optional] sRGB `feConvolveMatrix` sharpen kernel
 */
export function readerVisualFilterNodes(
  preferences: ReaderVisualPreferences,
  colorAssistMatrix = activeColorAssistMatrix(preferences),
  options?: { degraded?: boolean },
): ReaderVisualFilterNode[] {
  const effectiveSharpen = options?.degraded ? 0 : preferences.sharpen;
  if (!colorAssistMatrix && !(effectiveSharpen > 0)) {
    return [];
  }
  const nodes: ReaderVisualFilterNode[] = [];
  if (colorAssistMatrix) {
    nodes.push({
      element: "feColorMatrix",
      attributes: {
        type: "matrix",
        values: colorAssistMatrix,
        "color-interpolation-filters": "linearRGB",
      },
    });
  }
  const srgbMatrix = composeSRGBColorMatrix(preferences);
  if (srgbMatrix) {
    nodes.push({
      element: "feColorMatrix",
      attributes: {
        type: "matrix",
        values: srgbMatrix,
        "color-interpolation-filters": "sRGB",
      },
    });
  }
  if (effectiveSharpen > 0) {
    nodes.push({
      element: "feConvolveMatrix",
      attributes: {
        order: "3",
        kernelMatrix: sharpenFilterKernel(effectiveSharpen),
        divisor: "1",
        edgeMode: "duplicate",
        preserveAlpha: "true",
        "color-interpolation-filters": "sRGB",
      },
    });
  }
  return nodes;
}

interface SurfaceRegistration {
  surface: HTMLElement;
  originalFilter: string;
  originalBackground: string;
  /** Same paper color as the visible reader background, applied only while filters are active. */
  background: string | null;
  interactiveDegraded: boolean;
}

interface PaintGroup {
  document: Document;
  overlayHost: HTMLElement;
  svg: Element;
  filter: Element;
  overlay: HTMLDivElement;
  filterId: string;
  surfaces: SurfaceRegistration[];
  preferences: ReaderVisualPreferences;
  compareOriginal: boolean;
  filterValue: string;
  filterSignature: string | null;
  effectiveDegraded: boolean;
  forceNextFlush: boolean;
  scheduled: boolean;
  pendingFrame: number | null;
}

/**
 * One mounted overlay host is one viewport. Multiple visible iframes in that
 * viewport can share the same filter resources, while each surface keeps its
 * own original inline filter for disposal.
 */
const paintGroups = new WeakMap<HTMLElement, PaintGroup>();

function createFilterId(): string {
  nextFilterId += 1;
  return `reader-visual-${nextFilterId}`;
}

function isGroupDegraded(group: PaintGroup): boolean {
  return group.surfaces.some((registration) => registration.interactiveDegraded);
}

function createPaintGroup(
  surface: HTMLElement,
  overlayHost: HTMLElement,
  initial: ReaderVisualPreferences,
  background: string | null,
  options?: AttachReaderPaintOptions,
): PaintGroup {
  const document = overlayHost.ownerDocument ?? surface.ownerDocument;
  if (!document) throw new Error("reader visual paint surface is not in a document");
  if (surface.ownerDocument && surface.ownerDocument !== document) {
    throw new Error("reader visual paint surface and overlay host must share one document");
  }

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", FILTER_CLASS);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  svg.setAttribute("style", "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none");
  const defs = document.createElementNS(SVG_NS, "defs");
  const filter = document.createElementNS(SVG_NS, "filter");
  const filterId = createFilterId();
  filter.setAttribute("id", filterId);
  filter.setAttribute("color-interpolation-filters", "sRGB");
  defs.appendChild(filter);
  svg.appendChild(defs);
  overlayHost.appendChild(svg);

  const overlay = document.createElement("div");
  overlay.className = OVERLAY_CLASS;
  overlay.setAttribute("aria-hidden", "true");
  overlay.setAttribute("style", [
    "position:absolute",
    "inset:0",
    "display:none",
    "pointer-events:none",
    "background:#000",
    "opacity:0",
  ].join(";"));
  overlayHost.appendChild(overlay);

  const initialDegraded = options?.interactiveDegraded === true;
  const group: PaintGroup = {
    document,
    overlayHost,
    svg,
    filter,
    overlay,
    filterId,
    surfaces: [{
      surface,
      originalFilter: surface.style.filter,
      originalBackground: surface.style.backgroundColor,
      background,
      interactiveDegraded: initialDegraded,
    }],
    preferences: initial,
    compareOriginal: options?.compareOriginal === true,
    filterValue: "none",
    filterSignature: null,
    effectiveDegraded: initialDegraded,
    forceNextFlush: false,
    scheduled: false,
    pendingFrame: null,
  };
  paintGroups.set(overlayHost, group);
  return group;
}

function applySurfaceState(group: PaintGroup, registration: SurfaceRegistration): void {
  const active = group.preferences.enabled && !group.compareOriginal;
  if (registration.surface.style.filter !== group.filterValue) {
    registration.surface.style.filter = group.filterValue;
  }
  const targetBackground =
    active && registration.background
      ? registration.background
      : registration.originalBackground;
  if (registration.surface.style.backgroundColor !== targetBackground) {
    registration.surface.style.backgroundColor = targetBackground;
  }
}

function acquirePaintGroup(
  surface: HTMLElement,
  overlayHost: HTMLElement,
  initial: ReaderVisualPreferences,
  background: string | null,
  options?: AttachReaderPaintOptions,
): PaintGroup {
  const existing = paintGroups.get(overlayHost);
  if (!existing) return createPaintGroup(surface, overlayHost, initial, background, options);
  if (surface.ownerDocument && surface.ownerDocument !== existing.document) {
    throw new Error("reader visual paint surface and overlay host must share one document");
  }
  if (existing.surfaces.some((registration) => registration.surface === surface)) {
    throw new Error("reader visual paint surface is already attached to this viewport");
  }
  const registration: SurfaceRegistration = {
    surface,
    originalFilter: surface.style.filter,
    originalBackground: surface.style.backgroundColor,
    background,
    interactiveDegraded: options?.interactiveDegraded === true,
  };
  existing.surfaces.push(registration);
  applySurfaceState(existing, registration);
  return existing;
}

function clearFilterNodes(group: PaintGroup): void {
  while (group.filter.firstChild) group.filter.removeChild(group.filter.firstChild);
}

function syncNodeAttributes(element: Element, target: Record<string, string>): void {
  const attrNames = typeof element.getAttributeNames === "function"
    ? element.getAttributeNames()
    : Array.from(element.attributes ?? [], (attr) => attr.name);
  for (const attrName of attrNames) {
    if (!Object.prototype.hasOwnProperty.call(target, attrName)) {
      element.removeAttribute(attrName);
    }
  }
  for (const [name, value] of Object.entries(target)) {
    if (element.getAttribute(name) !== value) {
      element.setAttribute(name, value);
    }
  }
}

function syncFilterNodes(group: PaintGroup, nodes: readonly ReaderVisualFilterNode[]): void {
  const existing = Array.from(group.filter.children);
  const matchesStructure =
    existing.length === nodes.length &&
    existing.every((el, index) => el.tagName.toLowerCase() === nodes[index].element.toLowerCase());

  if (matchesStructure) {
    let input = "SourceGraphic";
    nodes.forEach((node, index) => {
      const result = `${group.filterId}-result-${index}`;
      syncNodeAttributes(existing[index], {
        in: input,
        result,
        ...node.attributes,
      });
      input = result;
    });
    return;
  }

  clearFilterNodes(group);
  let input = "SourceGraphic";
  nodes.forEach((node, index) => {
    const element = group.document.createElementNS(SVG_NS, node.element);
    const result = `${group.filterId}-result-${index}`;
    const target: Record<string, string> = {
      in: input,
      result,
      ...node.attributes,
    };
    for (const [name, value] of Object.entries(target)) {
      element.setAttribute(name, value);
    }
    group.filter.appendChild(element);
    input = result;
  });
}

function applyGroupPreferences(
  group: PaintGroup,
  preferences: ReaderVisualPreferences,
  compareOriginal: boolean,
  force = false,
): void {
  const degraded = isGroupDegraded(group);
  const effectiveChanged =
    force ||
    group.filterSignature === null ||
    group.compareOriginal !== compareOriginal ||
    group.effectiveDegraded !== degraded ||
    !sameReaderVisualPreferences(group.preferences, preferences);
  if (!effectiveChanged) return;

  group.preferences = preferences;
  group.compareOriginal = compareOriginal;
  group.effectiveDegraded = degraded;
  group.overlayHost.setAttribute("data-visual-degraded", degraded ? "true" : "false");

  const active = preferences.enabled && !compareOriginal;
  const colorAssistMatrix = active ? activeColorAssistMatrix(preferences) : null;
  const nodes = active
    ? readerVisualFilterNodes(preferences, colorAssistMatrix, { degraded })
    : [];
  const filterValue = !active
    ? "none"
    : nodes.length > 0
      ? `url("#${group.filterId}")`
      : buildNativeCssFilter(preferences);
  const signature = active
    ? `${filterValue}|${nodes.length > 0 ? JSON.stringify(nodes) : ""}`
    : "off";

  if (signature !== group.filterSignature) {
    if (nodes.length > 0) {
      syncFilterNodes(group, nodes);
    } else {
      clearFilterNodes(group);
    }
    group.filterSignature = signature;
  }
  group.filterValue = filterValue;

  for (const registration of group.surfaces) {
    applySurfaceState(group, registration);
  }

  const dim = active ? preferences.dim : 0;
  if (dim > 0) {
    if (group.overlay.style.display !== "block") group.overlay.style.display = "block";
    const opacity = formatFilterNumber(dim);
    if (group.overlay.style.opacity !== opacity) group.overlay.style.opacity = opacity;
  } else {
    if (group.overlay.style.display !== "none") group.overlay.style.display = "none";
    if (group.overlay.style.opacity !== "0") group.overlay.style.opacity = "0";
  }
}

function cancelGroupFrame(group: PaintGroup): void {
  if (group.pendingFrame !== null && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(group.pendingFrame);
  }
  group.pendingFrame = null;
  group.scheduled = false;
}

function scheduleGroupFlush(group: PaintGroup): void {
  if (group.scheduled || group.surfaces.length === 0) return;
  group.scheduled = true;
  if (typeof requestAnimationFrame === "function") {
    group.pendingFrame = requestAnimationFrame(() => {
      group.scheduled = false;
      group.pendingFrame = null;
      const force = group.forceNextFlush;
      group.forceNextFlush = false;
      if (paintGroups.get(group.overlayHost) === group && group.surfaces.length > 0) {
        applyGroupPreferences(group, group.preferences, group.compareOriginal, force);
      }
    });
    return;
  }
  group.scheduled = false;
  const force = group.forceNextFlush;
  group.forceNextFlush = false;
  applyGroupPreferences(group, group.preferences, group.compareOriginal, force);
}

function removePaintGroup(group: PaintGroup): void {
  cancelGroupFrame(group);
  clearFilterNodes(group);
  group.svg.remove();
  group.overlay.remove();
  group.surfaces = [];
  paintGroups.delete(group.overlayHost);
}

/**
 * Attach a viewport-local visual filter and black overlay to one visible book
 * paint surface. Multiple surfaces attached to the same overlay host share
 * one filter id, one defs node, and one black overlay. It reads no layout,
 * starts no polling, and only mutates the surface filter property plus the
 * nodes it owns.
 */
export function attachReaderPaint(
  surface: HTMLElement,
  overlayHost: HTMLElement,
  initial: ReaderVisualPreferences,
  surfaceBackground: string | null = null,
  options?: AttachReaderPaintOptions,
): ReaderPaintHandle {
  const group = acquirePaintGroup(surface, overlayHost, initial, surfaceBackground, options);
  const targetCompareOriginal =
    options?.compareOriginal !== undefined ? options.compareOriginal : group.compareOriginal;
  if (
    (isGroupDegraded(group) && !group.effectiveDegraded) ||
    group.compareOriginal !== targetCompareOriginal
  ) {
    cancelGroupFrame(group);
    group.forceNextFlush = false;
    applyGroupPreferences(group, group.preferences, targetCompareOriginal, true);
  } else {
    applyGroupPreferences(group, group.preferences, targetCompareOriginal);
  }
  let disposed = false;

  return {
    update(preferences, compareOriginal) {
      if (disposed) return;
      if (
        group.compareOriginal === compareOriginal &&
        sameReaderVisualPreferences(group.preferences, preferences)
      ) {
        return;
      }
      group.preferences = preferences;
      group.compareOriginal = compareOriginal;
      group.forceNextFlush = true;
      scheduleGroupFlush(group);
    },
    setSurfaceBackground(background) {
      if (disposed) return;
      const registration = group.surfaces.find((candidate) => candidate.surface === surface);
      if (!registration) return;
      registration.background = background;
      applySurfaceState(group, registration);
    },
    setInteractiveDegraded(active) {
      if (disposed) return;
      const registration = group.surfaces.find((candidate) => candidate.surface === surface);
      if (!registration) return;
      const nextActive = Boolean(active);
      if (registration.interactiveDegraded === nextActive) return;
      const wasDegraded = group.effectiveDegraded;
      registration.interactiveDegraded = nextActive;
      const nextDegraded = isGroupDegraded(group);
      if (nextDegraded && (!wasDegraded || group.scheduled)) {
        // Synchronous flush on degradation entry: callers such as ChapterSeamDriver.prepareCover()
        // must immediately read the already-degraded CSS filter and never snapshot an emptied SVG filter.
        cancelGroupFrame(group);
        group.forceNextFlush = false;
        applyGroupPreferences(group, group.preferences, group.compareOriginal, true);
        return;
      }
      if (wasDegraded && !nextDegraded) {
        group.forceNextFlush = true;
        scheduleGroupFlush(group);
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      const wasDegraded = group.effectiveDegraded;
      const registration = group.surfaces.find((candidate) => candidate.surface === surface);
      group.surfaces = group.surfaces.filter((candidate) => candidate.surface !== surface);
      if (registration) {
        surface.style.filter = registration.originalFilter;
        surface.style.backgroundColor = registration.originalBackground;
      }
      if (group.surfaces.length === 0) {
        removePaintGroup(group);
        return;
      }
      if (wasDegraded && !isGroupDegraded(group)) {
        group.forceNextFlush = true;
        scheduleGroupFlush(group);
      }
    },
  };
}
