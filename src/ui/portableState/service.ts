/**
 * Web portable-state service facade.
 *
 * Exports lightweight wire types/errors synchronously while dynamically loading
 * the ~1,200-line browser CRDT engine (`./browserService`) only when a Web
 * caller actually invokes a method (never loaded in native Tauri runtime).
 */
import type { BookReviewValue } from "../../core/bookReview/types";
import type { EntityRef } from "../../core/portableState/portable-write-core";
import type { Stamp } from "../../core/portableState/portable-register-core";
import type { PortableStateV3 } from "../../core/portableState/portable-state-types";
import type { DirectoryPlacementBatch, DirectoryPlacementBatchResult } from "../folderImport/placementBatch";
import type { LibraryOrganization, OrganizationCommand, Register } from "../libraryOrganization";
import type { ShelfEntry } from "../shelf";
import type { PortableLegacyImportInput, PortableMergeOptions, PortableStateDataService } from "./dataService";
import type {
  PortableAdoptSelection,
  PortableDeleteResult,
  PortableReadResult,
  PortableStateCommandService,
  PortableWriteIntent,
  PortableWriteResult,
} from "./errors";
import type { PortableShelfEntry } from "./projection";
import type { ProgressRuntimeStatus } from "./progressRuntimeGate";
import type { PortableStateStorage } from "./storage";

export * from "./errors";

type BrowserPortableStateService = import("./browserService").BrowserPortableStateService;

export async function createBrowserPortableStateService(
  storage?: PortableStateStorage,
): Promise<PortableStateDataService> {
  const resolvedStorage = storage ?? new (await import("./indexedDbStorageImpl")).BrowserIndexedDbPortableStateStorage();
  const { BrowserPortableStateService } = await import("./browserService");
  return new BrowserPortableStateService(resolvedStorage);
}

export class PortableStateService implements PortableStateCommandService, PortableStateDataService {
  private instancePromise: Promise<BrowserPortableStateService> | null = null;

  constructor(private readonly storage: PortableStateStorage) {}

  private impl(): Promise<BrowserPortableStateService> {
    if (!this.instancePromise) {
      this.instancePromise = import("./browserService")
        .then(({ BrowserPortableStateService }) => new BrowserPortableStateService(this.storage))
        .catch((error) => {
          this.instancePromise = null;
          throw error;
        });
    }
    return this.instancePromise;
  }

  async read(input: { readonly bookHash: string }): Promise<PortableReadResult> {
    return (await this.impl()).read(input);
  }

  async adopt(input: {
    readonly readId: string;
    readonly entity: EntityRef;
    readonly selection: PortableAdoptSelection;
  }): Promise<{ readonly basisId: string }> {
    return (await this.impl()).adopt(input);
  }

  async write(input: {
    readonly basisId: string;
    readonly intent: PortableWriteIntent;
    readonly value: unknown;
    readonly updatedAtMs: number;
  }): Promise<PortableWriteResult> {
    return (await this.impl()).write(input);
  }

  async createAnnotation(input: {
    readonly bookHash: string;
    readonly kind: "bookmark" | "note";
    readonly id: string;
    readonly value: unknown;
    readonly updatedAtMs: number;
  }): Promise<PortableWriteResult> {
    return (await this.impl()).createAnnotation(input);
  }

  async deleteAnnotation(input: { readonly entity: EntityRef }): Promise<PortableDeleteResult> {
    return (await this.impl()).deleteAnnotation(input);
  }

  async release(input: {
    readonly basisId?: string;
    readonly readId?: string;
    readonly bookHash?: string;
  }): Promise<null> {
    return (await this.impl()).release(input);
  }

  async runtimeStatus(): Promise<ProgressRuntimeStatus> {
    return (await this.impl()).runtimeStatus();
  }

  async getOrganization(): Promise<LibraryOrganization> {
    return (await this.impl()).getOrganization();
  }

  async applyOrganization(command: OrganizationCommand): Promise<LibraryOrganization> {
    return (await this.impl()).applyOrganization(command);
  }

  async commitDirectoryPlacementBatch(batch: DirectoryPlacementBatch): Promise<DirectoryPlacementBatchResult> {
    return (await this.impl()).commitDirectoryPlacementBatch(batch);
  }

  async mergeOrganization(incoming: LibraryOrganization): Promise<LibraryOrganization> {
    return (await this.impl()).mergeOrganization(incoming);
  }

  async reserveStamps(count: number): Promise<Stamp> {
    return (await this.impl()).reserveStamps(count);
  }

  async snapshot(): Promise<PortableStateV3> {
    return (await this.impl()).snapshot();
  }

  async projectShelf(localEntries: readonly ShelfEntry[] = []): Promise<PortableShelfEntry[]> {
    const impl = await this.impl();
    return impl.projectShelfFromState(await this.snapshot(), localEntries);
  }

  async mergeValidatedState(
    input: unknown,
    options: PortableMergeOptions = {},
  ): Promise<PortableStateV3> {
    await (await this.impl()).mergeValidatedStateRows(input, options);
    return this.snapshot();
  }

  async mergeLegacyRecords(input: PortableLegacyImportInput): Promise<PortableStateV3> {
    await (await this.impl()).mergeLegacyRecordsRows(input);
    return this.snapshot();
  }

  async listLocalVisibleHashes(): Promise<readonly string[]> {
    return (await this.impl()).listLocalVisibleHashes();
  }

  async purgeLocalBooks(hashes: string[]): Promise<void> {
    await (await this.impl()).purgeLocalBooksRows(hashes);
    for (const bookHash of hashes) await this.release({ bookHash });
  }

  async setLocalVisible(hash: string, visible: boolean): Promise<void> {
    return (await this.impl()).setLocalVisible(hash, visible);
  }

  async writeBookReview(input: {
    readonly bookHash: string;
    readonly review: BookReviewValue | null;
  }): Promise<Register<BookReviewValue | null>> {
    return (await this.impl()).writeBookReview(input);
  }
}
