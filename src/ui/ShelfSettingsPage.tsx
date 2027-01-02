import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useDismissLayer } from "./useDismissLayer";
import type { IllustrationLayout, ReadingMode, Theme } from "../render/settings";
import { getRuntimeCapabilities } from "../platform/runtimeCapabilities";
import { AboutInfo, aboutVersion } from "./AboutInfo";
import { Icon, SettingsRow, SettingsSwitchRow, UpdateDot } from "./settingsRows";
import { displayPath, libraryCopyChoice, openLibraryFolder, setCopyOnImport, useLibrarySettings } from "./librarySettings";
import { folderWatch, useFolderWatchView, type FolderWatchView } from "./folderWatch";
import { useAppUpdateDot } from "./appUpdate/appUpdateStore";
import { CacheStoragePanel } from "./CacheStoragePanel";
import { LibraryLocationPanel } from "./LibraryLocationPanel";
import { CloudSyncPanel, CloudSyncQuickAction, useCloudSyncRowDetail } from "./cloudSync/CloudSyncPanel";
import { refreshCloudSyncStatus, useCloudSyncAttention } from "./cloudSync/cloudSyncStore";
import { menuCloseMs, pushCloseMs, useExitPresence } from "./menuMotion";
import { useUiMotion } from "./motionPreference";
import { uiPlural, useUiText } from "./localization/UiLanguageProvider";
import { nativeErrorText } from "./localization/nativeErrorText";
import { useUiLanguageChoice } from "./localization/useUiLanguageChoice";
import type { UiLanguagePreference } from "./localization/core";
import type { ReaderTapPreferences } from "./readerTapRegions";
import type { ReaderTapRegionSettings } from "./readerTapRouting";
import { ReadingSettingsContent, useReadingSettingsTitles, type ReadingSettingsProps } from "./ReadingSettings";
import { SearchIndexCard } from "./SearchPanel";
import type { ShelfBodySearchProps } from "./ShelfView";
import { useMetadataRefresh } from "./shelfView/useMetadataRefresh";
import { customThemeName, THEME_CHOICES, ThemeCards } from "./controls/ThemeCards";
import { InfoTip } from "./controls/InfoTip";
import { Segmented as SegmentedControl } from "./controls/Segmented";
import { CustomThemeEditor } from "./controls/CustomThemeEditor";
import type { CustomThemeControls } from "./useCustomThemes";
import { ReaderGuidePanel } from "./guide/ReaderGuidePanel";
import { ByokAiSettingsPanel } from "../features/byok-ai/ByokAiSettingsPanel";
import { BangumiSettingsPanel } from "../features/book-review/BangumiSettingsPanel";
import {
  readShelfStyleMode,
  subscribeShelfStyleMode,
  writeShelfStyleMode,
  type ShelfStyleMode,
} from "../features/shelf/shelfStylePreference";
import {
  ExtensionsSettingsPanel,
  findActiveExtensionTheme,
  setActiveExtensionTheme,
  useExtensionsState,
} from "../features/extensions";
import "./shelfSettings.css";

export type ShelfSettingsSection = "appearance" | "reading" | "ai" | "bangumi" | "extensions" | "data" | "sync" | "storage" | "guide" | "about";

/** External "open Settings" request, e.g. the What's New card's View Full Credits action. */
export interface ShelfSettingsOpenRequest {
  readonly section: ShelfSettingsSection;
  /** Expand Thanks & Sponsors inside the About section. */
  readonly sponsorsOpen?: boolean;
  /** A new request always opens again, even when the section is already mounted. */
  readonly nonce: number;
}

export interface ShelfSettingsPageProps {
  open: boolean;
  /**
   * "dialog": centered desktop window with a section list;
   * "split": tablet full-screen two-pane System Settings (left nav + right detail);
   * "page": phone full-screen stack whose home is a categorized System Settings
   * menu list, with every section pushed one level down.
   */
  presentation: "dialog" | "split" | "page";
  /** Section to show when opening (e.g. storage from the search box's "manage index"). */
  initialSection?: ShelfSettingsSection;
  busy: boolean;
  bookCount: number;
  theme: Theme;
  onThemeChange(theme: Theme): void;
  customThemes?: CustomThemeControls;
  batteryIndicatorEnabled?: boolean;
  onBatteryIndicatorChange?(enabled: boolean): void;
  returnPromptAutoHide?: boolean;
  onReturnPromptAutoHideChange?(enabled: boolean): void;
  titlebarAutoHide?: boolean;
  onTitlebarAutoHideChange?(enabled: boolean): void;
  preloadNextChapter?: boolean;
  onPreloadNextChapterChange?(enabled: boolean): void;
  seamlessChapterTurn?: boolean;
  onSeamlessChapterTurnChange?(enabled: boolean): void;
  /** Interface scale (formerly in Aa › More). */
  uiScale?: number;
  onUiScaleChange?(scale: number): void;
  hideReaderSystemStatusBar?: boolean;
  onHideReaderSystemStatusBarChange?(hidden: boolean): void;
  keepScreenOnWhileReading?: boolean;
  onKeepScreenOnWhileReadingChange?(enabled: boolean): void;
  volumeKeyTurn?: boolean;
  onVolumeKeyTurnChange?(enabled: boolean): void;
  volumeKeyReverse?: boolean;
  onVolumeKeyReverseChange?(reverse: boolean): void;
  tapRegions?: ReaderTapRegionSettings;
  onTapRegionsChange?(next: ReaderTapPreferences): void;
  tapRegionsScrollMode?: boolean;
  readingMode?: ReadingMode;
  illustrationLayout?: IllustrationLayout;
  onIllustrationLayoutChange?(layout: IllustrationLayout): void;
  importArchiveDisabled?: boolean;
  importActive?: boolean;
  saveFileActive?: boolean;
  lanTransferActive?: boolean;
  onOpenLanTransfer?(): void;
  onImportArchive(): void;
  onExportArchive(): void;
  onExportSettingsBackup?(): void;
  onImportSettingsBackup?(): void;
  onExportAllBooks?(): void;
  onRefreshBookMetadata?(): Promise<number>;
  onImportLegacyArchive?(): void;
  /** Single-book KOReader progress import; absent hides the row. */
  onImportKoreader?(): void;
  /** Books and reading data from Readest; absent hides the row. */
  onImportReadest?(): void;
  bodySearch?: ShelfBodySearchProps;
  onOpenDiagnostics?(): void;
  /** False on a shelf that keeps to itself: no data, sync, library, import-folder, index or diagnostics rows. */
  libraryServices?: boolean;
  /** Content hashes of available local library books for one-click cloud backup from Settings -> Sync. */
  localBookHashes?: string[];
  /** After a library location change (finished or not): the host re-reads the shelf. */
  onLibraryLocationChanged?(): void;
  /** Open Thanks & Sponsors on mount (What's New → View Full Credits). */
  initialSponsorsOpen?: boolean;
  /** Re-open the panel on later requests while About is already mounted. */
  sponsorsOpenRequestNonce?: number;
  /** Replay this release's What's New dialog from About; absent hides the row. */
  onReopenWhatsNew?(): void;
  onClose(): void;
  /**
   * A copy drawn once inside PanelPaintWarmup so the first real opening is
   * not the GPU's first draw: "home" is the page as it opens, "pages" adds
   * every section page at once. It takes no keys and no back presses.
   */
  warm?: "home" | "pages";
  /** Retain the real Settings home DOM warm & inert while closed for zero-hitch first open. */
  prepared?: boolean;
}

