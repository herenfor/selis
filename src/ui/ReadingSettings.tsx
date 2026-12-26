import { TEXT_ENCODINGS } from "../core/documentFormats";
import { useId, useMemo, useState, type ReactNode } from "react";
import { menuCloseMs, pushCloseMs, useExitPresence } from "./menuMotion";
import { useUiText } from "./localization/UiLanguageProvider";
import { BookContentConsentDialog, type BookContentConsentKind } from "./BookContentConsentDialog";
import { TAP_REGION_LABEL_KEYS } from "./localization/catalogs/tapRegions";
import { ReaderTapRegionsPanel, tapRegionsReset, type ReaderTapRegionsLabels } from "./ReaderTapRegionsPanel";
import type { BookContentPermissionControls } from "./useBookContentPermissions";
import { normalizeIllustrationLayout, type IllustrationLayout, type ReadingMode } from "../render/settings";
import type { ReaderTapPreferences } from "./readerTapRegions";
import type { ReaderTapRegionSettings } from "./readerTapRouting";
import "./readerTapRegions.css";
import "./shelfSettings.css";
import { SettingsSwitchRow } from "./settingsRows";
import { InfoTip } from "./controls/InfoTip";
import { Segmented } from "./controls/Segmented";
import { Select } from "./controls/Select";
import { SELECTION_SEARCH_ENGINES, useSelectionSearchEngine } from "./selectionSearch";
import { FOOTER_PROGRESS_DISPLAYS, useFooterProgressDisplay } from "../features/reader-chrome/footerProgressDisplay";
import { ScreenInsetsSection } from "./ScreenInsetsControl";

/** Reading preferences shared by Settings › Reading on the shelf and the in-reader layer. */
export interface ReadingSettingsProps {
  bookContentPermissions?: Omit<BookContentPermissionControls, "renderPermissions">;
  textEncoding?: string;
  onTextEncodingChange?(encoding: string): void;
  tapRegions?: ReaderTapRegionSettings;
  onTapRegionsChange?(next: ReaderTapPreferences): void;
  tapRegionsScrollMode?: boolean;
  /** Each switch below appears only when its value is defined (runtime support). */
  keepScreenOnWhileReading?: boolean;
  onKeepScreenOnWhileReadingChange?(enabled: boolean): void;
  /** Android only: volume keys turn pages while the reader is foreground. */
  volumeKeyTurn?: boolean;
  onVolumeKeyTurnChange?(enabled: boolean): void;
  /** Independent of touch direction: swaps only the two volume keys. */
  volumeKeyReverse?: boolean;
  onVolumeKeyReverseChange?(reverse: boolean): void;
  hideReaderSystemStatusBar?: boolean;
  onHideReaderSystemStatusBarChange?(hidden: boolean): void;
  batteryIndicatorEnabled?: boolean;
  onBatteryIndicatorChange?(enabled: boolean): void;
  returnPromptAutoHide?: boolean;
  onReturnPromptAutoHideChange?(enabled: boolean): void;
  /** Desktop only: the reader's top bar hides until the pointer reaches it. */
  titlebarAutoHide?: boolean;
  onTitlebarAutoHideChange?(enabled: boolean): void;
  /** High-performance preloading (formerly in Aa › More). */
  preloadNextChapter?: boolean;
  /** The open book cannot preload (fixed layout); only the in-reader layer knows. */
  preloadNextChapterDisabled?: boolean;
  onPreloadNextChapterChange?(enabled: boolean): void;
  /** Seamless chapter turn; only with preloading on. */
  seamlessChapterTurn?: boolean;
  onSeamlessChapterTurnChange?(enabled: boolean): void;
  /** Paginated layout only: how in-text `.illus` illustrations flow; hidden in scroll mode. */
  illustrationLayout?: IllustrationLayout;
  onIllustrationLayoutChange?(layout: IllustrationLayout): void;
  readingMode?: ReadingMode;
}

/** A one-line switch row (the reader's phone "More" sheet). */
export function SettingsSwitch(props: { label: string; checked: boolean; onChange(checked: boolean): void }) {
  return <SettingsSwitchRow title={props.label} checked={props.checked} onChange={props.onChange} />;
}

