import { useCallback, useEffect, useRef, useState } from "react";
import { copyAppDiagnostics, type CopyAppDiagnosticsOutcome } from "../platform/appDiagnostics";
import { CloseIcon } from "./readerIcons";
import { useSheetDrag } from "./sheetDrag";
import { useUiText } from "./localization/UiLanguageProvider";

export interface LogItem {
  kind: string;
  source: string;
  message: string;
  resolved?: boolean;
}

export interface LogPanelProps {
  items: LogItem[];
  /** 渲染诊断文本（可选） */
  diagText?: string | null;
  closing?: boolean;
  onRefresh?(): void;
  onClose(): void;
  /** Collects and copies the whitelisted environment facts; injectable for tests. */
  copyDiagnostics?(): Promise<CopyAppDiagnosticsOutcome>;
}

const COPY_FEEDBACK_KEY = {
  copied: "log.copyDiagnostics.copied",
  unavailable: "log.copyDiagnostics.unavailable",
  "collect-failed": "log.copyDiagnostics.collectFailed",
  "clipboard-failed": "log.copyDiagnostics.clipboardFailed",
} as const;

export function LogPanel(props: LogPanelProps) {
  const { t, tn } = useUiText();
  const issueCount = props.items.filter((item) => !item.resolved).length;
  const copyDiagnostics = props.copyDiagnostics ?? copyAppDiagnostics;
  const [copyState, setCopyState] = useState<"busy" | CopyAppDiagnosticsOutcome | null>(null);
  const copyingRef = useRef(false);
  const mountedRef = useRef(true);
  const panelRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);

  const isMobileSheet = useCallback(
    () => Boolean(panelRef.current?.closest('.app[data-mobile-chrome="true"]')),
    [],
  );

  const sheet = useSheetDrag({
    sheetRef: panelRef,
    contentRef: bodyRef,
    backdropRef,
    contentDragEnabled: isMobileSheet,
    disabled: props.closing,
    onDismiss: props.onClose,
  });

  const headGrip = {
    ...sheet.grip,
    onPointerDown(event: React.PointerEvent<HTMLElement>) {
      if (!isMobileSheet()) return;
      if ((event.target as HTMLElement | null)?.closest("button, input, select, textarea")) return;
      sheet.grip.onPointerDown(event);
    },
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const handleCopyDiagnostics = async (): Promise<void> => {
    if (copyingRef.current) return;
    copyingRef.current = true;
    setCopyState("busy");
    let outcome: CopyAppDiagnosticsOutcome;
    try {
      outcome = await copyDiagnostics();
    } catch {
      outcome = "collect-failed";
    }
    copyingRef.current = false;
    if (mountedRef.current) setCopyState(outcome);
  };
  const closingClass = props.closing ? " is-closing" : "";
  return (
    <>
      <div ref={backdropRef} className={`log-backdrop${closingClass}`} onClick={props.onClose} aria-hidden="true" />
      <div
        ref={panelRef}
        className={`log-panel${closingClass}${sheet.dragging ? " is-dragging" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={t("log.title")}
      >
        <div className="drawer-drag-handle" aria-hidden="true" {...headGrip} />
        <div className="log-head" {...headGrip}>
          <div className="drawer-title-wrap">
            <span>{t("log.title")}</span>
            <span className={`log-badge${issueCount > 0 ? " has-issues" : ""}`}>
              {issueCount > 0 ? tn("log.issues", issueCount, { count: issueCount }) : t("log.ok")}
            </span>
            {props.onRefresh && <button type="button" className="tb-btn" onClick={props.onRefresh}>{t("log.refresh")}</button>}
          </div>
          <button className="tb-btn tb-close" onClick={props.onClose} aria-label={t("log.close")} title={t("common.close")}>
            <CloseIcon size={14} />
          </button>
        </div>
        <div className="log-body" ref={bodyRef}>
          <div className="log-copy-diag">
            <div className="log-copy-diag-text">
              <span className="log-copy-diag-hint">{t("log.copyDiagnostics.hint")}</span>
              {copyState && copyState !== "busy" && (
                <span className={`log-copy-diag-status${copyState === "copied" ? "" : " is-error"}`} role="status">
                  {t(COPY_FEEDBACK_KEY[copyState])}
                </span>
              )}
            </div>
            <button
              type="button"
              className="tb-btn log-copy-diag-btn"
              disabled={copyState === "busy"}
              aria-busy={copyState === "busy"}
              onClick={() => void handleCopyDiagnostics()}
            >
              {t("log.copyDiagnostics")}
            </button>
          </div>
          <div className="log-section-title">{t("log.records")}</div>
          {props.items.length === 0 ? (
            <div className="log-empty">{t("log.empty")}</div>
          ) : (
            <div className="log-list">
              {props.items.map((item, i) => (
                <div key={i} className={`log-item ${item.kind === "book_error" ? "error" : ""}`}>
                  <span className="src">[{item.source}]</span>
                  <span className="msg">{item.message}</span>
                </div>
              ))}
            </div>
          )}
          <div className="log-section-title">{t("log.diagnostics")}</div>
          <pre className="log-diag-pre">
            {props.diagText ?? t("log.diagnostics.pending")}
          </pre>
        </div>
      </div>
    </>
  );
}
