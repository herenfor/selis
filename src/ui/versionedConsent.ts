/**
 * Device-local boolean preferences that only count after the reader agreed to
 * the current consent text. The stored record carries a consent version: a
 * record without it, or with another version, reads as unconfirmed (the
 * defaults) until the reader agrees again. Bump the version only when the
 * warning or the permission model changes materially, never for an ordinary
 * app release; a bump makes every reader confirm again.
 *
 * One store owns one localStorage key and knows nothing about React or the
 * setting it backs, so future consent-gated switches can reuse it.
 *
 * @example
 * const store = createVersionedConsentStore({
 *   key: "epub-reader:example",
 *   version: 1,
 *   defaults: { enabled: false },
 * });
 * store.write({ enabled: true });
 * store.read(); // { enabled: true }
 */

export type VersionedConsentValues = Record<string, boolean>;

export interface VersionedConsentStore<T extends VersionedConsentValues> {
  /** Current values; a missing or stale record reads as the defaults. */
  read(): T;
  /** Stores the values together with the current consent version. */
  write(values: T): void;
}

export interface VersionedConsentOptions<T extends VersionedConsentValues> {
  key: string;
  version: number;
  /** Source of the grant keys and the fallback for missing/invalid fields. */
  defaults: T;
}

export function createVersionedConsentStore<T extends VersionedConsentValues>(
  options: VersionedConsentOptions<T>,
): VersionedConsentStore<T> {
  const { key, version, defaults } = options;
  const fields = Object.keys(defaults) as Array<keyof T & string>;

  return {
    read(): T {
      const values = { ...defaults } as T;
      try {
        const raw = localStorage.getItem(key);
        if (!raw) return values;
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== "object") return values;
        const record = parsed as Record<string, unknown>;
        // A record from before the dialog (or from an older warning) is not
        // consent for the current text.
        if (record.consentVersion !== version) return values;
        for (const field of fields) {
          const stored = record[field];
          if (typeof stored === "boolean") (values as Record<string, boolean>)[field] = stored;
        }
        return values;
      } catch {
        return values;
      }
    },

    write(values: T): void {
      try {
        const record: Record<string, boolean | number> = { consentVersion: version };
        for (const field of fields) record[field] = values[field];
        localStorage.setItem(key, JSON.stringify(record));
      } catch {
        /* Storage unavailable: the caller still applies the choice to the open session. */
      }
    },
  };
}
