import { useSyncExternalStore } from "react";
import { isByokAiReady, useByokAiConfig, type ByokAiConfig } from "./config";

export interface ExplainRequest {
  readonly text: string;
  readonly spineIndex: number;
  readonly rect?: { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };
}

let activeExplain: ExplainRequest | null = null;
const listeners = new Set<() => void>();

function publish(next: ExplainRequest | null): void {
  if (activeExplain === next) return;
  activeExplain = next;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function openByokAiExplain(request: ExplainRequest): void {
  publish(request);
}

export function closeByokAiExplain(): void {
  publish(null);
}

export function resetByokAiUiForTest(): void {
  activeExplain = null;
  for (const listener of [...listeners]) listener();
}

export interface ByokAiReaderUi {
  readonly config: ByokAiConfig;
  readonly ready: boolean;
  readonly explain: ExplainRequest | null;
  readonly openExplain: typeof openByokAiExplain;
  readonly closeExplain: typeof closeByokAiExplain;
}

/** Shared BYOK AI readiness & selection-explain store; the drawer itself lives in ReaderForeground. */
export function useByokAiReaderUi(): ByokAiReaderUi {
  const config = useByokAiConfig();
  const explain = useSyncExternalStore(subscribe, () => activeExplain, () => activeExplain);
  return {
    config,
    ready: isByokAiReady(config),
    explain,
    openExplain: openByokAiExplain,
    closeExplain: closeByokAiExplain,
  };
}
