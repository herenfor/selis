import { describe, expect, test } from "vitest";
import { emptyOrganization } from "../../ui/libraryOrganization";
import { annotationFromInitialStamp, legacyLocatorFromReadingFields, upgradeLegacyLocator, versionFromInitialStamp } from "./legacy";
import { maximumPortableStateReceivedCounter, mergePortableBook, mergePortableState, mergeRegister } from "./merge";
import { parseLocator, parseNoteValue, parsePortableStateV3, parseProgressValue, tryParsePortableStateV3 } from "./parser";
import { mergeVersions, visibleVersions, writeObserved } from "./portable-register-core";
import { nextLocalCounter } from "./portable-write-core";
import type { BookmarkValue, PortableStateV3, ProgressValue } from "./portable-state-types";

const A = "00000000-0000-4000-8000-000000000001";
const B = "00000000-0000-4000-8000-000000000002";
const HASH = "a".repeat(64);
const stamp = (deviceId: string, counter: number) => ({ deviceId, counter });

const locator = {
  locatorVersion: 1 as const,
  chapterPath: "OEBPS/chapter-1.xhtml",
  spineIndexHint: 0,
  target: { kind: "text" as const, textProfile: "visible-codepoints-no-whitespace-v1" as const, offset: 12, snippet: "hello" },
};

function progressVersion(stampValue: ReturnType<typeof stamp>, offset: number, updatedAtMs: number) {
  return versionFromInitialStamp<ProgressValue>(stampValue, {
    locator: { ...locator, target: { ...locator.target, offset } },
    progressPctHint: 10,
  }, updatedAtMs);
}

function fixture(): PortableStateV3 {
  return {
    schemaVersion: 3,
    books: {
      [HASH]: {
        metadata: { value: { title: "Book", creator: "Author", fileName: "book.epub", addedAtMs: 1 }, stamp: stamp(A, 1) },
        progress: { versions: [progressVersion(stamp(A, 2), 10, 100)] },
        bookmarks: {},
        notes: {},
      },
    },
    organization: emptyOrganization(),
  };
}

