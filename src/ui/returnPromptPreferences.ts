// Device-local chrome preference. Never part of book layout or portable settings.
const KEY = "epub-reader:return-prompt-auto-hide";

export function readReturnPromptAutoHide(): boolean {
  try {
    return localStorage.getItem(KEY) !== "false";
  } catch {
    return true;
  }
}

export function writeReturnPromptAutoHide(enabled: boolean): void {
  try {
    localStorage.setItem(KEY, enabled ? "true" : "false");
  } catch {
    /* Keep using the in-memory preference if storage is unavailable. */
  }
}
