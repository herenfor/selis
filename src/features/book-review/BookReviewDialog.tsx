import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  BANGUMI_COMMENT_MAX_CHARS,
  clampReviewScore,
  codePointLength,
  computeDimensionAverage,
  formatBangumiCollectionComment,
  getReviewPresetSpec,
  hasMeaningfulReview,
  MAX_REVIEW_COMMENT_CHARS,
  MAX_REVIEW_DIMENSIONS,
  MAX_REVIEW_QUOTE_CHARS,
  MAX_REVIEW_TAGS,
  MIN_REVIEW_DIMENSIONS,
  normalizeBookReview,
  REVIEW_DIMENSION_PRESETS,
} from "../../core/bookReview/presets";
import type {
  BangumiCollectionType,
  BookReviewBangumiLink,
  BookReviewDimension,
  BookReviewValue,
  ReviewPresetId,
} from "../../core/bookReview/types";
import type { ShelfEntry } from "../../core/shelfTypes";
import {
  getBangumiConfig,
  getBangumiSubjectCollection,
  isBangumiSupported,
  pushBangumiCollection,
  searchBangumiBooks,
  type BangumiBookItem,
  type BangumiConfigDto,
} from "../../platform/bangumi";
import { InfoTip, Segmented, Select, Switch } from "../../ui/controls";
import type { PlainMessageKey } from "../../ui/localization/core";
import { nativeErrorText } from "../../ui/localization/nativeErrorText";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import { listActiveReviewPresets, useExtensionsState } from "../extensions";
import { CloseIcon, DownloadIcon, PlusIcon, SearchIcon, ShareIcon, StarIcon, TrashIcon } from "../../ui/readerIcons";
import { useDismissLayer } from "../../ui/useDismissLayer";
import { bangumiErrorText } from "./bangumiErrors";
import { RadarChartSvg } from "./RadarChartSvg";
import "./bookReview.css";

function ExternalLinkIcon({ size = 14 }: { size?: number }) {
  return (
    <svg className="reader-svg-icon" viewBox="0 0 20 20" width={size} height={size} fill="none"
      stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11 4h5v5M16 4l-7.5 7.5M14.5 11.5V15a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1H9" />
    </svg>
  );
}

function UploadIcon({ size = 15 }: { size?: number }) {
  return (
    <svg className="reader-svg-icon" viewBox="0 0 20 20" width={size} height={size} fill="none"
      stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10 12.5V3M6.5 6.5L10 3l3.5 3.5M4.5 11.5v4.5h11v-4.5" />
    </svg>
  );
}

function parseTagDraft(raw: string): string[] {
  return raw
    .split(/[,，、;；\s]+/)
    .map((part) => part.trim().replace(/^#+/, "").trim())
    .filter((part) => part.length > 0)
    .map((part) => Array.from(part).slice(0, 32).join(""));
}

function useAutoGrowTextarea(
  ref: React.RefObject<HTMLTextAreaElement | null>,
  value: string,
  open: boolean,
  minPx: number,
  maxPx: number,
) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!open || !el) return;
    const style = window.getComputedStyle(el);
    const cssMin = Number.parseFloat(style.minHeight);
    const cssMax = Number.parseFloat(style.maxHeight);
    const effectiveMin = Number.isFinite(cssMin) && cssMin > 0 ? cssMin : minPx;
    const effectiveMax = Number.isFinite(cssMax) && cssMax > 0 ? cssMax : maxPx;
    const borderY =
      (Number.parseFloat(style.borderTopWidth) || 0) +
      (Number.parseFloat(style.borderBottomWidth) || 0);

    el.style.overflowY = "hidden";
    el.style.height = "0px";
    const scrollH = el.scrollHeight;
    if (scrollH > 0) {
      const needed = Math.ceil(scrollH + borderY) + 1;
      const clamped = Math.max(effectiveMin, Math.min(effectiveMax, needed));
      el.style.height = `${clamped}px`;
      el.style.overflowY = needed > effectiveMax ? "auto" : "hidden";
    } else {
      el.style.height = `${effectiveMin}px`;
      el.style.overflowY = "hidden";
    }
  }, [ref, value, open, minPx, maxPx]);
}

export interface BookReviewDialogProps {
  open: boolean;
  entry: ShelfEntry;
  initialRating?: number;
  onSave(review: BookReviewValue | null): Promise<void>;
  onShareCard?(draft: BookReviewValue): void;
  onClose(): void;
}

const SCORES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;
const COLLECTION_TYPES: readonly BangumiCollectionType[] = [1, 3, 2, 4, 5];

