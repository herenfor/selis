/**
 * Lightweight coordination between original-book upload and download stores so
 * only one transfer dialog or collapsed floating card can occupy the screen at
 * once, and an active upload/download prevents opening the opposite transfer
 * without introducing circular store imports.
 */

export type CloudBookTransferKind = "upload" | "download";

interface TransferPeer {
  isBusy(): boolean;
  expand(): void;
  dismissIfIdle(): void;
}

const peers = new Map<CloudBookTransferKind, TransferPeer>();

export function registerCloudBookTransferPeer(kind: CloudBookTransferKind, peer: TransferPeer): void {
  peers.set(kind, peer);
}

/**
 * Called before opening a transfer panel of `kind`.
 * Returns `false` if the opposite transfer is currently busy (and expands it
 * so the user sees what is blocking); otherwise dismisses any idle/finished
 * panel of the opposite transfer and returns `true`.
 */
export function claimCloudBookTransferSlot(kind: CloudBookTransferKind): boolean {
  const otherKind: CloudBookTransferKind = kind === "upload" ? "download" : "upload";
  const other = peers.get(otherKind);
  if (!other) return true;
  if (other.isBusy()) {
    other.expand();
    return false;
  }
  other.dismissIfIdle();
  return true;
}

export function otherCloudBookTransferBusy(kind: CloudBookTransferKind): boolean {
  const otherKind: CloudBookTransferKind = kind === "upload" ? "download" : "upload";
  return peers.get(otherKind)?.isBusy() ?? false;
}

export function anyCloudBookTransferBusy(): boolean {
  for (const peer of peers.values()) {
    if (peer.isBusy()) return true;
  }
  return false;
}

const openSyncListeners = new Set<() => void>();

export function subscribeOpenCloudSyncSettings(listener: () => void): () => void {
  openSyncListeners.add(listener);
  return () => { openSyncListeners.delete(listener); };
}

export function requestOpenCloudSyncSettings(): void {
  for (const listener of [...openSyncListeners]) listener();
}