/** Titles of the reading items present on this runtime, in display order (for a section's summary line). */
export function useReadingSettingsTitles(props: ReadingSettingsProps): string[] {
  const { t } = useUiText();
  const titles: string[] = [];
  if (props.tapRegions && props.onTapRegionsChange) titles.push(t("tapRegions.title"));
  if (props.preloadNextChapter !== undefined && props.onPreloadNextChapterChange) titles.push(t("aa.preload"));
  if (props.illustrationLayout !== undefined && props.onIllustrationLayoutChange && props.readingMode !== "scroll") {
    titles.push(t("aa.illustrationLayout"));
  }
  if (props.keepScreenOnWhileReading !== undefined && props.onKeepScreenOnWhileReadingChange) titles.push(t("shelfMenu.keepScreenOn"));
  if (props.volumeKeyTurn !== undefined && props.onVolumeKeyTurnChange) {
    titles.push(t("shelfMenu.volumeKeys"));
    if (props.volumeKeyTurn && props.volumeKeyReverse && props.onVolumeKeyReverseChange) titles.push(t("shelfMenu.volumeKeys.reverse"));
  }
  if (props.hideReaderSystemStatusBar !== undefined && props.onHideReaderSystemStatusBarChange) titles.push(t("shelfMenu.statusBar"));
  if (props.batteryIndicatorEnabled !== undefined && props.onBatteryIndicatorChange) titles.push(t("shelfMenu.battery"));
  if (props.returnPromptAutoHide !== undefined && props.onReturnPromptAutoHideChange) titles.push(t("shelfMenu.returnPromptAutoHide"));
  if (props.titlebarAutoHide !== undefined && props.onTitlebarAutoHideChange) titles.push(t("shelfMenu.titlebarAutoHide"));
  titles.push(t("shelfSettings.screenInsets.title"));
  return titles;
}