describe("portable state parser", () => {
  test("reused stamps with distinct clocks converge regardless of merge order", () => {
    const C = "00000000-0000-4000-8000-000000000003";
    const short = { stamp: stamp(A, 5), clock: { [A]: 5 }, value: "newer payload", updatedAtMs: 10 };
    const long = { stamp: stamp(A, 5), clock: { [A]: 5, [B]: 2 }, value: "longer context", updatedAtMs: 5 };
    const later = { stamp: stamp(C, 6), clock: { [A]: 5, [C]: 6 }, value: "later event", updatedAtMs: 15 };
    const inputs = [[short], [long], [later]];
    for (const [i, j, k] of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
      expect(mergeVersions(mergeVersions(inputs[i], inputs[j]), inputs[k])).toEqual([long, later]);
    }
    expect(visibleVersions(mergeVersions([short], [long]))).toEqual([long]);
  });

  test("parses the frozen v3 wire and preserves explicit null progress", () => {
    const parsed = parsePortableStateV3(fixture());
    expect(parsed.books[HASH].progress.versions).toHaveLength(1);
    const reset: PortableStateV3 = {
      ...fixture(),
      books: {
        [HASH]: {
          ...fixture().books[HASH],
          progress: { versions: [progressVersion(stamp(A, 3), 99, 101)] },
        },
      },
    };
    const withNull = {
      ...reset,
      books: {
        [HASH]: {
          ...reset.books[HASH],
          progress: { versions: [{ ...reset.books[HASH].progress.versions[0], value: null }] },
        },
      },
    };
    expect(parsePortableStateV3(withNull).books[HASH].progress.versions[0].value).toBeNull();
  });

  test("rejects unknown fields, missing null rules and non-canonical UUIDs", () => {
    const extra = { ...fixture(), extra: true };
    expect(tryParsePortableStateV3(extra).errors[0]).toMatchObject({ code: "unknown-field" });
    expect(tryParsePortableStateV3(extra, { unknownFields: "ignore" }).state).not.toBeNull();
    expect(() => parseLocator({ locatorVersion: 0, spineIndex: 0, pageHint: 0, anchorIndex: null, anchorRatio: null, anchorTextOffset: null, anchorTextSnippet: null, mediaAnchor: null, extra: 1 })).toThrow(/unknown field/);
    const nestedExtra = fixture();
    const nestedRaw = { ...nestedExtra, books: { ...nestedExtra.books } };
    const nestedBook = nestedRaw.books[HASH];
    nestedRaw.books[HASH] = {
      ...nestedBook,
      progress: { ...nestedBook.progress, extra: true },
    } as unknown as typeof nestedBook;
    expect(tryParsePortableStateV3(nestedRaw, { unknownFields: "ignore" }).state).not.toBeNull();
    const badClock = fixture();
    const version = badClock.books[HASH].progress.versions[0];
    const invalid = {
      ...badClock,
      books: {
        [HASH]: {
          ...badClock.books[HASH],
          progress: { versions: [{ ...version, stamp: stamp("not-a-uuid", 2) }] },
        },
      },
    };
    expect(tryParsePortableStateV3(invalid).errors.some((issue) => issue.code === "invalid-stamp")).toBe(true);
  });

  test("a legacy locator preserves old fields until a book can resolve it", () => {
    const legacy = legacyLocatorFromReadingFields({
      spineIndex: 4,
      page: 9,
      anchorIndex: 2,
      anchorRatio: 0.25,
      anchorTextOffset: null,
      anchorTextSnippet: null,
      mediaAnchor: { index: 1, tag: "img", signature: "figure-1", ratio: 0.4 },
    });
    expect(legacy).toMatchObject({ locatorVersion: 0, spineIndex: 4, pageHint: 9, anchorIndex: 2, anchorRatio: 0.25 });
    expect(upgradeLegacyLocator(legacy, "OEBPS/ch.xhtml")).toMatchObject({
      locatorVersion: 1,
      chapterPath: "OEBPS/ch.xhtml",
      target: { kind: "media", signature: "figure-1", tag: "img" },
    });
    const unresolved = upgradeLegacyLocator({ ...legacy, mediaAnchor: { index: 1, tag: "figure", signature: "x", ratio: 0.4 } }, "OEBPS/ch.xhtml");
    expect(unresolved).toBeNull();
  });

  test("merge keeps concurrent progress branches and tombstone clocks stay visible to allocation", () => {
    const initial = writeObserved([], [], stamp(A, 1), { locator: locator, progressPctHint: 1 }, 1);
    const left = writeObserved(initial, initial, stamp(A, 2), { locator: locator, progressPctHint: 2 }, 2);
    const right = writeObserved(initial, initial, stamp(B, 2), { locator: locator, progressPctHint: 3 }, 3);
    const localBook = fixture().books[HASH];
    const merged = mergePortableBook({ ...localBook, progress: { versions: left } }, { ...localBook, progress: { versions: right } });
    expect(merged.progress.versions).toHaveLength(2);

    const tombstoned: PortableStateV3 = {
      ...fixture(),
      books: {
        [HASH]: {
          ...fixture().books[HASH],
          notes: {
            "note-1": annotationFromInitialStamp(stamp(B, 80), {
              chapterPath: "OEBPS/ch.xhtml",
              spineIndexHint: 0,
              textProfile: "visible-codepoints-no-whitespace-v1",
              startTextOffset: 0,
              endTextOffset: 5,
              startTextSnippet: "hello",
              endTextSnippet: "world",
              selectedText: "hello",
              content: "note",
              createdAtMs: 1,
            }, 1),
          },
        },
      },
    };
    const withTombstone = {
      ...tombstoned,
      books: {
        [HASH]: {
          ...tombstoned.books[HASH],
          notes: { "note-1": { versions: [], deleted: stamp(A, 90) } },
        },
      },
    };
    expect(maximumPortableStateReceivedCounter(withTombstone)).toBe(90);

    const remoteFolder = "00000000-0000-4000-8000-0000000000aa";
    const withParentClock: PortableStateV3 = {
      ...fixture(),
      organization: {
        schemaVersion: 2,
        folders: {
          [remoteFolder]: {
            name: { value: "已删夹", stamp: stamp(A, 1) },
            parentId: { value: null, stamp: stamp(B, 100) },
            deleted: stamp(A, 2),
          },
        },
        books: {},
      },
    };
    expect(maximumPortableStateReceivedCounter(withParentClock)).toBe(100);
    expect(nextLocalCounter(0, maximumPortableStateReceivedCounter(withParentClock))).toBe(101);
    expect(mergeRegister({ value: 1, stamp: stamp(A, 2) }, { value: 1, stamp: stamp(B, 3) })).toMatchObject({ stamp: stamp(B, 3) });
    expect(mergeRegister({ value: 1, stamp: stamp(A, 2) }, { value: 2, stamp: stamp(A, 2) }).value).toBe(2);
  });

  test("preferences use explicit whitelisted ranges", () => {
    const preferences = { theme: "sepia", fontSizePx: 18, lineHeight: 2.4, fontWeight: 700, letterSpacingPx: 8, wordSpacingPx: 16 };
    const parsed = parsePortableStateV3({
      ...fixture(),
      preferences,
    });
    expect(parsed.preferences).toEqual(preferences);
    for (const bad of [{ fontSizePx: 100 }, { lineHeight: 1.1 }, { fontWeight: 350 }, { fontWeight: 800 }, { letterSpacingPx: 9 }, { wordSpacingPx: 17 }]) {
      const invalid = tryParsePortableStateV3({ ...fixture(), preferences: bad });
      expect(invalid.state).toBeNull();
      expect(invalid.errors.some((issue) => issue.code === "invalid-preference")).toBe(true);
    }
  });

  test("progress hints round inside the supported range", () => {
    for (const [raw, rounded] of [[0, 0], [42.5, 43], [99.9, 100], [100, 100]]) {
      expect(parseProgressValue({ locator, progressPctHint: raw })?.progressPctHint).toBe(rounded);
    }
    for (const raw of [-0.1, 100.1]) {
      expect(() => parseProgressValue({ locator, progressPctHint: raw })).toThrow();
    }
  });

  test("note values keep the existing code-point range and limits", () => {
    const note = parseNoteValue({
      chapterPath: "OEBPS/ch1.xhtml",
      spineIndexHint: 1,
      textProfile: "visible-codepoints-no-whitespace-v1",
      startTextOffset: 2,
      endTextOffset: 7,
      startTextSnippet: "hello",
      endTextSnippet: "world",
      selectedText: "hello",
      content: "note body",
      createdAtMs: 10,
    });
    expect(note.endTextOffset - note.startTextOffset).toBe(5);
    expect(() => parseNoteValue({
      ...note,
      selectedText: "hello",
      endTextOffset: 8,
    })).toThrow(/selectedText/);
  });

  test("note highlight style, color and empty content follow the frozen contract", () => {
    const base = {
      chapterPath: "OEBPS/ch1.xhtml",
      spineIndexHint: 1,
      textProfile: "visible-codepoints-no-whitespace-v1" as const,
      startTextOffset: 2,
      endTextOffset: 7,
      startTextSnippet: "hello",
      endTextSnippet: "world",
      selectedText: "hello",
      content: "note body",
      createdAtMs: 10,
    };
    const old = parseNoteValue(base);
    expect(old).toEqual(base);
    expect("style" in old).toBe(false);
    expect("color" in old).toBe(false);

    expect(parseNoteValue({ ...base, content: "  \n ", style: "squiggly", color: "#AABBCC" }))
      .toMatchObject({ content: "", style: "squiggly", color: "#aabbcc" });
    expect(parseNoteValue({ ...base, content: "", style: "highlight" }))
      .toMatchObject({ content: "", style: "highlight" });
    expect(parseNoteValue({ ...base, content: "", color: "violet" }))
      .toMatchObject({ content: "", color: "violet" });
    for (const color of ["red", "yellow", "green", "blue", "violet", "#010203"]) {
      expect(parseNoteValue({ ...base, style: "underline", color }).color).toBe(color);
    }

    expect(() => parseNoteValue({ ...base, style: "wavy" })).toThrow(/style/);
    expect(() => parseNoteValue({ ...base, color: "pink" })).toThrow(/color/);
    expect(() => parseNoteValue({ ...base, color: "#12345" })).toThrow(/color/);
    expect(() => parseNoteValue({ ...base, content: "x".repeat(10001) })).toThrow(/content/);
  });

  test("bookmark conversion preserves old id, created time and locator fields", () => {
    const sourceVersion = annotationFromInitialStamp<BookmarkValue>(stamp(A, 7), {
      locator: legacyLocatorFromReadingFields({ spineIndex: 3, page: 4, anchorIndex: null, anchorRatio: null, anchorTextOffset: 5, anchorTextSnippet: "ab" }),
      text: "old bookmark",
      createdAtMs: 1234,
    }, 1234);
    expect(Object.keys(sourceVersion)[0]).toBe("versions");
    expect(sourceVersion.versions[0].updatedAtMs).toBe(1234);
    expect(sourceVersion.versions[0].value.createdAtMs).toBe(1234);
    expect(sourceVersion.versions[0].value.locator).toMatchObject({ locatorVersion: 0, spineIndex: 3, pageHint: 4 });
  });

  test("v10 parses and merges per-device readingActivity G-Counter and custom shelves", () => {
    const shelfId = "00000000-0000-4000-8000-000000000090";
    const stateA: PortableStateV3 = {
      ...fixture(),
      schemaVersion: 10,
      organization: {
        schemaVersion: 3,
        folders: {},
        books: {},
        shelves: {
          [shelfId]: {
            name: { value: "名著", stamp: stamp(A, 4) },
            kind: { value: "manual", stamp: stamp(A, 4) },
            createdAtMs: 1000,
            books: { [HASH]: { value: true, stamp: stamp(A, 5) } },
          },
        },
      },
      readingActivity: {
        [A]: {
          "2026-10-12": {
            [HASH]: { seconds: 120, hours: { "21": 120 }, firstMinute: 1260, lastMinute: 1262 },
          },
        },
      },
    };
    const stateB: PortableStateV3 = {
      ...fixture(),
      schemaVersion: 10,
      readingActivity: {
        [A]: {
          "2026-10-12": {
            [HASH]: { seconds: 180, hours: { "21": 180 }, firstMinute: 1258, lastMinute: 1263 },
          },
        },
        [B]: {
          "2026-10-12": {
            [HASH]: { seconds: 90, hours: { "22": 90 }, firstMinute: 1320, lastMinute: 1322 },
          },
        },
      },
    };

    const parsedA = parsePortableStateV3(stateA);
    expect(parsedA.schemaVersion).toBe(10);
    expect(maximumPortableStateReceivedCounter(parsedA)).toBe(5);

    const ab = mergePortableState(parsedA, parsePortableStateV3(stateB));
    const ba = mergePortableState(parsePortableStateV3(stateB), parsedA);
    expect(ab).toEqual(ba);
    expect(ab.schemaVersion).toBe(12);
    expect(ab.readingActivity?.[A]?.["2026-10-12"]?.[HASH]).toEqual({
      seconds: 180,
      hours: { "21": 180 },
      firstMinute: 1258,
      lastMinute: 1263,
    });
    expect(ab.readingActivity?.[B]?.["2026-10-12"]?.[HASH]?.seconds).toBe(90);

    // v9 must reject readingActivity or custom shelves.
    expect(() => parsePortableStateV3({ ...stateA, schemaVersion: 9 })).toThrow(/schemaVersion 10/);
    expect(() => parsePortableStateV3({ ...stateB, schemaVersion: 9 })).toThrow(/schemaVersion 10/);
  });

  test("v12 gates custom-shelf folders/bookFolders, rejects future v13, and advances the Lamport clock", () => {
    const shelfId = "00000000-0000-4000-8000-000000000091";
    const folderA = "00000000-0000-4000-8000-000000000092";
    const folderB = "00000000-0000-4000-8000-000000000093";
    const v12State: PortableStateV3 = {
      ...fixture(),
      schemaVersion: 12,
      organization: {
        schemaVersion: 4,
        folders: {},
        books: {},
        shelves: {
          [shelfId]: {
            name: { value: "专题", stamp: stamp(A, 4) },
            kind: { value: "manual", stamp: stamp(A, 4) },
            createdAtMs: 1000,
            folders: {
              [folderA]: {
                name: { value: "子夹A", stamp: stamp(A, 50) },
                parentId: { value: null, stamp: stamp(B, 75) },
              },
              [folderB]: {
                name: { value: "已删夹", stamp: stamp(A, 10) },
                deleted: stamp(B, 120),
              },
            },
            bookFolders: {
              [HASH]: { value: folderA, stamp: stamp(B, 150) },
            },
          },
        },
      },
    };

    const parsed = parsePortableStateV3(v12State);
    expect(parsed.schemaVersion).toBe(12);
    expect(parsed.organization.schemaVersion).toBe(4);
    expect(maximumPortableStateReceivedCounter(parsed)).toBe(150);
    expect(nextLocalCounter(0, maximumPortableStateReceivedCounter(parsed))).toBe(151);

    // Also verify deleted and parentId stamps on shelf.folders advance the clock when highest.
    const deletedHighest: PortableStateV3 = {
      ...v12State,
      organization: {
        ...v12State.organization,
        shelves: {
          [shelfId]: {
            ...v12State.organization.shelves![shelfId],
            bookFolders: { [HASH]: { value: folderA, stamp: stamp(B, 40) } },
          },
        },
      },
    };
    expect(maximumPortableStateReceivedCounter(deletedHighest)).toBe(120);

    // Older portable schema versions (< 12) must reject custom-shelf folders/bookFolders.
    for (const oldVer of [10, 11]) {
      expect(() => parsePortableStateV3({ ...v12State, schemaVersion: oldVer })).toThrow(/schemaVersion 12/);
    }
    // Older org v3 must reject custom-shelf folders/bookFolders even inside portable v12.
    expect(() => parsePortableStateV3({
      ...v12State,
      organization: { ...v12State.organization, schemaVersion: 3 },
    })).toThrow();
    // Future portable schemaVersion > 12 is rejected.
    expect(() => parsePortableStateV3({ ...v12State, schemaVersion: 13 })).toThrow(/3\.\.12/);
  });
});
