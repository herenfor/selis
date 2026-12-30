import { chromium } from "playwright";
import { build } from "vite";
import { expect, it } from "vitest";
import type { CurlMeshRenderer } from "./curlMeshRenderer";

// Use actual GLSL, not a fake renderer. A shader compile failure silently
// selects hardcover in production, even if all the motion math is correct.
it("composites two real spread textures over the live destination in WebGL2", async () => {
  const bundle = await build({ configFile: false, logLevel: "silent", build: {
    write: false, lib: { entry: "src/render/curl/curlMeshRenderer.ts", name: "Curl", formats: ["iife"] },
  } });
  const output = Array.isArray(bundle) ? bundle[0] : bundle;
  if (!("output" in output)) throw Error("missing curl bundle");
  const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
  try {
    const page = await browser.newPage();
    await page.addScriptTag({ content: output.output[0].code });
    const samples = await page.evaluate(() => {
      const { CurlMeshRenderer } = (window as unknown as { Curl: { CurlMeshRenderer: typeof import("./curlMeshRenderer").CurlMeshRenderer } }).Curl;
      const canvas = document.createElement("canvas");
      const renderer: CurlMeshRenderer = new CurlMeshRenderer(canvas);
      renderer.resize(400, 240, 1);
      const image = document.createElement("canvas");
      image.width = 400;
      image.height = 240;
      const ctx = image.getContext("2d")!;
      const checks: string[] = [];
      for (const sign of [1, -1]) {
        const paint = (face: "earlier" | "later") => {
          const colors = face === "earlier" ? ["#f00", "#0f0"] : ["#00f", "#ff0"];
          if (sign < 0) colors.reverse();
          colors.forEach((color, i) => { ctx.fillStyle = color; ctx.fillRect(i * 200, 0, 200, 240); });
          // A small asymmetric registration mark catches mirrored reverse text.
          ctx.fillStyle = "#fff";
          ctx.fillRect(sign === 1 ? 20 : 360, 30, 20, 20);
        };
        for (const face of ["earlier", "later"] as const) {
          paint(face);
          if (!renderer.setTransientPageTexture(image, face)) throw Error("texture upload");
        }
        for (const live of ["earlier", "later"] as const) {
          for (const progress of [0, .1, .5, .9, 1]) {
            renderer.render({ origin: { x: .5, y: .3 }, normal: { x: sign, y: 0 }, radius: 0, cone: 0,
              height: .6, progress, backColor: [1, 1, 1], spread: { live, anchor: .5, twist: 0 } });
            paint(live);
            ctx.drawImage(canvas, 0, 0);
            const sample = (x: number, y = 120) => Array.from(ctx.getImageData(200 + sign * x, y, 1, 1).data,
              channel => Number(channel > 128)).join("");
            checks.push([sample(-100), sample(100)].join("/"));
            if (progress === .5) checks.push(sample(20)); // raised, folded-over verso, not an edge-on board
            if (progress === 1) checks.push(sample(-170, 40));
          }
        }
      }
      renderer.dispose();
      return checks;
    });
    const earlier = "1001/0101", halfway = "1001/1101", later = "0011/1101";
    expect(samples).toEqual(Array(4).fill([earlier, earlier, halfway, "0011", later, later, "1111"]).flat());
  } finally { await browser.close(); }
}, 20000);
