import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type {
  CloudBookDownloadItem,
  CloudBookDownloadPreviewBook,
  CloudBookDownloadResult,
} from "../../platform/cloudBookDownloadNative";
import { getRuntimeCapabilities } from "../../platform/runtimeCapabilities";
import type { PlainMessageKey } from "../localization/core";
import { useUiText } from "../localization/UiLanguageProvider";
import { useDismissLayer } from "../useDismissLayer";
import { useScrollEdgeFade } from "../scrollEdgeFade";
import { cloudSyncFailureText } from "./CloudSyncPanel";
import {
  cancelCloudBookDownload,
  closeCloudBookDownload,
  cloudBookDownloadCanStart,
  cloudBookDownloadOtherTarget,
  collapseCloudBookDownload,
  confirmCloudBookDownload,
  expandCloudBookDownload,
  failedDownloadHashes,
  readyDownloadHashes,
  recoverCloudBookDownload,
  refreshDetachedDownload,
  remainingDownloadHashes,
  rereadCloudBookDownload,
  resumeRemainingCloudBookDownload,
  retryCloudBookDownloadPreview,
  retryFailedCloudBookDownload,
  setAllCloudBookDownloadSelection,
  toggleCloudBookDownloadSelection,
  useCloudBookDownload,
  type CloudBookDownloadPanel as PanelState,
} from "./cloudBookDownloadStore";
import {
  downloadFailureText,
  downloadPhaseText,
  downloadReasonText,
  downloadResultTitle,
} from "./cloudBookDownloadText";
import { formatTransferSpeed, formatUploadBytes } from "./cloudBookUploadText";
import { refreshCloudSyncStatus, useCloudSync } from "./cloudSyncStore";
import "./cloudBookUpload.css";

export const DOWNLOAD_LIST_LIMIT = 200;

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function Bar({ value, total }: { value: number; total: number }) {
  const ratio = total > 0 ? Math.min(1, Math.max(0, value / total)) : 0;
  return <div className="cloud-upload-bar" role="presentation"><span style={{ transform: `scaleX(${ratio})` }} /></div>;
}

function Spinner() {
  return <span className="cloud-upload-spinner" aria-hidden="true" />;
}

