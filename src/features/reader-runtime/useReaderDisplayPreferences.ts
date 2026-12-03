import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { Book } from "../../core/types";
import type { PortablePreferences } from "../../core/portableState/portable-state-types";
import type { ImageViewRequest } from "../../render/imageActivation";
import type { ReaderSettings } from "../../render/settings";
import { sanitizeTextProjectionPreferences } from "../../render/textProjection/preferences";
import {
  compileTextProjection,
  isIdentityTextProjection,
  textProjectionVersion,
  type CompiledTextProjection,
} from "../../render/textProjection/compile";
import type { TextProjectionPreferences } from "../../render/textProjection/types";
import { correctionMatrix, svgMatrixValues } from "../../render/colorAssist/colorAssistCore";
import {
  loadVisualPreferences,
  normalizeVisualPreferences,
  saveVisualPreferences,
  type ReaderVisualPreferences,
} from "../../render/visual/readerVisualPreferences";
import { setColorAssistMatrixProvider } from "../../render/visual/readerVisualPaint";
import { getChapterPipelineClient } from "../chapter-pipeline";
import {
  loadTextProjectionPreferences,
  saveTextProjectionPreferences,
} from "../../ui/textProjection/preferencesStorage";
import { useReaderSettingsPersistence, type useReaderSettings } from "../../ui/useReaderSettings";
import { useCustomThemes } from "../../ui/useCustomThemes";
import { applyDocumentTheme, documentThemeAttributes, useThemeTransition } from "../../ui/themeTransitionHost";
import { useReadingInputStart } from "../../ui/readerPointerEdge";
import { useUiScaleRoot } from "../../ui/uiScale";
import { uiText, type useUiText } from "../../ui/localization/UiLanguageProvider";
import type { ReaderHandle } from "../../ui/ReaderView";
import type { ShelfNotice } from "../../ui/useShelfLibrary";

type ReaderSettingsActions = ReturnType<typeof useReaderSettings>["settingsActions"];
type UiTextFn = ReturnType<typeof useUiText>["t"];

export interface UseReaderDisplayPreferencesOptions {
  readonly settings: ReaderSettings;
  readonly setSettings: Dispatch<SetStateAction<ReaderSettings>>;
  readonly uiScale: number;
  readonly settingsActions: ReaderSettingsActions;
  readonly view: "shelf" | "reader";
  readonly ready: boolean;
  readonly readerDisplayReady: boolean;
  readonly book: Book | null;
  readonly displaySettingsOpen: boolean;
  readonly searchOpen: boolean;
  readonly searchView: "original" | "display";
  readonly searchQuery: string;
  readonly imageRequest: ImageViewRequest | null;
  readonly readerRef: MutableRefObject<ReaderHandle | null>;
  readonly setShelfNotice: Dispatch<SetStateAction<ShelfNotice | null>>;
  readonly t: UiTextFn;
}