function formatSyncTime(ms: number): string {
  try {
    return new Date(ms).toLocaleString(undefined, {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export function BookReviewDialog({
  open,
  entry,
  initialRating,
  onSave,
  onShareCard,
  onClose,
}: BookReviewDialogProps) {
  const { t } = useUiText();
  const bangumiSupported = isBangumiSupported();

  const existing = entry.review;
  const [rating, setRating] = useState<number | undefined>(existing?.rating ?? initialRating);
  const [comment, setComment] = useState(existing?.comment ?? "");
  const [radarEnabled, setRadarEnabled] = useState(
    (existing?.dimensions?.length ?? 0) >= MIN_REVIEW_DIMENSIONS,
  );
  const [presetId, setPresetId] = useState<ReviewPresetId>(
    (existing?.dimensionPreset as ReviewPresetId) || "fiction",
  );
  const [dimensions, setDimensions] = useState<BookReviewDimension[]>(
    existing?.dimensions ? existing.dimensions.map((d) => ({ ...d })) : [],
  );
  const [tags, setTags] = useState<string[]>(existing?.tags ? [...existing.tags] : []);
  const [tagDraft, setTagDraft] = useState("");
  const [featuredNoteId, setFeaturedNoteId] = useState<string>(existing?.featuredNoteId ?? "");
  const [featuredQuote, setFeaturedQuote] = useState<string>(existing?.featuredQuote ?? "");
  const [bangumiLink, setBangumiLink] = useState<BookReviewBangumiLink | undefined>(
    existing?.bangumi ? { ...existing.bangumi } : undefined,
  );
  const [collectionType, setCollectionType] = useState<BangumiCollectionType>(
    existing?.bangumi?.collectionType ?? (entry.progressPct >= 95 ? 2 : 3),
  );
  const [bangumiPrivate, setBangumiPrivate] = useState(false);
  const [appendDimsToBgm, setAppendDimsToBgm] = useState(false);

  // Bangumi connection & search state
  const [bgmConfig, setBgmConfig] = useState<BangumiConfigDto | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState(entry.title);
  const [searchResults, setSearchResults] = useState<BangumiBookItem[] | null>(null);
  const [bgmBusy, setBgmBusy] = useState<"search" | "pull" | "push" | null>(null);
  const [bgmNotice, setBgmNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const [saving, setSaving] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const commentTextareaRef = useRef<HTMLTextAreaElement>(null);
  const quoteTextareaRef = useRef<HTMLTextAreaElement>(null);
  const activeSessionEntryIdRef = useRef<string | null>(null);

  useAutoGrowTextarea(commentTextareaRef, comment, open, 118, 340);
  useAutoGrowTextarea(quoteTextareaRef, featuredQuote, open, 62, 160);

  const buildPresetDimensions = useCallback(
    (id: ReviewPresetId): BookReviewDimension[] => {
      const spec = getReviewPresetSpec(id);
      return spec.axes.map((axis) => ({
        id: axis.id,
        label: t(`bookReview.axis.${axis.id}` as PlainMessageKey),
        score: rating ?? axis.defaultScore,
      }));
    },
    [rating, t],
  );

  // Initialize draft only when opening a dialog session or switching books,
  // so in-dialog saves (e.g. Bangumi push) never wipe transient notices or edits.
  useEffect(() => {
    if (!open) {
      activeSessionEntryIdRef.current = null;
      return;
    }
    if (activeSessionEntryIdRef.current === entry.id) return;
    activeSessionEntryIdRef.current = entry.id;

    const rev = entry.review;
    setRating(rev?.rating ?? initialRating);
    setComment(rev?.comment ?? "");
    const hasDims = (rev?.dimensions?.length ?? 0) >= MIN_REVIEW_DIMENSIONS;
    setRadarEnabled(hasDims);
    setPresetId((rev?.dimensionPreset as ReviewPresetId) || "fiction");
    setDimensions(rev?.dimensions ? rev.dimensions.map((d) => ({ ...d })) : []);
    setTags(rev?.tags ? [...rev.tags] : []);
    setTagDraft("");
    setFeaturedNoteId(rev?.featuredNoteId ?? "");
    setFeaturedQuote(rev?.featuredQuote ?? "");
    setBangumiLink(rev?.bangumi ? { ...rev.bangumi } : undefined);
    setCollectionType(rev?.bangumi?.collectionType ?? (entry.progressPct >= 95 ? 2 : 3));
    setSearchOpen(false);
    setSearchQuery(entry.title);
    setSearchResults(null);
    setBgmNotice(null);
    setErrorText(null);
  }, [open, entry.id, entry.review, entry.title, entry.progressPct, initialRating]);

  useEffect(() => {
    if (!open || !bangumiSupported) return;
    let live = true;
    void getBangumiConfig()
      .then((cfg) => {
        if (live) setBgmConfig(cfg);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [open, bangumiSupported]);

  useDismissLayer(open && !saving, onClose);

  const buildCurrentDraft = useCallback(
    (overrideBangumi?: BookReviewBangumiLink | undefined): BookReviewValue | null => {
      const link = overrideBangumi !== undefined ? overrideBangumi : bangumiLink;
      return normalizeBookReview({
        rating,
        comment,
        dimensions: radarEnabled ? dimensions : undefined,
        dimensionPreset: radarEnabled ? presetId : undefined,
        tags,
        featuredNoteId: featuredNoteId || undefined,
        featuredQuote: featuredQuote.trim() || undefined,
        bangumi: link ? { ...link, collectionType } : undefined,
        updatedAtMs: Date.now(),
      });
    },
    [bangumiLink, collectionType, comment, dimensions, featuredNoteId, featuredQuote, presetId, radarEnabled, rating, tags],
  );

  const toggleRadar = (enabled: boolean) => {
    setRadarEnabled(enabled);
    if (enabled && dimensions.length < MIN_REVIEW_DIMENSIONS) {
      setDimensions(buildPresetDimensions(presetId));
    }
  };

  const applyPreset = (id: ReviewPresetId) => {
    setPresetId(id);
    setRadarEnabled(true);
    setDimensions(buildPresetDimensions(id));
  };

  const extState = useExtensionsState();
  const customPresets = useMemo(() => listActiveReviewPresets(extState), [extState]);
  const applyCustomPreset = (presetKey: string, dimNames: readonly string[]) => {
    setPresetId(presetKey as ReviewPresetId);
    setRadarEnabled(true);
    setDimensions(
      dimNames.slice(0, MAX_REVIEW_DIMENSIONS).map((label, idx) => ({
        id: `ext-${idx + 1}`,
        label,
        score: 7,
      })),
    );
  };

  const updateDimensionScore = (id: string, score: number) => {
    setDimensions((prev) =>
      prev.map((dim) => (dim.id === id ? { ...dim, score: clampReviewScore(score) } : dim)),
    );
  };

  const updateDimensionLabel = (id: string, label: string) => {
    setDimensions((prev) => prev.map((dim) => (dim.id === id ? { ...dim, label } : dim)));
  };

  const addDimension = () => {
    if (dimensions.length >= MAX_REVIEW_DIMENSIONS) return;
    const nextIdx = dimensions.length + 1;
    setDimensions((prev) => [
      ...prev,
      {
        id: `custom_${Date.now().toString(36)}_${nextIdx}`,
        label: t("bookReview.dimensions.customDefault", { index: nextIdx }),
        score: rating ?? 7,
      },
    ]);
  };

  const removeDimension = (id: string) => {
    if (dimensions.length <= MIN_REVIEW_DIMENSIONS) return;
    setDimensions((prev) => prev.filter((dim) => dim.id !== id));
  };

  const addTag = () => {
    const parsed = parseTagDraft(tagDraft);
    if (parsed.length === 0 || tags.length >= MAX_REVIEW_TAGS) {
      setTagDraft("");
      return;
    }
    setTags((prev) => {
      const next = [...prev];
      const seen = new Set(prev.map((item) => item.toLowerCase()));
      for (const candidate of parsed) {
        if (next.length >= MAX_REVIEW_TAGS) break;
        const lower = candidate.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        next.push(candidate);
      }
      return next;
    });
    setTagDraft("");
  };

  const removeTag = (tag: string) => {
    setTags((prev) => prev.filter((item) => item !== tag));
  };

  const noteChoices = useMemo(
    () =>
      (entry.notes ?? [])
        .filter((n) => n.selectedText.trim().length > 0)
        .slice(0, 40),
    [entry.notes],
  );

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setErrorText(null);
    try {
      const normalized = buildCurrentDraft();
      await onSave(normalized);
      onClose();
    } catch (error) {
      setErrorText(t("bookReview.saveFailed", { error: nativeErrorText(error, t) }));
    } finally {
      setSaving(false);
    }
  };

  const handleClear = async () => {
    if (saving) return;
    setSaving(true);
    setErrorText(null);
    try {
      await onSave(null);
      onClose();
    } catch (error) {
      setErrorText(t("bookReview.saveFailed", { error: nativeErrorText(error, t) }));
    } finally {
      setSaving(false);
    }
  };

  const handleShareCard = () => {
    if (!onShareCard) return;
    const draft = buildCurrentDraft() ?? {
      comment: "",
      updatedAtMs: Date.now(),
    };
    onShareCard(draft);
  };

  const handleSearchBangumi = async () => {
    const keyword = searchQuery.trim();
    if (!keyword || bgmBusy) return;
    setBgmBusy("search");
    setBgmNotice(null);
    try {
      const items = await searchBangumiBooks(keyword, 10);
      setSearchResults(items);
    } catch (error) {
      setBgmNotice({ kind: "error", text: bangumiErrorText(t, error) });
    } finally {
      setBgmBusy(null);
    }
  };

  const handleBindSubject = async (item: BangumiBookItem) => {
    const nextLink: BookReviewBangumiLink = {
      subjectId: item.id,
      subjectName: item.name,
      ...(item.nameCn.trim() ? { subjectNameCn: item.nameCn.trim() } : {}),
      collectionType,
    };
    setBangumiLink(nextLink);
    setSearchOpen(false);
    setSearchResults(null);
    setBgmNotice(null);
    // Auto-pull existing collection if user is connected to Bangumi
    if (bgmConfig?.connected) {
      setBgmBusy("pull");
      try {
        const res = await getBangumiSubjectCollection(item.id);
        if (res.collection) {
          setCollectionType(res.collection.collectionType);
          setBangumiPrivate(res.collection.private);
          if (res.collection.rate >= 1 && res.collection.rate <= 10 && rating === undefined) {
            setRating(res.collection.rate);
          }
          if (res.collection.comment.trim() && !comment.trim()) {
            setComment(res.collection.comment.trim());
          }
          if (res.collection.tags.length > 0 && tags.length === 0) {
            setTags(res.collection.tags.slice(0, MAX_REVIEW_TAGS));
          }
          setBangumiLink({
            ...nextLink,
            collectionType: res.collection.collectionType,
            lastSyncedAtMs: Date.now(),
          });
          setBgmNotice({ kind: "ok", text: t("bookReview.bangumi.panel.pulled") });
        } else {
          setBgmNotice({ kind: "ok", text: t("bookReview.bangumi.panel.notCollected") });
        }
      } catch (error) {
        setBgmNotice({ kind: "error", text: bangumiErrorText(t, error) });
      } finally {
        setBgmBusy(null);
      }
    }
  };

  const handlePullBangumi = async () => {
    if (!bangumiLink || bgmBusy) return;
    setBgmBusy("pull");
    setBgmNotice(null);
    try {
      const res = await getBangumiSubjectCollection(bangumiLink.subjectId);
      if (!res.collection) {
        setBgmNotice({ kind: "ok", text: t("bookReview.bangumi.panel.notCollected") });
        return;
      }
      setCollectionType(res.collection.collectionType);
      setBangumiPrivate(res.collection.private);
      if (res.collection.rate >= 1 && res.collection.rate <= 10) {
        setRating(res.collection.rate);
      } else {
        setRating(undefined);
      }
      if (res.collection.comment.trim()) {
        setComment(res.collection.comment.trim());
      }
      if (res.collection.tags.length > 0) {
        setTags(res.collection.tags.slice(0, MAX_REVIEW_TAGS));
      }
      setBangumiLink((prev) =>
        prev
          ? {
              ...prev,
              collectionType: res.collection!.collectionType,
              lastSyncedAtMs: Date.now(),
            }
          : prev,
      );
      setBgmNotice({ kind: "ok", text: t("bookReview.bangumi.panel.pulled") });
    } catch (error) {
      setBgmNotice({ kind: "error", text: bangumiErrorText(t, error) });
    } finally {
      setBgmBusy(null);
    }
  };

  const handlePushBangumi = async () => {
    if (!bangumiLink || bgmBusy) return;
    setBgmBusy("push");
    setBgmNotice(null);
    try {
      const formatted = formatBangumiCollectionComment(
        comment,
        radarEnabled ? dimensions : undefined,
        appendDimsToBgm,
      );
      await pushBangumiCollection({
        subjectId: bangumiLink.subjectId,
        collectionType,
        rate: rating ?? 0,
        comment: formatted.text,
        tags,
        private: bangumiPrivate,
      });
      const syncedLink: BookReviewBangumiLink = {
        ...bangumiLink,
        collectionType,
        lastSyncedAtMs: Date.now(),
      };
      setBangumiLink(syncedLink);
      const draft = buildCurrentDraft(syncedLink);
      if (draft) {
        await onSave(draft);
      }
      setBgmNotice({
        kind: "ok",
        text: t(
          formatted.truncated
            ? "bookReview.bangumi.panel.pushedTruncated"
            : "bookReview.bangumi.panel.pushed",
        ),
      });
    } catch (error) {
      setBgmNotice({ kind: "error", text: bangumiErrorText(t, error) });
    } finally {
      setBgmBusy(null);
    }
  };

  if (!open) return null;

  const commentCount = codePointLength(comment);
  const dimAverage = radarEnabled ? computeDimensionAverage(dimensions) : null;
  const verdictLabel =
    rating !== undefined
      ? t(`bookReview.verdict.${clampReviewScore(rating)}` as PlainMessageKey)
      : t("bookReview.score.unrated");
  const canShare = Boolean(onShareCard && hasMeaningfulReview(buildCurrentDraft()));

  return (
    <div className="book-review-backdrop" onClick={() => !saving && onClose()}>
      <div
        className="book-review-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="book-review-dialog-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="book-review-head">
          <div className="book-review-head-text">
            <h2 id="book-review-dialog-title">{t("bookReview.dialog.title")}</h2>
            <span>{[entry.title, entry.creator].filter(Boolean).join(" · ")}</span>
          </div>
          <button
            type="button"
            className="ui-quiet-btn book-review-close"
            aria-label={t("bookReview.action.close")}
            disabled={saving}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </header>

        <div className="book-review-body">
          <div className="book-review-col-main">
            {/* 1. Bangumi 1..10 Score Selector */}
            <section className="book-review-section">
              <div className="book-review-section-head">
                <strong>{t("bookReview.score.label")}</strong>
                <div className="book-review-score-readout">
                  {rating !== undefined && (
                    <span className="book-review-score-num">
                      <StarIcon size={14} filled />
                      {t("bookReview.score.outOf", { score: rating })}
                    </span>
                  )}
                  <span className={`book-review-verdict${rating !== undefined ? " is-rated" : ""}`}>
                    {verdictLabel}
                  </span>
                  {rating !== undefined && (
                    <button
                      type="button"
                      className="ui-quiet-btn book-review-clear-score"
                      aria-label={t("bookReview.score.clear")}
                      title={t("bookReview.score.clear")}
                      onClick={() => setRating(undefined)}
                    >
                      <CloseIcon size={12} />
                    </button>
                  )}
                </div>
              </div>
              <div className="book-review-score-grid" role="group" aria-label={t("bookReview.score.label")}>
                {SCORES.map((score) => (
                  <button
                    key={score}
                    type="button"
                    className={`book-review-score-btn${rating === score ? " is-active" : ""}${rating !== undefined && score < rating ? " is-filled" : ""}`}
                    aria-pressed={rating === score}
                    onClick={() => setRating((prev) => (prev === score ? undefined : score))}
                  >
                    {score}
                  </button>
                ))}
              </div>
            </section>

            {/* 2. Review Text */}
            <section className="book-review-section book-review-writing-section">
              <div className="book-review-section-head">
                <div className="book-review-section-title">
                  <label htmlFor="book-review-comment-input">
                    <strong>{t("bookReview.comment.label")}</strong>
                  </label>
                  {bangumiLink && (
                    <InfoTip text={t("bookReview.comment.bangumiHint")} size={14} />
                  )}
                </div>
                <span className={`book-review-meta${bangumiLink && commentCount > BANGUMI_COMMENT_MAX_CHARS ? " is-warn" : ""}`}>
                  {t("bookReview.comment.count", { count: commentCount, max: MAX_REVIEW_COMMENT_CHARS })}
                </span>
              </div>
              <textarea
                ref={commentTextareaRef}
                id="book-review-comment-input"
                className="book-review-textarea"
                rows={5}
                value={comment}
                maxLength={MAX_REVIEW_COMMENT_CHARS}
                placeholder={t("bookReview.comment.placeholder")}
                onChange={(event) => setComment(event.target.value)}
              />
            </section>

            {/* 3. Featured Excerpt Quote for Share Card */}
            <section className="book-review-section">
              <div className="book-review-section-head">
                <div className="book-review-section-title">
                  <label htmlFor="book-review-quote-input">
                    <strong>{t("bookReview.quote.label")}</strong>
                  </label>
                  <InfoTip text={t("bookReview.quote.tip")} size={14} />
                </div>
                {noteChoices.length > 0 && (
                  <div className="book-review-note-select-wrap">
                    <Select
                      ariaLabel={t("bookReview.quote.pickFromNotes")}
                      placeholder={t("bookReview.quote.pickFromNotes")}
                      value={featuredNoteId}
                      align="end"
                      options={[
                        ...(featuredNoteId ? [{ value: "", label: t("bookReview.quote.none") }] : []),
                        ...noteChoices.map((note) => ({
                          value: note.id,
                          label: note.selectedText.trim().replace(/\s+/g, " ").slice(0, 36),
                        })),
                      ]}
                      onChange={(id) => {
                        setFeaturedNoteId(id);
                        if (!id) {
                          setFeaturedQuote("");
                        } else {
                          const picked = noteChoices.find((n) => n.id === id);
                          if (picked) setFeaturedQuote(picked.selectedText.trim().slice(0, MAX_REVIEW_QUOTE_CHARS));
                        }
                      }}
                    />
                  </div>
                )}
              </div>
              <textarea
                ref={quoteTextareaRef}
                id="book-review-quote-input"
                className="book-review-textarea is-compact"
                rows={2}
                value={featuredQuote}
                maxLength={MAX_REVIEW_QUOTE_CHARS}
                placeholder={t("bookReview.quote.placeholder")}
                onChange={(event) => {
                  setFeaturedQuote(event.target.value);
                  setFeaturedNoteId("");
                }}
              />
            </section>
          </div>

          <div className="book-review-col-side">
            {/* 4. Multi-Dimension Radar Chart */}
            <section className="book-review-section">
              <div className="book-review-section-head">
                <div className="book-review-section-title">
                  <strong>{t("bookReview.dimensions.title")}</strong>
                  {dimAverage !== null && (
                    <span className="book-review-pill">
                      {t("bookReview.dimensions.avg", { avg: dimAverage })}
                    </span>
                  )}
                </div>
                <Switch
                  checked={radarEnabled}
                  label={t("bookReview.dimensions.enable")}
                  onChange={toggleRadar}
                />
              </div>

              {radarEnabled && (
                <div className="book-review-radar-box">
                  <div className="book-review-presets" role="group" aria-label={t("bookReview.dimensions.preset")}>
                    {REVIEW_DIMENSION_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        className={`book-review-chip${presetId === preset.id ? " is-active" : ""}`}
                        onClick={() => applyPreset(preset.id)}
                      >
                        {t(`bookReview.dimensions.preset.${preset.id}` as PlainMessageKey)}
                      </button>
                    ))}
                    {customPresets.map((preset) => (
                      <button
                        key={preset.key}
                        type="button"
                        className={`book-review-chip${(presetId as string) === preset.key ? " is-active" : ""}`}
                        title={preset.packName}
                        onClick={() => applyCustomPreset(preset.key, preset.contribution.dimensions)}
                      >
                        {preset.contribution.name}
                      </button>
                    ))}
                  </div>

                  <div className="book-review-radar-layout">
                    <div className="book-review-radar-canvas">
                      <RadarChartSvg
                        dimensions={dimensions}
                        size={196}
                        onChangeScore={updateDimensionScore}
                      />
                    </div>
                    <div className="book-review-dim-list">
                      {dimensions.map((dim) => (
                        <div key={dim.id} className="book-review-dim-row">
                          <input
                            type="text"
                            className="book-review-dim-name"
                            value={dim.label}
                            maxLength={24}
                            placeholder={t("bookReview.dimensions.namePlaceholder")}
                            aria-label={t("bookReview.dimensions.namePlaceholder")}
                            onChange={(event) => updateDimensionLabel(dim.id, event.target.value)}
                          />
                          <input
                            type="range"
                            className="book-review-dim-slider"
                            min={1}
                            max={10}
                            step={1}
                            value={dim.score}
                            aria-label={dim.label}
                            onChange={(event) => updateDimensionScore(dim.id, Number(event.target.value))}
                          />
                          <span className="book-review-dim-val">{dim.score}</span>
                          <button
                            type="button"
                            className="ui-quiet-btn book-review-dim-del"
                            aria-label={t("bookReview.dimensions.remove")}
                            disabled={dimensions.length <= MIN_REVIEW_DIMENSIONS}
                            onClick={() => removeDimension(dim.id)}
                          >
                            <CloseIcon size={12} />
                          </button>
                        </div>
                      ))}
                      <div className="book-review-dim-foot">
                        <span className="book-review-meta">{t("bookReview.dimensions.limitHint")}</span>
                        {dimensions.length < MAX_REVIEW_DIMENSIONS && (
                          <button type="button" className="ui-btn book-review-add-dim-btn" onClick={addDimension}>
                            <PlusIcon size={13} />
                            <span>{t("bookReview.dimensions.add")}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </section>

            {/* 5. Tags with clear format InfoTip */}
            <section className="book-review-section">
              <div className="book-review-section-head">
                <div className="book-review-section-title">
                  <strong>{t("bookReview.tags.label")}</strong>
                  <InfoTip text={t("bookReview.tags.formatTip")} size={14} />
                </div>
                <span className="book-review-meta">{`${tags.length} / ${MAX_REVIEW_TAGS}`}</span>
              </div>
              <div className="book-review-tag-input-row">
                <input
                  type="text"
                  value={tagDraft}
                  maxLength={120}
                  placeholder={t("bookReview.tags.placeholder")}
                  disabled={tags.length >= MAX_REVIEW_TAGS}
                  onChange={(event) => setTagDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      addTag();
                    }
                  }}
                />
                <button
                  type="button"
                  className="ui-btn"
                  disabled={!tagDraft.trim() || tags.length >= MAX_REVIEW_TAGS}
                  onClick={addTag}
                >
                  <PlusIcon size={13} />
                  <span>{t("bookReview.tags.add")}</span>
                </button>
              </div>
              {tags.length > 0 && (
                <div className="book-review-tag-list">
                  {tags.map((tag) => (
                    <span key={tag} className="book-review-tag">
                      <span>#{tag}</span>
                      <button
                        type="button"
                        aria-label={t("bookReview.tags.remove", { tag })}
                        onClick={() => removeTag(tag)}
                      >
                        <CloseIcon size={11} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </section>

            {/* 6. Bangumi Sync Section — crisp sub-card, Segmented status, Switch toggles, clear buttons */}
            {bangumiSupported && (
              <section className="book-review-section book-review-bgm-section">
                <div className="book-review-section-head">
                  <div className="book-review-section-title">
                    <strong>{t("bookReview.bangumi.panel.title")}</strong>
                    <InfoTip text={t("bookReview.bangumi.panel.infoTip")} size={14} align="end" />
                  </div>
                  {bangumiLink?.lastSyncedAtMs && (
                    <span className="book-review-meta">
                      {t("bookReview.bangumi.panel.syncedAt", {
                        time: formatSyncTime(bangumiLink.lastSyncedAtMs),
                      })}
                    </span>
                  )}
                </div>

                {bangumiLink && (
                  <div className="book-review-bgm-linked">
                    <div className="book-review-bgm-subject">
                      <div className="book-review-bgm-subject-info">
                        <strong title={bangumiLink.subjectNameCn || bangumiLink.subjectName}>
                          {bangumiLink.subjectNameCn || bangumiLink.subjectName}
                        </strong>
                        <span className="book-review-bgm-id-badge">{`#${bangumiLink.subjectId}`}</span>
                      </div>
                      <div className="book-review-bgm-subject-actions">
                        <button
                          type="button"
                          className="book-review-bgm-icon-btn"
                          title={t("bookReview.bangumi.panel.openWeb")}
                          aria-label={t("bookReview.bangumi.panel.openWeb")}
                          onClick={() => {
                            const url = `https://bgm.tv/subject/${bangumiLink.subjectId}`;
                            void openUrl(url).catch(() => window.open(url, "_blank", "noopener,noreferrer"));
                          }}
                        >
                          <ExternalLinkIcon size={14} />
                        </button>
                        <button
                          type="button"
                          className={`book-review-bgm-pill-btn${searchOpen ? " is-active" : ""}`}
                          onClick={() => setSearchOpen((prev) => !prev)}
                        >
                          {t(searchOpen ? "bookReview.bangumi.panel.cancelSearch" : "bookReview.bangumi.panel.changeSubject")}
                        </button>
                        <button
                          type="button"
                          className="book-review-bgm-icon-btn is-danger"
                          title={t("bookReview.bangumi.panel.unbind")}
                          aria-label={t("bookReview.bangumi.panel.unbind")}
                          onClick={() => {
                            setBangumiLink(undefined);
                            setSearchOpen(false);
                            setBgmNotice(null);
                          }}
                        >
                          <CloseIcon size={13} />
                        </button>
                      </div>
                    </div>

                    {!searchOpen && (
                      <>
                        <div className="book-review-bgm-status-group">
                          <span className="book-review-sub-label">{t("bookReview.bangumi.panel.statusLabel")}</span>
                          <Segmented
                            className="is-fill book-review-bgm-segmented"
                            label={t("bookReview.bangumi.panel.statusLabel")}
                            value={String(collectionType)}
                            options={COLLECTION_TYPES.map((ct) => ({
                              value: String(ct),
                              label: t(`bookReview.bangumi.panel.status.${ct}` as PlainMessageKey),
                            }))}
                            onChange={(val) => setCollectionType(Number(val) as BangumiCollectionType)}
                          />
                        </div>

                        <div className="book-review-bgm-switches">
                          <div className="book-review-bgm-switch-row">
                            <span>{t("bookReview.bangumi.panel.private")}</span>
                            <Switch
                              checked={bangumiPrivate}
                              label={t("bookReview.bangumi.panel.private")}
                              onChange={setBangumiPrivate}
                            />
                          </div>
                          {radarEnabled && dimensions.length >= MIN_REVIEW_DIMENSIONS && (
                            <div className="book-review-bgm-switch-row">
                              <span>{t("bookReview.bangumi.panel.appendDims")}</span>
                              <Switch
                                checked={appendDimsToBgm}
                                label={t("bookReview.bangumi.panel.appendDims")}
                                onChange={setAppendDimsToBgm}
                              />
                            </div>
                          )}
                        </div>

                        {bgmConfig?.connected ? (
                          <div className="book-review-bgm-actions">
                            <button
                              type="button"
                              className="ui-btn book-review-bgm-sync-btn"
                              disabled={bgmBusy !== null || saving}
                              onClick={() => void handlePullBangumi()}
                            >
                              <DownloadIcon size={14} />
                              <span>
                                {bgmBusy === "pull"
                                  ? t("bookReview.bangumi.panel.pulling")
                                  : t("bookReview.bangumi.panel.pull")}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="ui-btn book-review-bgm-sync-btn is-push"
                              disabled={bgmBusy !== null || saving}
                              onClick={() => void handlePushBangumi()}
                            >
                              <UploadIcon size={14} />
                              <span>
                                {bgmBusy === "push"
                                  ? t("bookReview.bangumi.panel.pushing")
                                  : t("bookReview.bangumi.panel.push")}
                              </span>
                            </button>
                          </div>
                        ) : (
                          <p className="book-review-bgm-banner">{t("bookReview.bangumi.panel.notConnectedHint")}</p>
                        )}
                      </>
                    )}
                  </div>
                )}

                {(!bangumiLink || searchOpen) && (
                  <div className="book-review-bgm-search">
                    <div className="book-review-tag-input-row">
                      <input
                        type="search"
                        value={searchQuery}
                        placeholder={t("bookReview.bangumi.panel.searchPlaceholder")}
                        disabled={bgmBusy !== null}
                        onChange={(event) => setSearchQuery(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            void handleSearchBangumi();
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="ui-btn"
                        disabled={bgmBusy !== null || !searchQuery.trim()}
                        onClick={() => void handleSearchBangumi()}
                      >
                        <SearchIcon size={14} />
                        <span>
                          {bgmBusy === "search"
                            ? t("bookReview.bangumi.panel.searching")
                            : t("bookReview.bangumi.panel.search")}
                        </span>
                      </button>
                    </div>

                    {searchResults && searchResults.length === 0 && (
                      <p className="book-review-bgm-banner">{t("bookReview.bangumi.panel.noResults")}</p>
                    )}

                    {searchResults && searchResults.length > 0 && (
                      <ul className="book-review-bgm-results">
                        {searchResults.map((item) => (
                          <li key={item.id} className="book-review-bgm-item">
                            <div className="book-review-bgm-item-info">
                              <strong>{item.nameCn || item.name}</strong>
                              <span>
                                {[
                                  item.nameCn && item.name !== item.nameCn ? item.name : "",
                                  item.date ? item.date.slice(0, 7) : "",
                                  item.score ? t("bookReview.bangumi.panel.bgmScore", { score: item.score.toFixed(1) }) : "",
                                  item.rank ? t("bookReview.bangumi.panel.rank", { rank: item.rank }) : "",
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </span>
                            </div>
                            <button
                              type="button"
                              className="ui-btn book-review-bgm-bind-btn"
                              disabled={bgmBusy !== null}
                              onClick={() => void handleBindSubject(item)}
                            >
                              {t("bookReview.bangumi.panel.bind")}
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                {bgmNotice && (
                  <p
                    className={`book-review-bgm-banner is-${bgmNotice.kind}`}
                    role={bgmNotice.kind === "error" ? "alert" : "status"}
                  >
                    <span className="book-review-bgm-banner-dot" aria-hidden="true" />
                    <span>{bgmNotice.text}</span>
                  </p>
                )}
              </section>
            )}
          </div>

          {errorText && (
            <p className="book-review-bgm-banner is-error book-review-global-error" role="alert">
              <span className="book-review-bgm-banner-dot" aria-hidden="true" />
              <span>{errorText}</span>
            </p>
          )}
        </div>

        <footer className="book-review-foot">
          {existing && (
            <button
              type="button"
              className="ui-btn is-danger"
              disabled={saving}
              onClick={() => void handleClear()}
            >
              <TrashIcon size={14} />
              <span>{t("bookReview.action.clear")}</span>
            </button>
          )}
          <div className="book-review-foot-right">
            {onShareCard && (
              <button
                type="button"
                className="ui-btn"
                disabled={saving || !canShare}
                onClick={handleShareCard}
              >
                <ShareIcon size={15} />
                <span>{t("bookReview.action.shareCard")}</span>
              </button>
            )}
            <button
              type="button"
              className="ui-btn is-primary"
              disabled={saving}
              onClick={() => void handleSave()}
            >
              {saving ? t("bookReview.action.saving") : t("bookReview.action.save")}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
