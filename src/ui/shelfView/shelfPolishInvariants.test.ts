import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { POPOVER_CLOSE_MS } from "../../features/reader-chrome/exitPresence";
import { STATUS_INDICATOR_SPRING } from "../../features/shelf/statusIndicatorMotion";
import { DROPDOWN_CLOSE_MS, DROPDOWN_OPEN_MS } from "../controls/dropdownMotion";

function readSource(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), "utf8");
}

describe("Shelf motion, status indicator & 3D empty-filter invariants", () => {
  it("unifies popover and 3-slice dropdown open/close timings at 220ms / 160ms", () => {
    expect(DROPDOWN_OPEN_MS).toBe(220);
    expect(DROPDOWN_CLOSE_MS).toBe(160);
    expect(POPOVER_CLOSE_MS).toBe(160);
    expect(STATUS_INDICATOR_SPRING.durationMs).toBe(280);

    const styles = readSource("src/styles.css");
    expect(styles).toContain("--popover-open: 220ms;");
    expect(styles).toContain("--popover-close: 160ms;");

    const settingsCss = readSource("src/ui/shelfSettings.css");
    expect(settingsCss).toContain("transform-origin: top right;");

    const spatialCss = readSource("src/features/shelf/spatial/spatialShelf.css");
    expect(spatialCss).toContain("animation: var(--popover-enter);");
    expect(spatialCss).toContain("animation: var(--popover-exit);");
  });

  it("keeps desktop status tabs symmetrically padded and prevents resync effect from cancelling tab-click glide", () => {
    const navCss = readSource("src/ui/shelfView/shelfNavAndPath.css");
    expect(navCss).not.toMatch(/\.shelf-capsule-tab:first-child\s*\{/);
    expect(navCss).toContain("padding: 0 10px;");
    expect(navCss).toContain("margin-left: -10px;");

    const headerCss = readSource("src/ui/shelfView/shelfHeader.css");
    expect(headerCss).toContain(".shelf-view:has(> .spatial-viewport) .shelf-nav-rail .shelf-capsule-tabs");
    expect(headerCss).toContain("padding: 0 4px;");
    expect(headerCss).toContain("height: 32px;");

    const railTsx = readSource("src/ui/shelfView/ShelfNavAndPathRail.tsx");
    expect(railTsx).toContain("statusIndicator.warmup(indicatorRef.current)");
    // Resync effect must not depend on statusTab or it cancels the WAAPI glide on the next frame.
    expect(railTsx).toContain("}, [compact, spatial, statusIndicator]);");
  });

  it("keeps SpatialShelfView mounted with emptyOverlay before the 2D empty filter branch", () => {
    const stageTsx = readSource("src/ui/shelfView/ShelfContentStage.tsx");
    const spatialIdx = stageTsx.indexOf(") : spatial ? (");
    const emptyVisibleIdx = stageTsx.indexOf(") : !visible.length && !visibleFolders.length ? (");
    expect(spatialIdx).toBeGreaterThan(-1);
    expect(emptyVisibleIdx).toBeGreaterThan(spatialIdx);
    expect(stageTsx).toContain("emptyOverlay={!visible.length ?");

    const spatialTsx = readSource("src/features/shelf/spatial/SpatialShelfView.tsx");
    expect(spatialTsx).toContain("spatial-empty-card spatial-surface");
  });
});
