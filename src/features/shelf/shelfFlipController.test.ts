import { createElement, useRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { buildShelfLevelKey } from "../../ui/shelfView/useShelfGrouping";
import {
  classifyShelfLevelTransition,
  useShelfCardFlip,
  type ShelfLevelDescriptor,
} from "./shelfFlipController";

function desc(overrides: Partial<ShelfLevelDescriptor> = {}): ShelfLevelDescriptor {
  const spaceKey = overrides.spaceKey ?? "library";
  const customShelfId = overrides.customShelfId ?? "";
  const scopeType = overrides.scopeType ?? "root";
  const folderPathIds = overrides.folderPathIds ?? [];
  const groupBy = overrides.groupBy ?? "folder";
  const activeGroupKey = overrides.activeGroupKey ?? "";
  const scopeKey = scopeType === "folder" ? (folderPathIds.at(-1) ?? "folder") : scopeType;
  const levelKey = overrides.levelKey ?? buildShelfLevelKey(scopeKey, groupBy as "folder" | "series" | "author" | "tag", activeGroupKey, {
    customShelfId,
    spaceKey,
  });
  return {
    levelKey,
    spaceKey,
    customShelfId,
    scopeType,
    folderPathIds,
    groupBy,
    activeGroupKey,
  };
}

describe("classifyShelfLevelTransition & buildShelfLevelKey (P0-1)", () => {
  it("classifies vertical folder and virtual-group drill-in/out accurately", () => {
    const root = desc();
    const f1 = desc({ scopeType: "folder", folderPathIds: ["f1"] });
    const f1Child = desc({ scopeType: "folder", folderPathIds: ["f1", "f1a"] });
    const seriesRoot = desc({ groupBy: "series" });
    const seriesItem = desc({ groupBy: "series", activeGroupKey: "series:夜航" });
    const folderSeriesItem = desc({ scopeType: "folder", folderPathIds: ["f1"], activeGroupKey: "series:夜航" });

    expect(classifyShelfLevelTransition(root, root)).toBe("none");
    expect(classifyShelfLevelTransition(root, f1, "drill")).toBe("forward");
    expect(classifyShelfLevelTransition(f1, f1Child, "drill")).toBe("forward");
    expect(classifyShelfLevelTransition(f1Child, f1, "drill")).toBe("back");
    expect(classifyShelfLevelTransition(f1Child, root, "drill")).toBe("back");
    expect(classifyShelfLevelTransition(f1, root, "drill")).toBe("back");

    expect(classifyShelfLevelTransition(seriesRoot, seriesItem, "drill")).toBe("forward");
    expect(classifyShelfLevelTransition(seriesItem, seriesRoot, "drill")).toBe("back");
    expect(classifyShelfLevelTransition(f1, folderSeriesItem, "drill")).toBe("forward");
    expect(classifyShelfLevelTransition(folderSeriesItem, f1, "drill")).toBe("back");
    expect(classifyShelfLevelTransition(folderSeriesItem, root, "drill")).toBe("back");
  });

  it("classifies sidebar, sibling/cousin folders, groupBy, custom-shelf, and space switches as lateral", () => {
    const root = desc();
    const f1 = desc({ scopeType: "folder", folderPathIds: ["f1"] });
    const f2 = desc({ scopeType: "folder", folderPathIds: ["f2"] });
    const f1a = desc({ scopeType: "folder", folderPathIds: ["f1", "f1a"] });
    const flatAll = desc({ scopeType: "all" });
    const series = desc({ groupBy: "series" });
    const author = desc({ groupBy: "author" });
    const cs1 = desc({ customShelfId: "cs-1" });
    const cs2 = desc({ customShelfId: "cs-2" });
    const priv = desc({ spaceKey: "private" });

    // Explicit lateral intent (e.g. ShelfSidebar click) overrides depth change 0 -> 1 and 1 -> 0.
    expect(classifyShelfLevelTransition(root, f1, "lateral")).toBe("lateral");
    expect(classifyShelfLevelTransition(f1, root, "lateral")).toBe("lateral");
    expect(classifyShelfLevelTransition(f1a, f1, "lateral")).toBe("lateral");

    // Sibling and cross-branch folders are structurally lateral even under "auto".
    expect(classifyShelfLevelTransition(f1, f2, "auto")).toBe("lateral");
    expect(classifyShelfLevelTransition(f1a, f2, "auto")).toBe("lateral");

    // Grouping / flat scope switches are always lateral.
    expect(classifyShelfLevelTransition(root, series, "auto")).toBe("lateral");
    expect(classifyShelfLevelTransition(series, author, "auto")).toBe("lateral");
    expect(classifyShelfLevelTransition(root, flatAll, "auto")).toBe("lateral");
    expect(classifyShelfLevelTransition(flatAll, root, "auto")).toBe("lateral");

    // Custom shelf & space switches produce distinct levelKeys and are always lateral.
    expect(cs1.levelKey).not.toBe(root.levelKey);
    expect(cs1.levelKey).not.toBe(cs2.levelKey);
    expect(priv.levelKey).not.toBe(root.levelKey);
    expect(classifyShelfLevelTransition(root, cs1, "auto")).toBe("lateral");
    expect(classifyShelfLevelTransition(cs1, cs2, "auto")).toBe("lateral");
    expect(classifyShelfLevelTransition(root, priv, "auto")).toBe("lateral");
    expect(classifyShelfLevelTransition(priv, root, "auto")).toBe("lateral");
  });

  it("suppresses cross-custom-shelf card FLIP when levelKey includes customShelfId, while preserving in-shelf sort FLIP", async () => {
    const dom = createReactDomHarness();
    let cardPositions: Record<string, { left: number; top: number }> = {
      b1: { left: 0, top: 0 },
      b2: { left: 160, top: 0 },
    };
    const animateCalls: string[] = [];

    dom.rect(dom.window.HTMLElement.prototype, (el) => {
      const id = el.getAttribute("data-book-id");
      if (id && cardPositions[id]) return { ...cardPositions[id], width: 120, height: 180 };
      return { left: 0, top: 0, width: 600, height: 400 };
    });
    dom.define(dom.window.HTMLElement.prototype, "animate", {
      writable: true,
      value(this: HTMLElement) {
        animateCalls.push(this.getAttribute("data-book-id") ?? "other");
        return { finished: Promise.resolve(), cancel() {} };
      },
    });

    const onSettled = vi.fn();
    function Grid({ books, levelKey, sort }: { books: string[]; levelKey: string; sort: string }) {
      const ref = useRef<HTMLDivElement>(null);
      useShelfCardFlip(ref, `${levelKey}|${sort}|${books.join(",")}`, true, { levelKey, onSettled });
      return createElement(
        "div",
        { ref, className: "shelf-level-page" },
        createElement(
          "div",
          { className: "shelf-book-grid" },
          books.map(id => createElement("div", { key: id, className: "shelf-card", "data-book-id": id })),
        ),
      );
    }

    try {
      const cs1Key = buildShelfLevelKey("root", "folder", "", { customShelfId: "cs-1", spaceKey: "library" });
      const cs2Key = buildShelfLevelKey("root", "folder", "", { customShelfId: "cs-2", spaceKey: "library" });

      await dom.render(createElement(Grid, { books: ["b1", "b2"], levelKey: cs1Key, sort: "recent" }));
      expect(animateCalls).toEqual([]);

      // Switching custom shelves with overlapping books in new slots must NOT FLIP cards across shelves.
      cardPositions = { b2: { left: 0, top: 0 }, b1: { left: 160, top: 0 } };
      await dom.render(createElement(Grid, { books: ["b2", "b1"], levelKey: cs2Key, sort: "recent" }));
      expect(animateCalls).toEqual([]);

      // Sorting WITHIN the same custom shelf still plays smooth FLIP on moved cards.
      cardPositions = { b1: { left: 0, top: 0 }, b2: { left: 160, top: 0 } };
      await dom.render(createElement(Grid, { books: ["b1", "b2"], levelKey: cs2Key, sort: "title" }));
      expect(animateCalls.sort()).toEqual(["b1", "b2"]);
    } finally {
      await dom.dispose();
    }
  });
});