/** Phone settings home: categorized menu groups mirroring System Settings hierarchy. */
const PHONE_HOME_GROUPS: ReadonlyArray<{
  readonly id: string;
  readonly labelKey:
    | "shelfSettings.group.general"
    | "shelfSettings.group.features"
    | "shelfSettings.group.dataStorage"
    | "shelfSettings.group.support";
  readonly sections: readonly ShelfSettingsSection[];
}> = [
  { id: "general", labelKey: "shelfSettings.group.general", sections: ["appearance", "reading"] },
  { id: "features", labelKey: "shelfSettings.group.features", sections: ["ai", "extensions", "bangumi"] },
  { id: "data-storage", labelKey: "shelfSettings.group.dataStorage", sections: ["sync", "data", "storage"] },
  { id: "support", labelKey: "shelfSettings.group.support", sections: ["guide", "about"] },
];

/** The section open when settings open: two-pane layouts always show one; the phone stack opens onto the menu unless deep-linked. */
function openingSection(twoPane: boolean, initial: ShelfSettingsSection | undefined): ShelfSettingsSection | null {
  if (twoPane) return initial ?? "appearance";
  return initial ?? null;
}

const UI_SCALES: Array<{ value: string; label: string }> = [
  { value: "0.85", label: "85%" },
  { value: "1", label: "100%" },
  { value: "1.15", label: "115%" },
  { value: "1.3", label: "130%" },
];

const SECTION_ICONS: Record<ShelfSettingsSection, ReactNode> = {
  appearance: <Icon><circle cx="12" cy="12" r="8.5" /><path d="M12 3.5v17" /><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" stroke="none" /></Icon>,
  reading: <Icon><path d="M3 5.5c3-1.3 6-1.3 9 .8v13c-3-2.1-6-2.1-9-.8z" /><path d="M21 5.5c-3-1.3-6-1.3-9 .8v13c3-2.1 6-2.1 9-.8z" /></Icon>,
  ai: <Icon><path d="M12 3.5l1.7 4.4 4.4 1.7-4.4 1.7L12 15.7l-1.7-4.4L5.9 9.6l4.4-1.7z" /><path d="M18 15l.8 2.2L21 18l-2.2.8L18 21l-.8-2.2L15 18l2.2-.8z" /></Icon>,
  bangumi: <Icon><path d="M12 3.5l2.6 5.25 5.8.85-4.2 4.1.99 5.78L12 16.75l-5.19 2.73.99-5.78-4.2-4.1 5.8-.85z" /></Icon>,
  extensions: <Icon><path d="M10 4.5a2 2 0 1 1 4 0v1.5h3.5A1.5 1.5 0 0 1 19 7.5V11h-1.5a2 2 0 1 0 0 4H19v3.5a1.5 1.5 0 0 1-1.5 1.5H14v-1.5a2 2 0 1 0-4 0V20H6.5A1.5 1.5 0 0 1 5 18.5V15h1.5a2 2 0 1 0 0-4H5V7.5A1.5 1.5 0 0 1 6.5 6H10z" /></Icon>,
  data: <Icon><rect x="3" y="4" width="18" height="5" rx="1.5" /><path d="M5 9v9.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V9" /><path d="M10 13h4" /></Icon>,
  sync: <Icon><path d="M7 18.5a4.5 4.5 0 0 1-.6-9 6 6 0 0 1 11.5 1.6A3.8 3.8 0 0 1 17.5 18.5z" /><path d="m10 13.5 2-2 2 2M12 11.5V16" /></Icon>,
  storage: <Icon><rect x="3" y="13" width="18" height="7" rx="2" /><path d="M5.5 13 8 5h8l2.5 8" /><path d="M7 16.5h.01M10.5 16.5h.01" /></Icon>,
  guide: <Icon><circle cx="12" cy="12" r="9" /><path d="m15.2 8.8-2.1 5.1-4.3 1.3 2.1-5.1z" /></Icon>,
  about: <Icon><circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><path d="M12 7.5h.01" /></Icon>,
};