export function useReaderDisplayPreferences({
  settings,
  setSettings,
  uiScale,
  settingsActions,
  view,
  ready,
  readerDisplayReady,
  book,
  displaySettingsOpen,
  searchOpen,
  searchView,
  searchQuery,
  imageRequest,
  readerRef,
  setShelfNotice,
  t,
}: UseReaderDisplayPreferencesOptions) {
  // ---- T-1 字符替换/繁简显示（本机偏好，不进入 ReaderSettings） ----
  const [textProjectionPreferences, setTextProjectionPreferences] = useState<TextProjectionPreferences>(
    () => loadTextProjectionPreferences(),
  );
  const [compiledTextProjection, setCompiledTextProjection] = useState<CompiledTextProjection | null>(null);
  const [readerTextProjectionPreferences, setReaderTextProjectionPreferences] = useState<TextProjectionPreferences>(
    textProjectionPreferences,
  );

  // ---- FX-1/FX-2 本机显示偏好（滑条只改绘制，不触发章节重载） ----
  const [visualPreferences, setVisualPreferences] = useState<ReaderVisualPreferences>(
    () => loadVisualPreferences(),
  );
  const [visualCompareOriginal, setVisualCompareOriginal] = useState(false);
  const visualPreferencesRef = useRef(visualPreferences);
  visualPreferencesRef.current = visualPreferences;

  // The panel keeps draft rules (a new rule starts with empty from/to); only the
  // stored copy and the reader snapshot are sanitized, so drafts are not dropped
  // while the user is still typing.
  const updateTextProjectionPreferences = useCallback((next: TextProjectionPreferences): void => {
    setTextProjectionPreferences(next);
    saveTextProjectionPreferences(sanitizeTextProjectionPreferences(next));
  }, []);

  const [visualSliderRow, setVisualSliderRow] = useState<string | null>(null);
  const visualSliderRowRef = useRef<string | null>(null);
  visualSliderRowRef.current = visualSliderRow;
  const visualPreferencesDirtyRef = useRef(false);

  const flushVisualPreferences = useCallback((): void => {
    if (!visualPreferencesDirtyRef.current) return;
    visualPreferencesDirtyRef.current = false;
    saveVisualPreferences(visualPreferencesRef.current);
  }, []);
  const flushVisualPreferencesRef = useRef(flushVisualPreferences);
  flushVisualPreferencesRef.current = flushVisualPreferences;

  const updateVisualPreferences = useCallback((next: ReaderVisualPreferences): void => {
    const normalized = normalizeVisualPreferences(next);
    visualPreferencesRef.current = normalized;
    setVisualPreferences(normalized);
    if (visualSliderRowRef.current !== null) {
      visualPreferencesDirtyRef.current = true;
      return;
    }
    visualPreferencesDirtyRef.current = false;
    saveVisualPreferences(normalized);
  }, []);

  useEffect(() => {
    if (visualSliderRow === null) {
      flushVisualPreferences();
    }
  }, [visualSliderRow, flushVisualPreferences]);

  useEffect(() => () => {
    flushVisualPreferencesRef.current();
  }, []);

  useEffect(() => {
    setColorAssistMatrixProvider((kind, strength) => svgMatrixValues(correctionMatrix(kind, strength)));
    return () => setColorAssistMatrixProvider(null);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = sanitizeTextProjectionPreferences(textProjectionPreferences);
      // Draft-only edits leave the effective projection unchanged: keep the old
      // snapshot so the reader does not re-project the chapter.
      setReaderTextProjectionPreferences((previous) =>
        textProjectionVersion(previous) === textProjectionVersion(next) ? previous : next);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [textProjectionPreferences]);

  useEffect(() => {
    if (isIdentityTextProjection(readerTextProjectionPreferences)) {
      setCompiledTextProjection(null);
      return;
    }
    const pipeline = getChapterPipelineClient();
    if (!pipeline.hasWorker) return;
    const controller = new AbortController();
    void pipeline.warmTextProjection(readerTextProjectionPreferences, controller.signal).catch(() => undefined);
    return () => controller.abort();
  }, [readerTextProjectionPreferences]);

  // A typography slider is held in Aa: the reader relayouts per value and holds background work.
  const [typographyPreview, setTypographyPreview] = useState(false);

  // When the chapter-pipeline Web Worker handles OpenCC projection for reading,
  // avoid compiling the 1.15 MB OpenCC Trie on the main thread unless in-book
  // display search is actually opened or active.
  const needsMainThreadTextProjection =
    !getChapterPipelineClient().hasWorker ||
    (searchView === "display" && (searchOpen || searchQuery.trim().length > 0));
  useEffect(() => {
    let cancelled = false;
    if (isIdentityTextProjection(readerTextProjectionPreferences) || !needsMainThreadTextProjection) {
      setCompiledTextProjection(null);
      return;
    }
    const version = textProjectionVersion(readerTextProjectionPreferences);
    setCompiledTextProjection((previous) => (previous && previous.version === version ? previous : null));
    void compileTextProjection(readerTextProjectionPreferences)
      .then((compiled) => {
        if (!cancelled) setCompiledTextProjection(compiled);
      })
      .catch(() => {
        if (!cancelled) setCompiledTextProjection(null);
      });
    return () => {
      cancelled = true;
    };
  }, [readerTextProjectionPreferences, needsMainThreadTextProjection]);

  useEffect(() => {
    if (!displaySettingsOpen) setVisualCompareOriginal(false);
  }, [displaySettingsOpen]);

  useEffect(() => {
    setVisualCompareOriginal(false);
  }, [book]);

  useEffect(() => {
    if (imageRequest === null) setVisualCompareOriginal(false);
  }, [imageRequest]);

  // 主题过渡判定用的最新提交值；busy 在算出 ready 后每次渲染更新。
  const committedThemeRef = useRef(settings.theme);
  committedThemeRef.current = settings.theme;
  const readerThemeBusyRef = useRef(false);
  // 开书/换章仍在加载：主题直接提交，加载完成后按最新主题（既有 desired/代次契约）。
  readerThemeBusyRef.current = view === "reader" && (!ready || !readerDisplayReady);

  const themeTransition = useThemeTransition({
    setSettings,
    committedTheme: () => committedThemeRef.current,
    reader: () => readerRef.current,
    busy: () => readerThemeBusyRef.current,
    onError: (error) => setShelfNotice({ kind: "error", text: uiText("notice.theme.applyFailed", { error: String(error) }) }),
  });
  const commitThemeSettings = themeTransition.commitSettings;

  // 阅读输入（含正文 iframe 内的按下/触摸/滚轮/按键）开始即中断主题装饰，不加输入锁。
  useReadingInputStart(view === "reader", themeTransition.interrupt);

  const applyPortablePreferences = useCallback((preferences?: PortablePreferences): boolean => {
    if (!preferences) return false;
    // 导入偏好可能同时改主题与字号等：直接提交，并取代未提交的主题过渡请求。
    commitThemeSettings(() => settingsActions.applyPortablePreferences(preferences));
    return true;
  }, [commitThemeSettings, settingsActions]);

  // ---- 设置持久化 ----
  const [themePreview, setThemePreview] = useState(false);
  const flushReaderSettings = useReaderSettingsPersistence(settings, uiScale, {
    paused: typographyPreview || themePreview,
  });
  const flushReaderSettingsRef = useRef(flushReaderSettings);
  flushReaderSettingsRef.current = flushReaderSettings;
  // 界面文字大小（uiScale）写在根节点上：字号变量与图标都由它派生，弹层/portal 一并跟随（ER-0127）。
  useUiScaleRoot(uiScale);

  // 书架设置与阅读 Aa 共用的主题入口：仅主题变化走约 200ms 整屏淡入，更新回调内
  // 同步提交 React 外层、html/body 与全部在用正文宿主（见 ui/themeTransitionHost）。
  const changeTheme = themeTransition.changeTheme;
  const customThemeName = useCallback((n: number) => t("aa.customTheme.defaultName", { n }), [t]);
  const customThemes = useCustomThemes(settings.theme, changeTheme, customThemeName, {
    onPreviewChange: setThemePreview,
  });

  // 同步主题至 html 与 body，保证全屏与全端窗口背景无死角对齐（过渡提交已先行同步，这里幂等）。
  // Layout effect: a user theme's variables must exist before the first paint that selects them.
  useLayoutEffect(() => {
    applyDocumentTheme(document, settings.theme);
  }, [settings.theme]);
  const appThemeAttributes = useMemo(() => documentThemeAttributes(settings.theme), [settings.theme]);

  // 恢复默认同时改几何：经同一控制器直接提交（取代未提交的主题请求），排版走原有事务。
  const resetDefaults = useCallback((): void => {
    commitThemeSettings(settingsActions.resetDefaults);
  }, [commitThemeSettings, settingsActions]);

  const aaDisplaySummary = useMemo(() => {
    const parts: string[] = [];
    if (textProjectionPreferences.mode === "simplified") parts.push(t("aa.display.summary.toSimplified"));
    else if (textProjectionPreferences.mode === "traditional") parts.push(t("aa.display.summary.toTraditional"));
    const rules = textProjectionPreferences.rules.filter((rule) => rule.enabled).length;
    if (rules > 0) parts.push(t("aa.display.summary.rules", { count: rules }));
    if (visualPreferences.enabled) parts.push(t("aa.display.summary.filter"));
    return parts.join(" · ");
  }, [textProjectionPreferences, visualPreferences.enabled, t]);

  const stageDisplayPrefs = useMemo(() => ({
    textProjectionPreferences,
    updateTextProjectionPreferences,
    readerTextProjectionPreferences,
    compiledTextProjection,
    visualPreferences,
    updateVisualPreferences,
    visualCompareOriginal,
    setVisualCompareOriginal,
    visualSliderRow,
    setVisualSliderRow,
    typographyPreview,
    setTypographyPreview,
    changeTheme,
    customThemes,
    resetDefaults,
    aaDisplaySummary,
  }), [
    textProjectionPreferences,
    updateTextProjectionPreferences,
    readerTextProjectionPreferences,
    compiledTextProjection,
    visualPreferences,
    updateVisualPreferences,
    visualCompareOriginal,
    visualSliderRow,
    typographyPreview,
    changeTheme,
    customThemes,
    resetDefaults,
    aaDisplaySummary,
  ]);

  return {
    stageDisplayPrefs,
    textProjectionPreferences,
    updateTextProjectionPreferences,
    readerTextProjectionPreferences,
    compiledTextProjection,
    visualPreferences,
    updateVisualPreferences,
    visualCompareOriginal,
    setVisualCompareOriginal,
    visualSliderRow,
    setVisualSliderRow,
    flushVisualPreferencesRef,
    typographyPreview,
    setTypographyPreview,
    flushReaderSettingsRef,
    changeTheme,
    commitThemeSettings,
    customThemes,
    appThemeAttributes,
    resetDefaults,
    applyPortablePreferences,
    aaDisplaySummary,
  };
}
