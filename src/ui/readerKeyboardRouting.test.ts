import { createElement } from "react";
import { parseHTML } from "linkedom";
import { expect, it, vi } from "vitest";
import { createReactDomHarness } from "../test/reactDomHarness";
import { useAndroidBack } from "../platform/useAndroidBack";
import { dismissTopLayer } from "./useDismissLayer";
import { ShelfMoveDialog } from "./shelfView/dialogs";
import { emptyOrganization } from "./libraryOrganization";
import { MENU_CLOSE_MS } from "./menuMotion";
import { useReaderTabActions } from "./useReaderTabs";
import { parseReaderTabs } from "./readerTabs";
import { useReaderShortcuts, type ReaderShortcutsDeps } from "./useReaderShortcuts";

const registerBack = vi.hoisted(() => vi.fn<(handler: () => void) => Promise<{ unregister(): void }>>());
vi.mock("@tauri-apps/api/app", () => ({ onBackButtonPress: registerBack }));

function ShortcutHost({ view, reader }: Pick<ReaderShortcutsDeps, "view"> & { reader: { nextPage(): void; prevPage(): void } }) {
  useReaderShortcuts({ view, runtime: { supportsVolumeKeyTurn: false }, pageProgression: "ltr",
    navigationPendingRef: { current: false }, overlayHoverRef: { current: false }, readerRef: { current: reader },
  } as unknown as ReaderShortcutsDeps);
  return createElement("button", {}, createElement("span"));
}

it("leaves page keys to shelf controls, reader controls and IMEs, but turns a reader page once", async () => {
  const dom = createReactDomHarness({ frames: true });
  const reader = { nextPage: vi.fn(), prevPage: vi.fn() };
  const press = (target: Element, key: string, init = {}) => target.dispatchEvent(Object.assign(
    new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key }, init));
  try {
    await dom.render(createElement(ShortcutHost, { view: "shelf", reader }));
    const label = dom.container.querySelector("span")!;
    for (const key of [" ", "ArrowRight", "PageUp", "PageDown"]) {
      expect(press(label, key)).toBe(true);
      expect(press(dom.container, key)).toBe(true);
    }
    await dom.render(createElement(ShortcutHost, { view: "reader", reader }));
    expect(press(label, " ")).toBe(true);
    expect(press(label, "ArrowLeft", { altKey: true })).toBe(true);
    expect(press(dom.container, " ", { isComposing: true })).toBe(true);
    expect(press(dom.container, "ArrowLeft", { keyCode: 229 })).toBe(true);
    expect(reader.nextPage).not.toHaveBeenCalled();
    expect(reader.prevPage).not.toHaveBeenCalled();
    expect(press(dom.container, " ")).toBe(false);
    expect(reader.nextPage).toHaveBeenCalledTimes(1);
  } finally { await dom.dispose(); }
});

it("lets the chapter control and IME handle their keys before the document's paginator", async () => {
  const dom = createReactDomHarness({ frames: true });
  const frame = document.body.appendChild(document.createElement("iframe"));
  const chapter = parseHTML("<html><body><button>Play</button><p>Text</p></body></html>").document;
  const paginate = vi.fn((event: Event) => event.preventDefault());
  chapter.addEventListener("keydown", paginate);
  const button = chapter.querySelector("button")!, text = chapter.querySelector("p")!;
  const controlKey = vi.fn();
  button.addEventListener("keydown", controlKey);
  const press = (target: Element, key: string, init = {}) => target.dispatchEvent(Object.assign(
    new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key }, init));
  try {
    await dom.render(createElement(ShortcutHost, { view: "reader", reader: { nextPage: vi.fn(), prevPage: vi.fn() } }));
    dom.define(frame, "contentDocument", { value: chapter });
    frame.dispatchEvent(new dom.window.Event("load", { bubbles: true }));
    expect(press(button, " ")).toBe(true);
    expect(press(button, "PageDown")).toBe(true);
    expect(controlKey).toHaveBeenCalledTimes(2);
    expect(press(text, "ArrowRight", { isComposing: true })).toBe(true);
    expect(press(text, "ArrowLeft", { keyCode: 229 })).toBe(true);
    expect(paginate).not.toHaveBeenCalled();
    expect(press(text, "ArrowRight")).toBe(false);
    expect(paginate).toHaveBeenCalledOnce();
  } finally { await dom.dispose(); }
});

it("Escape and native Back leave the move dialog open when cancelling its inline folder editor", async () => {
  const dom = createReactDomHarness();
  vi.useFakeTimers();
  const onCancel = vi.fn(), unregister = vi.fn();
  registerBack.mockResolvedValue({ unregister });
  function Host() {
    useAndroidBack(true, dismissTopLayer);
    return createElement(ShelfMoveDialog, { currentFolderId: null, folders: [], organization: emptyOrganization(),
      busy: false, onCancel, onMove: vi.fn(), onCreateFolder: vi.fn() });
  }
  const escape = (init = {}) => dom.window.dispatchEvent(Object.assign(
    new dom.window.Event("keydown", { cancelable: true }), { key: "Escape" }, init));
  const openEditor = () => dom.click(dom.container.querySelector(".shelf-move-new-btn")!);
  const editor = () => dom.container.querySelector(".shelf-dialog-input");
  try {
    await dom.render(createElement(Host));
    const back = registerBack.mock.calls[0][0];
    await openEditor();
    expect(escape({ isComposing: true })).toBe(true);
    expect(escape({ keyCode: 229 })).toBe(true);
    expect(editor()).not.toBeNull();
    await dom.run(() => { expect(escape()).toBe(false); });
    expect(editor()).toBeNull();
    await openEditor();
    await dom.run(back);
    expect(editor()).toBeNull();
    expect(dom.container.querySelector(".is-closing")).toBeNull();
    await dom.run(back);
    vi.advanceTimersByTime(MENU_CLOSE_MS);
    expect(onCancel).toHaveBeenCalledOnce();
  } finally { await dom.dispose(); vi.useRealTimers(); }
  expect(unregister).toHaveBeenCalledOnce();
  expect(dismissTopLayer()).toBe(false);
});

it("declining draft discard vetoes both closing and switching the active tab", async () => {
  const dom = createReactDomHarness();
  const confirmNoteDiscard = vi.fn(() => false), leaveReader = vi.fn(), switchToKeptTab = vi.fn();
  function Host() {
    const { readerTabStrip } = useReaderTabActions({ confirmNoteDiscard, leaveReader, switchToKeptTab,
      view: "reader", currentShelfId: "a", currentShelfIdRef: { current: "a" }, shelfBusyRef: { current: false },
      readerTabsVisible: true, readerTabs: parseReaderTabs(null), shelfEntries: [], shelfEntriesRef: { current: [] },
      libraryLoad: { status: "loading" }, warming: () => false, setReaderTabs: vi.fn(), setTabSwitchOpening: vi.fn(), handleShelfOpen: vi.fn() });
    return createElement("button", { onClick: () => { readerTabStrip!.onClose("a"); readerTabStrip!.onSelect("b"); } });
  }
  try {
    await dom.render(createElement(Host));
    await dom.click(dom.container.querySelector("button")!);
    expect(confirmNoteDiscard).toHaveBeenCalledTimes(2);
    expect(leaveReader).not.toHaveBeenCalled();
    expect(switchToKeptTab).not.toHaveBeenCalled();
  } finally { await dom.dispose(); }
});
