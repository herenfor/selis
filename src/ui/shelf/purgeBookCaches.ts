import { IS_AI_EDITION } from "../../config/edition";
import { bookCatalogStore } from "./bookCatalogStore";
import { readLetterState, withoutAnnualChoices, writeLetterState } from "../readingLetter/letterSchedule";
import { purgeReadingLog, READING_BOOKS_PURGED } from "../readingLetter/readingLogStore";

const purgeAi = import.meta.env.DEV && IS_AI_EDITION ? async (hashes: ReadonlySet<string>) => {
  if (typeof indexedDB === "undefined") return;
  const [companion, semantic] = await Promise.all([
    import("../../features/ai/companion/storage"),
    import("../../features/ai/semantic/browserStore"),
  ]);
  await Promise.all([companion.purgeCompanionBooks(hashes), semantic.purgeSemanticBooks(hashes)]);
} : null;

export async function purgeBookCaches(bookHashes: readonly string[]): Promise<void> {
  if (!bookHashes.length) return;
  const hashes = new Set(bookHashes);
  bookCatalogStore.purgeWeb(hashes);
  if (typeof window !== "undefined") {
    writeLetterState(withoutAnnualChoices(readLetterState(), hashes));
    window.dispatchEvent(new CustomEvent(READING_BOOKS_PURGED, { detail: hashes }));
  }
  await Promise.all([purgeReadingLog(hashes), purgeAi?.(hashes)]);
}