const ROW_ICONS = {
  export: <Icon><path d="M12 15V4" /><path d="m7.5 8.5 4.5-4.5 4.5 4.5" /><path d="M5 14v4.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V14" /></Icon>,
  import: <Icon><path d="M12 4v11" /><path d="m7.5 10.5 4.5 4.5 4.5-4.5" /><path d="M5 14v4.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V14" /></Icon>,
  lan: <Icon><rect x="3" y="4" width="8" height="12" rx="1.5" /><rect x="13" y="8" width="8" height="12" rx="1.5" /><path d="M9 19h2M14.5 10.5h5" /></Icon>,
  cache: <Icon><ellipse cx="12" cy="6" rx="7" ry="3" /><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6" /><path d="M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6" /></Icon>,
  log: <Icon><path d="M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-10A.5.5 0 0 1 7 20z" /><path d="M14 3.5V8h4M10 12.5h5M10 16h5" /></Icon>,
  library: <Icon><path d="M5 4.5h5v15H5zM10 4.5h4v15h-4z" /><path d="m15 5.5 3.5-.9 3 14-3.5.9z" /></Icon>,
  move: <Icon><path d="M3.5 7.5v10A1.5 1.5 0 0 0 5 19h14a1.5 1.5 0 0 0 1.5-1.5V9A1.5 1.5 0 0 0 19 7.5h-7L10 5H5A1.5 1.5 0 0 0 3.5 6.5z" /><path d="M9 13h6.5M13 10.5l2.5 2.5-2.5 2.5" /></Icon>,
  watch: <Icon><path d="M3.5 7.5v10A1.5 1.5 0 0 0 5 19h14a1.5 1.5 0 0 0 1.5-1.5V9A1.5 1.5 0 0 0 19 7.5h-7L10 5H5A1.5 1.5 0 0 0 3.5 6.5z" /><path d="M12 10.5v6M9.5 14l2.5 2.5 2.5-2.5" /></Icon>,
  inbox: <Icon><path d="M4 13.5 6.5 5h11l2.5 8.5V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" /><path d="M4 13.5h4.5l1 2h5l1-2H20" /></Icon>,
  scan: <Icon><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" /><path d="M19.5 4.5v4h-4" /></Icon>,
  off: <Icon><circle cx="12" cy="12" r="8" /><path d="m6.5 17.5 11-11" /></Icon>,
};

/** The Windows library's own Inbox: the watched path ends in it. */
function isLibraryInbox(directory: string | null): boolean {
  return directory !== null && /[\\/]Inbox[\\/]?$/i.test(directory);
}

/** What the last scan found, or what is happening now. */
function folderWatchStatus(view: FolderWatchView, t: ReturnType<typeof useUiText>["t"]): string {
  if (view.scanning) return t("shelfSettings.watch.scanning");
  const last = view.last;
  if (!last || last.kind === "error") return t("shelfSettings.watch.idle");
  if (last.kind === "busy") return t("shelfSettings.watch.busy");
  const { counts, unreadableDirectories } = last.result;
  const parts = [counts.imported > 0
    ? uiPlural("shelfSettings.watch.added", counts.imported, { count: counts.imported })
    : t("shelfSettings.watch.none")];
  if (counts.failed > 0) parts.push(uiPlural("shelfSettings.watch.failed", counts.failed, { count: counts.failed }));
  if (unreadableDirectories > 0) parts.push(uiPlural("shelfSettings.watch.unreadable", unreadableDirectories, { count: unreadableDirectories }));
  return parts.join(" · ");
}

/**
 * ER-0042: the folder whose new books join the shelf by themselves. Tapping
 * the folder row picks or changes it (also how a revoked Android permission
 * is restored); Windows can use the library's Inbox instead.
 */
export function FolderWatchCard(props: { view: FolderWatchView; windows: boolean; onAction(action: "pick" | "libraryInbox" | "disable" | "scan"): void }) {
  const { t } = useUiText();
  const { view } = props;
  const enabled = view.settings?.enabled === true;
  const busy = view.configuring || view.scanning || view.settings === null;
  const none = <></>;
  return <>
    <div className="shelf-settings-card is-list">
      <SettingsRow icon={ROW_ICONS.watch} title={t("shelfSettings.watch")} disabled={busy}
        detail={enabled && view.settings?.directory ? displayPath(view.settings.directory) : t("shelfSettings.watch.off")}
        onClick={() => props.onAction("pick")} />
      {props.windows && !(enabled && isLibraryInbox(view.settings?.directory ?? null)) && <SettingsRow icon={ROW_ICONS.inbox}
        title={t("shelfSettings.watch.inbox")} tip={t("shelfSettings.watch.inbox.detail")} disabled={busy}
        onClick={() => props.onAction("libraryInbox")} />}
      {enabled && <SettingsRow icon={ROW_ICONS.scan} title={t("shelfSettings.watch.scan")} detail={folderWatchStatus(view, t)}
        disabled={busy} trailing={none} onClick={() => props.onAction("scan")} />}
      {enabled && <SettingsRow icon={ROW_ICONS.off} title={t("shelfSettings.watch.disable")} detail={t("shelfSettings.watch.disable.detail")}
        disabled={busy} trailing={none} onClick={() => props.onAction("disable")} />}
    </div>
    {view.last?.kind === "error" && <p className="shelf-settings-error" role="alert">{t("shelfSettings.watch.error", { error: view.last.message })}</p>}
  </>;
}

/** Globe: findable by people who cannot read the current UI language. */
const LANGUAGE_ICON = <Icon><circle cx="12" cy="12" r="9" /><path d="M3 12h18" /><path d="M12 3c2.4 2.5 3.6 5.5 3.6 9s-1.2 6.5-3.6 9c-2.4-2.5-3.6-5.5-3.6-9S9.6 5.5 12 3z" /></Icon>;

function Segmented<T extends string>(props: { label: string; icon?: ReactNode; tip?: string; value: T; options: Array<{ value: T; label: string }>; onChange(value: T): void; className?: string }) {
  return <div className="shelf-settings-control">
    {props.icon || props.tip ? (
      <span className="shelf-settings-control-label">
        {props.icon}
        <span>{props.label}</span>
        {props.tip && <InfoTip text={props.tip} />}
      </span>
    ) : <span>{props.label}</span>}
    <SegmentedControl label={props.label} value={props.value} options={props.options} onChange={props.onChange} className={props.className} />
  </div>;
}

function areShelfSettingsPropsEqual(
  prev: ShelfSettingsPageProps,
  next: ShelfSettingsPageProps,
): boolean {
  if (prev.open || next.open) return false;
  return (
    prev.prepared === next.prepared &&
    prev.presentation === next.presentation &&
    prev.warm === next.warm &&
    prev.theme === next.theme &&
    prev.uiScale === next.uiScale &&
    prev.libraryServices === next.libraryServices
  );
}

/**
 * Application settings opened from the shelf's gear: a desktop dialog with
 * a section list, a tablet two-pane split workspace, or a phone full-screen
 * categorized menu stack where every section pushes as a sub-page over the
 * home list (preserving scroll position underneath). Everything here is an
 * app-level preference or maintenance; view tools (search, filter, sort) stay
 * on the shelf itself.
 */
