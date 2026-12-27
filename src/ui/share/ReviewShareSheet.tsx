import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { clampReviewScore, formatReviewShareText, MIN_REVIEW_DIMENSIONS } from "../../core/bookReview/presets";
import type { BookReviewValue } from "../../core/bookReview/types";
import { ShareCardAsyncRenderer } from "../../features/reader-chrome/shareCardAsyncRenderer";
import {
  CustomCardOptionsPanel,
  dataUrlToPngBlob,
  defaultCardCustomOptions,
  imageElementToDataUrl,
  listActiveCardTemplates,
  loadAllCardCustomOptionValues,
  loadSelectedCardTemplateKey,
  renderCardTemplateInSandbox,
  saveCardCustomOptionValues,
  saveSelectedCardTemplateKey,
  useExtensionsState,
  type CardCustomOptionValues,
  type CardOptionValue,
  type SeLisCardPayload,
} from "../../features/extensions";
import type { PlainMessageKey } from "../localization/core";
import { useUiText } from "../localization/UiLanguageProvider";
import { CloseIcon, ShareIcon } from "../readerIcons";
import { useScrollEdgeFade } from "../scrollEdgeFade";
import { useSheetDrag } from "../sheetDrag";
import { useDismissLayer } from "../useDismissLayer";
import { coverToneFromImage } from "./coverTone";
import { shareCardPalette, SHARE_RATIOS, type ShareRatio } from "./shareCardModel";
import { shareCardPng } from "./shareCardRenderer";
import {
  canCopyImage,
  copyShareImage,
  copyShareText,
  saveShareImage,
  saveShareImageToGallery,
  shareActions,
  shareFileName,
  shareImageNative,
  type ShareActionId,
  type ShareSurface,
} from "./shareOutput";
import {
  loadReviewCardOptions,
  REVIEW_CARD_TEMPLATES,
  saveReviewCardOptions,
  type ReviewCardContent,
  type ReviewCardOptions,
} from "./reviewCardModel";
import { renderReviewCardToCanvas } from "./reviewCardRenderer";
import { ShareFitWarning } from "./ShareControlsPanel";
import "./shareSheet.css";
import "./shareControlsPanel.css";

export interface ReviewShareSheetBook {
  title: string;
  author?: string;
  coverUrl?: string | null;
  readingSeconds?: number;
}

export interface ReviewShareSheetProps {
  book: ReviewShareSheetBook;
  review: BookReviewValue;
  surface: ShareSurface;
  closing?: boolean;
  onClose(): void;
  onNotice(text: string, kind: "ok" | "warn" | "error"): void;
}

const RATIO_SHAPES = {
  "3:4": { x: 4.5, y: 2, width: 11, height: 14 },
  "1:1": { x: 3.5, y: 2.5, width: 13, height: 13 },
  "9:16": { x: 5.5, y: 1.25, width: 9, height: 15.5 },
};

function RatioIcon({ ratio }: { ratio: ShareRatio }) {
  const shape = ratio === "long" ? null : RATIO_SHAPES[ratio];
  return (
    <svg viewBox="0 0 20 18" className="share-ratio-icon" aria-hidden="true">
      {shape ? (
        <rect {...shape} rx="2" />
      ) : (
        <>
          <path d="M5 12.5v-9a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v9Z" />
          <path strokeDasharray="1 2" d="M5 15h10m-8 2h6" />
        </>
      )}
      <path d={shape ? "M8 6.25h4m-4 3.25h3" : "M8 5h4M8 8h4"} />
    </svg>
  );
}