export function ReadingSettingsContent(props: ReadingSettingsProps) {
  const { t } = useUiText();
  const txtEncodingId = useId();
  // Enabling either capability asks for consent first; the switch stays off until confirmed.
  const [consent, setConsent] = useState<BookContentConsentKind | null>(null);
  const [searchEngine, setSearchEngine] = useSelectionSearchEngine();
  const [footerProgress, setFooterProgress] = useFooterProgressDisplay();
  const tapLabels = useMemo(() => Object.fromEntries(Object.entries(TAP_REGION_LABEL_KEYS)
    .map(([field, key]) => [field, t(key)])) as unknown as ReaderTapRegionsLabels, [t]);
  const switches: ReactNode[] = [];
  if (props.textEncoding !== undefined && props.onTextEncodingChange) switches.push(
    <div className="shelf-settings-row reader-text-encoding" key="txtEncoding">
      <span className="shelf-settings-row-text">
        <strong className="shelf-settings-inline-head">
          <label htmlFor={txtEncodingId}>{t("readerMisc.txt.encoding")}</label>
          <InfoTip text={t("readerMisc.txt.encodingHelp")} />
        </strong>
      </span>
      <Select
        id={txtEncodingId}
        className="reader-text-encoding-select"
        ariaLabel={t("readerMisc.txt.encoding")}
        value={props.textEncoding}
        align="end"
        options={TEXT_ENCODINGS.map((encoding) => ({
          value: encoding,
          label: encoding === "auto" ? t("readerMisc.txt.auto") : encoding.toUpperCase(),
        }))}
        onChange={(value) => props.onTextEncodingChange?.(value)}
      />
    </div>);

  if (props.titlebarAutoHide !== undefined && props.onTitlebarAutoHideChange) {
    switches.push(<SettingsSwitchRow key="titlebar" title={t("shelfMenu.titlebarAutoHide")} tip={t("shelfMenu.titlebarAutoHide.tip")} checked={props.titlebarAutoHide} onChange={props.onTitlebarAutoHideChange} />);
  }
  if (props.preloadNextChapter !== undefined && props.onPreloadNextChapterChange) {
    const preloadOn = props.preloadNextChapter && !props.preloadNextChapterDisabled;
    switches.push(<SettingsSwitchRow key="preload" title={t("aa.preload")} detail={t("aa.preload.warning")}
      checked={props.preloadNextChapter} disabled={props.preloadNextChapterDisabled} onChange={props.onPreloadNextChapterChange} />);
    if (props.seamlessChapterTurn !== undefined && props.onSeamlessChapterTurnChange) {
      // 连续滑动依附高性能预读：预读关闭（或固定版式不可用）时这个开关也关着、不可点。
      switches.push(<SettingsSwitchRow key="seamless" title={t("aa.seamlessTurn")} tip={t("aa.seamlessTurn.hint")}
        checked={props.seamlessChapterTurn && preloadOn} disabled={!preloadOn} onChange={props.onSeamlessChapterTurnChange} />);
    }
  }
  if (props.keepScreenOnWhileReading !== undefined && props.onKeepScreenOnWhileReadingChange) {
    switches.push(<SettingsSwitchRow key="screen" title={t("shelfMenu.keepScreenOn")} checked={props.keepScreenOnWhileReading} onChange={props.onKeepScreenOnWhileReadingChange} />);
  }
  if (props.volumeKeyTurn !== undefined && props.onVolumeKeyTurnChange) {
    switches.push(<SettingsSwitchRow key="volume" title={t("shelfMenu.volumeKeys")} tip={t("shelfMenu.volumeKeys.tip")}
      checked={props.volumeKeyTurn} onChange={props.onVolumeKeyTurnChange} />);
    if (props.volumeKeyReverse !== undefined && props.onVolumeKeyReverseChange) {
      switches.push(<SettingsSwitchRow key="volumeReverse" title={t("shelfMenu.volumeKeys.reverse")} detail={t("shelfMenu.volumeKeys.reverse.tip")}
        checked={props.volumeKeyReverse} disabled={!props.volumeKeyTurn} onChange={props.onVolumeKeyReverseChange} />);
    }
  }
  if (props.hideReaderSystemStatusBar !== undefined && props.onHideReaderSystemStatusBarChange) {
    switches.push(<SettingsSwitchRow key="status" title={t("shelfMenu.statusBar.tip")} checked={props.hideReaderSystemStatusBar} onChange={props.onHideReaderSystemStatusBarChange} />);
  }
  if (props.batteryIndicatorEnabled !== undefined && props.onBatteryIndicatorChange) {
    switches.push(<SettingsSwitchRow key="battery" title={t("shelfMenu.battery.tip")} checked={props.batteryIndicatorEnabled} onChange={props.onBatteryIndicatorChange} />);
  }
  if (props.returnPromptAutoHide !== undefined && props.onReturnPromptAutoHideChange) {
    switches.push(<SettingsSwitchRow key="returnPrompt" title={t("shelfMenu.returnPromptAutoHide")} detail={t("shelfMenu.returnPromptAutoHide.detail")}
      checked={props.returnPromptAutoHide} onChange={props.onReturnPromptAutoHideChange} />);
  }
  const bookContent = props.bookContentPermissions?.available ? props.bookContentPermissions : undefined;
  const tapReset = props.tapRegions ? tapRegionsReset(props.tapRegions.preferences, props.tapRegions.device) : null;
  const illustrationChoices: ReadonlyArray<{ value: IllustrationLayout; label: string }> = [
    { value: "auto", label: t("aa.illustrationLayout.auto") },
    { value: "inline", label: t("aa.illustrationLayout.inline") },
    { value: "fullpage", label: t("aa.illustrationLayout.fullpage") },
  ];
  const showIllustrationLayout =
    props.illustrationLayout !== undefined &&
    props.onIllustrationLayoutChange !== undefined &&
    props.readingMode !== "scroll";
  // Groups: label outside, one card each; the tap preview sits directly in its card.
  return <>
    {showIllustrationLayout && <section className="shelf-settings-group">
      <div className="shelf-settings-group-head">
        <span className="shelf-settings-group-label">{t("shelfSettings.group.readingLayout")}</span>
      </div>
      <div className="shelf-settings-card">
        <div className="shelf-settings-control">
          <span className="shelf-settings-inline-head">
            <span>{t("aa.illustrationLayout")}</span>
            <InfoTip text={t("aa.illustrationLayout.hint")} />
          </span>
          <Segmented label={t("aa.illustrationLayout")} value={normalizeIllustrationLayout(props.illustrationLayout)}
            onChange={(value) => props.onIllustrationLayoutChange!(value)} options={illustrationChoices} />
        </div>
      </div>
    </section>}
    {bookContent && <section className="shelf-settings-group">
      <div className="shelf-settings-group-head">
        <span className="shelf-settings-group-label">{t("shelfSettings.group.bookContent")}</span>
      </div>
      <div className="shelf-settings-card is-list">
        <SettingsSwitchRow
          title={t("shelfSettings.bookNetwork")}
          tip={t("shelfSettings.bookNetwork.detail")}
          checked={bookContent.networkEnabled}
          onChange={enabled => enabled ? setConsent("network") : bookContent.setNetworkEnabled(false)}
        />
        <SettingsSwitchRow
          title={t("shelfSettings.bookJavascript")}
          tip={t("shelfSettings.bookJavascript.detail")}
          checked={bookContent.javascriptEnabled}
          onChange={enabled => enabled ? setConsent("javascript") : bookContent.setJavascriptEnabled(false)}
        />
      </div>
    </section>}
    {consent && bookContent && <BookContentConsentDialog
      kind={consent}
      onCancel={() => setConsent(null)}
      onConfirm={() => {
        if (consent === "network") bookContent.setNetworkEnabled(true);
        else bookContent.setJavascriptEnabled(true);
        setConsent(null);
      }}
    />}
    {props.tapRegions && props.onTapRegionsChange && <section className="shelf-settings-group">
      <div className="shelf-settings-group-head">
        <span className="shelf-settings-group-label">{t("tapRegions.title")}</span>
        <button type="button" className="ui-text-btn" disabled={!tapReset}
          onClick={() => { if (tapReset) props.onTapRegionsChange!(tapReset); }}>{t("tapRegions.reset")}</button>
      </div>
      <div className="shelf-settings-card">
        <ReaderTapRegionsPanel device={props.tapRegions.device} value={props.tapRegions.preferences}
          onChange={props.onTapRegionsChange} availableWidth={window.innerWidth} availableHeight={window.innerHeight}
          scrollMode={props.tapRegionsScrollMode} schematic labels={tapLabels}
          progression={props.tapRegions.progression} />
      </div>
    </section>}
    <section className="shelf-settings-group">
      <div className="shelf-settings-group-head">
        <span className="shelf-settings-group-label">{t("shelfSettings.group.readingUi")}</span>
      </div>
      <div className="shelf-settings-card">
        <div className="shelf-settings-control">
          <span>{t("shelfSettings.footerProgress")}</span>
          <Segmented
            label={t("shelfSettings.footerProgress")}
            value={footerProgress}
            onChange={setFooterProgress}
            options={FOOTER_PROGRESS_DISPLAYS.map((id) => ({
              value: id,
              label: t(`shelfSettings.footerProgress.${id}`),
            }))}
          />
        </div>
      </div>
      {switches.length > 0 && <div className="shelf-settings-card is-list">{switches}</div>}
    </section>
    <ScreenInsetsSection />
    <section className="shelf-settings-group">
      <div className="shelf-settings-group-head">
        <span className="shelf-settings-group-label">{t("shelfSettings.group.selection")}</span>
      </div>
      <div className="shelf-settings-card">
        <div className="shelf-settings-control">
          <span>{t("shelfSettings.selectionSearch")}</span>
          <Segmented label={t("shelfSettings.selectionSearch")} value={searchEngine} onChange={setSearchEngine}
            options={SELECTION_SEARCH_ENGINES.map((id) => ({ value: id, label: t(`shelfSettings.selectionSearch.${id}`) }))} />
        </div>
      </div>
    </section>
  </>;
}

