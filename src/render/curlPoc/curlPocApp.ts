import { benchmark } from "./benchmark";
import { curlGeometry, DEFAULT_MAX_PIXELS, releaseSpring, unit } from "./curlGeometry";
import { CurlMeshRenderer } from "./curlMeshRenderer";
import { CurlShaderRenderer } from "./curlShaderRenderer";
import { preparePages } from "./samplePages";
import type { CurlRenderer, Engine } from "./types";

const canvas = document.querySelector("canvas")!;
const next = document.querySelector("article")!;
const engine = document.querySelector<HTMLSelectElement>("#engine")!;
const cap = document.querySelector<HTMLSelectElement>("#cap")!;
const direction = document.querySelector<HTMLSelectElement>("#direction")!;
const run = document.querySelector<HTMLButtonElement>("#benchmark")!;
const status = document.querySelector("output")!;
const metrics = document.querySelector("small")!;
const panel = document.querySelector("aside")!;
const vertical = () => direction.value === "rtl";
let renderer: CurlRenderer | null = null;
let currentEngine: Engine | null = null;
let busy = false;
let page = 0;
let animation = 0;
let aspect = 1;
let drag: {
  id: number; width: number; x: number; y: number; anchor: number;
  progress: number; deltaY: number; velocity: number; time: number;
} | null = null;

function draw(p: number, anchor = 1, dy = 0) {
  renderer?.render(curlGeometry(p, anchor, dy, aspect, vertical()));
}

function bake() {
  if (!renderer) return;
  const { width, height } = renderer.getStats();
  renderer.setPageTexture(preparePages(next, page, vertical(), width, height));
  draw(0);
  const { textureMB, uploadMs } = renderer.getStats();
  metrics.textContent = `${width} × ${height} px　·　纹理 ${textureMB.toFixed(2)} MB　·　上传 ${uploadMs.toFixed(2)} ms`;
  status.textContent = `第 ${page + 1} 页　从${vertical() ? "左边缘向右" : "右边缘向左"}拖动，试试上、下页角`;
}

function setup(mode: Engine, capped: boolean) {
  if (!renderer || currentEngine !== mode) {
    renderer?.dispose();
    renderer = mode === "mesh" ? new CurlMeshRenderer(canvas) : new CurlShaderRenderer(canvas);
    currentEngine = mode;
  }
  const { clientWidth: width, clientHeight: height } = canvas;
  aspect = height / width;
  renderer.resize(width, height, devicePixelRatio, capped ? DEFAULT_MAX_PIXELS : Infinity);
  bake();
  return renderer;
}

function reset() {
  if (busy) return;
  cancelAnimationFrame(animation);
  animation = 0;
  drag = null;
  try {
    setup(engine.value as Engine, cap.value === "capped");
    run.disabled = false;
  } catch (error) {
    status.textContent = String(error);
    run.disabled = true;
  }
}

canvas.onpointerdown = event => {
  if (busy || drag || animation || !renderer || event.button !== 0) return;
  const width = canvas.clientWidth;
  if ((vertical() ? event.offsetX : width - event.offsetX) > width * .36) return;
  const y = event.offsetY / canvas.clientHeight;
  drag = {
    id: event.pointerId, x: event.clientX, y: event.clientY, width, time: event.timeStamp,
    anchor: y < .24 ? 0 : y > .76 ? 1 : y, progress: 0, deltaY: 0, velocity: 0,
  };
  canvas.setPointerCapture(event.pointerId);
};

canvas.onpointermove = event => {
  if (!drag || drag.id !== event.pointerId) return;
  const p = unit((event.clientX - drag.x) * (vertical() ? 1 : -1) / (2 * drag.width));
  const dt = Math.max(1, event.timeStamp - drag.time);
  drag.velocity = .45 * drag.velocity + .55 * (p - drag.progress) * 1000 / dt;
  drag.time = event.timeStamp;
  drag.progress = p;
  const dy = (event.clientY - drag.y) / drag.width;
  drag.deltaY = drag.anchor === 0 ? Math.max(dy, p * .45) : drag.anchor === 1 ? Math.min(dy, -p * .45) : dy;
  draw(p, drag.anchor, drag.deltaY);
};

function release(event: PointerEvent) {
  if (!drag || drag.id !== event.pointerId) return;
  const { progress, anchor, deltaY, time, velocity } = drag;
  drag = null;
  const spring = releaseSpring(progress, event.timeStamp - time > 80 ? 0 : velocity, event.type !== "pointerup");
  const start = performance.now();
  const tick = (now: number) => {
    const p = spring.at((now - start) / 1000);
    const remaining = spring.target ? (1 - p) / (1 - progress || 1) : p / (progress || 1);
    draw(p, anchor, deltaY * remaining);
    if (p !== spring.target) animation = requestAnimationFrame(tick);
    else {
      animation = 0;
      if (spring.target) { page++; bake(); }
    }
  };
  animation = requestAnimationFrame(tick);
}
canvas.onpointerup = canvas.onpointercancel = canvas.onlostpointercapture = release;

run.onclick = async () => {
  if (busy || drag || animation) return;
  busy = true;
  panel.hidden = true;
  for (const el of [run, engine, cap, direction]) el.disabled = true;
  try {
    await benchmark((mode, capped) => {
      const active = setup(mode, capped);
      status.textContent = `正在压测 ${mode} · ${capped ? "≤1.2MP" : "DPR"}…`;
      return active;
    }, vertical());
  } finally {
    busy = false;
    for (const el of [run, engine, cap, direction]) el.disabled = false;
    reset();
  }
};
document.querySelector<HTMLButtonElement>("#close")!.onclick = () => { panel.hidden = true; };
for (const select of [engine, cap, direction]) select.onchange = reset;
const observer = new ResizeObserver(reset);
observer.observe(canvas);
canvas.oncontextmenu = event => event.preventDefault();
canvas.addEventListener("webglcontextlost", event => { event.preventDefault(); run.disabled = true; renderer = null; });
canvas.addEventListener("webglcontextrestored", reset);
window.addEventListener("pagehide", event => {
  if (event.persisted) return;
  cancelAnimationFrame(animation);
  observer.disconnect();
  renderer?.dispose();
});