function ShareActionIcon({ action }: { action: ShareActionId }) {
  if (action === "share") return <ShareIcon size={16} />;
  const path =
    action === "copyText"
      ? "M4 6h16M4 12h12M4 18h14"
      : action === "copyImage"
        ? "M4 4h16v16H4zM4 16l5-5 3 3 2-2 6 6M15 8h.01"
        : "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4";
  return (
    <svg className="share-line-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

function formatDateDot(ms: number): string {
  const date = new Date(ms || Date.now());
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}.${m}.${d}`;
}

export function ReviewShareSheet({
  book,
  review,
  surface,
  closing = false,
  onClose,
  onNotice,
}: ReviewShareSheetProps) {
  const { t } = useUiText();
  useDismissLayer(!closing, onClose);
  const [options, setOptions] = useState<ReviewCardOptions>(() => loadReviewCardOptions());
  const updateOptions = (patch: Partial<ReviewCardOptions>) => {
    setOptions((prev) => {
      const next = { ...prev, ...patch };
      saveReviewCardOptions(next);
      return next;
    });
  };

  const [cover, setCover] = useState<HTMLImageElement | null>(null);
  const [coverTone, setCoverTone] = useState<string | null>(null);
  useEffect(() => {
    if (!book.coverUrl) {
      setCover(null);
      setCoverTone(null);
      return;
    }
    let live = true;
    const image = new Image();
    image.onload = () => {
      if (!live) return;
      setCover(image);
      setCoverTone(coverToneFromImage(image));
    };
    image.src = book.coverUrl;
    return () => {
      live = false;
    };
  }, [book.coverUrl]);

  const verdictLabel = useMemo(() => {
    if (typeof review.rating !== "number") return undefined;
    return t(`bookReview.verdict.${clampReviewScore(review.rating)}` as PlainMessageKey);
  }, [review.rating, t]);

  const readingTimeLabel = useMemo(() => {
    const secs = book.readingSeconds ?? 0;
    if (secs < 60) return undefined;
    if (secs >= 3600) {
      const hours = Math.round((secs / 3600) * 10) / 10;
      return t("bookReview.card.readingHours", { hours: String(hours) });
    }
    return t("bookReview.card.readingMinutes", { minutes: Math.max(1, Math.round(secs / 60)) });
  }, [book.readingSeconds, t]);

  const content: ReviewCardContent = useMemo(
    () => ({
      bookTitle: book.title,
      author: book.author,
      verdictLabel,
      readingTimeLabel,
      dateLabel: formatDateDot(review.updatedAtMs),
      review,
    }),
    [book.title, book.author, verdictLabel, readingTimeLabel, review],
  );

  const long = options.ratio === "long";
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const asyncRendererRef = useRef<ShareCardAsyncRenderer | null>(null);
  const [truncated, setTruncated] = useState(false);

  // Community Extension Pack v1 custom review card templates (persisted locally)
  const extState = useExtensionsState();
  const customTemplates = useMemo(() => listActiveCardTemplates("review", extState), [extState]);
  const [customTemplateKey, setCustomTemplateKeyState] = useState<string | null>(() => loadSelectedCardTemplateKey("review"));
  const setCustomTemplateKey = useCallback((next: string | null) => {
    setCustomTemplateKeyState(next);
    saveSelectedCardTemplateKey("review", next);
  }, []);
  const activeCustomTemplate = useMemo(
    () => (customTemplateKey ? customTemplates.find((tpl) => tpl.key === customTemplateKey) ?? null : null),
    [customTemplateKey, customTemplates],
  );
  const [customOptionMap, setCustomOptionMap] = useState<Record<string, CardCustomOptionValues>>(() =>
    loadAllCardCustomOptionValues(),
  );
  const activeCustomOptions = useMemo(
    () =>
      activeCustomTemplate
        ? { ...defaultCardCustomOptions(activeCustomTemplate), ...(customOptionMap[activeCustomTemplate.key] ?? {}) }
        : {},
    [activeCustomTemplate, customOptionMap],
  );
  const changeCustomOption = useCallback(
    (key: string, value: CardOptionValue) => {
      if (!activeCustomTemplate) return;
      const tplKey = activeCustomTemplate.key;
      setCustomOptionMap((prev) => {
        const nextForTpl: CardCustomOptionValues = { ...(prev[tplKey] ?? {}), [key]: value };
        saveCardCustomOptionValues(tplKey, nextForTpl);
        return { ...prev, [tplKey]: nextForTpl };
      });
    },
    [activeCustomTemplate],
  );
  const [customPreviewUrl, setCustomPreviewUrl] = useState<string | null>(null);
  const [customError, setCustomError] = useState<string | null>(null);
  const [customRendering, setCustomRendering] = useState(false);
  const customRenderSeqRef = useRef(0);

  const isPortraitPhoneSheet = useCallback(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
    return window.matchMedia("(max-width: 620px) and (orientation: portrait)").matches;
  }, []);

  const sheetDrag = useSheetDrag({
    sheetRef,
    backdropRef,
    disabled: closing,
    onDismiss: onClose,
  });

  const headGrip = {
    ...sheetDrag.grip,
    onPointerDown(event: React.PointerEvent<HTMLElement>) {
      if (!isPortraitPhoneSheet()) return;
      if ((event.target as HTMLElement | null)?.closest("button, input, select, textarea")) return;
      sheetDrag.grip.onPointerDown(event);
    },
  };

  useScrollEdgeFade(stageRef, long);
  useLayoutEffect(() => {
    if (stageRef.current) stageRef.current.scrollTop = 0;
  }, [options.ratio]);

  useEffect(() => {
    const renderer = new ShareCardAsyncRenderer();
    asyncRendererRef.current = renderer;
    return () => {
      renderer.dispose();
      if (asyncRendererRef.current === renderer) asyncRendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (activeCustomTemplate) return;
    const renderer = asyncRendererRef.current;
    if (!renderer) return;
    renderer.schedule(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const result = renderReviewCardToCanvas(canvas, content, options, { cover, coverTone });
      if (result) setTruncated(result.truncated);
    });
    return () => renderer.cancelPending();
  }, [activeCustomTemplate, content, options, cover, coverTone]);

  useEffect(() => {
    if (!activeCustomTemplate) {
      setCustomPreviewUrl(null);
      setCustomError(null);
      setCustomRendering(false);
      return;
    }
    const controller = new AbortController();
    const renderId = `rv-${++customRenderSeqRef.current}`;
    const fixedHeight = options.ratio === "3:4" ? 1440 : options.ratio === "1:1" ? 1080 : options.ratio === "9:16" ? 1920 : null;
    const payload: SeLisCardPayload = {
      specVersion: 1,
      renderId,
      kind: "review",
      width: 1080,
      height: fixedHeight,
      ratio: options.ratio,
      book: {
        title: content.bookTitle,
        author: content.author,
        coverDataUrl: imageElementToDataUrl(cover),
        coverTone,
        readingTimeLabel: content.readingTimeLabel,
        dateLabel: content.dateLabel,
      },
      customOptions: activeCustomOptions,
      review: {
        rating: clampReviewScore(review.rating ?? 8),
        verdictLabel: content.verdictLabel,
        comment: review.comment ?? "",
        quote: review.featuredQuote ?? "",
        tags: review.tags ?? [],
        radarEnabled: (review.dimensions?.length ?? 0) >= MIN_REVIEW_DIMENSIONS,
        dimensions: review.dimensions ?? [],
        toggles: {
          showRadar: options.showRadar,
          showQuote: options.showQuote,
          showTags: options.showTags,
          showCover: options.showCover,
          showBrand: options.showBrand,
        },
      },
    };
    setCustomRendering(true);
    setCustomError(null);
    void renderCardTemplateInSandbox(activeCustomTemplate, payload, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setCustomPreviewUrl(res.pngDataUrl);
        setTruncated(res.truncated);
        setCustomRendering(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setCustomError(err instanceof Error ? err.message : String(err));
        setCustomRendering(false);
      });
    return () => controller.abort();
  }, [activeCustomTemplate, activeCustomOptions, content, options, cover, coverTone, review]);

  const [copyImageFailed, setCopyImageFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mobileTab, setMobileTab] = useState<"style" | "content">("style");
  const sideRef = useRef<HTMLDivElement>(null);
  useScrollEdgeFade(sideRef);
  useLayoutEffect(() => {
    if (sideRef.current && sideRef.current.offsetWidth) sideRef.current.scrollTop = 0;
  }, [mobileTab]);
  const actions = shareActions(surface, { clipboardImage: canCopyImage() && !copyImageFailed });

  const shareText = useMemo(
    () =>
      formatReviewShareText({
        title: book.title,
        author: book.author,
        verdictLabel,
        readingTimeLabel: options.showTags ? readingTimeLabel : undefined,
        review,
      }),
    [book.title, book.author, verdictLabel, options.showTags, readingTimeLabel, review],
  );

  const run = async (action: ShareActionId) => {
    if (busy) return;
    setBusy(true);
    try {
      const fileName = shareFileName(`${book.title}-review`);
      if (action !== "copyText" && !activeCustomTemplate) asyncRendererRef.current?.flush();
      let png: Blob | null = null;
      if (action !== "copyText") {
        if (activeCustomTemplate) {
          if (!customPreviewUrl) throw new Error(customError || t("extensions.card.rendering"));
          png = dataUrlToPngBlob(customPreviewUrl);
        } else {
          png = await shareCardPng(canvasRef.current!);
        }
      }
      switch (action) {
        case "copyText":
          await copyShareText(shareText);
          onNotice(t("share.done.copyText"), "ok");
          break;
        case "copyImage":
          try {
            await copyShareImage(png!);
            onNotice(t("share.done.copyImage"), "ok");
          } catch (error) {
            setCopyImageFailed(true);
            throw error;
          }
          break;
        case "saveImage":
          if (
            await saveShareImage(png!, fileName, surface, {
              title: t("share.action.saveImage"),
              filter: t("share.filter"),
            })
          ) {
            onNotice(t("share.done.saved"), "ok");
          }
          break;
        case "saveGallery":
          await saveShareImageToGallery(png!, fileName);
          onNotice(t("share.done.gallery"), "ok");
          break;
        case "share":
          await shareImageNative(png!, fileName, shareText);
          break;
      }
    } catch (error) {
      onNotice(t("share.failed", { error: error instanceof Error ? error.message : String(error) }), "error");
    } finally {
      setBusy(false);
    }
  };

  const actionsText: Record<ShareActionId, string> = {
    copyText: t("share.action.copyText"),
    copyImage: t("share.action.copyImage"),
    saveImage: t("share.action.saveImage"),
    saveGallery: t("share.action.saveGallery"),
    share: t("share.action.share"),
  };

  const hasRadar = (review.dimensions?.length ?? 0) >= MIN_REVIEW_DIMENSIONS;
  const hasQuote = Boolean(review.featuredQuote?.trim());
  const hasTagsOrTime = Boolean((review.tags?.length ?? 0) > 0 || readingTimeLabel);
  const flags: Array<{
    key: "showRadar" | "showQuote" | "showTags" | "showCover" | "showBrand";
    label: string;
    disabled?: boolean;
  }> = [
    { key: "showRadar", label: t("bookReview.card.toggle.radar"), disabled: !hasRadar },
    { key: "showQuote", label: t("bookReview.card.toggle.quote"), disabled: !hasQuote },
    { key: "showTags", label: t("bookReview.card.toggle.tags"), disabled: !hasTagsOrTime },
    { key: "showCover", label: t("bookReview.card.toggle.cover"), disabled: !book.coverUrl },
    { key: "showBrand", label: t("bookReview.card.toggle.brand") },
  ];

  const identity = [book.title, book.author].filter(Boolean).join(" · ");

  return (
    <>
      <div ref={backdropRef} className={`share-backdrop${closing ? " is-closing" : ""}`} aria-hidden="true" onClick={onClose} />
      <div
        ref={sheetRef}
        className={`share-sheet${closing ? " is-closing" : ""}${sheetDrag.dragging ? " is-dragging" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="review-share-sheet-title"
      >
        <header className="share-head" {...headGrip}>
          <span className="share-grabber" aria-hidden="true" />
          <div className="share-title-group">
            <h1 id="review-share-sheet-title">{t("bookReview.card.title")}</h1>
            <span>{identity}</span>
          </div>
          <button
            type="button"
            autoFocus
            className="ui-quiet-btn share-close"
            aria-label={t("bookReview.card.close")}
            title={t("bookReview.card.close")}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="share-stage-wrap">
          <div ref={stageRef} className="share-stage scrollbar-hidden" data-long={long || undefined}>
            {activeCustomTemplate ? (
              customPreviewUrl ? (
                <img
                  src={customPreviewUrl}
                  alt={t("bookReview.card.preview")}
                  className="share-canvas"
                />
              ) : (
                <div className="share-canvas" role="status" style={{ display: "grid", placeItems: "center", minHeight: 260, opacity: 0.72 }}>
                  {customRendering ? t("extensions.card.rendering") : ""}
                </div>
              )
            ) : (
              <canvas
                ref={canvasRef}
                className="share-canvas"
                role="img"
                aria-label={t("bookReview.card.preview")}
                width={1080}
                height={1440}
              />
            )}
          </div>
          {customError && activeCustomTemplate && (
            <div className="ext-card-error" role="alert">
              <span>{t("extensions.card.failed", { reason: customError })}</span>
              <button type="button" className="ui-btn" onClick={() => setCustomTemplateKey(null)}>
                {t("extensions.card.fallback")}
              </button>
            </div>
          )}
          {truncated && (
            <div className="share-fit-mobile">
              <ShareFitWarning long={long} onLong={() => updateOptions({ ratio: "long" })} />
            </div>
          )}
        </div>
        <div role="tablist" className="share-tabs is-cols-2" aria-label={t("share.settings")}>
          {(["style", "content"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={mobileTab === tab}
              tabIndex={mobileTab === tab ? 0 : -1}
              onClick={() => setMobileTab(tab)}
            >
              {t(tab === "style" ? "share.template" : "share.tab.content")}
            </button>
          ))}
        </div>
        <div ref={sideRef} className="share-side scrollbar-hidden" aria-label={t("share.settings")} data-section={mobileTab}>
          <section className="share-side-panel" data-active={mobileTab === "style"}>
            <div className="share-group">
              <span className="share-label">{t("share.template")}</span>
              <div className="share-look-grid is-cols-3" role="group" aria-label={t("share.template")}>
                {REVIEW_CARD_TEMPLATES.map((id) => {
                  const label = t(`share.template.${id}`);
                  const palette = shareCardPalette(id, "yellow", coverTone);
                  return (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={!activeCustomTemplate && id === options.template}
                      title={label}
                      onClick={() => {
                        setCustomTemplateKey(null);
                        updateOptions({ template: id });
                      }}
                    >
                      <span
                        className="share-look-tile"
                        style={{ background: palette.bg, color: palette.fg }}
                        aria-hidden="true"
                      >
                        <span>评</span>
                      </span>
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
            {customTemplates.length > 0 && (
              <div className="share-group">
                <span className="share-label">{t("extensions.card.customSection")}</span>
                <div className="share-look-grid is-cols-3" role="group" aria-label={t("extensions.card.customSection")}>
                  {customTemplates.map((tpl) => {
                    const selected = activeCustomTemplate?.key === tpl.key;
                    const p = tpl.contribution.preview;
                    return (
                      <button
                        key={tpl.key}
                        type="button"
                        aria-pressed={selected}
                        title={`${tpl.contribution.name} (${tpl.packName})`}
                        onClick={() => setCustomTemplateKey(tpl.key)}
                      >
                        <span
                          className="share-look-tile"
                          style={{ background: p.bg, color: p.fg, borderColor: p.accent }}
                          aria-hidden="true"
                        >
                          <span>卡</span>
                        </span>
                        <span>{tpl.contribution.name}</span>
                      </button>
                    );
                  })}
                </div>
                {activeCustomTemplate && (
                  <CustomCardOptionsPanel
                    specs={activeCustomTemplate.contribution.options}
                    values={activeCustomOptions}
                    onChange={changeCustomOption}
                  />
                )}
              </div>
            )}
            <div className="share-group">
              <span className="share-label">{t("share.ratio")}</span>
              <div className="share-ratios" role="group" aria-label={t("share.ratio")}>
                {SHARE_RATIOS.map((ratio) => (
                  <button
                    key={ratio}
                    type="button"
                    aria-pressed={ratio === options.ratio}
                    onClick={() => updateOptions({ ratio })}
                  >
                    <RatioIcon ratio={ratio} />
                    {ratio === "long" ? t("share.ratio.long") : ratio}
                  </button>
                ))}
              </div>
            </div>
          </section>
          <section className="share-side-panel share-group" data-active={mobileTab === "content"}>
            <span className="share-label">{t("share.content")}</span>
            <div className="share-param-card">
              {flags.map(({ key, label, disabled }) => (
                <div className="share-flag" key={key}>
                  <button
                    type="button"
                    role="switch"
                    aria-label={label}
                    aria-checked={!disabled && options[key]}
                    disabled={disabled}
                    className="share-toggle-row"
                    onClick={() => updateOptions({ [key]: !options[key] })}
                  >
                    <span>{label}</span>
                    <span className="share-meta" />
                    <span className="share-switch" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
            {truncated && <ShareFitWarning long={long} onLong={() => updateOptions({ ratio: "long" })} />}
          </section>
        </div>
        <footer className="share-actions">
          {actions.map((action, index) => (
            <button
              key={action}
              type="button"
              disabled={busy}
              aria-label={actionsText[action]}
              title={actionsText[action]}
              className={`share-action${index === actions.length - 1 ? " is-primary" : ""}`}
              onClick={() => void run(action)}
            >
              <ShareActionIcon action={action} />
              <span>{actionsText[action]}</span>
            </button>
          ))}
        </footer>
      </div>
    </>
  );
}
