import { useSyncExternalStore } from "react";
import { isByokAiReady, useByokAiConfig, type ByokAiConfig } from "./config";

export interface ExplainRequest {
  readonly text: string;
  readonly spineIndex: number;
  readonly rect?: { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };
}

interface ByokAiUiState {
  readonly drawerOpen: boolean;
  readonly explain: ExplainRequest | null;
}

let state: ByokAiUiState = { drawerOpen: false, explain: null };
const listeners = new Set<() => void>();

function publish(next: ByokAiUiState): void {
  state = next;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function openByokAiDrawer(): void {
  if (state.drawerOpen) return;
  publish({ ...state, drawerOpen: true });
}

export function closeByokAiDrawer(): void {
  if (!state.drawerOpen) return;
  publish({ ...state, drawerOpen: false });
}

export function toggleByokAiDrawer(): void {
  publish({ ...state, drawerOpen: !state.drawerOpen });
}

export function openByokAiExplain(request: ExplainRequest): void {
  publish({ ...state, explain: request });
}

export function closeByokAiExplain(): void {
  if (!state.explain) return;
  publish({ ...state, explain: null });
}

export function resetByokAiUiForTest(): void {
  state = { drawerOpen: false, explain: null };
  for (const listener of [...listeners]) listener();
}

export interface ByokAiReaderUi {
  readonly config: ByokAiConfig;
  readonly ready: boolean;
  readonly drawerOpen: boolean;
  readonly explain: ExplainRequest | null;
  readonly openDrawer: typeof openByokAiDrawer;
  readonly closeDrawer: typeof closeByokAiDrawer;
  readonly toggleDrawer: typeof toggleByokAiDrawer;
  readonly openExplain: typeof openByokAiExplain;
  readonly closeExplain: typeof closeByokAiExplain;
}

/** One shared feature store for the toolbar, mobile sheet, selection menu and host. */
export function useByokAiReaderUi(): ByokAiReaderUi {
  const config = useByokAiConfig();
  const snapshot = useSyncExternalStore(subscribe, () => state, () => state);
  return {
    config,
    ready: isByokAiReady(config),
    drawerOpen: snapshot.drawerOpen,
    explain: snapshot.explain,
    openDrawer: openByokAiDrawer,
    closeDrawer: closeByokAiDrawer,
    toggleDrawer: toggleByokAiDrawer,
    openExplain: openByokAiExplain,
    closeExplain: closeByokAiExplain,
  };
}
