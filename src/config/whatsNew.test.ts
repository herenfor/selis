import { describe, expect, it } from "vitest";
import { findReleaseNote, type ReleaseNote } from "./releaseNotes";
import {
  STORAGE_KEY,
  readStoredWhatsNewVersion,
  resolveWhatsNewDecision,
  writeStoredWhatsNewVersion,
} from "./whatsNew";

const releasedNote = findReleaseNote("0.4.16") as ReleaseNote;
const developmentNote: ReleaseNote = { version: "0.5.0", status: "development", items: [] };

function memoryStorage(initial: string | null = null) {
  const values = new Map<string, string>();
  if (initial !== null) values.set(STORAGE_KEY, initial);
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

describe("what's new decision", () => {
  it("requires a released note", () => {
    expect(resolveWhatsNewDecision({ currentVersion: "0.5.0" })).toEqual({ show: false });
    expect(resolveWhatsNewDecision({ currentVersion: "0.5.0", releaseNote: developmentNote })).toEqual({ show: false });
    expect(resolveWhatsNewDecision({ currentVersion: "0.4.16", releaseNote: releasedNote }))
      .toEqual({ show: true, kind: "welcome" });
  });

  it("welcomes a first launch and updates an existing install", () => {
    expect(resolveWhatsNewDecision({
      currentVersion: "0.4.16",
      releaseNote: releasedNote,
    })).toEqual({ show: true, kind: "welcome" });

    expect(resolveWhatsNewDecision({
      currentVersion: "0.4.16",
      releaseNote: releasedNote,
      previousLaunchedVersion: "0.4.14",
    })).toEqual({ show: true, kind: "updated", fromVersion: "0.4.14" });

    expect(resolveWhatsNewDecision({
      currentVersion: "v0.4.16",
      releaseNote: releasedNote,
      previousLaunchedVersion: "0.4.14",
    })).toEqual({ show: true, kind: "updated", fromVersion: "0.4.14" });
  });

  it("never reopens a version already acknowledged", () => {
    expect(resolveWhatsNewDecision({
      currentVersion: "0.4.16",
      releaseNote: releasedNote,
      storedWhatsNewVersion: "0.4.16",
      previousLaunchedVersion: "0.4.14",
    })).toEqual({ show: false });

    expect(resolveWhatsNewDecision({
      currentVersion: "0.4.16",
      releaseNote: releasedNote,
      storedWhatsNewVersion: "0.4.17",
    })).toEqual({ show: false });
  });

  it("uses the acknowledged version first, then the last launched version", () => {
    // Never dismissed 0.4.15's card, then opened 0.4.16 right after launching 0.4.16 once.
    expect(resolveWhatsNewDecision({
      currentVersion: "0.4.16",
      releaseNote: releasedNote,
      storedWhatsNewVersion: "0.4.14",
      previousLaunchedVersion: "0.4.16",
    })).toEqual({ show: true, kind: "updated", fromVersion: "0.4.14" });

    // A fresh marker of the running version suppresses the previous launch hint.
    expect(resolveWhatsNewDecision({
      currentVersion: "0.4.16",
      releaseNote: releasedNote,
      storedWhatsNewVersion: "0.4.16",
      previousLaunchedVersion: "0.4.10",
    })).toEqual({ show: false });

    // No marker and the same version launched twice: nothing to announce.
    expect(resolveWhatsNewDecision({
      currentVersion: "0.4.16",
      releaseNote: releasedNote,
      previousLaunchedVersion: "0.4.16",
    })).toEqual({ show: false });
  });

  it("ignores unusable version strings instead of throwing", () => {
    expect(resolveWhatsNewDecision({
      currentVersion: "not-a-version",
      releaseNote: releasedNote,
      previousLaunchedVersion: "0.4.14",
    })).toEqual({ show: false });
    expect(resolveWhatsNewDecision({
      currentVersion: "0.4.16",
      releaseNote: releasedNote,
      storedWhatsNewVersion: "  ",
      previousLaunchedVersion: "  ",
    })).toEqual({ show: true, kind: "welcome" });
  });
});

describe("what's new storage", () => {
  it("uses the documented device key", () => {
    expect(STORAGE_KEY).toBe("epub-reader:whats-new-v1");
  });

  it("reads and writes the acknowledged version safely", () => {
    const storage = memoryStorage();
    expect(readStoredWhatsNewVersion(storage)).toBeUndefined();
    expect(writeStoredWhatsNewVersion("v0.4.16", storage)).toBe(true);
    expect(storage.values.get(STORAGE_KEY)).toBe("0.4.16");
    expect(readStoredWhatsNewVersion(storage)).toBe("0.4.16");
    expect(writeStoredWhatsNewVersion("   ", storage)).toBe(false);
    expect(storage.values.get(STORAGE_KEY)).toBe("0.4.16");
  });

  it("treats broken storage as absent and a refused write as false", () => {
    const throwingRead = { getItem: () => { throw new Error("blocked"); } };
    expect(readStoredWhatsNewVersion(throwingRead)).toBeUndefined();
    const throwingWrite = {
      getItem: () => null,
      setItem: () => { throw new Error("quota"); },
    };
    expect(writeStoredWhatsNewVersion("0.4.16", throwingWrite)).toBe(false);
    expect(writeStoredWhatsNewVersion("0.4.16", {
      getItem: () => null,
      setItem: () => false,
    })).toBe(false);
    expect(readStoredWhatsNewVersion(memoryStorage("0.4.14"))).toBe("0.4.14");
  });
});
