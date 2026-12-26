import { readFileSync } from "node:fs";

/** Expand local `@import "./..."` slices in `shelfZen.css` for Node `fs` stylesheet tests. */
export function readShelfCss(): string {
  const manifest = new URL("../ui/shelfZen.css", import.meta.url);
  return readFileSync(manifest, "utf8").replace(
    /@import\s+"(\.\/[^"\n]+)";/g,
    (_, path: string) => readFileSync(new URL(path, manifest), "utf8"),
  );
}
