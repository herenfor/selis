import { describe, expect, it } from "vitest";
import { en, zhTW } from "../ui/localization/catalog";
import { findReleaseNote, RELEASE_NOTES, RELEASES_PAGE_URL } from "./releaseNotes";

describe("release notes", () => {
  it("matches the shipped version with an optional leading v", () => {
    expect(findReleaseNote("0.4.10")).toMatchObject({ version: "0.4.10", status: "released" });
    expect(findReleaseNote("v0.4.10")?.items.length).toBeGreaterThan(0);
  });

  it("does not use other notes for an unknown installed version", () => {
    expect(findReleaseNote("9.9.9")).toBeNull();
    expect(findReleaseNote("0.3.11")).toBeNull();
  });

  it("has English and Traditional Chinese translations for every bundled bullet", () => {
    for (const note of RELEASE_NOTES) {
      for (const { textKey } of note.items) {
        expect(en[textKey]?.trim(), `English: ${textKey}`).toBeTruthy();
        expect(zhTW[textKey]?.trim(), `Traditional Chinese: ${textKey}`).toBeTruthy();
      }
    }
  });

  it("points users at the GitHub releases page", () => {
    expect(RELEASES_PAGE_URL).toBe("https://github.com/herenfor/selis/releases");
  });
});
