import type { readerGuide } from "../localization/catalogs/readerGuide";
import type { GuideIllustrationId } from "./ReaderGuideIllustration";

export type GuidePlatformMode = "desktop" | "touch";
export type ReaderGuideMessageKey = keyof typeof readerGuide.zh;

export interface GuideShortcutItem {
  readonly id: string;
  /** Keycap groups; inner items are joined by "+", outer alternatives by "/". */
  readonly keys: readonly (readonly string[])[];
  readonly labelKey: ReaderGuideMessageKey;
}

export interface GuideTipItem {
  readonly id: string;
  readonly titleKey: ReaderGuideMessageKey;
  readonly detailKey: ReaderGuideMessageKey;
  readonly illustration: GuideIllustrationId;
}

export interface ReaderGuideOptions {
  readonly mode: GuidePlatformMode;
  readonly supportsFullscreen?: boolean;
  readonly supportsVolumeKeyTurn?: boolean;
  readonly supportsLanTransfer?: boolean;
  readonly supportsCloudSync?: boolean;
}

export interface ReaderGuideContent {
  readonly mode: GuidePlatformMode;
  readonly readerShortcuts: readonly GuideShortcutItem[];
  readonly imageShortcuts: readonly GuideShortcutItem[];
  readonly interactionTips: readonly GuideTipItem[];
  readonly featureHighlights: readonly GuideTipItem[];
}

const READER_SHORTCUTS_BASE: readonly GuideShortcutItem[] = [
  { id: "turnPage", keys: [["←"], ["→"], ["Space"], ["PgUp"], ["PgDn"]], labelKey: "readerGuide.key.turnPage" },
  { id: "chapter", keys: [["["], ["]"]], labelKey: "readerGuide.key.chapter" },
  { id: "history", keys: [["Alt", "←"], ["Alt", "→"]], labelKey: "readerGuide.key.history" },
  { id: "sidebar", keys: [["Ctrl", "T"]], labelKey: "readerGuide.key.sidebar" },
  { id: "search", keys: [["Ctrl", "F"]], labelKey: "readerGuide.key.search" },
  { id: "bookmark", keys: [["Ctrl", "B"]], labelKey: "readerGuide.key.bookmark" },
  { id: "bookmarkList", keys: [["Ctrl", "Shift", "B"]], labelKey: "readerGuide.key.bookmarkList" },
  { id: "undoBookmark", keys: [["Ctrl", "Z"]], labelKey: "readerGuide.key.undoBookmark" },
  { id: "tabs", keys: [["Ctrl", "Tab"], ["Ctrl", "W"]], labelKey: "readerGuide.key.tabs" },
  { id: "fullscreen", keys: [["F11"]], labelKey: "readerGuide.key.fullscreen" },
  { id: "escape", keys: [["Esc"]], labelKey: "readerGuide.key.escape" },
];

const IMAGE_VIEWER_SHORTCUTS: readonly GuideShortcutItem[] = [
  { id: "imageNav", keys: [["←"], ["→"]], labelKey: "readerGuide.key.imageNav" },
  { id: "imageRotate", keys: [["R"], ["Shift", "R"]], labelKey: "readerGuide.key.imageRotate" },
  { id: "imageSave", keys: [["Ctrl", "S"]], labelKey: "readerGuide.key.imageSave" },
];

const DESKTOP_INTERACTIONS: readonly GuideTipItem[] = [
  { id: "selection", titleKey: "readerGuide.tip.selection.title", detailKey: "readerGuide.tip.selection.detail", illustration: "selection" },
  { id: "dockSidebar", titleKey: "readerGuide.tip.dockSidebar.title", detailKey: "readerGuide.tip.dockSidebar.detail", illustration: "dockSidebar" },
  { id: "imageViewer", titleKey: "readerGuide.tip.imageDesktop.title", detailKey: "readerGuide.tip.imageDesktop.detail", illustration: "imageDesktop" },
  { id: "progressBar", titleKey: "readerGuide.tip.progress.title", detailKey: "readerGuide.tip.progress.detail", illustration: "progressBar" },
];

const TOUCH_INTERACTIONS: readonly GuideTipItem[] = [
  { id: "tapZones", titleKey: "readerGuide.tip.tapZones.title", detailKey: "readerGuide.tip.tapZones.detail", illustration: "tapZones" },
  { id: "cornerBookmark", titleKey: "readerGuide.tip.cornerBookmark.title", detailKey: "readerGuide.tip.cornerBookmark.detail", illustration: "cornerBookmark" },
  { id: "volumeKeys", titleKey: "readerGuide.tip.volumeKeys.title", detailKey: "readerGuide.tip.volumeKeys.detail", illustration: "volumeKeys" },
  { id: "selection", titleKey: "readerGuide.tip.selectionTouch.title", detailKey: "readerGuide.tip.selectionTouch.detail", illustration: "selectionTouch" },
  { id: "imageViewer", titleKey: "readerGuide.tip.imageTouch.title", detailKey: "readerGuide.tip.imageTouch.detail", illustration: "imageTouch" },
  { id: "progressBar", titleKey: "readerGuide.tip.progress.title", detailKey: "readerGuide.tip.progress.detail", illustration: "progressBar" },
];

/**
 * Concise, platform-aware reader guide data (ER-0242 / Issue #19).
 * Every shortcut maps directly to live handlers in useReaderShortcuts.ts, App.tsx, and ImageViewer.tsx.
 */
export function buildReaderGuide(options: ReaderGuideOptions): ReaderGuideContent {
  const isTouch = options.mode === "touch";
  const readerShortcuts = isTouch
    ? []
    : READER_SHORTCUTS_BASE.filter((item) => item.id !== "fullscreen" || options.supportsFullscreen !== false);
  const imageShortcuts = isTouch ? [] : IMAGE_VIEWER_SHORTCUTS;

  const interactionTips = isTouch
    ? TOUCH_INTERACTIONS.filter((item) => item.id !== "volumeKeys" || options.supportsVolumeKeyTurn !== false)
    : DESKTOP_INTERACTIONS;

  const basicSyncOnly = options.supportsCloudSync === false && options.supportsLanTransfer === false;
  const syncDetailKey: ReaderGuideMessageKey = basicSyncOnly
    ? "readerGuide.feature.sync.detailBasic"
    : "readerGuide.feature.sync.detail";

  const featureHighlights: GuideTipItem[] = [
    {
      id: "typography",
      titleKey: "readerGuide.feature.typography.title",
      detailKey: isTouch ? "readerGuide.feature.typography.detailTouch" : "readerGuide.feature.typography.detailDesktop",
      illustration: "typography",
    },
    { id: "formats", titleKey: "readerGuide.feature.formats.title", detailKey: "readerGuide.feature.formats.detail", illustration: "formats" },
    { id: "annotations", titleKey: "readerGuide.feature.annotations.title", detailKey: "readerGuide.feature.annotations.detail", illustration: "annotations" },
    { id: "shelf", titleKey: "readerGuide.feature.shelf.title", detailKey: "readerGuide.feature.shelf.detail", illustration: "shelf" },
    { id: "sync", titleKey: "readerGuide.feature.sync.title", detailKey: syncDetailKey, illustration: basicSyncOnly ? "syncBasic" : "sync" },
  ];

  return {
    mode: options.mode,
    readerShortcuts,
    imageShortcuts,
    interactionTips,
    featureHighlights,
  };
}
