import { useRef, useState } from "react";
import { formatBytes } from "../CacheStoragePanel";
import { isTauriEnv } from "../fontStore";
import { useUiText } from "../localization/UiLanguageProvider";
import { useModalFocus } from "../shelfView/useModalFocus";
import { useDismissLayer } from "../useDismissLayer";
import type { summarizeSettingsBackup } from "./settingsSnapshot";
import "../saveFileDialogs.css";

interface DialogProps {
  summary: ReturnType<typeof summarizeSettingsBackup>;
  fontCount: number;
  fontBytes: number;
  busy: boolean;
  onCancel(): void;
  onConfirm(includeFonts: boolean): void;
}

export function SettingsBackupExportDialog(props: DialogProps) {
  return <BackupDialog {...props} importing={false} />;
}

export function SettingsBackupImportDialog(props: DialogProps) {
  return <BackupDialog {...props} importing />;
}

function BackupDialog({ importing, summary, fontCount, fontBytes, busy, onCancel, onConfirm }: DialogProps & { importing: boolean }) {
  const { t } = useUiText();
  const [includeFonts, setIncludeFonts] = useState(importing && fontCount > 0);
  const cancel = useRef<HTMLButtonElement>(null);
  const { titleId, dialogProps } = useModalFocus(undefined, cancel);
  const dismiss = () => { if (!busy) onCancel(); };
  useDismissLayer(true, dismiss);

  return (
    <div className="save-file-backdrop" onClick={event => { if (event.target === event.currentTarget) dismiss(); }}>
      <div className="save-file-dialog" {...dialogProps} aria-busy={busy}>
        <header className="save-file-dialog-head">
          <h2 id={titleId}>{t(importing ? "shelfSettings.backup.import" : "shelfSettings.backup.export")}</h2>
          <p>{t(importing ? "shelfSettings.backup.replace" : "shelfSettings.backup.scope")}</p>
        </header>
        <div className="save-file-dialog-body">
          <dl className="save-file-summary">
            <div><dt>{t("shelfSettings.backup.typography")}</dt><dd>{summary.typographyCount}</dd></div>
            <div><dt>{t("shelfSettings.backup.themes")}</dt><dd>{summary.customThemeCount}</dd></div>
            <div><dt>{t("shelfSettings.backup.display")}</dt><dd>{summary.displayCount}</dd></div>
            <div><dt>{t("shelfSettings.backup.preferences")}</dt><dd>{summary.preferenceCount}</dd></div>
          </dl>
          {fontCount > 0 ? (
            <label className="save-file-check">
              <input type="checkbox" disabled={busy} checked={includeFonts} onChange={event => setIncludeFonts(event.target.checked)} />
              <span>{t(importing ? "shelfSettings.backup.importFonts" : "shelfSettings.backup.exportFonts",
                { count: fontCount, size: formatBytes(fontBytes) })}</span>
            </label>
          ) : <p className="save-file-muted">{t(isTauriEnv() ? "shelfSettings.backup.noFonts" : "shelfSettings.backup.web")}</p>}
        </div>
        <footer className="save-file-dialog-actions">
          <button type="button" ref={cancel} disabled={busy} onClick={onCancel}>{t("saveFile.cancel")}</button>
          <button type="button" className="primary" disabled={busy} onClick={() => onConfirm(includeFonts)}>
            {busy ? t("saveFile.phase.working") : t(importing ? "saveFile.import.confirm" : "shelfSettings.backup.confirmExport")}
          </button>
        </footer>
      </div>
    </div>
  );
}
