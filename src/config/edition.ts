/**
 * The application edition is injected by Vite as a build-time literal.
 * Core is the only supported edition.
 */
import type { AppEdition } from "./editionValue";

export type { AppEdition } from "./editionValue";
export { APP_PRODUCT_NAME, normalizeAppEdition } from "./editionValue";

declare const __APP_EDITION__: AppEdition;

export const APP_EDITION: AppEdition = __APP_EDITION__;
