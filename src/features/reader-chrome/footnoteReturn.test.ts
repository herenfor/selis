import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { FootnotePop } from "../../ui/FootnotePop";
import { popoverCloseMs, useExitValue } from "./exitPresence";

interface FootnoteStub {
  readonly text: string;
  readonly pinned: boolean;
  readonly rect: { left: number; top: number; right: number; bottom: number };
}

function FootnoteReturnHost({
  view,
  returning,
  footnote,
  onHoverChange,
}: {
  view: "reader" | "shelf";
  returning: boolean;
  footnote: FootnoteStub | null;
  onHoverChange: (over: boolean) => void;
}) {
  const suppressReaderTransient = view !== "reader" || returning;
  const footnotePresence = useExitValue(footnote, popoverCloseMs, suppressReaderTransient);
  if (suppressReaderTransient || !footnotePresence.value) return null;
  return createElement(FootnotePop, {
    text: footnotePresence.value.text,
    fontSizePx: 16,
    pinned: footnotePresence.value.pinned,
    rect: footnotePresence.value.rect,
    closing: footnotePresence.closing,
    onClose() {},
    onHoverChange,
  });
}

describe("pinned footnote immediate dismissal on shelf return (#81)", () => {
  const pinnedFootnote: FootnoteStub = {
    text: "测试固定注释内容",
    pinned: true,
    rect: { left: 100, top: 200, right: 120, bottom: 220 },
  };

  it("unmounts a pinned footnote immediately when returning starts and never flashes after switching to shelf", async () => {
    const dom = createReactDomHarness();
    const hoverChanges: boolean[] = [];
    const onHoverChange = vi.fn((over: boolean) => { hoverChanges.push(over); });
    try {
      await dom.render(createElement(FootnoteReturnHost, {
        view: "reader",
        returning: false,
        footnote: pinnedFootnote,
        onHoverChange,
      }));
      expect(dom.container.querySelector(".footnote-pop.pinned")).not.toBeNull();

      // Simulate pointer hovering the pinned footnote card when user leaves reader.
      const card = dom.container.querySelector<HTMLElement>(".footnote-card")!;
      await dom.dispatch(card, new dom.window.Event("mouseover", { bubbles: true }));

      // 1. Return animation begins (shelfReturn.preparing / covering) while view is still "reader".
      await dom.render(createElement(FootnoteReturnHost, {
        view: "reader",
        returning: true,
        footnote: pinnedFootnote,
        onHoverChange,
      }));
      expect(dom.container.querySelector(".footnote-pop")).toBeNull();
      // Hover state must reset on unmount so overlayHoverRef cannot get stuck.
      expect(hoverChanges[hoverChanges.length - 1]).toBe(false);

      // 2. View switches to "shelf", returning resets to false, and foreground closes.
      await dom.render(createElement(FootnoteReturnHost, {
        view: "shelf",
        returning: false,
        footnote: null,
        onHoverChange,
      }));
      expect(dom.container.querySelector(".footnote-pop")).toBeNull();

      // 3. Direct non-animated switch (reduced motion): footnote still clears with zero closing flash.
      await dom.render(createElement(FootnoteReturnHost, {
        view: "reader",
        returning: false,
        footnote: pinnedFootnote,
        onHoverChange,
      }));
      expect(dom.container.querySelector(".footnote-pop.pinned")).not.toBeNull();
      await dom.render(createElement(FootnoteReturnHost, {
        view: "shelf",
        returning: false,
        footnote: null,
        onHoverChange,
      }));
      expect(dom.container.querySelector(".footnote-pop")).toBeNull();
    } finally {
      await dom.dispose();
    }
  });
});