export const ShelfSettingsPage = memo(function ShelfSettingsPage(props: ShelfSettingsPageProps) {
  const { t } = useUiText();
  const language = useUiLanguageChoice();
  const extState = useExtensionsState();
  const activeExtTheme = findActiveExtensionTheme(extState);
  const handleSelectBuiltInTheme = (nextTheme: Theme) => {
    if (extState.activeThemeKey) setActiveExtensionTheme(null);
    props.onThemeChange(nextTheme);
  };
  const [uiMotion, setUiMotion] = useUiMotion();
  const [shelfStyle, setShelfStyle] = useState<ShelfStyleMode>(readShelfStyleMode);
  useEffect(() => subscribeShelfStyleMode(setShelfStyle), []);
  const handleShelfStyleChange = (mode: ShelfStyleMode) => {
    setShelfStyle(mode);
    writeShelfStyleMode(mode);
  };
  const capabilities = getRuntimeCapabilities();
  const { present, closing } = useExitPresence(props.open, props.presentation === "dialog" ? menuCloseMs : pushCloseMs);
  const dialog = props.presentation === "dialog";
  const split = props.presentation === "split";
  const twoPane = dialog || split;
  const [section, setSection] = useState<ShelfSettingsSection | null>(() => openingSection(twoPane, props.initialSection));
  // Two-pane desktop/tablet layouts keep visited sections mounted lazily so switching
  // left-rail categories never destroys drafts, scroll positions, or re-runs mount IPCs.
  const [mountedSections, setMountedSections] = useState<ReadonlySet<ShelfSettingsSection>>(() => {
    const initial = openingSection(twoPane, props.initialSection);
    return initial ? new Set([initial]) : new Set();
  });
  const paneRefs = useRef<Partial<Record<ShelfSettingsSection, HTMLDivElement | null>>>({});
  const paneScrollTopRef = useRef<Partial<Record<ShelfSettingsSection, number>>>({});
  const activeTwoPaneSection = twoPane && props.warm !== "pages" ? section : null;
  if (activeTwoPaneSection && !mountedSections.has(activeTwoPaneSection)) {
    const next = new Set(mountedSections);
    next.add(activeTwoPaneSection);
    setMountedSections(next);
  }
  const selectTwoPaneSection = (nextId: ShelfSettingsSection): void => {
    if (section && section !== nextId) {
      const currentPane = paneRefs.current[section];
      if (currentPane) paneScrollTopRef.current[section] = currentPane.scrollTop;
    }
    setSection(nextId);
  };
  useLayoutEffect(() => {
    if (!activeTwoPaneSection) return;
    const pane = paneRefs.current[activeTwoPaneSection];
    const saved = paneScrollTopRef.current[activeTwoPaneSection];
    if (pane && saved !== undefined && pane.scrollTop !== saved) {
      pane.scrollTop = saved;
    }
  }, [activeTwoPaneSection]);
  // Phone stack: the sub page stays mounted while it slides out; once one has been
  // pushed, the home settles with the "returned" motion instead of replaying
  // its arrival.
  const pushed = useExitPresence(!twoPane && section !== null, pushCloseMs);
  const lastSectionRef = useRef(section);
  if (section !== null) lastSectionRef.current = section;
  const [stacked, setStacked] = useState(false);
  const openSection = (id: ShelfSettingsSection): void => {
    setStacked(true);
    setSection(id);
  };
  const [cacheOpen, setCacheOpen] = useState(false);
  // A custom theme opens its editor in place, under the cards.
  const [editingThemeId, setEditingThemeId] = useState<string | null>(null);
  useEffect(() => {
    if (!props.open) setEditingThemeId(null);
  }, [props.open]);
  const editingIndex = editingThemeId && props.customThemes ? props.customThemes.themes.findIndex((item) => item.id === editingThemeId) : -1;
  const [indexBusy, setIndexBusy] = useState(false);
  const metadata = useMetadataRefresh(props.onRefreshBookMetadata);
  const readingTitles = useReadingSettingsTitles(props);
  const updateDot = useAppUpdateDot();
  const syncDot = useCloudSyncAttention();
  const library = useLibrarySettings();
  const libraryServices = props.libraryServices !== false;
  const watchView = useFolderWatchView();
  const watch = libraryServices ? watchView : null;
  const [libraryOpenError, setLibraryOpenError] = useState<unknown>(null);
  const [locationOpen, setLocationOpen] = useState(false);
  const locationRunningRef = useRef(false);
  /** The section's red dot as its accessible label, or false. */
  const sectionDot = (id: ShelfSettingsSection): string | false =>
    id === "about" && updateDot ? t("about.update.dot") : id === "sync" && syncDot ? t("cloudSync.attention") : false;
  const syncDetail = useCloudSyncRowDetail();

  useEffect(() => {
    if (props.open) {
      setSection(openingSection(twoPane, props.initialSection));
      setStacked(false);
    } else {
      setCacheOpen(false);
      setLocationOpen(false);
    }
  }, [props.open, props.initialSection, twoPane]);
  // Reset phone stack and cached two-pane sections once the close transition finishes
  // so reopening never flashes a stale subpage and prepared-hidden stays lightweight.
  useEffect(() => {
    if (!present && !props.open) {
      paneScrollTopRef.current = {};
      if (!twoPane) {
        setSection(null);
        setStacked(false);
        setMountedSections((prev) => (prev.size === 0 ? prev : new Set()));
      } else {
        const base = openingSection(true, props.initialSection);
        setSection(base);
        setMountedSections((prev) => {
          if (base && prev.size === 1 && prev.has(base)) return prev;
          return base ? new Set([base]) : new Set();
        });
      }
    }
  }, [present, props.open, props.initialSection, twoPane]);
  // The phone home's sync row shows the last round before its page is opened.
  const syncRow = capabilities.supportsCloudSync && libraryServices;
  useEffect(() => {
    if (props.open && !twoPane && !props.warm && syncRow) void refreshCloudSyncStatus();
  }, [props.open, twoPane, props.warm, syncRow]);

  useDismissLayer(props.open && !props.warm, () => {
    if (!twoPane && section !== null) setSection(null);
    else props.onClose();
  }, "panel");
  useDismissLayer(locationOpen, () => { if (!locationRunningRef.current) setLocationOpen(false); });

  const retainPrepared = Boolean(props.prepared && !props.warm);
  const [preparedWarmed, setPreparedWarmed] = useState(false);
  useEffect(() => {
    if (!retainPrepared || preparedWarmed) return;
    if (present) {
      setPreparedWarmed(true);
      return;
    }
    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
      setPreparedWarmed(true);
      return;
    }
    let second = 0;
    const first = window.requestAnimationFrame(() => {
      second = window.requestAnimationFrame(() => setPreparedWarmed(true));
    });
    return () => {
      window.cancelAnimationFrame(first);
      window.cancelAnimationFrame(second);
    };
  }, [retainPrepared, preparedWarmed, present]);
  const preparedHidden = !present && retainPrepared;

  if (!present && !preparedHidden) return null;

  const busy = props.busy;
  const libraryError = libraryOpenError ?? library?.error;
  /** The location row's warning, null when all is well, undefined to hide it (the settings file is unusable). */
  const libraryLocationWarning = !library || (!library.available && library.customBaseDirectory === null) ? undefined
    : library.recoveryPending ? t("libraryLocation.row.recovery")
    : !library.available ? t("libraryLocation.row.unavailable") : null;
  const archiveBusy = busy || props.saveFileActive || props.lanTransferActive;

  const body = libraryServices ? props.bodySearch : undefined;
  const indexing = body?.indexStatus === "indexing" || body?.indexStatus === "cancelling";
  const runIndex = (action?: () => void) => {
    if (!action || indexBusy) return;
    setIndexBusy(true);
    action();
    setTimeout(() => setIndexBusy(false), 600);
  };
  const guideMode = capabilities.platform === "android" || !dialog ? "touch" : "desktop";

  /** Lazy section definitions: inactive section bodies are never constructed on phone home first open. */
  const sections: Array<{ id: ShelfSettingsSection; title: string; navTitle?: string; grouped?: boolean; render: () => ReactNode }> = [];
  sections.push({
    id: "appearance",
    title: t("shelfSettings.section.appearance"),
    render: () => (
      <div className="shelf-settings-card">
        <div className="shelf-settings-control is-stacked">
          <span>{t("shelfMenu.theme")}</span>
          {activeExtTheme && !extState.safeMode && (
            <div className="ext-active-theme-row">
              <span className="ext-active-theme-note">
                {t("extensions.theme.activeBannerNamed", { name: activeExtTheme.contribution.name })}
              </span>
              <button type="button" className="ui-btn" onClick={() => setActiveExtensionTheme(null)}>
                {t("extensions.theme.clear")}
              </button>
            </div>
          )}
          <ThemeCards value={props.theme} onChange={handleSelectBuiltInTheme} label={t("shelfMenu.theme")} disabled={busy}
            custom={props.customThemes} onEditCustom={setEditingThemeId} layout="grid" />
          {editingIndex >= 0 && props.customThemes && (
            <CustomThemeEditor theme={props.customThemes.themes[editingIndex]} index={editingIndex} controls={props.customThemes}
              onDone={() => setEditingThemeId(null)} />
          )}
        </div>
        <Segmented
          label={t("shelfSettings.appearance.shelfStyle")}
          tip={t("shelfSettings.appearance.shelfStyle.hint")}
          value={shelfStyle}
          onChange={handleShelfStyleChange}
          options={[
            { value: "ledge", label: t("shelfSettings.appearance.shelfStyle.ledge") },
            { value: "gallery", label: t("shelfSettings.appearance.shelfStyle.gallery") },
          ]}
        />
        <SettingsSwitchRow title={t("shelfMenu.motion.reduce")} detail={t("shelfMenu.motion.reduce.detail")}
          checked={uiMotion === "reduced"} onChange={(reduce) => setUiMotion(reduce ? "reduced" : "full")} />
        <Segmented label={language.label} icon={LANGUAGE_ICON} value={language.preference} onChange={(value) => language.choose(value as UiLanguagePreference)}
          options={language.options} className="is-language" />
        {props.onUiScaleChange && <Segmented label={t("aa.uiScale")}
          value={UI_SCALES.find((option) => Math.abs(Number(option.value) - (props.uiScale ?? 1)) < 0.05)?.value ?? "1"}
          onChange={(value) => props.onUiScaleChange!(Number(value))} options={UI_SCALES} />}
        {language.error && <p className="shelf-settings-error" role="alert">{language.error}</p>}
      </div>
    ),
  });
  if (readingTitles.length > 0) {
    sections.push({
      id: "reading",
      title: t("shelfSettings.section.reading"),
      grouped: true,
      render: () => {
        const readingProps: ReadingSettingsProps = {
          tapRegions: props.tapRegions,
          onTapRegionsChange: props.onTapRegionsChange,
          tapRegionsScrollMode: props.tapRegionsScrollMode,
          readingMode: props.readingMode,
          illustrationLayout: props.illustrationLayout,
          onIllustrationLayoutChange: props.onIllustrationLayoutChange,
          keepScreenOnWhileReading: props.keepScreenOnWhileReading,
          onKeepScreenOnWhileReadingChange: props.onKeepScreenOnWhileReadingChange,
          volumeKeyTurn: props.volumeKeyTurn,
          onVolumeKeyTurnChange: props.onVolumeKeyTurnChange,
          volumeKeyReverse: props.volumeKeyReverse,
          onVolumeKeyReverseChange: props.onVolumeKeyReverseChange,
          hideReaderSystemStatusBar: props.hideReaderSystemStatusBar,
          onHideReaderSystemStatusBarChange: props.onHideReaderSystemStatusBarChange,
          batteryIndicatorEnabled: props.batteryIndicatorEnabled,
          onBatteryIndicatorChange: props.onBatteryIndicatorChange,
          returnPromptAutoHide: props.returnPromptAutoHide,
          onReturnPromptAutoHideChange: props.onReturnPromptAutoHideChange,
          titlebarAutoHide: props.titlebarAutoHide,
          onTitlebarAutoHideChange: props.onTitlebarAutoHideChange,
          preloadNextChapter: props.preloadNextChapter,
          onPreloadNextChapterChange: props.onPreloadNextChapterChange,
          seamlessChapterTurn: props.seamlessChapterTurn,
          onSeamlessChapterTurnChange: props.onSeamlessChapterTurnChange,
        };
        return <ReadingSettingsContent {...readingProps} />;
      },
    });
  }
  sections.push({
    id: "ai",
    title: t("byokAi.settings.title"),
    navTitle: t("byokAi.toolbar.title"),
    render: () => <ByokAiSettingsPanel />,
  });
  sections.push({
    id: "extensions",
    title: t("extensions.sectionTitle"),
    navTitle: t("extensions.navTitle"),
    render: () => <ExtensionsSettingsPanel warm={Boolean(props.warm)} />,
  });
  if (libraryServices) {
    sections.push({
      id: "bangumi",
      title: t("bookReview.bangumi.sectionTitle"),
      navTitle: t("bookReview.bangumi.navTitle"),
      render: () => <BangumiSettingsPanel active={!props.warm && props.open} />,
    });
    sections.push({
      id: "data",
      title: t("shelfSettings.section.data"),
      render: () => {
        const dataRows = [
          capabilities.supportsLanTransfer && props.onOpenLanTransfer ? <SettingsRow key="lan" icon={ROW_ICONS.lan} title={t("shelfMenu.lan")} detail={t("shelfMenu.lan.detail")}
            disabled={!props.lanTransferActive && (busy || props.importActive || props.saveFileActive)} onClick={() => props.onOpenLanTransfer!()} /> : null,
          <SettingsRow key="export" icon={ROW_ICONS.export} title={t("shelfMenu.export")} detail={t("shelfMenu.export.detail")}
            disabled={archiveBusy || props.bookCount === 0} onClick={props.onExportArchive} />,
          props.onExportAllBooks ? <SettingsRow key="exportBooks" icon={ROW_ICONS.export} title={t("bookExport.all")} tip={t("bookExport.all.detail")}
            disabled={archiveBusy || props.bookCount === 0} onClick={props.onExportAllBooks} /> : null,
          <SettingsRow key="import" icon={ROW_ICONS.import} title={t("shelfMenu.importArchive")} detail={t("shelfMenu.importArchive.detail")}
            disabled={archiveBusy || props.importArchiveDisabled} onClick={props.onImportArchive} />,
          props.onExportSettingsBackup && <SettingsRow key="exportSettings" icon={ROW_ICONS.export} title={t("shelfSettings.backup.export")}
            detail={t("shelfSettings.backup.export.detail")} disabled={archiveBusy} onClick={props.onExportSettingsBackup} />,
          props.onImportSettingsBackup && <SettingsRow key="importSettings" icon={ROW_ICONS.import} title={t("shelfSettings.backup.import")}
            detail={t("shelfSettings.backup.import.detail")} disabled={archiveBusy} onClick={props.onImportSettingsBackup} />,
          props.onImportLegacyArchive ? <SettingsRow key="legacy" icon={ROW_ICONS.import} title={t("shelfMenu.importLegacy")} detail={t("shelfMenu.importLegacy.detail")}
            disabled={archiveBusy || props.importArchiveDisabled} onClick={props.onImportLegacyArchive} /> : null,
          props.onImportReadest ? <SettingsRow key="readest" icon={ROW_ICONS.import} title={t("readestImport.entry")} tip={t("readestImport.entry.detail")}
            disabled={archiveBusy || props.importArchiveDisabled} onClick={props.onImportReadest} /> : null,
          props.onImportKoreader ? <SettingsRow key="koreader" icon={ROW_ICONS.import} title={t("koreaderImport.entry")} tip={t("koreaderImport.entry.detail")}
            disabled={archiveBusy || props.importArchiveDisabled} onClick={props.onImportKoreader} /> : null,
          props.onRefreshBookMetadata && <div key="metadata" className="shelf-settings-row is-metadata">
            <span className="shelf-settings-row-icon">{ROW_ICONS.scan}</span>
            <span className="shelf-settings-row-text">
              <strong className="shelf-settings-inline-head">
                <span>{t("shelfSettings.metadata")}</span>
                <InfoTip text={t("shelfSettings.metadata.detail")} />
              </strong>
              {metadata.message && <small role="status">{metadata.message}</small>}
            </span>
            <button type="button" className="ui-btn" disabled={busy || metadata.refreshing || !props.bookCount}
              onClick={() => void metadata.refresh()}>{t(metadata.refreshing ? "shelf.metadata.refreshing" : "shelfSettings.metadata.refresh")}</button>
          </div>,
        ].filter(Boolean);
        return <div className="shelf-settings-card is-list">{dataRows}</div>;
      },
    });
  }
  if (syncRow) {
    sections.push({
      id: "sync",
      title: t("cloudSync.title"),
      render: () => <CloudSyncPanel active={!props.warm && props.open} localBookHashes={props.localBookHashes} />,
    });
  }
  if (capabilities.supportsCacheStorage || body) {
    sections.push({
      id: "storage",
      title: t("shelfSettings.section.storage"),
      render: () => <>
        {library && libraryServices && <div className="shelf-settings-card is-list">
          {capabilities.supportsLibraryFolder && <SettingsRow icon={ROW_ICONS.library} title={t("shelfSettings.library")}
            detail={displayPath(library.libraryDirectory) || t("shelfSettings.library.unknown")}
            onClick={() => { setLibraryOpenError(null); void openLibraryFolder().catch((error: unknown) => setLibraryOpenError(error ?? { code: "failed" })); }} />}
          <SettingsSwitchRow title={t("shelfSettings.library.copy")}
            tip={t(capabilities.platform === "android" ? "shelfSettings.library.copy.detail.files" : "shelfSettings.library.copy.detail")}
            checked={libraryCopyChoice(library) ?? true}
            onChange={(copy) => { setLibraryOpenError(null); void setCopyOnImport(copy).then((saved) => { if (saved === "busy") setLibraryOpenError(t("shelfSettings.library.copy.busy")); }); }} />
          {capabilities.supportsLibraryFolder && libraryLocationWarning !== undefined && <SettingsRow icon={ROW_ICONS.move} title={t("libraryLocation.row")}
            detail={libraryLocationWarning ?? undefined} tip={libraryLocationWarning ? undefined : t("libraryLocation.row.detail")} dot={libraryLocationWarning ?? false}
            onClick={() => setLocationOpen(true)} />}
        </div>}
        {library && libraryServices && libraryError != null && <p className="shelf-settings-error" role="alert">{nativeErrorText(libraryError, t)}</p>}
        {watch && <FolderWatchCard view={watch} windows={capabilities.platform === "windows"}
          onAction={(action) => { if (action === "scan") folderWatch().trigger(true); else void folderWatch().configure(action); }} />}
        {capabilities.supportsCacheStorage && <div className="shelf-settings-card is-list">
          <SettingsRow icon={ROW_ICONS.cache} title={t("shelfMenu.cache")} detail={t("shelfMenu.cache.detail")} disabled={busy} onClick={() => setCacheOpen(true)} />
        </div>}
        {body && <div className="shelf-settings-card">
          <div className="shelf-settings-card-title shelf-settings-inline-head">
            <span>{t("shelfSettings.index")}</span>
            <InfoTip text={t("shelfSettings.index.detail")} />
          </div>
          {body.indexStatus && <SearchIndexCard props={{ ...body, onClose: () => undefined}} />}
          {(body.onRebuildIndex || body.onClearIndex) && <div className="shelf-settings-actions">
            {body.onRebuildIndex && <button type="button" className="ui-btn" disabled={body.status === "searching" || indexing || indexBusy}
              onClick={() => runIndex(body.onRebuildIndex)}>{t("search.rebuild")}</button>}
            {body.onClearIndex && <button type="button" className="ui-btn is-danger" disabled={body.status === "searching" || indexing || indexBusy}
              onClick={() => runIndex(body.onClearIndex)}>{t("search.clearIndex")}</button>}
          </div>}
        </div>}
      </>,
    });
  }
  sections.push({
    id: "guide",
    title: t("shelfSettings.section.guide"),
    render: () => (
      <ReaderGuidePanel
        mode={guideMode}
        supportsFullscreen={guideMode === "desktop"}
        supportsVolumeKeyTurn={capabilities.supportsVolumeKeyTurn}
        supportsLanTransfer={capabilities.supportsLanTransfer}
        supportsCloudSync={capabilities.supportsCloudSync}
      />
    ),
  });
  sections.push({
    id: "about",
    title: t("shelfSettings.section.about"),
    render: () => <AboutInfo initialSponsorsOpen={props.initialSponsorsOpen}
      sponsorsOpenRequestNonce={props.sponsorsOpenRequestNonce}
      onReopenWhatsNew={props.onReopenWhatsNew}>
      {props.onOpenDiagnostics && libraryServices && <SettingsRow icon={ROW_ICONS.log} title={t("shelfSettings.diagnostics")}
        detail={t("shelfSettings.diagnostics.detail")} onClick={props.onOpenDiagnostics} />}
    </AboutInfo>,
  });

  const current = sections.find((item) => item.id === section) ?? null;
  const closeButton = <button type="button" className="shelf-settings-icon-btn" onClick={props.onClose} aria-label={t("shelfSettings.close")}>
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
  </button>;
  const backButton = (onClick: () => void, label: string) => <button type="button" className="shelf-settings-icon-btn is-back" onClick={onClick} aria-label={label}>
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 5-7 7 7 7" /></svg>
  </button>;

  let content: ReactNode;
  if (twoPane) {
    content = <div className={split ? "shelf-settings-split" : "shelf-settings-window"}
      role={preparedHidden ? undefined : "dialog"}
      aria-modal={preparedHidden ? undefined : true}
      aria-label={t("shelfSettings.title")}>
      <nav className="shelf-settings-nav" aria-label={t("shelfSettings.nav")}>
        {split ? (
          <div className="shelf-settings-nav-head">
            {backButton(props.onClose, t("shelfSettings.back"))}
            <div className="shelf-settings-nav-title">{t("shelfSettings.title")}</div>
          </div>
        ) : (
          <div className="shelf-settings-nav-title">{t("shelfSettings.title")}</div>
        )}
        <div className="shelf-settings-nav-list">
          {sections.map((item) => <button key={item.id} type="button" aria-current={item.id === current?.id ? "page" : undefined}
            className={item.id === current?.id ? "active" : ""} onClick={() => selectTwoPaneSection(item.id)}>
            <span className="shelf-settings-nav-icon">{SECTION_ICONS[item.id]}</span>
            <span className="shelf-settings-nav-label">{item.navTitle ?? item.title}</span>
            {sectionDot(item.id) && <UpdateDot label={sectionDot(item.id) || undefined} />}
          </button>)}
        </div>
      </nav>
      <section className="shelf-settings-main">
        <header className="shelf-settings-head">
          <div className="shelf-settings-head-inner">
            <h2>{current?.title}</h2>
            {dialog && closeButton}
          </div>
        </header>
        {props.warm === "pages"
          ? sections.map((item) => <div className="shelf-settings-scroll is-warm-pane" key={item.id}><div className="shelf-settings-pane-inner">{item.render()}</div></div>)
          : sections.map((item) => {
            if (!mountedSections.has(item.id)) return null;
            const active = item.id === current?.id;
            return (
              <div
                className="shelf-settings-scroll is-pane"
                key={item.id}
                data-section={item.id}
                hidden={!active}
                aria-hidden={active ? undefined : true}
                ref={(node) => { paneRefs.current[item.id] = node; }}
                onScroll={(event) => {
                  if (active) paneScrollTopRef.current[item.id] = event.currentTarget.scrollTop;
                }}
              >
                <div className="shelf-settings-pane-inner">{item.render()}</div>
              </div>
            );
          })}
      </section>
    </div>;
  } else {
    const sectionById = new Map(sections.map((item) => [item.id, item]));
    const covered = pushed.present && !pushed.closing;
    const sep = t("notice.listSep");
    const activeThemeLabel = (): string => {
      if (activeExtTheme && !extState.safeMode) return activeExtTheme.contribution.name;
      if (props.customThemes?.activeId) {
        const index = props.customThemes.themes.findIndex((item) => item.id === props.customThemes!.activeId);
        if (index >= 0) {
          return customThemeName(
            props.customThemes.themes[index],
            t("aa.customTheme.defaultName", { n: index + 1 }),
          );
        }
      }
      const builtin = THEME_CHOICES.find((choice) => choice.id === props.theme);
      return builtin ? t(builtin.nameKey) : t("shelfMenu.theme");
    };
    const entryDetail = (id: ShelfSettingsSection): ReactNode => {
      switch (id) {
        case "appearance": {
          const parts = [activeThemeLabel()];
          const scaleOption = props.onUiScaleChange
            ? UI_SCALES.find((option) => Math.abs(Number(option.value) - (props.uiScale ?? 1)) < 0.05)
            : undefined;
          if (scaleOption && scaleOption.value !== "1") parts.push(scaleOption.label);
          return parts.join(sep);
        }
        case "reading": return readingTitles.slice(0, 3).join(sep) || undefined;
        case "ai": return t("shelfSettings.entry.ai");
        case "sync": return syncDetail;
        case "extensions": return activeExtTheme && !extState.safeMode
          ? activeExtTheme.contribution.name
          : extState.packs.length > 0
            ? t("extensions.entry.count", { count: extState.packs.length })
            : t("extensions.entry.empty");
        case "bangumi": return t("bookReview.bangumi.settings.entryDetail");
        case "data": return [
          capabilities.supportsLanTransfer && props.onOpenLanTransfer ? t("shelfSettings.entry.lan") : null,
          t("shelfSettings.entry.archive"),
          props.onExportSettingsBackup ? t("shelfSettings.entry.settingsBackup") : null,
          props.onImportReadest ? t("shelfSettings.entry.readest") : null,
          props.onImportKoreader ? t("shelfSettings.entry.koreader") : null,
        ].filter(Boolean).join(sep);
        case "storage": return [
          library && libraryServices ? t("shelfSettings.entry.library") : null,
          watch ? t("shelfSettings.entry.watch") : null,
          capabilities.supportsCacheStorage ? t("shelfSettings.entry.cache") : null,
          body ? t("shelfSettings.entry.index") : null,
        ].filter(Boolean).join(sep);
        case "guide": return t(guideMode === "touch" ? "readerGuide.entry.touch" : "readerGuide.entry.desktop");
        case "about": {
          const version = aboutVersion();
          return version ? t("about.version", { version }) : undefined;
        }
        default: return undefined;
      }
    };
    const entryDot = (id: ShelfSettingsSection): boolean | string =>
      id === "storage" && capabilities.supportsLibraryFolder && libraryServices && libraryLocationWarning ? libraryLocationWarning : sectionDot(id);
    const subPage = (item: (typeof sections)[number], className: string, onBack: () => void, live: boolean) =>
      <section key={item.id} className={`shelf-settings-sheet is-sub${className}`} role={live ? "dialog" : undefined}
        aria-modal={live ? true : undefined} aria-label={item.title}>
        <header className="shelf-settings-head">
          {backButton(onBack, t("shelfSettings.back"))}
          <h2>{item.title}</h2>
        </header>
        <div className="shelf-settings-scroll"><section className="shelf-settings-section">{item.render()}</section></div>
      </section>;
    const pageSection = lastSectionRef.current ? sectionById.get(lastSectionRef.current) ?? null : null;
    const homeMotion = covered ? " is-covered" : stacked ? " is-returned" : "";
    content = <>
      <section className={`shelf-settings-sheet is-home${homeMotion}`}
        role={preparedHidden ? undefined : "dialog"}
        aria-modal={preparedHidden ? undefined : true}
        aria-label={t("shelfSettings.title")}
        aria-hidden={preparedHidden || covered || undefined}>
        <header className="shelf-settings-head">
          {backButton(props.onClose, t("shelfSettings.back"))}
          <h2>{t("shelfSettings.title")}</h2>
        </header>
        <div className="shelf-settings-scroll">
          {PHONE_HOME_GROUPS.map((group) => {
            const items = group.sections
              .map((id) => sectionById.get(id))
              .filter((item): item is (typeof sections)[number] => Boolean(item));
            if (items.length === 0) return null;
            return <section key={group.id} className="shelf-settings-section" data-section={group.id} aria-label={t(group.labelKey)}>
              <div className="shelf-settings-group-head">
                <span className="shelf-settings-group-label">{t(group.labelKey)}</span>
              </div>
              <div className="shelf-settings-card is-list">
                {items.map((item) => <SettingsRow key={item.id} icon={SECTION_ICONS[item.id]} title={item.navTitle ?? item.title}
                  detail={entryDetail(item.id)} dot={entryDot(item.id)}
                  action={item.id === "sync" && !props.warm && !preparedHidden ? <CloudSyncQuickAction /> : undefined}
                  onClick={() => openSection(item.id)} />)}
              </div>
            </section>;
          })}
        </div>
      </section>
      {props.warm === "pages"
        ? sections.map((item) => subPage(item, " is-warm", () => undefined, false))
        : !preparedHidden && pushed.present && pageSection && subPage(pageSection, pushed.closing ? " is-leaving" : "", () => setSection(null), true)}
    </>;
  }

  const preparedClass = preparedHidden ? (preparedWarmed ? " is-prepared" : " is-prepared is-warming") : "";
  return <div
    className={`shelf-settings-layer is-${props.presentation}${closing ? " is-closing" : ""}${preparedClass}`}
    aria-hidden={preparedHidden || undefined}
    {...(preparedHidden ? { inert: "" } : {})}
  >
    {dialog && <div className="shelf-settings-backdrop" aria-hidden="true" onClick={preparedHidden ? undefined : props.onClose} />}
    {content}
    {!preparedHidden && <CacheStoragePanel open={cacheOpen} onClose={() => setCacheOpen(false)} />}
    {!preparedHidden && library && <LibraryLocationPanel open={locationOpen} library={library}
      blocked={busy || Boolean(props.importActive || props.saveFileActive || props.lanTransferActive)}
      onChanged={() => props.onLibraryLocationChanged?.()} onRunningChange={(running) => { locationRunningRef.current = running; }}
      onClose={() => setLocationOpen(false)} />}
  </div>;
}, areShelfSettingsPropsEqual);
