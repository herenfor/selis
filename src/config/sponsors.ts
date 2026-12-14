import bundledSnapshot from "./sponsors.json";

/** Static Afdian credits. Only the sync script consults payment history or the clock. */
export const AFDIAN_SPONSOR_URL = "https://afdian.com/a/herenfor";
export const GITHUB_SPONSORS_ROSTER_URL = "https://github.com/herenfor/selis/blob/main/SPONSORS.md";
export const FEATURED_SPONSOR_THRESHOLD_CNY = 88;
export const PATRON_SPONSOR_THRESHOLD_CNY = 20;
export const SUPPORTER_SPONSOR_THRESHOLD_CNY = 5;

export type SponsorTier = "title" | "featured" | "patron" | "supporter";

export interface SponsorRecord {
  readonly id: string;
  readonly name: string;
  /** Permanent GitHub credit. */
  readonly tier: SponsorTier;
  readonly lastSponsoredAt: string;
  /** Frozen at sync: null has expired, absent means a legacy record. */
  readonly readerTier?: SponsorTier | null;
  readonly note?: string;
  readonly url?: string;
  readonly featuredYears?: readonly number[];
}

export interface SponsorsSnapshot {
  readonly schemaVersion: 1;
  readonly syncedOn: string | null;
  readonly featuredThresholdCny: number;
  readonly sponsors: readonly SponsorRecord[];
}

const SPONSOR_TIERS: readonly SponsorTier[] = ["title", "featured", "patron", "supporter"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTier(value: unknown): value is SponsorTier {
  return typeof value === "string" && (SPONSOR_TIERS as readonly string[]).includes(value);
}

function isFeaturedTier(tier: SponsorTier | null | undefined): boolean {
  return tier === "title" || tier === "featured";
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function singleLineNote(value: unknown): string {
  const line = typeof value === "string" ? value.replace(/[\s\p{Cc}]+/gu, " ").trim() : "";
  return [...line].slice(0, 40).join("").trimEnd();
}

function sponsorUrl(value: unknown): string | null {
  const candidate = nonEmptyString(value);
  if (!candidate || candidate.length > 200 || !/^https:\/\//iu.test(candidate) || /\p{Cc}/u.test(candidate)) return null;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === "https:" && parsed.hostname ? candidate : null;
  } catch {
    return null;
  }
}

export function formatSponsorUrlLabel(url: string): string {
  return url.replace(/^https:\/\//iu, "").replace(/\/+$/u, "");
}

/** YYYY-MM-DD only: a snapshot date, never a free-form label. */
function syncedOnDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const date = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date) || !Number.isFinite(Date.parse(date))) return null;
  return new Date(date).toISOString().startsWith(date) ? date : null;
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
  const lastSponsoredAt = nonEmptyString(value.lastSponsoredAt);
  if (!id || !name || !lastSponsoredAt || !Number.isFinite(Date.parse(lastSponsoredAt))) return null;
  const tier = isTier(value.tier) ? value.tier : "supporter";
  const readerTier = value.readerTier === null || isTier(value.readerTier) ? value.readerTier : undefined;
  const canLink = isFeaturedTier(tier) || isFeaturedTier(readerTier);
  const note = canLink || tier === "patron" || readerTier === "patron" ? singleLineNote(value.note) : "";
  const url = canLink ? sponsorUrl(value.url) : null;
  const featuredYears = validYears(value.featuredYears);
  return {
    id, name, tier, lastSponsoredAt,
    ...(readerTier !== undefined && { readerTier }),
    ...(note && { note }),
    ...(url && { url }),
    ...(featuredYears && { featuredYears }),
  };
}

/** Keep the bundled JSON boundary in step with scripts/sync-sponsors.mjs. */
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
  readonly patrons: readonly SponsorRecord[];
  readonly supporters: readonly SponsorRecord[];
}

export function resolveReaderTier(sponsor: SponsorRecord): SponsorTier | null {
  return sponsor.readerTier === undefined ? sponsor.tier : sponsor.readerTier;
}

export function selectSponsorsForCredits(snapshot: SponsorsSnapshot): SponsorCredits {
  const featured: SponsorRecord[] = [];
  const patrons: SponsorRecord[] = [];
  const supporters: SponsorRecord[] = [];
  for (const sponsor of snapshot.sponsors) {
    const tier = resolveReaderTier(sponsor);
    if (isFeaturedTier(tier)) featured.push(sponsor);
    else if (tier === "patron") patrons.push(sponsor);
    else if (tier === "supporter") supporters.push(sponsor);
  }
  featured.sort(compareSponsorsNewestFirst);
  patrons.sort(compareSponsorsNewestFirst);
  supporters.sort(compareSponsorsNewestFirst);
  return { featured, patrons, supporters };
}

/** Only legacy snapshots use calendar years. Rolling credits never age on the device. */
export function selectCurrentYearFeaturedSponsors(snapshot: SponsorsSnapshot, year?: number): readonly SponsorRecord[] {
  return snapshot.sponsors.filter((sponsor) => {
    if (sponsor.readerTier !== undefined) return isFeaturedTier(sponsor.readerTier);
    return year !== undefined && Number.isInteger(year) && isFeaturedTier(sponsor.tier) && sponsor.featuredYears?.includes(year);
  }).sort(compareSponsorsNewestFirst);
}

export function snapshotDisplayYear(snapshot: SponsorsSnapshot, fallbackYear: number): number {
  const year = Number(snapshot.syncedOn?.match(/^\d{4}(?!\d)/u)?.[0]);
  return year >= 1970 && year <= 9999 ? year : fallbackYear;
}

export const BUNDLED_SPONSORS_SNAPSHOT: SponsorsSnapshot = parseSponsorsSnapshot(bundledSnapshot);
