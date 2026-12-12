import type { NoteColor, NoteStyle } from "./notes";

/** 目录不超过此数量时默认全部展开，保持小目录原来的体验。 */
export const TOC_EXPAND_ALL_LIMIT = 30;

export interface NoteViewModel {
  id: string;
  content: string;
  selectedText: string;
  chapterTitle: string;
  chapterPath?: string;
  createdAtMs: number;
  updatedAtMs?: number;
  /** Highlight look; both missing on notes made before highlights. */
  style?: NoteStyle;
  color?: NoteColor;
}

export function sortNotesNewestFirst(notes: readonly NoteViewModel[]): NoteViewModel[] {
  return [...notes].sort((a, b) => b.createdAtMs - a.createdAtMs || b.id.localeCompare(a.id));
}

export function limitNotes(
  notes: readonly NoteViewModel[],
  limit: number,
): { items: NoteViewModel[]; limited: boolean } {
  const sorted = sortNotesNewestFirst(notes);
  const safeLimit = Math.max(0, Math.floor(limit));
  return { items: sorted.slice(0, safeLimit), limited: sorted.length > safeLimit };
}