function BookList({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLUListElement>(null);
  useScrollEdgeFade(ref as RefObject<HTMLElement>);
  return <ul ref={ref} className="cloud-upload-list scrollbar-hidden">{children}</ul>;
}

function MoreRow({ count }: { count: number }) {
  const { tn } = useUiText();
  if (count <= 0) return null;
  return <li className="cloud-upload-more">{tn("cloudSync.upload.more", count, { count })}</li>;
}

function PreviewRow({
  book,
  checked,
  selectable,
}: {
  book: CloudBookDownloadPreviewBook;
  checked: boolean;
  selectable: boolean;
}) {
  const { t } = useUiText();
  const name = book.title || book.fileName || book.contentHash.slice(0, 12);
  if (book.ready) {
    const meta = book.extension
      ? `${book.extension.toUpperCase()} · ${formatUploadBytes(book.bytes)}`
      : formatUploadBytes(book.bytes);
    if (selectable) {
      return <li className="cloud-download-selectable">
        <label className="cloud-download-check">
          <input
            type="checkbox"
            checked={checked}
            onChange={() => toggleCloudBookDownloadSelection(book.contentHash)}
          />
          <span className="cloud-upload-name">{name}</span>
        </label>
        <span className="cloud-upload-meta">{meta}</span>
      </li>;
    }
    return <li>
      <span className="cloud-upload-name">{name}</span>
      <span className="cloud-upload-meta">{meta}</span>
    </li>;
  }
  return <li className="is-off">
    <span className="cloud-upload-name">{`${name}（${downloadReasonText(t, book.code)}）`}</span>
    <span className="cloud-upload-meta">{t("cloudSync.download.notReady")}</span>
  </li>;
}

function ResultRow({ book }: { book: CloudBookDownloadItem }) {
  const { t } = useUiText();
  return <li className={book.outcome === "failed" ? "is-bad" : ""}>
    <span className="cloud-upload-name">{book.title || book.contentHash.slice(0, 12)}</span>
    <span className="cloud-upload-meta">
      {book.outcome === "cancelled" ? t("cloudSync.upload.reason.cancelled") : downloadReasonText(t, book.code)}
    </span>
  </li>;
}

function emptyPreviewMessageKey(books: readonly CloudBookDownloadPreviewBook[]): PlainMessageKey {
  if (books.length === 0) return "cloudSync.download.noneReady";
  if (books.every((book) => book.code === "already-local")) return "cloudSync.download.noneReady.allLocal";
  if (books.every((book) => book.code === "private-shelf")) return "cloudSync.download.noneReady.privateShelf";
  if (books.every((book) => book.code === "not-uploaded")) return "cloudSync.download.noneReady";
  return "cloudSync.download.noneReady.mixed";
}

function Confirm({ panel, onOpenSync }: { panel: Extract<PanelState, { kind: "confirm" }>; onOpenSync(): void }) {
  const { t, tn } = useUiText();
  const { status } = useCloudSync();
  const download = useCloudBookDownload();
  const connection = status?.connection ?? null;
  const preview = panel.preview;
  const readyList = preview ? preview.books.filter((book) => book.ready) : [];
  const unavailableCount = preview ? preview.books.length - readyList.length : 0;
  const selectedBooks = readyList.filter((book) => panel.selected.has(book.contentHash));
  const selectedBytes = selectedBooks.reduce((sum, book) => sum + book.bytes, 0);
  const allReadyCount = preview ? readyDownloadHashes(preview).length : 0;
  const books = preview ? [...readyList, ...preview.books.filter((book) => !book.ready)] : [];

  if (status && !connection) {
    return <>
      <p className="cloud-upload-text">{t("cloudSync.download.notConnected")}</p>
      <div className="cloud-upload-actions">
        <button type="button" className="ui-btn" onClick={closeCloudBookDownload}>{t("cloudSync.upload.cancel")}</button>
        <button type="button" className="ui-btn is-primary" onClick={() => { closeCloudBookDownload(); onOpenSync(); }}>
          {t("cloudSync.upload.connect")}
        </button>
      </div>
    </>;
  }

  const allChecked = allReadyCount > 0 && selectedBooks.length === allReadyCount;
  return <>
    {panel.failure && (
      <p className="cloud-upload-error" role="alert">
        {downloadFailureText(t, panel.failure, (failure) => cloudSyncFailureText(t, failure))}
      </p>
    )}
    {!preview && !panel.failure && (
      <p className="cloud-upload-text is-muted"><Spinner />{t("cloudSync.download.loading")}</p>
    )}
    {preview && <>
      <div className="cloud-upload-card">
        <div className="cloud-upload-kv">
          <span>{t("cloudSync.download.willDownload")}</span>
          <b>{tn("cloudSync.upload.summary", selectedBooks.length, { count: selectedBooks.length, size: formatUploadBytes(selectedBytes) })}</b>
        </div>
        {connection && <div className="cloud-upload-kv">
          <span>{t("cloudSync.download.source")}</span>
          <span className="cloud-upload-target">{`${hostOf(connection.baseUrl)} · ${connection.remoteRoot}`}</span>
        </div>}
        {allReadyCount > 0 && unavailableCount > 0 && (
          <div className="cloud-upload-kv is-small">
            <span>{t("cloudSync.download.unavailableSummary", { count: unavailableCount })}</span>
          </div>
        )}
      </div>
      {allReadyCount === 0 && <p className="cloud-upload-text is-muted">{t(emptyPreviewMessageKey(preview.books))}</p>}
      {allReadyCount > 1 && <div className="cloud-download-select-bar">
        <button
          type="button"
          className="cloud-download-link-btn"
          onClick={() => setAllCloudBookDownloadSelection(!allChecked)}
        >
          {t(allChecked ? "cloudSync.download.deselectAll" : "cloudSync.download.selectAll")}
        </button>
      </div>}
      <BookList>
        {books.slice(0, DOWNLOAD_LIST_LIMIT).map((book) => (
          <PreviewRow
            key={book.contentHash}
            book={book}
            checked={panel.selected.has(book.contentHash)}
            selectable={allReadyCount > 1}
          />
        ))}
        <MoreRow count={books.length - DOWNLOAD_LIST_LIMIT} />
      </BookList>
      {panel.targetChanged && <p className="cloud-upload-error" role="alert">{t("cloudSync.download.targetChanged")}</p>}
    </>}
    {download.current === "reading" && <p className="cloud-upload-text is-muted"><Spinner />{t("cloudSync.download.current.reading")}</p>}
    {download.current === "unknown" && <p className="cloud-upload-error" role="alert">{t("cloudSync.download.current.unknown")}</p>}
    <div className="cloud-upload-actions">
      <button type="button" className="ui-btn" onClick={closeCloudBookDownload}>{t("cloudSync.upload.cancel")}</button>
      {panel.failure && !preview && (
        <button type="button" className="ui-btn" onClick={retryCloudBookDownloadPreview}>
          {t("cloudSync.download.retryPreview")}
        </button>
      )}
      {download.current === "unknown" && (
        <button type="button" className="ui-btn" onClick={() => void rereadCloudBookDownload()}>
          {t("cloudSync.upload.current.reread")}
        </button>
      )}
      <button
        type="button"
        className="ui-btn is-primary"
        disabled={!preview || selectedBooks.length === 0 || !connection || !cloudBookDownloadCanStart(download)}
        onClick={confirmCloudBookDownload}
      >
        {t("cloudSync.download.start")}
      </button>
    </div>
  </>;
}

function useTransferSpeed(jobId: string, bytes: number, active: boolean): number {
  const [speed, setSpeed] = useState(0);
  const sampleRef = useRef<{ jobId: string; bytes: number; at: number; speed: number } | null>(null);
  useEffect(() => {
    const now = Date.now();
    const prev = sampleRef.current;
    if (!active) {
      sampleRef.current = { jobId, bytes, at: now, speed: 0 };
      setSpeed(0);
      return;
    }
    if (!prev || prev.jobId !== jobId || bytes < prev.bytes) {
      sampleRef.current = { jobId, bytes, at: now, speed: 0 };
      setSpeed(0);
      return;
    }
    const elapsed = now - prev.at;
    if (bytes > prev.bytes && elapsed >= 200) {
      const instant = ((bytes - prev.bytes) * 1000) / elapsed;
      const smoothed = prev.speed > 0 ? prev.speed * 0.65 + instant * 0.35 : instant;
      sampleRef.current = { jobId, bytes, at: now, speed: smoothed };
      setSpeed(smoothed);
    }
  }, [jobId, bytes, active]);
  return speed;
}

function Running({ panel }: { panel: Extract<PanelState, { kind: "running" }> }) {
  const { t } = useUiText();
  const [confirmStop, setConfirmStop] = useState(false);
  const progress = panel.progress;
  const name = progress ? panel.titles.get(progress.contentHash) ?? "" : "";
  const speed = useTransferSpeed(
    panel.jobId,
    progress?.batchReceived ?? 0,
    !panel.canceling && progress?.phase === "downloading",
  );
  const speedText = formatTransferSpeed(speed);
  useEffect(() => {
    if (!confirmStop || panel.canceling) return;
    const timer = window.setTimeout(() => setConfirmStop(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmStop, panel.canceling]);
  return <>
    <div className="cloud-upload-card">
      <div className="cloud-upload-kv">
        <span className="cloud-upload-name">{name}</span>
        <span className="cloud-upload-phase"><Spinner />{downloadPhaseText(t, progress?.phase ?? null)}</span>
      </div>
      <Bar value={progress?.bookReceived ?? 0} total={progress?.bookTotal ?? 0} />
      <div className="cloud-upload-kv is-small">
        <span>{t("cloudSync.upload.thisBook")}</span>
        <span className="cloud-upload-num">{`${formatUploadBytes(progress?.bookReceived ?? 0)} / ${formatUploadBytes(progress?.bookTotal ?? 0)}`}</span>
      </div>
    </div>
    <div className="cloud-upload-card">
      <div className="cloud-upload-kv is-small">
        <span>{t("cloudSync.upload.batch")}</span>
        <span className="cloud-upload-num">
          {`${formatUploadBytes(progress?.batchReceived ?? 0)} / ${formatUploadBytes(progress?.batchTotal ?? 0)}${speedText ? ` · ${speedText}` : ""}`}
        </span>
      </div>
      <Bar value={progress?.batchReceived ?? 0} total={progress?.batchTotal ?? 0} />
    </div>
    <p className="cloud-upload-text is-muted">
      {panel.canceling
        ? t("cloudSync.download.cancelingNote")
        : t(getRuntimeCapabilities().platform === "android"
          ? "cloudSync.download.foreground"
          : "cloudSync.download.foreground.desktop")}
    </p>
    <div className="cloud-upload-actions">
      <button type="button" className="ui-btn" onClick={collapseCloudBookDownload}>{t("cloudSync.upload.collapse")}</button>
      <button
        type="button"
        className={`ui-btn${confirmStop && !panel.canceling ? " is-danger" : ""}`}
        disabled={panel.canceling}
        onClick={() => {
          if (confirmStop) {
            setConfirmStop(false);
            cancelCloudBookDownload();
          } else {
            setConfirmStop(true);
          }
        }}
      >
        {panel.canceling
          ? t("cloudSync.upload.canceling")
          : t(confirmStop ? "cloudSync.upload.stopConfirm" : "cloudSync.download.stop")}
      </button>
    </div>
  </>;
}

function Detached({ panel }: { panel: Extract<PanelState, { kind: "detached" }> }) {
  const { t } = useUiText();
  return <>
    <p className="cloud-upload-text">{panel.ended ? t("cloudSync.download.detachedEnded") : t("cloudSync.download.detached")}</p>
    {!panel.ended && panel.progress && <Bar value={panel.progress.batchReceived} total={panel.progress.batchTotal} />}
    <div className="cloud-upload-actions">
      {panel.ended
        ? <button type="button" className="ui-btn is-primary" onClick={closeCloudBookDownload}>{t("cloudSync.upload.done")}</button>
        : <>
          <button type="button" className="ui-btn" onClick={() => void refreshDetachedDownload()}>{t("cloudSync.upload.refresh")}</button>
          <button type="button" className="ui-btn" disabled={panel.canceling} onClick={cancelCloudBookDownload}>
            {panel.canceling ? t("cloudSync.upload.canceling") : t("cloudSync.download.stop")}
          </button>
        </>}
    </div>
  </>;
}

const COUNTS = [
  ["downloaded", "cloudSync.download.count.downloaded", "is-ok"],
  ["alreadyLocal", "cloudSync.download.count.alreadyLocal", ""],
  ["failed", "cloudSync.upload.count.failed", "is-bad"],
  ["cancelled", "cloudSync.upload.count.cancelled", ""],
  ["notAttempted", "cloudSync.upload.count.notAttempted", ""],
] as const;

function Result({ result }: { result: CloudBookDownloadResult }) {
  const { t, tn } = useUiText();
  const missed = result.books.filter((book) => book.outcome === "failed" || book.outcome === "cancelled" || book.outcome === "not-attempted");
  const listed = result.status === "stopped" || result.status === "cancelled"
    ? missed.filter((book) => book.outcome === "failed")
    : missed;
  const retry = result.status === "partial" || result.status === "completed" ? failedDownloadHashes(result).length : 0;
  const remaining = result.status === "cancelled" || result.status === "stopped" ? remainingDownloadHashes(result).length : 0;
  useCloudSync();
  const otherTarget = cloudBookDownloadOtherTarget(result);
  return <>
    <div className="cloud-upload-counts">
      {COUNTS.filter(([field]) => result[field] > 0).map(([field, label, tone]) => (
        <div key={field} className={`cloud-upload-count ${tone}`}>
          <b>{result[field]}</b><span>{t(label)}</span>
        </div>
      ))}
    </div>
    {listed.length > 0 && <BookList>
      {listed.slice(0, DOWNLOAD_LIST_LIMIT).map((book) => <ResultRow key={book.contentHash} book={book} />)}
      <MoreRow count={listed.length - DOWNLOAD_LIST_LIMIT} />
    </BookList>}
    {result.status === "stopped" && result.notAttempted > 0 && (
      <p className="cloud-upload-error">{tn("cloudSync.download.notAttemptedLine", result.notAttempted, { count: result.notAttempted })}</p>
    )}
    {(result.status === "stopped" || result.status === "cancelled") && result.downloaded > 0 && (
      <p className="cloud-upload-text is-muted">{tn("cloudSync.download.keptLine", result.downloaded, { count: result.downloaded })}</p>
    )}
    {otherTarget && <p className="cloud-upload-text is-muted">{t("cloudSync.download.otherTarget")}</p>}
    <div className="cloud-upload-actions">
      {retry > 0 && (
        <button type="button" className="ui-btn" onClick={retryFailedCloudBookDownload}>
          {tn("cloudSync.upload.retry", retry, { count: retry })}
        </button>
      )}
      {remaining > 0 && (
        <button type="button" className="ui-btn" onClick={resumeRemainingCloudBookDownload}>
          {tn("cloudSync.upload.resumeRemaining", remaining, { count: remaining })}
        </button>
      )}
      <button type="button" className="ui-btn is-primary" onClick={closeCloudBookDownload}>{t("cloudSync.upload.done")}</button>
    </div>
  </>;
}

function panelTitle(ui: ReturnType<typeof useUiText>, panel: PanelState): string {
  const { t } = ui;
  switch (panel.kind) {
    case "running": {
      if (panel.canceling) return t("cloudSync.upload.canceling");
      const done = panel.progress ? Math.min(panel.progress.index + 1, panel.count) : 1;
      return t("cloudSync.download.running", { done, count: panel.count });
    }
    case "result": return downloadResultTitle(ui, panel.result);
    case "detached": return t("cloudSync.download.row.detached");
    default: return t("cloudSync.download.title");
  }
}

function FloatCard() {
  const ui = useUiText();
  const { t } = ui;
  const { panel } = useCloudBookDownload();
  const progress = panel.kind === "running" || panel.kind === "detached" ? panel.progress : null;
  const live = panel.kind === "running" || (panel.kind === "detached" && !panel.ended);
  return <section className="cloud-upload-float" role="status" aria-live="polite">
    <div className="cloud-upload-kv">
      <span className="cloud-upload-name">{panelTitle(ui, panel)}</span>
      {live && <span className="cloud-upload-phase"><Spinner />{downloadPhaseText(t, progress?.phase ?? null)}</span>}
    </div>
    {live && <Bar value={progress?.batchReceived ?? 0} total={progress?.batchTotal ?? 0} />}
    <div className="cloud-upload-actions">
      {!live && <button type="button" className="ui-btn" onClick={closeCloudBookDownload}>{t("cloudSync.upload.close")}</button>}
      <button type="button" className="ui-btn is-primary" onClick={expandCloudBookDownload}>{t("cloudSync.upload.view")}</button>
    </div>
  </section>;
}

export function CloudBookDownloadLayer({ onOpenSync }: { onOpenSync(): void }) {
  const ui = useUiText();
  const { panel, collapsed } = useCloudBookDownload();
  useEffect(() => { void recoverCloudBookDownload(); }, []);
  useEffect(() => {
    if (panel.kind === "confirm") void refreshCloudSyncStatus();
  }, [panel.kind]);
  useDismissLayer(panel.kind !== "closed" && !collapsed, closeCloudBookDownload);

  if (panel.kind === "closed") return null;
  if (collapsed) return <FloatCard />;
  const title = panelTitle(ui, panel);
  return <div
    className="cloud-upload-backdrop"
    role="presentation"
    onClick={(event) => { if (event.target === event.currentTarget) closeCloudBookDownload(); }}
  >
    <section className="cloud-upload-panel" role="dialog" aria-modal="true" aria-label={title}>
      <h2 className={panel.kind === "result" && panel.result.status === "stopped" ? "is-bad" : ""}>{title}</h2>
      {panel.kind === "confirm" && <Confirm panel={panel} onOpenSync={onOpenSync} />}
      {panel.kind === "running" && <Running panel={panel} />}
      {panel.kind === "detached" && <Detached panel={panel} />}
      {panel.kind === "result" && <Result result={panel.result} />}
      {panel.kind === "failed" && <>
        <p className="cloud-upload-error" role="alert">
          {downloadFailureText(ui.t, panel.failure, (failure) => cloudSyncFailureText(ui.t, failure))}
        </p>
        <div className="cloud-upload-actions">
          <button type="button" className="ui-btn is-primary" onClick={closeCloudBookDownload}>{ui.t("cloudSync.upload.close")}</button>
        </div>
      </>}
    </section>
  </div>;
}
