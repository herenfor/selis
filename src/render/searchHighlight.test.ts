import { parseHTML } from "linkedom";
import { describe, expect, it, vi } from "vitest";
import {
  applySearchHighlight,
  clearSearchHighlight,
  SEARCH_HIGHLIGHT_NAME,
} from "./searchHighlight";
import { SEARCH_HIGHLIGHT_PRIORITY } from "./noteHighlights";
import { resolveSearchTarget } from "./searchTarget";
import { buildVisibleTextIndex } from "./textAnchor";

function fakeDocument() {
  const set = vi.fn();
  const remove = vi.fn();
  class Highlight {
    readonly ranges: Range[];
    constructor(...ranges: Range[]) {
      this.ranges = ranges;
    }
  }
  const doc = {
    defaultView: {
      CSS: { highlights: { set, delete: remove } },
      Highlight,
    },
  } as unknown as Document;
  return { doc, set, remove, Highlight };
}

describe("search highlight registry", () => {
  it("sets and removes only the owned highlight name", () => {
    const { doc, set, remove, Highlight } = fakeDocument();
    const range = {} as Range;
    expect(applySearchHighlight(doc, [range])).toBe("applied");
    expect(set).toHaveBeenCalledTimes(1);
    expect(set.mock.calls[0][0]).toBe(SEARCH_HIGHLIGHT_NAME);
    expect(set.mock.calls[0][1]).toBeInstanceOf(Highlight);
    expect(set.mock.calls[0][1].priority).toBe(SEARCH_HIGHLIGHT_PRIORITY);

    clearSearchHighlight(doc);
    expect(remove).toHaveBeenCalledWith(SEARCH_HIGHLIGHT_NAME);
  });

  it("reports unsupported without falling back to DOM ranges/selection", () => {
    expect(applySearchHighlight({ defaultView: {} } as unknown as Document, [{} as Range]))
      .toBe("unsupported");
  });

  it("paints the ruby base, not an identical reading at the requested offset", () => {
    const { document } = parseHTML("<html><body><main><ruby>甲<rt>乙</rt></ruby>乙</main></body></html>");
    const viewer = document.querySelector("main")!;
    const setStart = vi.fn(), setEnd = vi.fn();
    const range = { setStart, setEnd } as unknown as Range;
    document.createRange = () => range;
    const index = buildVisibleTextIndex(document, viewer);
    const target = resolveSearchTarget(document, viewer, index, { textHits: [{ start: 1, end: 2, exactText: "乙" }] });
    expect(target?.anchorOffset).toBe(2);
    expect(setStart).toHaveBeenCalledExactlyOnceWith(viewer.lastChild, 0);
    expect(setEnd).toHaveBeenCalledExactlyOnceWith(viewer.lastChild, 1);
    const { doc, set } = fakeDocument();
    expect(applySearchHighlight(doc, target!.ranges!)).toBe("applied");
    expect(set).toHaveBeenCalledWith(SEARCH_HIGHLIGHT_NAME, expect.objectContaining({ ranges: [range] }));
  });
});
