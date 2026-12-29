import { curlGeometry, unit } from "./curlGeometry";
import type { CurlRenderer, CurlStats, Engine } from "./types";

// Provisional POC budgets. No device-independent GPU timing claim.
const gates = { cpuP95Ms: 4, fps: 55, uploadMs: 16, textureMB: 5, dragStartMs: 8 };
const duration = 750;
interface Result extends CurlStats {
  engine: Engine;
  capped: boolean;
  cpuP95Ms: number;
  fps: number;
  dragStartMs: number;
  frames: number;
  pass: boolean;
}

declare global {
  interface Window {
    __CURL_BENCH_RESULT__?: { gates: typeof gates; dpr: number; rtl: boolean; results: Result[] };
  }
}

const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
const rounded = (x: number) => Math.round(x * 100) / 100;

async function sweep(renderer: CurlRenderer, engine: Engine, capped: boolean, rtl: boolean): Promise<Result> {
  const stats = renderer.getStats();
  const height = stats.height / stats.width;
  const draw = (t: number) => {
    const p = .018 + .945 * (.5 - .5 * Math.cos(Math.PI * t));
    renderer.render(curlGeometry(p, 1, -.43 * Math.sin(t * Math.PI), height, rtl));
  };
  // Force compilation of all branches outside the measured, prewarmed drag.
  draw(.45);
  await frame();
  renderer.render(curlGeometry(0, 1, 0, height, rtl));
  await frame();
  const start = await frame();
  const times: number[] = [];
  let now = start;
  do {
    const before = performance.now();
    draw(unit((now - start) / duration));
    times.push(performance.now() - before);
    now = await frame();
  } while (now - start < duration);
  const fps = 1000 * times.length / (now - start);
  const dragStartMs = times[0];
  times.sort((a, b) => a - b);
  const cpuP95Ms = times[Math.ceil(times.length * .95) - 1];
  const pass = fps >= gates.fps && cpuP95Ms <= gates.cpuP95Ms && dragStartMs <= gates.dragStartMs
    && stats.uploadMs <= gates.uploadMs && stats.textureMB <= gates.textureMB;
  return { ...stats, engine, capped, frames: times.length, cpuP95Ms, fps, dragStartMs, pass };
}

export async function benchmark(setup: (engine: Engine, capped: boolean) => CurlRenderer, rtl: boolean) {
  delete window.__CURL_BENCH_RESULT__;
  const results: Result[] = [];
  for (const engine of ["analytical", "mesh"] as const) {
    for (const capped of [true, false]) {
      results.push(await sweep(setup(engine, capped), engine, capped, rtl));
    }
  }
  window.__CURL_BENCH_RESULT__ = { gates, dpr: devicePixelRatio, rtl, results };
  const table = document.querySelector("tbody")!;
  table.replaceChildren();
  for (const row of results) {
    const tr = table.insertRow();
    const cells = [`${row.engine} / ${row.capped ? "≤1.2MP" : "DPR"}`, `${row.width}×${row.height}`,
      `${rounded(row.cpuP95Ms)}ms`, `${rounded(row.fps)}`, `${rounded(row.uploadMs)}ms`,
      `${rounded(row.textureMB)}MB`, `${rounded(row.dragStartMs)}ms`, row.pass ? "PASS" : "FAIL"];
    for (const cell of cells) tr.insertCell().textContent = cell;
    tr.lastElementChild!.className = row.pass ? "pass" : "fail";
  }
  document.querySelector("#gates")!.textContent = `暂定门槛：CPU p95 ≤ ${gates.cpuP95Ms}ms · FPS ≥ ${gates.fps} · 上传 ≤ ${gates.uploadMs}ms · 纹理 ≤ ${gates.textureMB}MB · 起拖 ≤ ${gates.dragStartMs}ms`;
  document.querySelector("aside")!.hidden = false;
}
