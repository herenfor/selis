import { describe, expect, it, vi } from "vitest";
import { BOOK_CONTENT_CONSENT_VERSION, bookContentPreferenceStore } from "./bookContentPreferences";

const HASH = "a".repeat(64);
const KEY = `epub-reader:book-content-permissions:${HASH}`;
const { read: readBookContentDefaults, write: writeBookContentDefaults } = bookContentPreferenceStore(HASH);

function storage(initial?: string) {
  const values = new Map<string, string>();
  if (initial !== undefined) values.set(KEY, initial);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  return values;
}

describe("book content permission memory", () => {
  it("defaults to off when nothing was remembered", () => {
    storage();
    expect(readBookContentDefaults()).toEqual({ networkEnabled: false, javascriptEnabled: false });
  });

  it("round-trips the last choice", () => {
    storage();
    writeBookContentDefaults({ networkEnabled: true, javascriptEnabled: true });
    expect(readBookContentDefaults()).toEqual({ networkEnabled: true, javascriptEnabled: true });
    writeBookContentDefaults({ networkEnabled: true, javascriptEnabled: false });
    expect(readBookContentDefaults()).toEqual({ networkEnabled: true, javascriptEnabled: false });
  });

  it("stamps the current consent version when writing", () => {
    const values = storage();
    writeBookContentDefaults({ networkEnabled: true, javascriptEnabled: false });
    expect(JSON.parse(values.get(KEY)!)).toEqual({
      consentVersion: BOOK_CONTENT_CONSENT_VERSION,
      networkEnabled: true,
      javascriptEnabled: false,
    });
  });

  it("treats a choice saved before the consent dialog as unconfirmed", () => {
    storage(JSON.stringify({ networkEnabled: true, javascriptEnabled: true }));
    expect(readBookContentDefaults()).toEqual({ networkEnabled: false, javascriptEnabled: false });
  });

  it("treats an older consent version as unconfirmed", () => {
    storage(JSON.stringify({
      consentVersion: BOOK_CONTENT_CONSENT_VERSION - 1,
      networkEnabled: true,
      javascriptEnabled: true,
    }));
    expect(readBookContentDefaults()).toEqual({ networkEnabled: false, javascriptEnabled: false });
  });

  it("keeps a choice saved under the current consent version", () => {
    storage(JSON.stringify({
      consentVersion: BOOK_CONTENT_CONSENT_VERSION,
      networkEnabled: true,
      javascriptEnabled: false,
    }));
    expect(readBookContentDefaults()).toEqual({ networkEnabled: true, javascriptEnabled: false });
  });

  it("falls back to off for malformed or non-boolean storage", () => {
    storage("{not json");
    expect(readBookContentDefaults()).toEqual({ networkEnabled: false, javascriptEnabled: false });
    storage(JSON.stringify({
      consentVersion: BOOK_CONTENT_CONSENT_VERSION,
      networkEnabled: "yes",
      javascriptEnabled: 1,
    }));
    expect(readBookContentDefaults()).toEqual({ networkEnabled: false, javascriptEnabled: false });
  });
});
