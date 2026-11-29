import { afterEach, describe, expect, it, vi } from "vitest";
import { createVersionedConsentStore } from "./versionedConsent";

const KEY = "test:versioned-consent";
const DEFAULTS = { first: false, second: true };

function storage(initial?: string) {
  const values = new Map<string, string>();
  if (initial !== undefined) values.set(KEY, initial);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  return values;
}

function store(version = 2) {
  return createVersionedConsentStore({ key: KEY, version, defaults: DEFAULTS });
}

afterEach(() => vi.unstubAllGlobals());

describe("versioned consent store", () => {
  it("reads the defaults when nothing was stored", () => {
    storage();
    expect(store().read()).toEqual(DEFAULTS);
  });

  it("round-trips the values with the current version", () => {
    const values = storage();
    store().write({ first: true, second: false });
    expect(JSON.parse(values.get(KEY)!)).toEqual({ consentVersion: 2, first: true, second: false });
    expect(store().read()).toEqual({ first: true, second: false });
  });

  it("treats a record without a version as unconfirmed", () => {
    storage(JSON.stringify({ first: true, second: false }));
    expect(store().read()).toEqual(DEFAULTS);
  });

  it("treats another consent version as unconfirmed", () => {
    storage(JSON.stringify({ consentVersion: 1, first: true, second: false }));
    expect(store().read()).toEqual(DEFAULTS);
  });

  it("keeps valid fields and falls back per field for invalid ones", () => {
    storage(JSON.stringify({ consentVersion: 2, first: true, second: "yes" }));
    expect(store().read()).toEqual({ first: true, second: true });
  });

  it("falls back for malformed or non-object storage", () => {
    storage("{not json");
    expect(store().read()).toEqual(DEFAULTS);
    storage("null");
    expect(store().read()).toEqual(DEFAULTS);
  });

  it("returns a fresh object each read", () => {
    storage();
    const first = store().read();
    first.first = true;
    expect(store().read()).toEqual(DEFAULTS);
  });

  it("does not throw when storage is unavailable", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
    });
    expect(store().read()).toEqual(DEFAULTS);
    expect(() => store().write({ first: true, second: false })).not.toThrow();
  });

  it("keeps stores with different keys or versions apart", () => {
    storage();
    const other = createVersionedConsentStore({ key: "test:other", version: 2, defaults: DEFAULTS });
    store().write({ first: true, second: false });
    expect(store().read()).toEqual({ first: true, second: false });
    expect(other.read()).toEqual(DEFAULTS);
  });
});
