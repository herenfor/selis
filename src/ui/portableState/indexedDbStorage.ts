/**
 * Lazy IndexedDB storage facade for the Web portable-state repository.
 *
 * The actual IndexedDB opener and transaction driver live in
 * `./indexedDbStorageImpl` and are dynamically loaded only in non-Tauri browser
 * previews.
 */
import type { PortableStateStorage, PortableStateTransaction } from "./storage";

export const PORTABLE_STATE_DB_NAME = "epub-reader-shelf";
export const PORTABLE_STATE_DB_VERSION = 3;

type IndexedDbStorageImplModule = typeof import("./indexedDbStorageImpl");

let loadedModule: IndexedDbStorageImplModule | null = null;
let modulePromise: Promise<IndexedDbStorageImplModule> | null = null;

function loadImplModule(): Promise<IndexedDbStorageImplModule> {
  if (!modulePromise) {
    modulePromise = import("./indexedDbStorageImpl")
      .then((mod) => {
        loadedModule = mod;
        return mod;
      })
      .catch((error) => {
        modulePromise = null;
        throw error;
      });
  }
  return modulePromise;
}

/** Test-only reset for environments that provide a fresh `indexedDB`. */
export function resetPortableStateDbForTest(): void {
  loadedModule?.resetPortableStateDbImplForTest();
}

export class IndexedDbPortableStateStorage implements PortableStateStorage {
  private innerPromise: Promise<PortableStateStorage> | null = null;

  async transaction<T>(work: (transaction: PortableStateTransaction) => Promise<T>): Promise<T> {
    if (!this.innerPromise) {
      this.innerPromise = loadImplModule().then(
        ({ BrowserIndexedDbPortableStateStorage }) => new BrowserIndexedDbPortableStateStorage(),
      );
    }
    return (await this.innerPromise).transaction(work);
  }
}
