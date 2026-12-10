import { createElement, Fragment, useState } from "react";
import { expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { ShelfCreateFolderDialog } from "./dialogs";
import { MENU_CLOSE_MS } from "../menuMotion";

it("names the modal, cycles Tab in both directions, and restores the opener on close", async () => {
  vi.useFakeTimers();
  const dom = createReactDomHarness({ trackFocus: true });
  function Shelf() {
    const [open, setOpen] = useState(false);
    return createElement(Fragment, null,
      createElement("button", { onClick: () => setOpen(true) }, "New folder"),
      open && createElement(ShelfCreateFolderDialog, {
        existingNames: [], busy: false, onCancel: () => setOpen(false), onCreate: vi.fn(),
      }),
    );
  }
  try {
    await dom.render(createElement(Shelf));
    const opener = dom.container.querySelector("button")!;
    opener.focus();
    await dom.click(opener);
    const dialog = dom.container.querySelector('[role="dialog"]')!;
    const input = dialog.querySelector("input")!;
    const submit = dialog.querySelector('button[type="submit"]')!;
    const title = document.getElementById(dialog.getAttribute("aria-labelledby")!);
    expect(title).toBe(dialog.querySelector(".shelf-confirm-title"));
    expect(document.activeElement).toBe(input);
    expect(await dom.key(dialog, "Tab")).toBe(false);
    expect(await dom.key(dialog, "Tab", { shiftKey: true })).toBe(true);
    expect(document.activeElement).toBe(submit);
    expect(await dom.key(submit, "Tab")).toBe(true);
    expect(document.activeElement).toBe(input);
    await dom.click(dialog.querySelector(".shelf-selection-cancel")!);
    await dom.run(() => { vi.advanceTimersByTime(MENU_CLOSE_MS); });
    expect(dom.container.contains(dialog)).toBe(false);
    expect(document.activeElement).toBe(opener);
  } finally {
    await dom.dispose();
    vi.useRealTimers();
  }
});
