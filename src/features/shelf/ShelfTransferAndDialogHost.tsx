import { memo, type RefObject } from "react";
import type { Stamp } from "../../core/portableState/portable-register-core";
import type { RuntimeCapabilities } from "../../platform/runtimeCapabilities";
import { privateShelfNative } from "../../platform/privateShelf";
import type { AppPhase, PortableProgressChoiceCandidate } from "../reader-runtime/portableProgressHelpers";
import type { useShelfImportsAndLibrary } from "./useShelfImportsAndLibrary";
import { webBookAccept } from "../../ui/bookFileTypes";
import { displayNameFromContentUri } from "../../ui/useBookImport";
import { SaveFileExportDialog, SaveFileImportPreview, SaveFileProgressPanel } from "../../ui/SaveFileDialogs";
import { ReadestImportDialog } from "../../ui/readestImport/ReadestImportDialog";
import { KoreaderImportDialog } from "../../ui/koreaderImport/KoreaderImportDialog";
import { LanSavePanel } from "../../ui/LanSavePanel";
import { CloudBookUploadLayer } from "../../ui/cloudSync/CloudBookUploadPanel";
import { CloudBookDownloadLayer } from "../../ui/cloudSync/CloudBookDownloadPanel";
import { requestOpenCloudSyncSettings } from "../../ui/cloudSync/cloudBookTransferBus";
import { FolderImportPanel } from "../../ui/folderImport";
import { NativeImportPanel } from "../../ui/NativeImportPanel";
import { PrivateShelfDialog } from "../../ui/privateShelf/PrivateShelfDialog";
import type { useShelfSpaces } from "../../ui/privateShelf/useShelfSpaces";
import { ProgressSourceChoices } from "../../ui/cloudSync/ProgressSourceChoices";
import { OriginalImportRetryDialog } from "../../ui/OriginalImportRetryDialog";
import { ExternalOpenFailureDialog } from "../../ui/ExternalOpenFailureDialog";
import type { useExternalOpenFlow } from "../../ui/useExternalOpenFlow";
import { SaveFailureDialog } from "../../ui/SaveFailureDialog";
import type { SaveFailurePrompt } from "../../ui/saveFailureExit";
import { folderImportCopyChoice } from "../../ui/librarySettings";
import { useExitPresence } from "../../ui/menuMotion";
import { useDismissLayer } from "../../ui/useDismissLayer";
import { uiPlural, useUiText } from "../../ui/localization/UiLanguageProvider";
import { WhatsNewDialog, type WhatsNewPresentation } from "./whatsNew/WhatsNewDialog";
import type { ReleaseNote } from "../../config/releaseNotes";

type TransferFlows = ReturnType<typeof useShelfImportsAndLibrary>["transferFlows"];
type ShelfSpacesController = ReturnType<typeof useShelfSpaces>;
type ExternalOpenState = ReturnType<typeof useExternalOpenFlow>;

export interface ShelfTransferAndDialogHostProps {
  readonly runtime: RuntimeCapabilities;
  readonly phase: AppPhase;
  readonly readerOpeningVisible: boolean;
  readonly transfers: TransferFlows;
  readonly fileInputRef: RefObject<HTMLInputElement>;
  readonly localCheckpointConflict: { title: string; hasSynced: boolean } | null;
  readonly onResolveLocalCheckpointConflict: (choice: "local" | "synced" | null) => void;
  readonly shelfSpaces: ShelfSpacesController;
  readonly progressChoice: {
    title: string;
    candidates: readonly PortableProgressChoiceCandidate[];
  } | null;
  readonly onResolveProgressChoice: (stamp: Stamp | null) => void;
  readonly externalOpen: ExternalOpenState;
  readonly saveFailurePrompt: SaveFailurePrompt | null;
  readonly onResolveSaveFailurePrompt: (leaveUnsaved: boolean) => void;
  readonly onDismissSaveFailurePrompt: () => void;
  /** Queued startup release overview; rendered above the other dialogs. */
  readonly whatsNew: WhatsNewPresentation | null;
  readonly whatsNewOpen: boolean;
  readonly whatsNewVersion: string;
  readonly whatsNewReleaseNote: ReleaseNote | null;
  readonly onAcknowledgeWhatsNew: () => void;
  readonly onViewAllSponsors: () => void;
  readonly cloudBookTransferEnabled?: boolean;
}

