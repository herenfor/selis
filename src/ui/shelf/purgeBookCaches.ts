import { bookCatalogStore } from "./bookCatalogStore";
import { purgeBooksFromStoredCustomShelves } from "../../features/shelf/customShelves";
import { readLetterState, withoutAnnualChoices, writeLetterState } from "../readingLetter/letterSchedule";
import { purgeReadingLog, READING_BOOKS_PURGED } from "../readingLetter/readingLogStore";

export async function purgeBookCaches(bookHashes: readonly string[]): Promise<void> {
  if (!bookHashes.length) return;
  const hashes = new Set(bookHashes);
  bookCatalogStore.purgeWeb(hashes);
  // ER-0323: a deleted book must not leave a stale hash in a manual custom shelf.
  purgeBooksFromStoredCustomShelves([...hashes]);
  if (typeof window !== "undefined") {
    writeLetterState(withoutAnnualChoices(readLetterState(), hashes));
    window.dispatchEvent(new CustomEvent(READING_BOOKS_PURGED, { detail: hashes }));
  }
  await purgeReadingLog(hashes);
}
