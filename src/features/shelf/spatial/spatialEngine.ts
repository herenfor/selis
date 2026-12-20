import type { Theme } from "../../../render/settings";
import type { ThumbnailProvider } from "../../../ui/thumbnail";
import {
  ATLAS_CELL_H,
  SpatialCoverLoader,
  paintBookTile,
  type BookArt,
} from "./spatialAtlas";
import { PERSP_K, intersectSpatialBox, projectSpatial, shelfView, spatialRay } from "./spatialProjection";
import {
  BOAT, BOAT_LAYER, PAVILION_LAYER, TEMPLE, TERRACE, WATERLINE, fillLandscapeRange, fishStart, landscapeCut,
} from "./spatialLandscape";
import { SCENERY_FRAGMENT, SCENERY_VERTEX, buildSceneryMesh } from "./spatialScenery";
import {
  POINT_FRAGMENT,
  POINT_VERTEX,
  SKY_FRAGMENT,
  SKY_VERTEX,
  SOLID_FRAGMENT,
  SOLID_VERTEX,
  buildNumberStripCanvas,
  buildShelfMesh,
  type MeshSection,
  type ShelfMeshData,
} from "./spatialShaders";
import {
  BUILD_CHUNK,
  CONFIRM_SPLATS,
  DEFAULT_SPLATS,
  PER_ROW,
  ROW_STEP,
  SPATIAL_SEASONS,
  SPLAT_STRIDE,
  WIN_ROWS,
  WIN_SLOTS,
  clamp,
  computeSplatAllocation,
  mix,
  resolveSpatialPalette,
  resolveSpatialSeason,
  seededRandom,
  type ForeEdgeCamera,
  type SpatialBookModel,
  type SpatialPrefs,
  type SpatialTelemetry,
  type ZheshanCamera,
} from "./spatialTypes";

interface GlProgram {
  handle: WebGLProgram;
  u: Record<string, WebGLUniformLocation | null>;
}

interface GlBuffer {
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
}

interface SplatBuffer extends GlBuffer {
  mountain: number;
  count: number;
}

interface SceneryBuffer extends GlBuffer {
  solidCount: number;
  glowCount: number;
}

interface LiveBook {
  model: SpatialBookModel;
  row: number;
  slot: number;
  home: number;
  turn: number;
  span: number;
  x: number;
  a: number;
  lift: number;
  swing: number;
  omega: number;
  read: number;
  X: [number, number, number];
  Y: [number, number, number];
  Z: [number, number, number];
  center: [number, number, number];
}

interface ShelfRow {
  id: number;
  books: LiveBook[];
  worldY: number;
  half: number;
}

export interface SpatialEngineCallbacks {
  onTelemetry: (t: SpatialTelemetry) => void;
  onSelectionChange: (index: number, hoverIndex: number) => void;
  onToast: (key: "oom" | "slowFallback" | "contextLost" | "contextRestored") => void;
  onPrefsAdjusted: (patch: Partial<SpatialPrefs>) => void;
}

const CAMERA_PITCH: Record<ZheshanCamera | ForeEdgeCamera, number> = {
  spine: 0.193,
  covers: 0.115,
  aerial: 1.07,
  oblique: 0.215,
  panorama: 0.15,
  front: 0.22,
};

const CAMERA_ANGLE: Partial<Record<ZheshanCamera | ForeEdgeCamera, number>> = {
  covers: 0.02,
  oblique: -0.87,
  panorama: -Math.PI / 2,
  front: 1.49,
};

