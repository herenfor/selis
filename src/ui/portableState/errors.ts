import type { EntityRef } from "../../core/portableState/portable-write-core";
import type { Annotation, Stamp, Version } from "../../core/portableState/portable-register-core";
import type {
  BookmarkValue,
  NoteValue,
  PortableBook,
  ProgressValue,
} from "../../core/portableState/portable-state-types";

export type PortableStateErrorCode =
  | "invalid-data"
  | "invalid-entity"
  | "invalid-choice"
  | "invalid-intent"
  | "stale-basis"
  | "stale-choice"
  | "deleted-entity"
  | "clock-exhausted"
  | "storage-error";

export class PortableStateError extends Error {
  readonly code: PortableStateErrorCode;

  constructor(code: PortableStateErrorCode, message: string) {
    super(message);
    this.name = "PortableStateError";
    this.code = code;
  }
}

export type PortableWriteIntent = "auto" | "edit" | "resolve" | "reset";

export type PortableAdoptSelection =
  | { readonly kind: "chosen"; readonly stamp: Stamp }
  | { readonly kind: "empty" }
  | { readonly kind: "shown-all" };

export interface PortableReadResult {
  readonly readId: string;
  readonly book: PortableBook | null;
}

export type PortableProgressEntityState = { readonly versions: readonly Version<ProgressValue>[] };
export type PortableBookmarkEntityState = Annotation<BookmarkValue>;
export type PortableNoteEntityState = Annotation<NoteValue>;
export type PortableEntityState =
  | PortableProgressEntityState
  | PortableBookmarkEntityState
  | PortableNoteEntityState;

export interface PortableWriteResult {
  readonly status: "written" | "unchanged";
  readonly entity: EntityRef;
  readonly state: PortableEntityState;
  readonly nextBasisId: string;
}

export interface PortableDeleteResult {
  readonly status: "deleted" | "unchanged";
  readonly entity: EntityRef;
  readonly state: PortableEntityState;
}

export interface PortableStateCommandService {
  read(input: { readonly bookHash: string }): Promise<PortableReadResult>;
  adopt(input: {
    readonly readId: string;
    readonly entity: EntityRef;
    readonly selection: PortableAdoptSelection;
  }): Promise<{ readonly basisId: string }>;
  write(input: {
    readonly basisId: string;
    readonly intent: PortableWriteIntent;
    readonly value: unknown;
    readonly updatedAtMs: number;
  }): Promise<PortableWriteResult>;
  createAnnotation(input: {
    readonly bookHash: string;
    readonly kind: "bookmark" | "note";
    readonly id: string;
    readonly value: unknown;
    readonly updatedAtMs: number;
  }): Promise<PortableWriteResult>;
  deleteAnnotation(input: { readonly entity: EntityRef }): Promise<PortableDeleteResult>;
  release(input: {
    readonly basisId?: string;
    readonly readId?: string;
    readonly bookHash?: string;
  }): Promise<null>;
}