export const ShelfTransferAndDialogHost = memo(function ShelfTransferAndDialogHost({
  runtime,
  phase,
  readerOpeningVisible,
  transfers,
  fileInputRef,
  localCheckpointConflict,
  onResolveLocalCheckpointConflict,
  shelfSpaces,
  progressChoice,
  onResolveProgressChoice,
  externalOpen,
  saveFailurePrompt,
  onResolveSaveFailurePrompt,
  onDismissSaveFailurePrompt,
  whatsNew,
  whatsNewOpen,
  whatsNewVersion,
  whatsNewReleaseNote,
  onAcknowledgeWhatsNew,
  onViewAllSponsors,
  cloudBookTransferEnabled,
}: ShelfTransferAndDialogHostProps) {
  const { t } = useUiText();
  const lanSavePresence = useExitPresence(transfers.lanSaveOpen && runtime.supportsLanTransfer);
  useDismissLayer(localCheckpointConflict !== null, () => onResolveLocalCheckpointConflict(null));
  useDismissLayer(progressChoice !== null, () => onResolveProgressChoice(null));
  useDismissLayer(Boolean(transfers.nativeImport && !transfers.nativeImport.collapsed), transfers.handleToggleNativeImportCollapsed);

  return (
    <>
      {transfers.saveFileExportSetup && (
        <SaveFileExportDialog
          selectedCount={transfers.saveFileExportSetup.selectedEntries.length}
          onCancel={() => transfers.setSaveFileExportSetup(null)}
          onConfirm={(scope, includeBooks) => void transfers.handleSaveFileExportConfirm(scope, includeBooks)}
        />
      )}
      {transfers.saveFileJobState.kind === "prepared" && (
        <SaveFileImportPreview
          preview={transfers.saveFileJobState.preview}
          sourceLabel={transfers.saveFileJobState.sourceLabel}
          canceling={transfers.saveFileJobState.canceling}
          locatePending={transfers.saveFileJobState.locatePending ?? false}
          locating={transfers.saveFileJobState.locating ?? null}
          lastLocateMessage={transfers.saveFileJobState.lastLocateMessage ?? null}
          onCancel={() => void transfers.closeSaveFileUi()}
          onConfirm={(applyPreferences) => void transfers.handleSaveFileImportConfirm(applyPreferences)}
          onLocateFolder={() => void transfers.handleLocateMissingFolder()}
          onLocateFiles={(targetHash) => void transfers.handleLocateMissingFiles(targetHash)}
        />
      )}
      <SaveFileProgressPanel state={transfers.saveFileJobState} onCancel={() => void transfers.closeSaveFileUi()} />
      <ReadestImportDialog
        state={transfers.readestImport.state}
        updateRows={transfers.readestImport.updateRows}
        onRule={transfers.readestImport.setRule}
        onUseFound={() => void transfers.readestImport.startFound()}
        onPickBackup={() => void transfers.readestImport.pickBackup()}
        onPickFolder={() => void transfers.readestImport.pickFolder()}
        onBack={transfers.readestImport.back}
        onRun={() => void transfers.readestImport.run()}
        onStop={transfers.readestImport.stop}
        onCancel={transfers.readestImport.cancel}
      />
      <KoreaderImportDialog
        state={transfers.koreaderImport.state}
        onChoose={transfers.koreaderImport.choose}
        onNext={() => void transfers.koreaderImport.next()}
        onBack={transfers.koreaderImport.back}
        onConfirm={() => void transfers.koreaderImport.confirm()}
        onCancel={transfers.koreaderImport.cancel}
      />
      {lanSavePresence.present && (
        <LanSavePanel
          open
          closing={lanSavePresence.closing}
          session={transfers.lanSaveSession}
          selectedEntries={transfers.lanSaveSelection}
          isAndroid={runtime.platform === "android"}
          onClose={transfers.closeLanSavePanel}
        />
      )}
      {cloudBookTransferEnabled && (
        <>
          <CloudBookUploadLayer onOpenSync={requestOpenCloudSyncSettings} />
          <CloudBookDownloadLayer onOpenSync={requestOpenCloudSyncSettings} />
        </>
      )}
      {transfers.folderImport && (
        <FolderImportPanel
          port={transfers.folderImport.port}
          organization={transfers.folderImport.organization}
          directorySelectionSupported={transfers.folderImport.supported}
          closeSignal={transfers.folderImportCloseSignal}
          onSettled={transfers.handleFolderImportSettled}
          onClose={transfers.closeFolderImport}
          onUseFileImport={() => void transfers.handleChooseBooks()}
          autoScan={transfers.folderImport.autoScan}
          anchorFolderId={transfers.folderImport.anchorFolderId}
          copyToLibrary={folderImportCopyChoice(transfers.librarySettings)}
          onCopyToLibraryChange={transfers.handleCopyToLibraryChange}
        />
      )}
      {transfers.nativeImport && (
        <NativeImportPanel
          phase={transfers.nativeImport.phase}
          completed={transfers.nativeImport.completed}
          total={transfers.nativeImport.total}
          fileNameSummary={transfers.nativeImport.fileNameSummary}
          cancelState={transfers.nativeImport.cancelState}
          canCancel={transfers.nativeImport.canCancel}
          collapsed={transfers.nativeImport.collapsed}
          onToggleCollapsed={transfers.handleToggleNativeImportCollapsed}
          onCancel={() => void transfers.handleCancelNativeImport()}
        />
      )}
      {(transfers.shelfBusy || phase.phase === "loading") && transfers.nativeImport === null && !readerOpeningVisible && (
        <div className="app-busy" role="status" aria-live="polite" aria-busy="true">
          <div className="app-busy-spinner" />
          <div
            className="app-busy-text"
            title={transfers.shelfBusyMessage}
          >
            {transfers.shelfBusyMessage}
          </div>
        </div>
      )}
      <input
        ref={fileInputRef}
        type="file"
        accept={webBookAccept()}
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length > 0) {
            transfers.handleFileInputSources(files.map((file) => ({ kind: "file" as const, file })));
          }
          e.target.value = "";
        }}
      />
      <div id="shelf-menu-portal-host" className="shelf-menu-portal-host" />
      {localCheckpointConflict && (
        <div className="shelf-confirm-backdrop" role="dialog" aria-modal="true" aria-label={t("appUi.checkpoint.dialog")}>
          <div className="shelf-confirm is-wide">
            <h3 className="shelf-confirm-title">{t("appUi.checkpoint.title")}</h3>
            <p className="shelf-confirm-body">
              {t("appUi.checkpoint.body", {
                title: localCheckpointConflict.title,
                synced: localCheckpointConflict.hasSynced ? t("appUi.checkpoint.syncedAvailable") : "",
              })}
            </p>
            <div className="shelf-confirm-choices">
              <button type="button" className="ui-btn" onClick={() => onResolveLocalCheckpointConflict("local")}>
                {t("appUi.checkpoint.useLocal")}
              </button>
              {localCheckpointConflict.hasSynced && (
                <button type="button" className="ui-btn" onClick={() => onResolveLocalCheckpointConflict("synced")}>
                  {t("appUi.checkpoint.useSynced")}
                </button>
              )}
            </div>
            <button type="button" className="ui-btn shelf-confirm-dismiss" onClick={() => onResolveLocalCheckpointConflict(null)}>
              {t("appUi.cancel")}
            </button>
          </div>
        </div>
      )}
      {shelfSpaces.dialog && (
        <PrivateShelfDialog
          mode={shelfSpaces.dialog.mode}
          leftover={shelfSpaces.dialog.leftover}
          move={shelfSpaces.dialog.move && {
            title: shelfSpaces.dialog.move.entry.title || shelfSpaces.dialog.move.entry.fileName,
            run: (sessionId) => shelfSpaces.runMove(shelfSpaces.dialog!.move!, sessionId),
          }}
          native={privateShelfNative}
          // Clearing a forgotten password ends the move; the book stays where it is.
          onModeChange={(mode, leftover) =>
            shelfSpaces.setDialog((current) => ({ mode, leftover, move: mode === "reset" ? undefined : current?.move }))
          }
          onUnlocked={shelfSpaces.openPrivate}
          onReset={shelfSpaces.onReset}
          onClose={() => shelfSpaces.setDialog(null)}
        />
      )}
      {progressChoice && (
        <div className="shelf-confirm-backdrop" role="dialog" aria-modal="true" aria-label={t("appUi.progressChoice.dialog")}>
          <div className="shelf-confirm is-wide">
            <h3 className="shelf-confirm-title">{t("appUi.progressChoice.title")}</h3>
            <p className="shelf-confirm-body">
              {uiPlural("appUi.progressChoice.body", progressChoice.candidates.length, {
                title: progressChoice.title,
                count: progressChoice.candidates.length,
              })}
            </p>
            <ProgressSourceChoices
              candidates={progressChoice.candidates}
              onChoose={(candidate) => onResolveProgressChoice(candidate.stamp)}
            />
            <button type="button" className="ui-btn shelf-confirm-dismiss" onClick={() => onResolveProgressChoice(null)}>
              {t("appUi.cancel")}
            </button>
          </div>
        </div>
      )}
      {transfers.originalRetry && !saveFailurePrompt && (
        <OriginalImportRetryDialog
          reasons={transfers.originalRetry.reasons}
          onCopy={() => void transfers.retryOriginalAsCopy()}
          onClose={transfers.dismissOriginalRetry}
        />
      )}
      {externalOpen.failed && !saveFailurePrompt && !(phase.phase === "error" && phase.failure?.format) && (
        <ExternalOpenFailureDialog
          fileName={externalOpen.failed.fileName
            ?? (externalOpen.failed.source.kind === "path"
              ? externalOpen.failed.source.path.split(/[\\/]/).pop() || externalOpen.failed.source.path
              : displayNameFromContentUri(externalOpen.failed.source.uri))}
          onRetry={externalOpen.retry}
          onClose={externalOpen.dismiss}
        />
      )}
      {saveFailurePrompt && (
        <SaveFailureDialog
          prompt={saveFailurePrompt}
          onRetry={() => onResolveSaveFailurePrompt(false)}
          onLeave={() => onResolveSaveFailurePrompt(true)}
          onDismiss={onDismissSaveFailurePrompt}
        />
      )}
      {/* Always mounted: closing keeps the card on screen for its exit motion. */}
      <WhatsNewDialog
        open={whatsNew !== null && whatsNewOpen}
        kind={whatsNew?.kind ?? "manual"}
        version={whatsNewVersion}
        releaseNote={whatsNewReleaseNote}
        fromVersion={whatsNew?.fromVersion}
        onAcknowledge={onAcknowledgeWhatsNew}
        onClose={onAcknowledgeWhatsNew}
        onViewAllSponsors={onViewAllSponsors}
      />
    </>
  );
});
