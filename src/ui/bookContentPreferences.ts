import { createVersionedConsentStore } from "./versionedConsent";

// Device-local consent, never seeded from the old global key or backed up.
export const BOOK_CONTENT_CONSENT_VERSION = 1;

export type BookContentGrants = {
  networkEnabled: boolean;
  javascriptEnabled: boolean;
};

export function bookContentPreferenceStore(contentHash: string) {
  return createVersionedConsentStore<BookContentGrants>({
    key: `epub-reader:book-content-permissions:${contentHash}`,
    version: BOOK_CONTENT_CONSENT_VERSION,
    defaults: { networkEnabled: false, javascriptEnabled: false },
  });
}
