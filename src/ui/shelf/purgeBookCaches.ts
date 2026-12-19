import { bookCatalogStore } from "./bookCatalogStore";
import { readLetterState, withoutAnnualChoices, writeLetterState } from "../readingLetter/letterSchedule";
import { purgeReadingLog, READING_BOOKS_PURGED } from "../readingLetter/readingLogStore";
import { purgeByokAiBookCache } from "../../features/byok-ai/recapCache";

export async function purgeBookCaches(bookHashes: readonly string[]): Promise<void> {
  if (!bookHashes.length) return;
  const hashes = new Set(bookHashes);
  bookCatalogStore.purgeWeb(hashes);
  purgeByokAiBookCache(bookHashes);
  if (typeof window !== "undefined") {
    writeLetterState(withoutAnnualChoices(readLetterState(), hashes));
    window.dispatchEvent(new CustomEvent(READING_BOOKS_PURGED, { detail: hashes }));
  }
  await purgeReadingLog(hashes);
}
