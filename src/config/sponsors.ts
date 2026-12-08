import bundledSnapshot from "./sponsors.json";

/**
 * Afdian sponsorship credits: one static snapshot bundled with the app and one
 * set of pure selectors shared by the About panel, the What's New dialog and
 * the generated README sponsor wall. The sync script owns src/config/sponsors.json;
 * nothing here performs a network request at runtime.
 */

export const AFDIAN_SPONSOR_URL = "https://afdian.com/a/herenfor";

/** All-time Afdian support at or above this amount is featured. */
export const FEATURED_SPONSOR_THRESHOLD_CNY = 88;

export type SponsorTier = "title" | "featured" | "supporter";

export interface SponsorRecord {
  readonly id: string;
  readonly name: string;
  readonly tier: SponsorTier;
  readonly lastSponsoredAt: string;
  readonly featuredYears?: readonly number[];
}

export interface SponsorsSnapshot {
  readonly schemaVersion: 1;
  readonly syncedOn: string | null;
  readonly featuredThresholdCny: number;
  readonly sponsors: readonly SponsorRecord[];
}

const SPONSOR_TIERS: readonly SponsorTier[] = ["title", "featured", "supporter"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTier(value: unknown): value is SponsorTier {
  return typeof value === "string" && (SPONSOR_TIERS as readonly string[]).includes(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/** A real ISO date string; anything else cannot be ordered and is dropped. */
function isIsoTimestamp(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && Number.isFinite(Date.parse(value));
}

/** YYYY-MM-DD only: a snapshot date, never a free-form label. */
function syncedOnDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const date = value.trim();
  return /^\d{4}-\d{2}-\d{2}$/u.test(date) && Number.isFinite(Date.parse(date)) ? date : null;
}

function validYears(value: unknown): readonly number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const years = new Set<number>();
  for (const entry of value) {
    if (typeof entry === "number" && Number.isInteger(entry) && entry >= 1970 && entry <= 9999) years.add(entry);
  }
  return years.size > 0 ? [...years].sort((left, right) => left - right) : undefined;
}

function parseSponsor(value: unknown): SponsorRecord | null {
  if (!isRecord(value)) return null;
  const id = nonEmptyString(value.id);
  const name = nonEmptyString(value.name);
  const lastSponsoredAt = isIsoTimestamp(value.lastSponsoredAt) ? value.lastSponsoredAt : null;
  if (!id || !name || !lastSponsoredAt) return null;
  const tier: SponsorTier = isTier(value.tier) ? value.tier : "supporter";
  const featuredYears = validYears(value.featuredYears);
  return featuredYears
    ? { id, name, tier, lastSponsoredAt, featuredYears }
    : { id, name, tier, lastSponsoredAt };
}

/**
 * Boundary validation for the bundled JSON (and for anything read back from it).
 * Missing or malformed fields fall back to safe defaults instead of throwing at
 * render time; individual records that cannot be ordered are dropped.
 */
export function parseSponsorsSnapshot(value: unknown): SponsorsSnapshot {
  const input = isRecord(value) ? value : {};
  const threshold = typeof input.featuredThresholdCny === "number"
    && Number.isFinite(input.featuredThresholdCny) && input.featuredThresholdCny >= 0
    ? input.featuredThresholdCny
    : FEATURED_SPONSOR_THRESHOLD_CNY;
  const sponsors: SponsorRecord[] = [];
  const seen = new Set<string>();
  if (Array.isArray(input.sponsors)) {
    for (const candidate of input.sponsors) {
      const sponsor = parseSponsor(candidate);
      if (!sponsor || seen.has(sponsor.id)) continue;
      seen.add(sponsor.id);
      sponsors.push(sponsor);
    }
  }
  return {
    schemaVersion: 1,
    syncedOn: syncedOnDate(input.syncedOn),
    featuredThresholdCny: threshold,
    sponsors,
  };
}

/** Newest first; equal timestamps fall back to the id so the order is stable. */
function compareSponsorsNewestFirst(left: SponsorRecord, right: SponsorRecord): number {
  const delta = Date.parse(right.lastSponsoredAt) - Date.parse(left.lastSponsoredAt);
  if (delta !== 0 && Number.isFinite(delta)) return delta;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

export interface SponsorCredits {
  readonly featured: readonly SponsorRecord[];
  readonly supporters: readonly SponsorRecord[];
}

function isFeaturedTier(sponsor: SponsorRecord): boolean {
  return sponsor.tier === "title" || sponsor.tier === "featured";
}

/** Featured (title + featured) and supporters, each newest first. */
export function selectSponsorsForCredits(snapshot: SponsorsSnapshot): SponsorCredits {
  const featured: SponsorRecord[] = [];
  const supporters: SponsorRecord[] = [];
  const sponsors = Array.isArray(snapshot.sponsors) ? snapshot.sponsors : [];
  for (const sponsor of sponsors) {
    if (isFeaturedTier(sponsor)) featured.push(sponsor);
    else if (sponsor.tier === "supporter") supporters.push(sponsor);
  }
  featured.sort(compareSponsorsNewestFirst);
  supporters.sort(compareSponsorsNewestFirst);
  return { featured, supporters };
}

/** Featured sponsors explicitly credited for `year`, newest first. */
export function selectCurrentYearFeaturedSponsors(snapshot: SponsorsSnapshot, year: number): readonly SponsorRecord[] {
  if (!Number.isInteger(year)) return [];
  const sponsors = Array.isArray(snapshot.sponsors) ? snapshot.sponsors : [];
  return sponsors
    .filter((sponsor) => isFeaturedTier(sponsor) && sponsor.featuredYears?.includes(year) === true)
    .sort(compareSponsorsNewestFirst);
}

/** The snapshot shipped with this build (an empty wall until the first sync). */
export const BUNDLED_SPONSORS_SNAPSHOT: SponsorsSnapshot = parseSponsorsSnapshot(bundledSnapshot);
