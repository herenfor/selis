import { createElement, createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../render/settings";
import { getRuntimeCapabilities } from "../../platform/runtimeCapabilities";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { InteractionIdleGate } from "../reader-runtime/interactionIdleGate";
import { createInitialNavigationCommand } from "../reader-navigation/navigationCommand";
import { ReaderStageShell, type ReaderStageShellProps } from "./ReaderStageShell";

function makeStageProps(overrides: Partial<ReaderStageShellProps> = {}): ReaderStageShellProps {
  const noop = () => {};
  return {
    runtime: getRuntimeCapabilities(),
    view: "reader",
    hasActiveLetter: false,
    returning: false,
    ready: false,
    phase: { phase: "idle" },
    mobileChrome: false,
    phoneChrome: false,
    book: null,
    server: null,
    bookKey: "book-early-aa",
    currentShelfId: "shelf-1",
    spineIndex: 0,
    navigation: createInitialNavigationCommand(0),
    initialRestoreTicket: null,
    displayedOnce: true,
    readerLoadFeedback: null,
    chapterShellState: { status: "loading" },
    settings: DEFAULT_SETTINGS,
    settingsActions: {
      setFontSize: noop,
      decreaseFont: noop,
      increaseFont: noop,
      setLineHeight: noop,
      resetLineHeight: noop,
      setFontWeight: noop,
      setLetterSpacing: noop,
      setWordSpacing: noop,
      setGap: noop,
      setSpreadGapMode: noop,
      setPageMargins: noop,
      setPresentation: noop,
      setTurnAnimation: noop,
      setForceHorizontal: noop,
      setTxtIndent: noop,
      setPageDirection: noop,
      setIllustrationLayout: noop,
      setCustomCss: noop,
      setForceFontOverride: noop,
      setSplitHeadingFont: noop,
      selectSystemFont: noop,
      selectBookFont: noop,
      selectImportedFont: noop,
      selectSystemHeadingFont: noop,
      selectHeadingBookFont: noop,
      selectHeadingImportedFont: noop,
      selectSystemFootnoteFont: noop,
      selectImportedFootnoteFont: noop,
      selectFootnoteBookFont: noop,
      setPreloadNextChapter: noop,
      setSeamlessChapterTurn: noop,
    } as unknown as ReaderStageShellProps["settingsActions"],
    sharedTabChapterSettings: {} as ReaderStageShellProps["sharedTabChapterSettings"],
    readerChapterSettings: {} as ReaderStageShellProps["readerChapterSettings"],
    displayPrefs: {
      changeTheme: noop,
      customThemes: {
        themes: [],
        activeId: null,
        activeTheme: null,
        canCreate: true,
        select: noop,
        create: () => "new",
        setColors: noop,
        setBackgroundMedia: noop,
        rename: noop,
        remove: noop,
      },
      aaDisplaySummary: "",
      setTypographyPreview: noop,
      resetDefaults: noop,
      setVisualSliderRow: noop,
      textProjectionPreferences: { scriptMode: "original", rules: [] },
      updateTextProjectionPreferences: noop,
      visualPreferences: {
        enabled: false,
        brightness: 1,
        contrast: 1,
        sepia: 0,
        warmth: 0,
        dim: 0,
        grayscale: 0,
        invert: false,
        colorAssist: { mode: "none", strength: 0 },
      },
      updateVisualPreferences: noop,
      visualCompareOriginal: false,
      setVisualCompareOriginal: noop,
    } as unknown as ReaderStageShellProps["displayPrefs"],
    stageControls: {
      searchNavVisible: false,
      toolsRevealed: false,
      openAaFonts: noop,
      openAaDisplay: noop,
      changeAaColumns: noop,
      changeAaReadingMode: noop,
      chooseBookFromAa: noop,
      handleReaderPlainTap: noop,
    },
    onPresentationChange: noop,
    onChooseBooks: vi.fn(async () => {}),
    menuOpen: true,
    displaySettingsOpen: false,
    fontSettingsOpen: false,
    searchOpen: false,
    selectionContext: null,
    footnote: null,
    noteComposer: null,
    shareDraft: null,
    bookWarning: {
      banner: null,
      openDetails: noop,
      dismissBanner: noop,
      close: noop,
    } as unknown as ReaderStageShellProps["bookWarning"],
    bookWarningReport: null,
    openingAa: false,
    onPrepareAaPanel: noop,
    warming: () => false,
    onToggleLog: noop,
    logItemCount: 0,
    setForeground: noop,
    openTransient: noop,
    openComposer: noop,
    openShare: noop,
    closePanel: noop,
    closeForeground: noop,
    requestCloseForeground: noop,
    showMenuSubview: noop,
    fontLibrary: {
      systemFonts: [],
      userFonts: [],
      systemFontsStatus: "ready",
      systemFontsError: null,
      loadSystemFonts: vi.fn(async () => {}),
      fontBusy: false,
      handleDeleteFont: vi.fn(async () => {}),
      handleImportFonts: vi.fn(async () => {}),
    } as unknown as ReaderStageShellProps["fontLibrary"],
    fontNativeDragActive: false,
    readerSearchUi: {
      barProps: { count: 0, scanning: false },
    } as unknown as ReaderStageShellProps["readerSearchUi"],
    shelfEntries: [],
    readerTabsVisible: false,
    keptTabs: [],
    activeGeneration: 1,
    readerRef: createRef(),
    onBindTabHandle: noop,
    onBackgroundPageState: noop,
    onBackgroundDisplayReady: noop,
    sidebarDock: {
      isSidebarOpen: false,
      isDockedSidebarVisible: false,
      sidebarSide: "left",
      dockExiting: false,
      dockResizing: false,
    } as unknown as ReaderStageShellProps["sidebarDock"],
    readerIdleGate: new InteractionIdleGate({ cooldownMs: 0 }),
    tapRegions: {
      layout: "classic",
      zones: {},
      progression: "ltr",
    } as unknown as ReaderStageShellProps["tapRegions"],
    onPageState: noop,
    onVisibleTargetsChange: noop,
    onVisibleChapterChange: noop,
    onReaderDisplayReady: noop,
    onRequestChapter: noop,
    onIssues: noop,
    onInternalNavigate: noop,
    onCaptureReaderHistory: noop,
    onReaderNavigationUnresolved: noop,
    onUserReadingPositionChange: noop,
    onReaderRestoreResult: noop,
    onExternalLink: noop,
    onFootnoteClose: noop,
    onFootnoteAnchor: noop,
    overlayHoverRef: { current: false },
    onImageActivation: noop,
    imageRequest: null,
    onCloseImageOverlay: noop,
    onSaveViewerImage: vi.fn(async () => null),
    currentReaderPosition: () => ({ spineIndex: 0, page: 0, anchor: null }),
    commitReaderHistorySnapshot: noop,
    onTocNavigate: () => false,
    onPreciseNavigationStatus: noop,
    onContentFractionSettled: noop,
    onContentFractionCancelled: noop,
    onContentFractionFailed: noop,
    onUserProgressSample: noop,
    annotations: {
      currentNotes: [],
      hiddenNoteIds: [],
      highlightPreferences: { style: "highlight", color: "yellow", custom: "#ffd54f" },
      updateHighlightPreferences: noop,
      createHighlight: vi.fn(async () => {}),
      restyleNote: vi.fn(async () => {}),
      handleEditNote: vi.fn(async () => {}),
      requestNoteDelete: noop,
    } as unknown as ReaderStageShellProps["annotations"],
    noteComposerDirtyRef: { current: false },
    setRuntimeIssues: noop,
    showReaderNotice: noop,
    ...overrides,
  };
}

describe("ReaderStageShell P1-1 AaPopover early subpage mount retention", () => {
  it("keeps AaPopover mounted while switching to Fonts or Display sub-pages before openingAa finishes prewarm", async () => {
    const dom = createReactDomHarness({ resizeObserver: true, animationFrames: 0 });
    try {
      await dom.render(createElement(ReaderStageShell, makeStageProps({
        openingAa: false,
        menuOpen: true,
        fontSettingsOpen: false,
        displaySettingsOpen: false,
      })));

      const aaPopover = dom.container.querySelector(".aa-popover") as HTMLElement;
      const aaBody = dom.container.querySelector(".aa-main-body") as HTMLElement;
      expect(aaPopover).not.toBeNull();
      expect(aaPopover.classList.contains("is-warm")).toBe(false);
      aaBody.scrollTop = 124;

      // Tap into Fonts during the initial 260ms prewarm window (openingAa is still false).
      await dom.render(createElement(ReaderStageShell, makeStageProps({
        openingAa: false,
        menuOpen: true,
        fontSettingsOpen: true,
        displaySettingsOpen: false,
      })));
      expect(dom.container.querySelector(".aa-popover")).toBe(aaPopover);
      expect(aaPopover.classList.contains("is-suspended")).toBe(true);
      expect(aaPopover.classList.contains("is-closing")).toBe(false);
      expect(dom.container.querySelector(".font-settings-panel")).not.toBeNull();

      // Switch to Display sub-page while openingAa is still false: AaPopover stays mounted & suspended.
      await dom.render(createElement(ReaderStageShell, makeStageProps({
        openingAa: false,
        menuOpen: true,
        fontSettingsOpen: false,
        displaySettingsOpen: true,
      })));
      expect(dom.container.querySelector(".aa-popover")).toBe(aaPopover);
      expect(aaPopover.classList.contains("is-suspended")).toBe(true);
      expect(dom.container.querySelector(".aa-display-panel")).not.toBeNull();

      // Return to Aa main: exact same DOM node resumes in place with preserved scrollTop.
      await dom.render(createElement(ReaderStageShell, makeStageProps({
        openingAa: false,
        menuOpen: true,
        fontSettingsOpen: false,
        displaySettingsOpen: false,
      })));
      expect(dom.container.querySelector(".aa-popover")).toBe(aaPopover);
      expect(aaPopover.classList.contains("is-resumed")).toBe(true);
      expect(aaPopover.classList.contains("is-suspended")).toBe(false);
      expect(aaBody.scrollTop).toBe(124);
    } finally {
      await dom.dispose();
    }
  });
});
