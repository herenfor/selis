import { createVersionedConsentStore } from "./versionedConsent";

// Remembers the reader's last choice for the two book-content grants. The live
// grants stay with the open book (see useBookContentPermissions); this only
// seeds the next book, so enabling networking or JavaScript once is enough.
// Device-local: kept out of ReaderSettings and portable archives.
//
// Bump this version only when the warning or the permission model changes
// materially (for example allowing plain-HTTP images or broader script
// access), never for an ordinary app release: a bump makes every reader agree
// again. Records written before the dialog existed have no version, so they
// read as unconfirmed once and the reader has to turn the switch on again.
export const BOOK_CONTENT_CONSENT_VERSION = 1;

export type BookContentDefaults = {
  networkEnabled: boolean;
  javascriptEnabled: boolean;
};

const store = createVersionedConsentStore<BookContentDefaults>({
  key: "epub-reader:book-content-permissions",
  version: BOOK_CONTENT_CONSENT_VERSION,
  defaults: { networkEnabled: false, javascriptEnabled: false },
});

export function readBookContentDefaults(): BookContentDefaults {
  return store.read();
}

export function writeBookContentDefaults(defaults: BookContentDefaults): void {
  store.write(defaults);
}
