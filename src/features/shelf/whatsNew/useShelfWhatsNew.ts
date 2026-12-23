import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { APP_VERSION } from "../../../config/appVersion";
import { getAppBuildSession } from "../../../config/appBuildSession";
import { findReleaseNote, type ReleaseNote } from "../../../config/releaseNotes";
import {
  readStoredWhatsNewVersion,
  resolveWhatsNewDecision,
  writeStoredWhatsNewVersion,
} from "../../../config/whatsNew";
import type { ShelfSettingsOpenRequest } from "../../../ui/ShelfSettingsPage";
import { useCloudBookUpload } from "../../../ui/cloudSync/cloudBookUploadStore";
import { useCloudBookDownload } from "../../../ui/cloudSync/cloudBookDownloadStore";
import type { AppPhase } from "../../reader-runtime/portableProgressHelpers";
import type { WhatsNewPresentation } from "./WhatsNewDialog";

export interface UseShelfWhatsNewOptions {
  readonly view: "shelf" | "reader";
  readonly phase: AppPhase;
  readonly launchContext: {
    readonly currentVersion: string;
    readonly previousLaunchedVersion?: string;
  } | null;
  readonly blocked: boolean;
}

export interface ShelfWhatsNewState {
  readonly presentation: WhatsNewPresentation | null;
  readonly open: boolean;
  readonly version: string;
  readonly releaseNote: ReleaseNote | null;
  readonly settingsOpenRequest: ShelfSettingsOpenRequest | null;
  readonly acknowledge: () => void;
  readonly viewAllSponsors: () => void;
  readonly reopen: () => void;
  readonly clearSettingsOpenRequest: () => void;
}

/**
 * Orchestrates the startup Welcome / What's New dialog without bloating App.tsx.
 * Auto-presentation waits for an idle, unblocked shelf beat so direct-to-reader
 * launches are never interrupted and unread state is preserved until return.
 */
export function useShelfWhatsNew({
  view,
  phase,
  launchContext,
  blocked,
}: UseShelfWhatsNewOptions): ShelfWhatsNewState {
  const [presentation, setPresentation] = useState<WhatsNewPresentation | null>(null);
  const resolvedRef = useRef(false);
  const [settingsOpenRequest, setSettingsOpenRequest] = useState<ShelfSettingsOpenRequest | null>(null);
  const settingsRequestNonceRef = useRef(0);

  const version = getAppBuildSession()?.buildInfo?.version ?? APP_VERSION;
  const releaseNote = useMemo(() => findReleaseNote(version) ?? null, [version]);

  useEffect(() => {
    if (!launchContext || resolvedRef.current) return;
    resolvedRef.current = true;
    const decision = resolveWhatsNewDecision({
      currentVersion: launchContext.currentVersion,
      releaseNote: findReleaseNote(launchContext.currentVersion) ?? undefined,
      storedWhatsNewVersion: readStoredWhatsNewVersion(),
      previousLaunchedVersion: launchContext.previousLaunchedVersion,
    });
    if (!decision.show) return;
    setPresentation(decision.kind === "welcome"
      ? { kind: "welcome" }
      : { kind: "updated", fromVersion: decision.fromVersion });
  }, [launchContext]);

  const cloudUpload = useCloudBookUpload();
  const cloudDownload = useCloudBookDownload();
  const cloudTransferActive = cloudUpload.panel.kind !== "closed" || cloudDownload.panel.kind !== "closed";
  const autoEligible = view === "shelf" && phase.phase === "idle" && !blocked && !cloudTransferActive;
  const [shelfSettled, setShelfSettled] = useState(false);
  useEffect(() => {
    if (presentation === null || presentation.kind === "manual" || !autoEligible) {
      setShelfSettled(false);
      return;
    }
    const timer = setTimeout(() => setShelfSettled(true), 800);
    return () => clearTimeout(timer);
  }, [presentation, autoEligible]);

  const acknowledge = useCallback(() => {
    setPresentation((current) => {
      if (current && (current.kind !== "manual" || releaseNote?.status === "released")) {
        writeStoredWhatsNewVersion(version);
      }
      return null;
    });
  }, [releaseNote?.status, version]);

  const viewAllSponsors = useCallback(() => {
    setPresentation((current) => {
      if (current && (current.kind !== "manual" || releaseNote?.status === "released")) {
        writeStoredWhatsNewVersion(version);
      }
      return null;
    });
    settingsRequestNonceRef.current += 1;
    setSettingsOpenRequest({ section: "about", sponsorsOpen: true, nonce: settingsRequestNonceRef.current });
  }, [releaseNote?.status, version]);

  const reopen = useCallback(() => setPresentation({ kind: "manual" }), []);
  const clearSettingsOpenRequest = useCallback(() => setSettingsOpenRequest(null), []);

  const open = presentation !== null && (presentation.kind === "manual" || (autoEligible && shelfSettled));

  return {
    presentation,
    open,
    version,
    releaseNote,
    settingsOpenRequest,
    acknowledge,
    viewAllSponsors,
    reopen,
    clearSettingsOpenRequest,
  };
}