export interface ReaderReadingSettingsProps extends ReadingSettingsProps {
  open: boolean;
  /** "dialog" on desktop, "page" (full screen) on touch — same split as the shelf settings. */
  presentation: "dialog" | "page";
  onClose(): void;
}

/**
 * Reading settings opened inside the reader (from the phone "More" sheet).
 * The book stays open underneath; Back/Esc are routed by App's reader
 * foreground, so this layer only renders and closes itself.
 */
export function ReaderReadingSettings(props: ReaderReadingSettingsProps) {
  const { t } = useUiText();
  const { present, closing } = useExitPresence(props.open, props.presentation === "page" ? pushCloseMs : menuCloseMs);
  if (!present) return null;
  const dialog = props.presentation === "dialog";
  const title = t("appUi.reading.title");
  const body = <div className="shelf-settings-scroll"><ReadingSettingsContent {...props} /></div>;
  return <div className={`shelf-settings-layer is-reader is-${props.presentation}${closing ? " is-closing" : ""}`}>
    {dialog && <div className="shelf-settings-backdrop" aria-hidden="true" onClick={props.onClose} />}
    {dialog
      ? <section className="shelf-settings-window is-single" role="dialog" aria-modal="true" aria-label={title}>
        <section className="shelf-settings-main">
          <header className="shelf-settings-head">
            <h2>{title}</h2>
            <button type="button" className="shelf-settings-icon-btn" onClick={props.onClose} aria-label={t("appUi.reading.close")}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
            </button>
          </header>
          {body}
        </section>
      </section>
      : <section className="shelf-settings-sheet" role="dialog" aria-modal="true" aria-label={title}>
        <header className="shelf-settings-head">
          <button type="button" className="shelf-settings-icon-btn is-back" onClick={props.onClose} aria-label={t("appUi.reading.back")}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 5-7 7 7 7" /></svg>
          </button>
          <h2>{title}</h2>
        </header>
        {body}
      </section>}
  </div>;
}
