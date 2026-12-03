import { describe, expect, it } from "vitest";
import { ComicStripZoomController, computeStripPinchTransform } from "./comicStripZoomController";

function fakeLayer() {
  const styles = new Map<string, string>();
  return {
    styles,
    style: {
      setProperty: (k: string, v: string) => styles.set(k, v),
      removeProperty: (k: string) => styles.delete(k),
      getPropertyValue: (k: string) => styles.get(k) ?? "",
    },
  } as unknown as HTMLElement & { styles: Map<string, string> };
}

describe("ComicStripZoomController (P1-03 GPU strip pinch)", () => {
  it("anchors the content point under the fingers during pinch without writing layout width", () => {
    const g = computeStripPinchTransform({
      baseScale: 1,
      rawTargetScale: 2,
      startScrollLeft: 0,
      startScrollTop: 500,
      startMid: { x: 200, y: 150 },
      currentMid: { x: 200, y: 150 },
    });
    // Content point (200, 650) scaled by 2 moves to (400, 1300); tx=-200, ty=-650 keeps it under (200, 150) at scrollTop=500.
    expect(g.relativeScale).toBe(2);
    expect(g.targetScale).toBe(2);
    expect(g.tx).toBe(-200);
    expect(g.ty).toBe(-650);
  });

  it("writes only GPU transform during pinch and clears transform cleanly on commit", () => {
    const layer = fakeLayer();
    const ctrl = new ComicStripZoomController();
    ctrl.begin(layer, { scrollLeft: 0, scrollTop: 300 }, 1, { x: 180, y: 200 }, 100);
    expect(ctrl.active).toBe(true);
    expect(layer.style.getPropertyValue("will-change")).toBe("transform");

    ctrl.update({ x: 190, y: 210 }, 200);
    expect(layer.style.getPropertyValue("transform")).toContain("translate3d(");
    expect(layer.style.getPropertyValue("transform")).toContain("scale(2)");

    const committed = ctrl.commit();
    expect(ctrl.active).toBe(false);
    expect(committed).toEqual({ finalScale: 2, midX: 190, midY: 210 });
    expect(layer.style.getPropertyValue("transform")).toBe("");
    expect(layer.style.getPropertyValue("will-change")).toBe("");
  });
});
