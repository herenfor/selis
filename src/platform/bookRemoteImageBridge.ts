import { invoke } from "@tauri-apps/api/core";

/** Fetch a single public-HTTPS remote image via the native Tauri host. */
export function fetchBookRemoteImage(url: string, requestId: string): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>("book_remote_image", { url, requestId });
}

/** Cancel an in-flight native remote image download request. */
export function cancelBookRemoteImage(requestId: string): Promise<void> {
  return invoke<void>("cancel_book_remote_image", { requestId });
}