export class SpatialShelfEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly cb: SpatialEngineCallbacks;
  private readonly loader: SpatialCoverLoader;
  private readonly mesh: ShelfMeshData;

  private readonly plate: HTMLCanvasElement;
  private readonly plateCtx: CanvasRenderingContext2D;
  private tile: HTMLCanvasElement;

  private backdrop!: GlProgram;
  private solid!: GlProgram;
  private points!: GlProgram;
  private scenery!: GlProgram;
  private pavilion!: SceneryBuffer;
  private boat!: SceneryBuffer;
  private geometry!: GlBuffer;
  private atlas!: WebGLTexture;
  private poseTex!: WebGLTexture;
  private decalsTex!: WebGLTexture;
  private splats: SplatBuffer | null = null;

  private readonly W = new Float32Array(9);
  private readonly stateBuf = new Float32Array(64 * 4 * 4);
  private readonly folds = new Float32Array(WIN_ROWS * 4);
  private readonly details = new Float32Array(WIN_SLOTS * 4);
  private readonly slotBookId: Array<string | null> = Array.from({ length: WIN_SLOTS }, () => null);
  private readonly lastUse = new Float64Array(WIN_SLOTS);

  private books: LiveBook[] = [];
  private rows: ShelfRow[] = [];
  private visibleRows: ShelfRow[] = [];
  private mounted: LiveBook[] = [];

  private prefs: SpatialPrefs;
  private theme: Theme;
  private compact = false;
  private reduceMotion = false;
  private clock = 0;
  private swimTime = 0;
  private mistTime = 0;
  private windLevel = 0.65;
  private panorama = 0;
  private readonly season = new Float32Array(4);
  private readonly seasonStart = new Float32Array(4);
  private seasonTarget = -1;
  private seasonBlend = 1;
  private nextSeasonCheck = 0;
  private width = 1;
  private height = 1;
  private dpr = 1;
  private topEdge = 80;
  private bottomEdge = 500;
  private skyTop = 56;
  private scale = 120;
  private cx = 0;
  private cy = 0;

  private camera: [number, number, number, number, number] = [0, 0.193, 1, 0.58, 5];
  private goal: [number, number, number, number, number] = [0, 0.193, 1, 0.58, 5];
  private panX = 0;
  private panY = 0;
  private panAnchor: [number, number, number] = [0, 0, 0];
  private scrollX = 0;
  private scrollY = 0;
  private lastScrollX = 0;
  private lastScrollY = 0;
  private lastZoom = 1;
  private targetScrollY = 0;
  private centerRow = -1;
  private active = 0;
  private hover = -1;
  private keyboardFocus = false;
  private pointerPos: { x: number; y: number } | null = null;
  private lruClock = 0;

  private rafId = 0;
  private buildRafId = 0;
  private pendingSplats: GlBuffer | null = null;
  private buildDone = 0;
  private buildTotal = 0;
  private contextLost = false;
  private disposed = false;

  private lastMs = 0;
  private fpsFrames = 0;
  private fpsMarkMs = 0;
  private slowTicks = 0;

  private readonly onContextLost: (e: Event) => void;
  private readonly onContextRestored: () => void;

  static isSupported(canvas: HTMLCanvasElement): WebGL2RenderingContext | null {
    try {
      return canvas.getContext("webgl2", { alpha: false, antialias: false });
    } catch {
      return null;
    }
  }

  constructor(
    canvas: HTMLCanvasElement,
    gl: WebGL2RenderingContext,
    provider: ThumbnailProvider,
    initialPrefs: SpatialPrefs,
    theme: Theme,
    cb: SpatialEngineCallbacks,
  ) {
    this.canvas = canvas;
    this.gl = gl;
    this.prefs = { ...initialPrefs };
    this.updateSeason(0.6);
    this.panorama = Number(initialPrefs.fcam === "panorama");
    this.theme = theme;
    this.cb = cb;
    this.mesh = buildShelfMesh();

    this.plate = document.createElement("canvas");
    this.plate.width = ATLAS_CELL_H;
    this.plate.height = ATLAS_CELL_H;
    const ctx = this.plate.getContext("2d");
    if (!ctx) throw new Error("2D canvas unavailable for spatial atlas");
    this.plateCtx = ctx;
    this.tile = this.plate;

    this.loader = new SpatialCoverLoader(provider, (bookId, art) => {
      this.repaintMountedBook(bookId, art);
    });

    this.onContextLost = (e: Event) => {
      e.preventDefault();
      this.discardBuild();
      this.contextLost = true;
      this.prefs.highPerf = false;
      this.cb.onPrefsAdjusted({ highPerf: false });
      this.cb.onToast("contextLost");
      this.emitTelemetry();
    };
    this.onContextRestored = () => {
      if (this.disposed) return;
      this.contextLost = false;
      this.initGL(DEFAULT_SPLATS, false);
      this.prefs.splats = DEFAULT_SPLATS;
      this.prefs.highPerf = false;
      this.cb.onPrefsAdjusted({ splats: DEFAULT_SPLATS, highPerf: false });
      this.cb.onToast("contextRestored");
      this.mount(Math.round(this.scrollY / ROW_STEP));
    };

    canvas.addEventListener("webglcontextlost", this.onContextLost);
    canvas.addEventListener("webglcontextrestored", this.onContextRestored);

    this.initGL(this.prefs.splats, this.prefs.highPerf);
    this.rafId = requestAnimationFrame(this.loop);
  }

  setProvider(provider: ThumbnailProvider): void {
    if (this.disposed) return;
    this.loader.setProvider(provider);
  }

  setTheme(theme: Theme): void {
    if (this.disposed) return;
    if (this.theme === theme) return;
    this.theme = theme;
    if (!this.contextLost) this.bindPalette();
  }

  private bindPalette(): void {
    if (this.disposed) return;
    const gl = this.gl;
    const { base, ink, gilt, paper, night, warm, custom } = resolveSpatialPalette(this.theme);
    for (const { handle, u } of [this.backdrop, this.solid, this.points, this.scenery]) {
      gl.useProgram(handle);
      gl.uniform4f(u.uBase, ...base, night ? 1 : 0);
      gl.uniform4f(u.uInk, ...ink, warm ? 1 : 0);
      gl.uniform4f(u.uGilt, ...gilt, custom ? 1 : 0);
      gl.uniform4f(u.uPaper, ...paper, custom ? 0.45 : 1);
    }
  }

  setReduceMotion(reduce: boolean): void {
    this.reduceMotion = reduce;
  }

  setViewport(width: number, height: number, topInset: number, toolsDocked = false): void {
    if (this.disposed) return;
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.compact = width <= 760;
    this.skyTop = topInset + (toolsDocked ? 14 : this.compact ? 48 : 22);
    this.topEdge = topInset + (toolsDocked ? 40 : this.compact ? 56 : 38);
    this.bottomEdge = height - (this.compact ? 24 : Math.min(42, Math.max(18, height * 0.06)));
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.max(1, Math.round(this.width * this.dpr));
    const ph = Math.max(1, Math.round(this.height * this.dpr));
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    if (!this.contextLost) {
      this.gl.viewport(0, 0, pw, ph);
    }
    const limitX = this.maxPanX(this.goal[2]);
    this.panX = clamp(this.panX, -limitX, limitX);
    this.scrollX = clamp(this.scrollX, -limitX, limitX);
  }

  setPrefs(next: SpatialPrefs): void {
    if (this.disposed) return;
    const styleChanged = next.style !== this.prefs.style;
    const camChanged = next.cam !== this.prefs.cam || next.fcam !== this.prefs.fcam;
    if (this.prefs.season !== next.season) this.nextSeasonCheck = 0;
    this.prefs = { ...next };

    if (styleChanged) {
      this.arrange(true);
    } else if (camChanged) {
      this.arrange(false);
      if (!this.reduceMotion) {
        for (const b of this.mounted) b.omega = 3 * Math.cos(b.model.index);
      }
    }
  }

  private updateSeason(dt: number): void {
    const now = Date.now();
    if (now >= this.nextSeasonCheck) {
      this.nextSeasonCheck = this.prefs.season === "auto" ? now + 60_000 : Infinity;
      const target = SPATIAL_SEASONS.indexOf(resolveSpatialSeason(this.prefs.season));
      if (target !== this.seasonTarget) {
        this.seasonStart.set(this.season);
        this.seasonTarget = target;
        this.seasonBlend = 0;
      }
    }
    if (this.seasonBlend === 1) return;
    const t = this.seasonBlend = this.reduceMotion ? 1 : Math.min(1, this.seasonBlend + dt / 0.6);
    const weight = t * t * (3 - 2 * t);
    for (let i = 0; i < 4; i++) this.season[i] = mix(this.seasonStart[i], Number(i === this.seasonTarget), weight);
  }

  setBooks(models: readonly SpatialBookModel[]): void {
    if (this.disposed) return;
    if (models.length === this.books.length && models.every((m, i) => m.id === this.books[i].model.id)) {
      this.books.forEach((book, i) => { book.model = models[i]; });
      if (!this.contextLost) this.mount(this.centerRow);
      return;
    }
    const prevId = this.books[this.active]?.model.id ?? null;
    const prevById = new Map(this.books.map((b) => [b.model.id, b]));

    this.books = models.map((m) => {
      const old = prevById.get(m.id);
      return {
        model: m,
        row: 0,
        slot: -1,
        home: old?.home ?? 0,
        turn: old?.turn ?? 1.4,
        span: old?.span ?? m.d,
        x: old?.x ?? 0,
        a: old?.a ?? 1.4,
        lift: old?.lift ?? 0,
        swing: old?.swing ?? 0,
        omega: old?.omega ?? 0,
        read: old ? old.read : m.progress / 100,
        X: [m.w, 0, 0],
        Y: [0, m.h, 0],
        Z: [0, 0, m.d],
        center: [0, 0, 0],
      };
    });

    const keepIdx = prevId ? this.books.findIndex((b) => b.model.id === prevId) : -1;
    this.active = keepIdx >= 0 ? keepIdx : 0;
    this.hover = -1;
    if (keepIdx < 0) this.keyboardFocus = false;
    this.centerRow = -1;

    const rowCount = Math.ceil(this.books.length / PER_ROW);
    this.rows = Array.from({ length: rowCount }, (_, id) => {
      const slice = this.books.slice(id * PER_ROW, (id + 1) * PER_ROW);
      for (const b of slice) b.row = id;
      return { id, books: slice, worldY: -id * ROW_STEP, half: 2.2 };
    });

    const targetRow = this.books[this.active]?.row ?? 0;
    this.scrollY = this.targetScrollY = targetRow * ROW_STEP;
    this.panY = 0;
    this.arrange(true);
    const limitX = this.maxPanX(this.goal[2]);
    this.panX = this.scrollX = this.compact ? clamp(this.books[this.active]?.home ?? 0, -limitX, limitX) : 0;
    if (!this.contextLost) {
      this.mount(targetRow);
    }
    this.cb.onSelectionChange(this.active, this.hover);
  }

  getActiveIndex(): number {
    return this.active;
  }

  getRowCount(): number {
    return this.rows.length;
  }

  clearKeyboardFocus(): void {
    this.keyboardFocus = false;
  }

  select(index: number, follow = !this.zoomed): void {
    if (!this.books.length) return;
    const clamped = clamp(index, 0, this.books.length - 1);
    if (!this.reduceMotion && this.keyboardFocus && this.active !== clamped && this.books[this.active]) {
      this.books[this.active].omega = -2.6;
    }
    if (this.hover !== clamped) this.hover = -1;
    this.active = clamped;
    this.keyboardFocus = false;
    if (!this.reduceMotion && this.books[clamped]) this.books[clamped].omega = 5;
    if (follow) this.centerSelection();
    this.cb.onSelectionChange(this.active, this.hover);
  }

  stepBy(dir: number): void {
    const n = this.books.length;
    if (!n) return;
    const next = (this.active + dir + n) % n;
    this.select(next, true);
    this.keyboardFocus = true;
  }

  stepRow(dir: number): void {
    this.scrollToRow(Math.round(this.targetScrollY / ROW_STEP) + dir);
  }

  scrollToRow(row: number): void {
    if (!this.rows.length) return;
    const r = clamp(row, 0, this.rows.length - 1);
    this.panY = 0;
    this.targetScrollY = r * ROW_STEP;
    if (Math.abs(this.targetScrollY - this.scrollY) > WIN_ROWS * ROW_STEP) {
      this.scrollY = this.targetScrollY + Math.sign(this.scrollY - this.targetScrollY) * 0.49 * ROW_STEP;
    }
  }

  scrollByWheel(deltaY: number): void {
    if (!this.rows.length) return;
    const step = deltaY / Math.max(110, this.scale * ROW_STEP * 0.73);
    this.scrollToRow(this.targetScrollY / ROW_STEP + step);
  }

  zoom(factor: number): void {
    this.goal[2] = clamp(this.goal[2] * factor, 0.58, 2.6);
    const overscan = Math.max(0, this.goal[2] - 1) * 1.4;
    this.panY = clamp(this.panY, -overscan, overscan);
    const limitX = this.maxPanX(this.goal[2]);
    this.panX = clamp(this.panX, -limitX, limitX);
  }

  resetCamera(): void {
    this.goal[2] = 1;
    this.panY = 0;
    this.arrange(false);
    this.centerSelection();
    if (!this.reduceMotion) {
      for (const b of this.mounted) b.omega = 3 * Math.cos(b.model.index);
    }
  }

  get zoomed(): boolean {
    return this.goal[2] > 1.05;
  }

  orbit(dx: number, dy: number): void {
    this.keyboardFocus = false;
    this.setHover(-1);
    this.goal[0] = clamp(this.goal[0] - dx * 0.004, -1.32, 1.32);
    this.goal[1] = clamp(this.goal[1] + dy * 0.004, 0.05, 1.39);
  }

  beginPan(x: number, y: number): void {
    if (this.disposed) return;
    const px = (x - this.cx) / this.scale, py = (this.cy - y) / this.scale;
    const ray = spatialRay(this.W, px, py);
    const z = this.pickBook(ray).depth ?? this.shelfDepth(ray) ?? 0;
    const w = 1 - PERSP_K * z;
    this.panAnchor = [px * w, py * w, z];
  }

  pan(dx: number, dy: number, touch = false): void {
    if (!this.rows.length) return;
    const [, , zoom, depth] = this.camera;
    const last = this.rows.length - 1;
    // Solve (y + delta * rowY) / (w - K * delta * rowZ) at the grabbed depth.
    const [x, y, z] = this.panAnchor;
    const w = 1 - PERSP_K * z;
    const rowX = -depth * this.W[6];
    const rowY = ROW_STEP * this.W[4] - depth * this.W[7];
    const rowZ = ROW_STEP * this.W[5] - depth * this.W[8];
    const target = y / w + this.panY - dy / this.scale;
    const inset = this.rowFocus(0, zoom);
    const focus = this.rowFocus(this.scrollY / ROW_STEP, zoom);
    const next = focus + (target * w - y) / Math.max(0.001, rowY + PERSP_K * target * rowZ);
    const bounded = clamp(next, inset, last - inset);
    const delta = bounded - focus;
    this.panAnchor = [x + rowX * delta, y + rowY * delta, z + rowZ * delta];
    const dest = this.panAnchor;
    const nextW = 1 - PERSP_K * dest[2];
    const row = this.rowFocus(bounded, zoom, true);
    const overscan = Math.max(0, this.goal[2] - 1) * 1.4;
    this.panY = clamp(target - dest[1] / nextW, -overscan, overscan);
    this.scrollY = this.targetScrollY = row * ROW_STEP;
    const limitX = this.maxPanX(this.goal[2]);
    this.panX = this.scrollX = clamp(this.scrollX - dx / this.scale + dest[0] / nextW - x / w, -limitX, limitX);
    if (touch && !this.zoomed) this.goal[1] = clamp(this.goal[1] + dy * 0.001, 0.05, 1.39);
  }

  private rowEdge(): number {
    const room = this.bottomEdge - this.topEdge;
    return Math.min(room < 340 ? 0.22 : 1, Math.max(0, (this.rows.length - 1) * 0.5));
  }

  private fitMetrics(view: ArrayLike<number>, depth: number, half: number) {
    const edge = this.rowEdge();
    const fullSpan = 2 * half + 0.3;
    const fittingHalf = this.compact ? Math.min(fullSpan, Math.max(4.4, this.width / 72)) / 2 : fullSpan / 2;
    let peak = 0, foot = 0, reach = 0, fit = 0;
    for (const r of [-edge, edge]) for (const x of [-1, 1]) {
      for (const y of [-0.6, 1.95]) for (const z of [-1.03, 1.11]) {
        const q = projectSpatial(view, [x * fittingHalf, y - r * ROW_STEP, z + r * depth]);
        peak = Math.max(peak, q[1]); foot = Math.max(foot, -q[1]);
        fit = Math.max(fit, Math.abs(q[0]));
        reach = Math.max(reach, this.compact ? Math.abs(projectSpatial(view, [x * half, y - r * ROW_STEP, z + r * depth])[0]) : fit);
      }
    }
    const room = this.bottomEdge - this.topEdge;
    const span = 2 * fit;
    const fittedScale = Math.min(
      (this.width - (this.compact ? 0 : 124)) / span,
      Math.max(145, room) / (peak + foot),
    );
    const baseScale = fittedScale * (1 + (this.compact ? 0.025 : 0.055) * this.panorama);
    return { peak, foot, baseScale, reach };
  }

  private maxPanX(zoom: number): number {
    const [yaw, tilt, , depth, half] = this.goal;
    const { baseScale, reach } = this.fitMetrics(shelfView(yaw, tilt), depth, half);
    const projectedScale = Math.max(1, baseScale * zoom);
    const fit = Math.max(0, reach - (this.width - (this.compact ? 16 : 124)) / (2 * projectedScale));
    return zoom > 1.05 ? Math.max(fit + 1.0, reach * 0.9) : fit;
  }

  private rowFocus(row: number, zoom: number, inverse = false): number {
    const last = this.rows.length - 1;
    const edge = this.rowEdge();
    const weight = 0.86 / Math.max(1, zoom);
    return mix(row, clamp(row, edge, last - edge), inverse ? -weight / (1 - weight) : weight);
  }

  pauseHover(): void {
    this.pointerPos = null;
  }

  setPointer(pos: { x: number; y: number } | null): void {
    this.pointerPos = pos;
    this.setHover(pos ? this.hitTest(pos.x, pos.y) : -1);
  }

  private setHover(index: number): void {
    if (index >= 0) this.keyboardFocus = false;
    if (this.hover === index) return;
    this.hover = index;
    if (index >= 0 && !this.reduceMotion && this.books[index]) {
      this.books[index].omega = 4.2;
    }
    this.cb.onSelectionChange(this.active, this.hover);
  }

  /** Perspective ray intersection against mounted book bounding boxes. */
  hitTest(x: number, y: number): number {
    if (y < this.topEdge || y > this.bottomEdge) return -1;
    return this.pickBook(spatialRay(this.W, (x - this.cx) / this.scale, (this.cy - y) / this.scale)).hitId;
  }

  private pickBook(ray: ReturnType<typeof spatialRay>) {
    let hitId = -1, nearest = -Infinity;
    for (const b of this.mounted) {
      const depth = intersectSpatialBox(ray, b.center, [b.X, b.Y, b.Z]);
      if (depth !== null && depth > nearest) {
        nearest = depth;
        hitId = b.model.index;
      }
    }
    return { hitId, depth: hitId === -1 ? null : nearest };
  }

  isOnShelf(x: number, y: number, book = this.hitTest(x, y)): boolean {
    if (book >= 0) return true;
    return this.shelfDepth(spatialRay(this.W, (x - this.cx) / this.scale, (this.cy - y) / this.scale)) !== null;
  }

  private shelfDepth(ray: ReturnType<typeof spatialRay>) {
    let nearest: number | null = null;
    for (const [i, row] of this.visibleRows.entries()) {
      const depth = intersectSpatialBox(ray, [0, this.folds[i * 4 + 1], this.folds[i * 4 + 2]],
        [[1, 0, 0], [0, 1, 0], [0, 0, 1]], [-row.half - 0.5, -0.55, -1.1], [row.half + 0.5, 1.95, 1.15]);
      if (depth !== null && (nearest === null || depth > nearest)) nearest = depth;
    }
    return nearest;
  }

  cancelBuild(): void {
    if (this.disposed) return;
    this.discardBuild();
    if (!this.splats) this.startSplatBuild(DEFAULT_SPLATS, false);
    this.emitTelemetry();
  }

  private discardBuild(): void {
    cancelAnimationFrame(this.buildRafId);
    if (this.pendingSplats) this.deleteBuffer(this.pendingSplats);
    this.pendingSplats = null;
  }

  startSplatBuild(total: number, highPerf: boolean): void {
    if (this.disposed) return;
    this.discardBuild();
    if (this.contextLost) return;
    if (this.splats && this.splats.count === total) {
      this.prefs.highPerf = highPerf;
      this.cb.onPrefsAdjusted({ splats: total, highPerf });
      this.emitTelemetry();
      return;
    }

    const { mountain, layers } = computeSplatAllocation(total);
    const gl = this.gl;
    // Keep the previous cloud visible and reuse one CPU chunk, even for custom budgets.
    const data = new Float32Array(Math.min(total, BUILD_CHUNK) * SPLAT_STRIDE);
    try {
      this.pendingSplats = this.createBuffer([4, 4]);
      while (gl.getError() !== gl.NO_ERROR) { /* clear errors left by a prior canvas owner */ }
      gl.bufferData(gl.ARRAY_BUFFER, total * SPLAT_STRIDE * data.BYTES_PER_ELEMENT, gl.STATIC_DRAW);
    } catch {
      return this.handleBuildFailure(total);
    }
    if (gl.getError() !== gl.NO_ERROR) return this.handleBuildFailure(total);

    const rand = seededRandom(38);
    const bookSpan = total - mountain;
    let cursor = 0;

    const putDot = (x: number, y: number, id: number, f: number, leaf: number, size: number) => {
      data[cursor++] = x;
      data[cursor++] = y;
      data[cursor++] = -0.051 - 0.898 * f;
      data[cursor++] = 0;
      data[cursor++] = id;
      data[cursor++] = f;
      data[cursor++] = leaf;
      data[cursor++] = size;
    };

    const fillBooks = (start: number, end: number) => {
      for (let i = start; i < end; i++) {
        const p = i - mountain;
        const id = Math.floor((p * WIN_SLOTS) / bookSpan);
        const first = Math.ceil((id * bookSpan) / WIN_SLOTS);
        const n = Math.max(1, Math.ceil(((id + 1) * bookSpan) / WIN_SLOTS) - first);
        const sheet = Math.floor(((p - first) * layers) / n);
        const offset = Math.ceil((sheet * n) / layers);
        const k = p - first - offset;
        const m = Math.max(1, Math.ceil(((sheet + 1) * n) / layers) - offset);
        const f = sheet / (layers - 2);
        const x = -0.46 + rand() * 0.94;
        const y = (rand() - 0.5) * 0.94;
        const edge = Math.round(m * 0.78);
        const top = Math.round(m * 0.13);
        const sz = 0.92 + 0.16 * rand();
        if (sheet === layers - 1) putDot(0.485, (0.94 * k) / Math.max(1, m - 1) - 0.47, id, rand(), 1, 10 * sz);
        else if (k < edge) {
          const offsetY = (sheet * 0.618034) % 1 * 0.7 + rand() * 0.3;
          putDot(0.48 + 0.002 * Math.sin(sheet * 7), 0.94 * (k + offsetY) / edge - 0.47, id, f, 0, 7.2 * sz);
        } else if (k < edge + top) putDot(x, 0.47, id, f, 0, 3.8 * sz);
        else putDot(x, y, id, f, 0, 3.3 * sz);
      }
    };

    this.buildDone = 0;
    this.buildTotal = total;
    let reportedPct = -1;
    if (total > CONFIRM_SPLATS) this.emitTelemetry();

    const stepChunk = () => {
      const next = this.pendingSplats;
      if (!next) return;
      const end = Math.min(this.buildDone + BUILD_CHUNK, total);
      cursor = this.buildDone < mountain ? fillLandscapeRange(data, this.buildDone, Math.min(end, mountain), mountain) : 0;
      fillBooks(Math.max(this.buildDone, mountain), end);
      gl.bindBuffer(gl.ARRAY_BUFFER, next.vbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, this.buildDone * SPLAT_STRIDE * data.BYTES_PER_ELEMENT, data, 0, cursor);
      if (gl.getError() !== gl.NO_ERROR || gl.isContextLost()) return this.handleBuildFailure(total);
      this.buildDone = end;
      if (this.buildDone < total) {
        const pct = Math.floor((this.buildDone * 100) / total);
        if (pct >= reportedPct + 2) {
          reportedPct = pct;
          this.emitTelemetry();
        }
        this.buildRafId = requestAnimationFrame(stepChunk);
        return;
      }

      if (this.splats) this.deleteBuffer(this.splats);
      this.splats = { ...next, mountain, count: total };
      this.prefs.splats = total;
      this.prefs.highPerf = highPerf;
      this.slowTicks = 0;
      this.pendingSplats = null;
      this.cb.onPrefsAdjusted({ splats: total, highPerf });
      this.emitTelemetry();
    };

    this.buildRafId = requestAnimationFrame(stepChunk);
  }

  private handleBuildFailure(attempted: number): void {
    this.discardBuild();
    if (this.gl.isContextLost()) return;
    if (!this.splats && attempted !== DEFAULT_SPLATS) this.startSplatBuild(DEFAULT_SPLATS, false);
    this.cb.onToast("oom");
    this.emitTelemetry();
  }

  private compileProgram(vsSrc: string, fsSrc: string): GlProgram {
    const gl = this.gl;
    const handle = gl.createProgram();
    if (!handle) throw new Error("createProgram failed");
    for (const [type, src] of [
      [gl.VERTEX_SHADER, vsSrc],
      [gl.FRAGMENT_SHADER, fsSrc],
    ] as const) {
      const sh = gl.createShader(type);
      if (!sh) throw new Error("createShader failed");
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        const info = gl.getShaderInfoLog(sh) || "shader compile error";
        gl.deleteShader(sh);
        throw new Error(info);
      }
      gl.attachShader(handle, sh);
      gl.deleteShader(sh);
    }
    gl.linkProgram(handle);
    if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(handle) || "program link error");
    }
    const u: Record<string, WebGLUniformLocation | null> = {};
    gl.useProgram(handle);
    for (const name of ["screen", "lens", "scene", "sky", "bounds", "view", "shelves", "details", "dots", "mood",
      "uBase", "uInk", "uGilt", "uPaper", "uSeason", "panorama", "scenery", "swimTime", "mistTime"]) {
      u[name] = gl.getUniformLocation(handle, name);
    }
    for (const [unit, name] of ["art", "poses", "decals"].entries()) {
      gl.uniform1i(gl.getUniformLocation(handle, name), unit);
    }
    return { handle, u };
  }

  private createBuffer(sizes: readonly number[]): GlBuffer {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    if (!vao || !vbo) {
      gl.deleteVertexArray(vao);
      gl.deleteBuffer(vbo);
      throw new Error("buffer allocation failed");
    }
    const stride = sizes.reduce((a, b) => a + b, 0) * 4;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    let offset = 0;
    sizes.forEach((n, i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, n, gl.FLOAT, false, stride, offset);
      offset += 4 * n;
    });
    return { vao, vbo };
  }

  private deleteBuffer(buf: GlBuffer): void {
    this.gl.deleteVertexArray(buf.vao);
    this.gl.deleteBuffer(buf.vbo);
  }

  private createTexture(w: number, h: number, format: number, levels: number): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) throw new Error("createTexture failed");
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, levels, format, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, levels > 1 ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  private initGL(initialSplats: number, highPerf: boolean): void {
    if (this.disposed) return;
    const gl = this.gl;
    this.backdrop = this.compileProgram(SKY_VERTEX, SKY_FRAGMENT);
    this.solid = this.compileProgram(SOLID_VERTEX, SOLID_FRAGMENT);
    this.points = this.compileProgram(POINT_VERTEX, POINT_FRAGMENT);
    this.scenery = this.compileProgram(SCENERY_VERTEX, SCENERY_FRAGMENT);
    this.bindPalette();
    this.geometry = this.createBuffer([3, 3, 2, 1]);
    gl.bufferData(gl.ARRAY_BUFFER, this.mesh.data, gl.STATIC_DRAW);
    const uploadScenery = (object: "pavilion" | "boat"): SceneryBuffer => {
      const { data, solidCount, glowCount } = buildSceneryMesh(object);
      const buffer = this.createBuffer([3, 3, 3, 1, 1, 1]);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      return { ...buffer, solidCount, glowCount };
    };
    this.pavilion = uploadScenery("pavilion");
    this.boat = uploadScenery("boat");

    const atlasW = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE) as number);
    const side = Math.floor((ATLAS_CELL_H * atlasW) / 4096);
    if (atlasW === 4096) {
      this.tile = this.plate;
    } else {
      const scaled = document.createElement("canvas");
      scaled.width = side;
      scaled.height = side;
      this.tile = scaled;
    }

    gl.activeTexture(gl.TEXTURE0);
    this.atlas = this.createTexture(atlasW, atlasW / 2, gl.RGBA8, 4);

    gl.activeTexture(gl.TEXTURE1);
    this.poseTex = this.createTexture(64, 4, gl.RGBA32F, 1);

    const decals = buildNumberStripCanvas();
    gl.activeTexture(gl.TEXTURE2);
    this.decalsTex = this.createTexture(decals.width, decals.height, gl.RGBA8, 5);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, decals);
    gl.generateMipmap(gl.TEXTURE_2D);

    this.slotBookId.fill(null);
    this.lastUse.fill(0);
    this.centerRow = -1;

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);

    this.splats = null;
    this.startSplatBuild(initialSplats, highPerf);
  }

  private uploadSlotTile(slot: number, book: SpatialBookModel, art: BookArt): void {
    if (this.disposed) return;
    paintBookTile(this.plateCtx, book, art);
    if (this.tile !== this.plate) {
      this.tile.getContext("2d")?.drawImage(this.plate, 0, 0, this.tile.width, this.tile.height);
    }
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.atlas);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      (slot % PER_ROW) * this.tile.width,
      Math.floor(slot / PER_ROW) * this.tile.height,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      this.tile,
    );
  }

  private repaintMountedBook(bookId: string, art: BookArt): void {
    if (this.disposed || this.contextLost) return;
    const live = this.mounted.find((b) => b.model.id === bookId);
    if (!live || live.slot < 0) return;
    this.uploadSlotTile(live.slot, live.model, art);
    this.gl.generateMipmap(this.gl.TEXTURE_2D);
  }

  private mount(row: number): void {
    if (this.disposed) return;
    this.centerRow = row;
    this.visibleRows = this.rows.slice(Math.max(0, row - 2), row + 3);
    this.mounted = this.visibleRows.flatMap((r) => r.books);
    const wanted = new Set(this.mounted.map((b) => b.model.id));
    const available = Array.from({ length: WIN_SLOTS }, (_, i) => i)
      .filter((s) => !wanted.has(this.slotBookId[s] ?? ""))
      .sort((a, b) => this.lastUse[a] - this.lastUse[b]);

    let uploaded = false;
    this.stateBuf.fill(0);
    this.details.fill(0);

    for (const live of this.mounted) {
      let s = this.slotBookId.indexOf(live.model.id);
      if (s < 0) {
        const free = available.shift();
        if (free === undefined) continue;
        s = free;
        this.slotBookId[s] = live.model.id;
        const art = this.loader.getOrCreateArt(live.model);
        this.uploadSlotTile(s, live.model, art);
        uploaded = true;
      }
      live.slot = s;
      this.lastUse[s] = ++this.lruClock;
      const baseRow = this.visibleRows[0]?.id ?? 0;
      this.details.set([live.row - baseRow, live.model.bookmarks, live.model.notes, 0], 4 * s);
    }

    if (uploaded) {
      this.gl.activeTexture(this.gl.TEXTURE0);
      this.gl.bindTexture(this.gl.TEXTURE_2D, this.atlas);
      this.gl.generateMipmap(this.gl.TEXTURE_2D);
    }
    this.gl.useProgram(this.solid.handle);
    this.gl.uniform4fv(this.solid.u.details, this.details);
    this.loader.syncWindow(this.mounted.map((b) => b.model));
    this.emitTelemetry();
  }

  private arrange(snap: boolean): void {
    const modern = this.prefs.style === "foreedge";
    const key = modern ? this.prefs.fcam : this.prefs.cam;
    const covers = key === "covers";
    const aerial = key === "aerial";
    const fixedAngle = CAMERA_ANGLE[key];

    this.goal = [aerial ? 0.055 : 0, CAMERA_PITCH[key], this.goal[2], aerial ? 2.36 : 0.58, 2.2];
    for (const row of this.rows) {
      const rand = seededRandom(381 + row.id);
      const n = row.books.length;
      const feature = (row.id * 3 + 2) % Math.max(1, n);
      const other = (feature + Math.floor(n * 0.53)) % Math.max(1, n);
      const gaps = row.books.map((b, i) => {
        const face = i === feature || (n >= 4 && i === other);
        b.turn = fixedAngle ?? (aerial ? 1.475 : face ? 0.045 + 0.32 * rand() : 1.36 + 0.17 * rand());
        const gap = modern ? (key === "front" ? 0.118 : key === "panorama" ? 0.052 : 0.34) : covers ? 0.127 : aerial ? 0.335 : face ? 0.31 : 0.073 + 0.18 * rand();
        b.span = b.model.w * Math.cos(b.turn) + b.model.d * Math.abs(Math.sin(b.turn));
        return i === n - 1 ? 0 : gap;
      });
      const totalSpan = row.books.reduce((acc, b, i) => acc + b.span + gaps[i], 0);
      row.half = Math.max(2.2, totalSpan * 0.5 + 1.09);
      this.goal[4] = Math.max(this.goal[4], row.half);

      let x = -totalSpan * 0.5;
      row.books.forEach((b, i) => {
        b.home = x + b.span * 0.5;
        x += b.span + gaps[i];
        // Each painted interval meets the next one midway through the gutter.
        b.span += gaps[i] || gaps[i - 1] || 0;
        if (snap || Math.abs(b.row - this.centerRow) > 2) {
          b.x = b.home;
          b.a = b.turn;
        }
      });
    }
    if (snap) {
      this.camera = [...this.goal] as typeof this.camera;
      this.panorama = Number(key === "panorama");
    }
    const limit = this.maxPanX(this.goal[2]);
    this.panX = clamp(this.panX, -limit, limit);
  }

  private centerSelection(): void {
    const book = this.books[this.active];
    if (!book) return;
    this.scrollToRow(book.row);
    const limitX = this.maxPanX(this.goal[2]);
    const [yaw, tilt, zoom, depth] = this.goal;
    const row = book.row - this.rowFocus(book.row, zoom);
    const [x] = projectSpatial(shelfView(yaw, tilt), [book.home, book.model.h * 0.5 - row * ROW_STEP, row * depth]);
    this.panX = clamp(x, -limitX, limitX);
  }

  private placeBooks(dt: number): void {
    const ease = this.reduceMotion ? 1 : 1 - Math.exp(-dt * 12);
    const viewChanged = this.camera.some((value, i) => Math.abs(value - this.goal[i]) > 0.00001);
    this.panorama = mix(this.panorama, Number(this.prefs.style === "foreedge" && this.prefs.fcam === "panorama"), ease);
    for (let i = 0; i < 5; i++) this.camera[i] = mix(this.camera[i], this.goal[i], ease);
    const [yaw, tilt, zoom, depth, half] = this.camera;
    this.W.set(shelfView(yaw, tilt));

    this.scrollY = mix(this.scrollY, this.targetScrollY, ease);
    if (Math.abs(this.scrollY - this.targetScrollY) < 0.001) this.scrollY = this.targetScrollY;

    const t = this.scrollY / ROW_STEP;
    const last = Math.max(0, this.rows.length - 1);
    if (this.rows.length > 0 && Math.round(t) !== this.centerRow) {
      this.mount(clamp(Math.round(t), 0, last));
    }

    const focus = this.rowFocus(t, zoom);
    const { peak, foot, baseScale } = this.fitMetrics(this.W, depth, half);

    this.scale = baseScale * zoom;
    this.scrollX = mix(this.scrollX, this.panX, ease);
    this.cx = (this.width - (this.compact ? 0 : 34)) * 0.5 - this.scrollX * this.scale;
    this.cy = (this.topEdge + this.bottomEdge + (peak - foot - 2 * this.panY) * this.scale) * 0.5;

    for (const [i, r] of this.visibleRows.entries()) {
      this.folds.set([r.half, r.worldY + focus * ROW_STEP, (r.id - focus) * depth, r.id], i * 4);
    }

    const modern = this.prefs.style === "foreedge";
    const focusedIndex = this.hover >= 0 ? this.hover : this.keyboardFocus ? this.active : -1;
    const focused = focusedIndex >= 0 ? this.books[focusedIndex] : undefined;
    const baseRow = this.visibleRows[0]?.id ?? 0;
    const step = Math.min(dt, 0.045);

    for (const b of this.mounted) {
      if (b.slot < 0) continue;
      const rOff = 4 * (b.row - baseRow);
      const sOff = 4 * b.slot;
      if (this.reduceMotion) {
        b.swing = 0;
        b.omega = 0;
      } else {
        b.omega += (-89 * b.swing - 8.3 * b.omega) * step;
        b.swing += b.omega * step;
      }
      b.lift = mix(b.lift, b === focused ? 1 : 0, ease);
      b.read = mix(b.read, b.model.progress / 100, this.reduceMotion ? 1 : 1 - Math.exp(-dt * 6));
      b.x = mix(b.x, b.home, ease);
      b.a = mix(b.a, b.turn, ease);

      const sz = 1 + 0.025 * b.lift;
      const w = b.model.w * sz;
      const h = b.model.h * sz;
      const d = b.model.d * sz;
      const z = this.folds[rOff + 2] + b.lift * 0.31 + 0.017 * Math.cos(b.model.index * 7);
      const y = this.folds[rOff + 1] + h * 0.5;

      b.X = [Math.cos(b.a) * w, 0, -Math.sin(b.a) * w];
      b.Y = [0, h, 0];
      b.Z = [Math.sin(b.a) * d, 0, Math.cos(b.a) * d];
      b.center = [b.x + b.Z[0] * 0.5, y, z + b.Z[2] * 0.5];

      this.stateBuf.set([b.center[0], b.center[1], b.center[2], b.read], sOff);
      this.stateBuf.set([b.X[0], b.X[1], b.X[2], modern ? b.lift : 0], 256 + sOff);
      this.stateBuf.set([b.Y[0], b.Y[1], b.Y[2], b.span], 512 + sOff);
      this.stateBuf.set([b.Z[0], b.Z[1], b.Z[2], b.swing], 768 + sOff);
    }

    const moved = viewChanged || this.scrollY !== this.lastScrollY || this.scrollX !== this.lastScrollX || zoom !== this.lastZoom;
    if (this.pointerPos && moved) this.setPointer(this.pointerPos);
    this.lastScrollX = this.scrollX;
    this.lastScrollY = this.scrollY;
    this.lastZoom = zoom;

    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.poseTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 64, 4, gl.RGBA, gl.FLOAT, this.stateBuf);
  }

  private draw(dt: number): void {
    this.placeBooks(dt);
    this.updateSeason(dt);
    if (!this.reduceMotion) {
      this.clock += dt;
      this.swimTime += dt * (1 - 0.42 * this.season[2]);
      this.windLevel = 0.675 + 0.325 * Math.sin(this.clock * 0.29) * Math.cos(this.clock * 0.13 + 0.4);
      // Integrate distance, not time × instantaneous speed: changing seasons never rewinds a wisp.
      const rate = this.season[0] + 1.22 * this.season[1] + 1.12 * this.season[2] + 0.65 * this.season[3];
      this.mistTime += dt * (0.62 + 0.38 * this.windLevel) * rate;
    }
    const time = this.clock;
    const gl = this.gl;
    const modern = this.prefs.style === "foreedge";
    const moon = this.compact ? 15 : 23;
    const dotScale = (DEFAULT_SPLATS / (this.splats?.count ?? DEFAULT_SPLATS)) ** 0.3;
    const mono = this.prefs.palette === "monoGold" ? 1 : 0;
    // Each quarter turn gives one wash to the next, returning to bare ink.
    const phase = time * 0.058 + 0.65;
    const wave = Math.sin(phase);
    const jade = this.reduceMotion ? 0.22 : Math.max(0, wave) ** 2;
    const dusk = this.reduceMotion ? 0.14 : Math.max(0, -Math.cos(phase)) ** 2;
    const violet = this.reduceMotion ? 0.06 : Math.min(0, wave) ** 2;
    const wind = this.reduceMotion ? 0 : this.windLevel;

    const limitX = this.maxPanX(this.camera[2]);
    const scenicPan = limitX > 0.05 ? clamp(0.5 + 0.45 * (this.scrollX / limitX), 0.05, 0.95) : 0.06;

    const bindCommon = (prog: GlProgram) => {
      gl.useProgram(prog.handle);
      gl.uniform4f(prog.u.screen, this.width, this.height, this.cx, this.height - this.cy);
      gl.uniform4f(prog.u.lens, this.scale, this.dpr, time, this.scrollY / ROW_STEP);
      gl.uniform4fv(prog.u.uSeason, this.season);
      gl.uniform4f(prog.u.scene, this.theme === "gray" ? 1 : 0, modern ? 1 : 0, this.camera[0], this.camera[1] - 0.215);
      gl.uniform4f(prog.u.sky, this.width * (this.compact ? 0.72 : 0.676), this.skyTop + moon + 15, moon, scenicPan);
      if (prog === this.scenery) return;
      gl.uniform4f(prog.u.mood, jade, dusk, violet, wind);
      gl.uniform4f(prog.u.dots, dotScale, this.prefs.dotScale, this.prefs.trace ? 1 : 0, mono);
      if (prog === this.backdrop) return;
      gl.uniform1f(prog.u.panorama, this.panorama);
      if (prog === this.points) {
        gl.uniform1f(prog.u.swimTime, this.swimTime);
        gl.uniform1f(prog.u.mistTime, this.mistTime);
      }
      gl.uniform3f(prog.u.bounds, this.topEdge, this.bottomEdge, Math.min(1, this.camera[2]));
      gl.uniformMatrix3fv(prog.u.view, false, this.W);
      if (prog === this.solid) gl.uniform4fv(prog.u.shelves, this.folds);
    };

    gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray(null);
    bindCommon(this.backdrop);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    if (modern && this.splats) {
      const { vao, mountain } = this.splats;
      const pavilion = landscapeCut(mountain, PAVILION_LAYER);
      const reflection = fishStart(mountain);
      const boat = landscapeCut(mountain, BOAT_LAYER);
      const pointLayer = (start: number, end: number) => {
        gl.useProgram(this.points.handle);
        gl.bindVertexArray(vao);
        gl.drawArrays(gl.POINTS, start, end - start);
      };
      const object = (mesh: SceneryBuffer, mirror = false) => {
        const afloat = mesh === this.boat;
        gl.useProgram(this.scenery.handle);
        gl.uniform4f(this.scenery.u.scenery, afloat ? BOAT : TEMPLE, afloat ? WATERLINE : TERRACE, Number(afloat), Number(mirror));
        gl.bindVertexArray(mesh.vao);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.enable(gl.DEPTH_TEST);
        gl.drawArrays(gl.POINTS, 0, mesh.solidCount);
        gl.disable(gl.DEPTH_TEST);
        gl.drawArrays(gl.POINTS, mesh.solidCount, mesh.glowCount);
      };
      bindCommon(this.scenery);
      bindCommon(this.points);
      pointLayer(0, pavilion);
      object(this.pavilion);
      pointLayer(pavilion, reflection);
      object(this.boat, true);
      pointLayer(reflection, boat);
      object(this.boat);
      pointLayer(boat, mountain);
    }

    if (this.visibleRows.length === 0) return;

    gl.clear(gl.DEPTH_BUFFER_BIT);
    bindCommon(this.solid);
    gl.bindVertexArray(this.geometry.vao);
    const drawPart = (section: MeshSection, instances = WIN_SLOTS) => {
      const [offset, count] = this.mesh.ranges[section];
      gl.drawArraysInstanced(gl.TRIANGLES, offset, count, instances);
    };

    drawPart("wall", this.visibleRows.length);
    gl.enable(gl.DEPTH_TEST);
    drawPart("shelves", this.visibleRows.length);
    gl.depthMask(false);
    drawPart("shadow");
    gl.depthMask(true);
    drawPart("bindings");
    if (modern) gl.depthMask(false);
    drawPart("paper");
    if (modern) gl.depthMask(true);
    drawPart("markers");

    if (modern && this.splats) {
      gl.depthMask(false);
      gl.useProgram(this.points.handle);
      gl.bindVertexArray(this.splats.vao);
      gl.drawArrays(gl.POINTS, this.splats.mountain, this.splats.count - this.splats.mountain);
      gl.depthMask(true);
    }
  }

  private readonly loop = (ms: number): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);
    if (!this.lastMs) this.fpsMarkMs = ms;
    const elapsed = ms - this.lastMs;
    this.lastMs = ms;
    if (this.contextLost || document.hidden) {
      this.fpsMarkMs = ms;
      this.fpsFrames = 0;
      return;
    }

    this.draw(Math.min(elapsed * 0.001, 0.18));
    this.fpsFrames++;
    if (ms - this.fpsMarkMs >= 500) {
      const fps = Math.round((1000 * this.fpsFrames) / (ms - this.fpsMarkMs));
      this.fpsMarkMs = ms;
      this.fpsFrames = 0;

      const heavy =
        this.prefs.style === "foreedge" &&
        !this.prefs.highPerf &&
        !this.pendingSplats &&
        (this.splats?.count ?? DEFAULT_SPLATS) > CONFIRM_SPLATS;
      this.slowTicks = heavy && fps < 15 ? this.slowTicks + 1 : 0;
      if (this.slowTicks >= 6) {
        this.slowTicks = 0;
        this.startSplatBuild(DEFAULT_SPLATS, false);
        this.cb.onToast("slowFallback");
      }
    }
  };

  private emitTelemetry(): void {
    this.cb.onTelemetry({
      totalRows: this.rows.length,
      centerRow: Math.max(0, this.centerRow),
      building: !!this.pendingSplats,
      buildDone: this.buildDone,
      buildTotal: this.buildTotal,
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    this.discardBuild();
    this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onContextRestored);
    this.loader.dispose();
    if (!this.gl.isContextLost()) {
      if (this.splats) this.deleteBuffer(this.splats);
      this.deleteBuffer(this.geometry);
      this.deleteBuffer(this.pavilion);
      this.deleteBuffer(this.boat);
      this.gl.deleteTexture(this.atlas);
      this.gl.deleteTexture(this.poseTex);
      this.gl.deleteTexture(this.decalsTex);
      this.gl.deleteProgram(this.backdrop.handle);
      this.gl.deleteProgram(this.solid.handle);
      this.gl.deleteProgram(this.points.handle);
      this.gl.deleteProgram(this.scenery.handle);
    }
  }
}
