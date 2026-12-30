/** Shared reading-state DTOs; decode untrusted data with the strict parser. */
import type { BookReviewValue } from "../bookReview/types";
import {
  ORGANIZATION_SCHEMA_VERSION,
  ORGANIZATION_V2_SCHEMA_VERSION,
  ORGANIZATION_V3_SCHEMA_VERSION,
  hasCustomShelfFolders,
  type LibraryOrganization,
  type Register,
} from "../libraryOrganization";
import type { NoteColor, NoteStyle } from "../notes";
import type { BuiltinTheme as Theme } from "../../config/customThemes";
import type { Annotation, Version } from "./portable-register-core";

export type ModernLocator = {
  readonly locatorVersion: 1;
  readonly chapterPath: string;
  readonly spineIndexHint: number;
  readonly target:
    | { readonly kind: "chapter-start" }
    | { readonly kind: "text"; readonly textProfile: "visible-codepoints-no-whitespace-v1";
        readonly offset: number; readonly snippet: string }
    | { readonly kind: "media"; readonly signature: string; readonly indexHint: number;
        readonly tag: "img" | "svg" | "video"; readonly ratio: number };
};

export type LegacyLocator = {
  readonly locatorVersion: 0;
  readonly spineIndex: number;
  readonly pageHint: number;
  readonly anchorIndex: number | null;
  readonly anchorRatio: number | null;
  readonly anchorTextOffset: number | null;
  readonly anchorTextSnippet: string | null;
  readonly mediaAnchor: { readonly index: number; readonly tag: string;
    readonly signature: string; readonly ratio: number } | null;
};

export type Locator = ModernLocator | LegacyLocator;
export type ProgressValue = { readonly locator: Locator; readonly progressPctHint: number } | null;
export type BookmarkValue = { readonly locator: Locator; readonly text: string; readonly createdAtMs: number };
export type NoteValue = {
  readonly chapterPath: string;
  readonly spineIndexHint: number;
  readonly textProfile: "visible-codepoints-no-whitespace-v1";
  readonly startTextOffset: number;
  readonly endTextOffset: number;
  readonly startTextSnippet: string;
  readonly endTextSnippet: string;
  readonly selectedText: string;
  /** Empty content is a pure highlight; only whitespace is stored as empty. */
  readonly content: string;
  /** Missing style/color means a pre-highlight note (theme underline). */
  readonly style?: NoteStyle;
  /** Five palette names or a lowercase `#rrggbb`; uppercase input is normalized on read. */
  readonly color?: NoteColor;
  readonly createdAtMs: number;
};
export type BookMetadata = { readonly title: string; readonly creator: string;
  readonly language?: string; readonly fileName: string; readonly addedAtMs: number };
export type PortableBook = {
  readonly metadata: Register<BookMetadata>;
  readonly progress: { readonly versions: readonly Version<ProgressValue>[] };
  readonly bookmarks: Readonly<Record<string, Annotation<BookmarkValue>>>;
  readonly notes: Readonly<Record<string, Annotation<NoteValue>>>;
  readonly review?: Register<BookReviewValue | null>;
};
export type PortablePreferences = { readonly theme?: Theme; readonly fontSizePx?: number;
  readonly lineHeight?: number; readonly fontWeight?: number;
  readonly letterSpacingPx?: number; readonly wordSpacingPx?: number };
export type ReadingActivityBucket = {
  readonly seconds: number;
  readonly hours?: Readonly<Record<string, number>>;
  readonly firstMinute?: number;
  readonly lastMinute?: number;
};
/** Per-device G-Counter reading log: `deviceId -> dateKey (YYYY-MM-DD) -> bookHash -> bucket`. */
export type PortableReadingActivity = Readonly<
  Record<string, Readonly<Record<string, Readonly<Record<string, ReadingActivityBucket>>>>>
>;
export type PortableStateV3 = {
  readonly schemaVersion: 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;
  readonly books: Readonly<Record<string, PortableBook>>;
  readonly organization: LibraryOrganization;
  readonly preferences?: PortablePreferences;
  readonly readingActivity?: PortableReadingActivity;
};

/**
 * v4: TXT/comics; v5: FB2; v6: pure highlights and note style/color; v7:
 * MOBI/AZW3; v8: nested folder parent relations; v9: PDF; v10: custom shelves
 * (organization schema 3) and per-device reading activity G-Counter;
 * v11: portable per-book ratings & reviews; v12: custom-shelf nested folders
 * and book placements (organization schema 4).
 */
export function portableSchemaVersion(
  books: Readonly<Record<string, PortableBook>>,
  organization?: LibraryOrganization,
  readingActivity?: PortableReadingActivity,
): 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 {
  if (
    organization?.schemaVersion === ORGANIZATION_SCHEMA_VERSION ||
    hasCustomShelfFolders(organization)
  ) {
    return 12;
  }
  if (Object.values(books).some((book) => book.review !== undefined)) {
    return 11;
  }
  if (
    organization?.schemaVersion === ORGANIZATION_V3_SCHEMA_VERSION ||
    (organization?.shelves !== undefined && Object.keys(organization.shelves).length > 0) ||
    (readingActivity !== undefined && Object.keys(readingActivity).length > 0)
  ) {
    return 10;
  }
  if (Object.values(books).some(book => /\.pdf$/i.test(book.metadata.value.fileName))) return 9;
  if (organization?.schemaVersion === ORGANIZATION_V2_SCHEMA_VERSION) return 8;
  if (Object.values(books).some(book => /\.(?:mobi|azw3)$/i.test(book.metadata.value.fileName))) return 7;
  if (Object.values(books).some(book => Object.values(book.notes).some(annotation =>
    annotation.versions.some(({ value }) => value.content.trim() === "" || value.style !== undefined || value.color !== undefined)))) return 6;
  if (Object.values(books).some(book => /\.fb2$/i.test(book.metadata.value.fileName))) return 5;
  return Object.values(books).some(book => /\.(?:txt|cbz|zip)$/i.test(book.metadata.value.fileName)) ? 4 : 3;
}
