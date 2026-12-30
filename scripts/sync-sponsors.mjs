#!/usr/bin/env node
/**
 * Afdian sponsor wall sync.
 *
 * Reads the public sponsor list and the owner's paid orders from the Afdian
 * OpenAPI, writes one privacy-safe snapshot (src/config/sponsors.json), the
 * README SVG (.github/readme/sponsors.svg, capped to the newest slice) and the
 * full honor roll (SPONSORS.md). Raw Afdian user ids, order ids and exact money
 * amounts never leave this process.
 *
 *   node scripts/sync-sponsors.mjs                 # sync + render (needs secrets)
 *   node scripts/sync-sponsors.mjs --render-only   # re-render from the bundled JSON
 *   node scripts/sync-sponsors.mjs --review-remarks # local review only, writes nothing
 *
 * Overrides use the anonymized id written to sponsors.json:
 *   src/config/sponsors-overrides.json
 *   { hiddenIds, renameById, tierOverrides, profilesById, manualSponsors }
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const AFDIAN_API_BASE = "https://afdian.com/api/open";
export const AFDIAN_SPONSOR_URL = "https://afdian.com/a/herenfor";
export const FEATURED_THRESHOLD_CNY = 88;
export const PATRON_THRESHOLD_CNY = 20;
export const SUPPORTER_THRESHOLD_CNY = 5;
export const PAGE_SIZE = 100;
export const SPONSORS_JSON_PATH = "src/config/sponsors.json";
export const SPONSORS_OVERRIDES_PATH = "src/config/sponsors-overrides.json";
export const SPONSORS_SVG_PATH = ".github/readme/sponsors.svg";
export const SPONSORS_MD_PATH = "SPONSORS.md";

/** The README card only shows a recent slice; SPONSORS.md keeps every entry. */
export const SVG_MAX_FEATURED = 12;
export const SVG_MAX_PATRONS = 12;
export const SVG_MAX_SUPPORTERS = 24;

const SCRIPT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TZ_OFFSET_SECONDS = 8 * 60 * 60;
const DAY_SECONDS = 86400;
// Highest first, including the maintainer-assigned title tier.
const TIERS = new Set(["title", "featured", "patron", "supporter"]);

/* ---- Hashing, time and privacy ---- */

export function md5Hex(value) {
  return createHash("md5").update(String(value), "utf8").digest("hex");
}

/** The exact string Afdian signs (kept separate so the contract is testable). */
export function afdianSignInput(token, paramsStr, ts, userId) {
  return `${token}params${paramsStr}ts${String(ts)}user_id${userId}`;
}

/** Lowercase 32-char MD5 of token + "params" + params + "ts" + ts + "user_id" + user_id. */
export function afdianSign({ token, params, ts, userId }) {
  const paramsStr = typeof params === "string" ? params : JSON.stringify(params);
  return md5Hex(afdianSignInput(token, paramsStr, ts, userId));
}

/** Stable pseudonym: the raw Afdian user id is never stored. */
export function anonymizeUserId(rawUserId) {
  return createHash("sha256").update(`selis-afdian:${String(rawUserId)}`, "utf8").digest("hex").slice(0, 16);
}

/** Afdian timestamps are Unix seconds; tolerate a caller passing milliseconds. */
export function normalizeUnixSeconds(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.floor(number > 1e12 ? number / 1000 : number);
}

/** Calendar year in China Standard Time (UTC+8) for a Unix-seconds timestamp. */
export function utc8Year(unixSeconds) {
  return new Date((normalizeUnixSeconds(unixSeconds) + TZ_OFFSET_SECONDS) * 1000).getUTCFullYear();
}

/** YYYY-MM-DD in China Standard Time (UTC+8). */
export function utc8DateString(now = new Date()) {
  const shifted = new Date(now.getTime() + TZ_OFFSET_SECONDS * 1000);
  return shifted.toISOString().slice(0, 10);
}

/* ---- Afdian payload parsing ---- */

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function tierFromPlanName(rawName) {
  const name = text(rawName);
  if (/超级朋友|星火|benefactor|featured/iu.test(name)) return "featured";
  if (/好好朋友|执灯|patron/iu.test(name)) return "patron";
  if (/好朋友|微光|supporter/iu.test(name)) return "supporter";
  return null;
}

export function parseAfdianSponsor(item) {
  if (!isObject(item)) return null;
  const user = isObject(item.user) ? item.user : {};
  const rawUserId = text(item.user_id) || text(user.user_id);
  if (!rawUserId) return null;
  const amount = Number(item.all_sum_amount ?? 0);
  const plans = Array.isArray(item.sponsor_plans) ? item.sponsor_plans : [];
  const planNames = new Set();
  const planNameById = new Map();
  for (const plan of [...plans, item.current_plan]) {
    const name = text(plan?.name);
    if (!name) continue;
    planNames.add(name);
    const id = String(plan.plan_id ?? "").trim();
    if (id) planNameById.set(id, name);
  }
  return {
    rawUserId,
    name: text(user.name) || text(item.user_name),
    allSumAmountCny: Number.isFinite(amount) && amount > 0 ? amount : 0,
    lastPayTime: normalizeUnixSeconds(item.last_pay_time),
    planNames: [...planNames],
    planNameById,
  };
}

export function parseAfdianOrder(item, planNameById) {
  if (!isObject(item)) return null;
  const user = isObject(item.user) ? item.user : {};
  const rawUserId = text(item.user_id) || text(user.user_id);
  if (!rawUserId) return null;
  const status = item.status === undefined || item.status === null ? "" : String(item.status);
  const payTime = normalizeUnixSeconds(item.pay_time);
  // Status 2 is "paid"; a missing status with a pay time is treated as paid too.
  if (status !== "2" && !(status === "" && payTime > 0)) return null;
  const paidAt = payTime > 0 ? payTime : normalizeUnixSeconds(item.create_time);
  const amount = Number(item.show_amount ?? item.total_amount ?? 0);
  const planId = String(item.plan_id ?? "").trim();
  return {
    rawUserId,
    amountCny: Number.isFinite(amount) && amount > 0 ? amount : 0,
    paidAt,
    planId,
    planTitle: text(item.plan_title) || text(item.title) || planNameById?.get(planId) || "",
    remark: text(item.remark),
  };
}

/** Resolve plan ids within the sponsor's own history, never from a current plan alone. */
function indexAfdianData(sponsors, orders) {
  const sponsorsById = new Map();
  const ordersById = new Map();
  for (const item of Array.isArray(sponsors) ? sponsors : []) {
    const sponsor = parseAfdianSponsor(item);
    if (sponsor) sponsorsById.set(sponsor.rawUserId, sponsor);
  }
  for (const item of Array.isArray(orders) ? orders : []) {
    const userId = text(item?.user_id) || text(item?.user?.user_id);
    const order = parseAfdianOrder(item, sponsorsById.get(userId)?.planNameById);
    if (!order || order.amountCny <= 0 || order.paidAt <= 0) continue;
    if (!ordersById.has(userId)) ordersById.set(userId, []);
    ordersById.get(userId).push(order);
  }
  return { sponsorsById, ordersById };
}

// Sum in fen so fractional custom payments reach the same thresholds as a single order.
function fen(cny) {
  return Math.round(cny * 100);
}

function featuredYearsFor(orders, thresholdCny) {
  const sums = new Map();
  for (const order of orders) {
    const year = utc8Year(order.paidAt);
    sums.set(year, (sums.get(year) ?? 0) + fen(order.amountCny));
  }
  return [...sums.keys()].filter((year) => sums.get(year) >= fen(thresholdCny)).sort((a, b) => a - b);
}

/** Legacy UTC+8 calendar credits, independent of rolling reader tiers. */
export function aggregateSponsorOrderYears(orders, thresholdCny = FEATURED_THRESHOLD_CNY) {
  const { ordersById } = indexAfdianData([], orders);
  const yearsByUser = new Map();
  for (const [rawUserId, paid] of ordersById) {
    const years = featuredYearsFor(paid, thresholdCny);
    if (years.length > 0) yearsByUser.set(rawUserId, years);
  }
  return { yearsByUser, paidOrderUserIds: new Set(ordersById.keys()) };
}

/** Convenience view: only the featured years map. */
export function aggregateFeaturedYears(orders, thresholdCny = FEATURED_THRESHOLD_CNY) {
  return aggregateSponsorOrderYears(orders, thresholdCny).yearsByUser;
}

/* ---- Snapshot construction ---- */

function validTier(value) {
  return typeof value === "string" && TIERS.has(value) ? value : null;
}

function higherTier(left, right) {
  for (const tier of TIERS) {
    if (left === tier || right === tier) return tier;
  }
  return null;
}

function validYears(value) {
  if (!Array.isArray(value)) return undefined;
  const years = new Set();
  for (const entry of value) {
    if (Number.isInteger(entry) && entry >= 1970 && entry <= 9999) years.add(entry);
  }
  return years.size > 0 ? [...years].sort((left, right) => left - right) : undefined;
}

function isoTimestamp(value) {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

function syncedOnDate(value) {
  const date = text(value);
  return /^\d{4}-\d{2}-\d{2}$/u.test(date) && isoTimestamp(date)?.startsWith(date) ? date : null;
}

function compareNewestFirst(left, right) {
  const delta = Date.parse(right.lastSponsoredAt) - Date.parse(left.lastSponsoredAt);
  if (delta !== 0 && Number.isFinite(delta)) return delta;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

function isFeatured(tier) {
  return tier === "featured" || tier === "title";
}

function singleLineNote(value) {
  const line = text(value).replace(/[\s\p{Cc}]+/gu, " ").trim();
  return [...line].slice(0, 40).join("").trimEnd();
}

function sponsorUrl(value) {
  const candidate = text(value);
  if (candidate.length > 200 || !/^https:\/\//iu.test(candidate) || /\p{Cc}/u.test(candidate)) return null;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === "https:" && parsed.hostname ? candidate : null;
  } catch {
    return null;
  }
}

export function formatSponsorUrlLabel(url) {
  return url.replace(/^https:\/\//iu, "").replace(/\/+$/u, "");
}

/** Whitelist fields for manual entries, approved profiles and snapshots read from disk. */
function normalizeSponsor(value) {
  if (!isObject(value)) return null;
  const id = text(value.id);
  const name = text(value.name);
  const lastSponsoredAt = isoTimestamp(text(value.lastSponsoredAt));
  if (!id || !name || !lastSponsoredAt) return null;
  const tier = validTier(value.tier) ?? "supporter";
  const readerTier = value.readerTier === null ? null : validTier(value.readerTier) ?? undefined;
  const canLink = isFeatured(tier) || isFeatured(readerTier);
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

/** Release dates are local calendar days. Only the next second is unshipped. */
function readerWindows(now, lastReleasedOn) {
  const nowSec = Math.floor(now.getTime() / 1000);
  const annual = nowSec - 365 * DAY_SECONDS;
  let monthly = nowSec - 31 * DAY_SECONDS;
  const release = syncedOnDate(lastReleasedOn);
  if (release && release <= utc8DateString(now)) {
    const end = Date.parse(`${release}T23:59:59+08:00`) / 1000;
    monthly = Math.min(monthly, end + 1);
  }
  return { nowSec, annual, monthly };
}

function paymentSummary(orders) {
  let total = 0;
  const plans = new Set();
  for (const order of orders) {
    total += fen(order.amountCny);
    plans.add(tierFromPlanName(order.planTitle));
  }
  return { amount: total / 100, plans };
}

function amountTier(amount, featured, patron) {
  if (amount >= featured) return "featured";
  if (amount >= patron) return "patron";
  return amount > 0 ? "supporter" : null;
}

function orderTier(order, featured, patron) {
  return higherTier(tierFromPlanName(order.planTitle), amountTier(order.amountCny, featured, patron));
}

/** A discount cannot erase the plan tier; a lower plan cannot cap a larger gift. */
function permanentTier(sponsor, orders, thresholds) {
  if (!sponsor.allSumAmountCny && !orders.length) return null;
  const { featured, patron } = thresholds;
  let tier = amountTier(sponsor.allSumAmountCny, featured, patron);
  for (const order of orders) tier = higherTier(tier, orderTier(order, featured, patron));
  for (const name of sponsor.planNames) tier = higherTier(tier, tierFromPlanName(name));
  return tier;
}

function readerTierFromOrders(orders, windows, thresholds) {
  const since = (cutoff) => paymentSummary(orders.filter(({ paidAt }) => paidAt >= cutoff && paidAt <= windows.nowSec));
  const annual = since(windows.annual);
  if (annual.amount >= thresholds.featured || annual.plans.has("featured")) return "featured";
  const monthly = since(windows.monthly);
  if (monthly.amount >= thresholds.patron || monthly.plans.has("patron")) return "patron";
  if (monthly.amount >= thresholds.supporter || monthly.plans.has("supporter")) return "supporter";
  return null;
}

function readerTierWithoutOrders(sponsor, tier, windows, thresholds) {
  if (sponsor.lastPayTime > windows.nowSec) return null;
  if (tier === "featured" && sponsor.lastPayTime >= windows.annual) return "featured";
  if (sponsor.lastPayTime < windows.monthly) return null;
  if (tier === "featured" || tier === "patron") return "patron";
  const supporterPlan = sponsor.planNames.some((name) => tierFromPlanName(name) === "supporter");
  return sponsor.allSumAmountCny >= thresholds.supporter || supporterPlan ? "supporter" : null;
}

function creditForSponsor(sponsor, orders, windows, thresholds, previousTiers) {
  const earnedTier = permanentTier(sponsor, orders, thresholds);
  const lastPay = orders.reduce((last, order) => Math.max(last, order.paidAt), sponsor.lastPayTime);
  if (!earnedTier || !lastPay || !sponsor.name) return null;
  const id = anonymizeUserId(sponsor.rawUserId);
  const tier = higherTier(earnedTier, previousTiers.get(id));
  // Missing plan history must not erase a discounted tier. Title is a manual
  // override, not evidence of a payment, so it is applied by approvedCredit.
  const fallbackTier = tier === "title" ? earnedTier : tier;
  const readerTier = orders.length
    ? readerTierFromOrders(orders, windows, thresholds)
    : readerTierWithoutOrders(sponsor, fallbackTier, windows, thresholds);
  const featuredYears = featuredYearsFor(orders, thresholds.featured);
  if (!orders.length && earnedTier === "featured" && utc8Year(lastPay) === utc8Year(windows.nowSec)) {
    featuredYears.push(utc8Year(lastPay));
  }
  return {
    id,
    name: sponsor.name,
    tier,
    lastSponsoredAt: new Date(lastPay * 1000).toISOString(),
    readerTier,
    featuredYears,
  };
}

function approvedCredit(record, overrides) {
  const { id } = record;
  const profile = overrides.profilesById?.[id];
  const override = validTier(overrides.tierOverrides?.[id]);
  const active = override === "title" && record.readerTier !== null ? "title" : record.readerTier;
  return normalizeSponsor({
    ...record,
    name: text(profile?.name) || text(overrides.renameById?.[id]) || record.name,
    tier: override ?? record.tier,
    readerTier: profile?.readerTier === null ? null : validTier(profile?.readerTier) ?? active,
    note: profile?.note ?? record.note,
    url: profile?.url ?? record.url,
  });
}

/** Pure: the two credit tracks are frozen together at the supplied sync time. */
export function buildSponsorsSnapshot({
  sponsors = [],
  orders = [],
  overrides = {},
  now = new Date(),
  thresholdCny = FEATURED_THRESHOLD_CNY,
  patronThresholdCny = PATRON_THRESHOLD_CNY,
  supporterThresholdCny = SUPPORTER_THRESHOLD_CNY,
  lastReleasedOn = null,
  previousSnapshot = null,
} = {}) {
  const { sponsorsById, ordersById } = indexAfdianData(sponsors, orders);
  const previousTiers = new Map(previousSnapshot?.sponsors.map(({ id, tier }) => [id, tier]));
  const thresholds = { featured: thresholdCny, patron: patronThresholdCny, supporter: supporterThresholdCny };
  const windows = readerWindows(now, lastReleasedOn);
  const records = new Map();
  for (const [rawId, sponsor] of sponsorsById) {
    const record = creditForSponsor(sponsor, ordersById.get(rawId) ?? [], windows, thresholds, previousTiers);
    if (!record) continue;
    records.set(record.id, approvedCredit(record, overrides));
  }
  if (Array.isArray(overrides.manualSponsors)) {
    for (const sponsor of overrides.manualSponsors) {
      if (!isObject(sponsor)) continue;
      const record = approvedCredit(sponsor, overrides);
      if (record) records.set(record.id, record);
    }
  }
  if (Array.isArray(overrides.hiddenIds)) {
    for (const id of overrides.hiddenIds) records.delete(String(id));
  }

  return {
    schemaVersion: 1,
    syncedOn: utc8DateString(now),
    featuredThresholdCny: thresholdCny,
    sponsors: [...records.values()].sort(compareNewestFirst),
  };
}

/** Boundary validation for a snapshot read back from disk (mirrors src/config/sponsors.ts). */
export function parseSponsorsSnapshot(value) {
  const input = isObject(value) ? value : {};
  const threshold = typeof input.featuredThresholdCny === "number"
    && Number.isFinite(input.featuredThresholdCny) && input.featuredThresholdCny >= 0
    ? input.featuredThresholdCny
    : FEATURED_THRESHOLD_CNY;
  const sponsors = [];
  const seen = new Set();
  if (Array.isArray(input.sponsors)) {
    for (const item of input.sponsors) {
      const sponsor = normalizeSponsor(item);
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

export function readSponsorsSnapshot(rootDir = SCRIPT_ROOT) {
  return readFile(join(rootDir, SPONSORS_JSON_PATH), "utf8").then((raw) => parseSponsorsSnapshot(JSON.parse(raw)));
}

async function readPreviousSnapshot(rootDir) {
  try {
    return await readSponsorsSnapshot(rootDir);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

export async function readSponsorsOverrides(rootDir = SCRIPT_ROOT) {
  try {
    const parsed = JSON.parse(await readFile(join(rootDir, SPONSORS_OVERRIDES_PATH), "utf8"));
    return isObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Read only literal fields in the same release object; CI runs with Node alone. */
export async function readLatestReleasedOn(rootDir, syncedOn) {
  let source;
  try {
    source = await readFile(join(rootDir, "src/config/releaseNotes.ts"), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  let latest = null;
  for (const fields of source.split(/[{}]/u)) {
    if (!/\bstatus\s*:\s*["']released["']/u.test(fields)) continue;
    const date = syncedOnDate(fields.match(/\breleasedOn\s*:\s*["']([\d-]+)["']/u)?.[1]);
    if (date && date <= syncedOn && (!latest || date > latest)) latest = date;
  }
  return latest;
}

/* ---- Afdian API ---- */

export async function afdianRequest({
  endpoint,
  params,
  userId,
  token,
  fetchImpl = globalThis.fetch,
  clock = Date.now,
}) {
  const ts = Math.floor(clock() / 1000);
  const paramsStr = JSON.stringify(params);
  const body = new URLSearchParams({
    user_id: userId,
    params: paramsStr,
    ts: String(ts),
    sign: afdianSign({ token, userId, params: paramsStr, ts }),
  });
  const response = await fetchImpl(`${AFDIAN_API_BASE}/${endpoint}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: body.toString(),
  });
  if (!response || !response.ok) throw new Error(`Afdian ${endpoint} HTTP ${response?.status ?? "error"}`);
  const payload = await response.json();
  if (!isObject(payload) || Number(payload.ec) !== 200) {
    throw new Error(`Afdian ${endpoint} rejected the request: ${text(payload?.em) || "unknown error"}`);
  }
  return isObject(payload.data) ? payload.data : {};
}

export async function fetchAfdianPages(options) {
  const items = [];
  for (let page = 1; page <= 1000; page += 1) {
    const data = await afdianRequest({ ...options, params: { ...options.params, page, per_page: PAGE_SIZE } });
    const list = Array.isArray(data.list) ? data.list : [];
    items.push(...list);
    const totalPage = Number(data.total_page);
    if (list.length === 0 || !Number.isFinite(totalPage) || page >= totalPage) break;
  }
  return items;
}

/* ---- SVG ---- */

export function escapeXml(value) {
  return String(value).replace(/[\p{Cc}\p{Cs}\ufffe\uffff]/gu, " ").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&apos;",
  })[character]);
}

function codePointWidth(character) {
  const codePoint = character.codePointAt(0) ?? 0;
  // CJK ideographs, kana, hangul and full-width forms occupy roughly one em.
  return codePoint >= 0x2e80 || "↗→…✦♥◈MWmw".includes(character) ? 1 : 0.56;
}

export function estimateTextWidth(value, fontSize) {
  let width = 0;
  for (const character of String(value)) width += codePointWidth(character) * fontSize;
  return width;
}

function truncateToWidth(value, fontSize, maxWidth) {
  const source = String(value);
  if (estimateTextWidth(source, fontSize) <= maxWidth) return source;
  const ellipsis = "…";
  let result = "";
  for (const character of source) {
    if (estimateTextWidth(result + character + ellipsis, fontSize) > maxWidth) break;
    result += character;
  }
  return result + ellipsis;
}

const SVG_WIDTH = 860;
const SVG_PADDING = 36;
const SVG_CONTENT_WIDTH = SVG_WIDTH - SVG_PADDING * 2;
const HEADER_HEIGHT = 100;
const CARD_GAP = 12;
const CARD_WIDTH = (SVG_CONTENT_WIDTH - CARD_GAP) / 2;
const FEATURED_HEIGHT = 84;
const PATRON_HEIGHT = 70;
const SECTION_HEAD = 34;
const SECTION_TAIL = 18;
const PILL_HEIGHT = 34;
const PILL_GAP_X = 10;
const PILL_GAP_Y = 10;

/** The one-line hint shown below a capped README card. */
function overflowNote(hiddenCount) {
  return `… 及另外 ${hiddenCount} 位支持者已永久收录 · 点击卡片查看完整致谢名册 (SPONSORS.md) →`;
}

const EMPTY_HEIGHT = 128;
/** Extra band appended below the card content when the roster is capped. */
const OVERFLOW_HEIGHT = 48;
/** Bottom colophon strip noting daily Afdian sync and testing appreciation. */
const COLOPHON_HEIGHT = 44;

function pillWidth(name) {
  return Math.min(250, Math.max(96, Math.ceil(estimateTextWidth(name, 13) + 34)));
}

function layoutPills(names) {
  const rows = [];
  let current = [];
  let used = 0;
  for (const name of names) {
    const width = pillWidth(name);
    if (current.length > 0 && used + PILL_GAP_X + width > SVG_CONTENT_WIDTH) {
      rows.push(current);
      current = [];
      used = 0;
    }
    used += (current.length > 0 ? PILL_GAP_X : 0) + width;
    current.push({ name, width });
  }
  if (current.length > 0) rows.push(current);
  return rows;
}

function creditsFor(snapshot) {
  const featured = [];
  const patrons = [];
  const supporters = [];
  const sponsors = Array.isArray(snapshot?.sponsors) ? snapshot.sponsors : [];
  for (const sponsor of sponsors) {
    if (isFeatured(sponsor.tier)) featured.push(sponsor);
    else if (sponsor.tier === "patron") patrons.push(sponsor);
    else if (sponsor.tier === "supporter") supporters.push(sponsor);
  }
  featured.sort(compareNewestFirst);
  patrons.sort(compareNewestFirst);
  supporters.sort(compareNewestFirst);
  return { featured, patrons, supporters };
}

const SVG_STYLE = `
    .card { fill: #faf8f4; stroke: #e6dfd3; stroke-width: 1; }
    .ink, .featured-name, .patron-name, .pill-name { fill: #1f2328; }
    .muted, .date, .note { fill: #59636e; }
    .accent, .featured-link, .featured-monogram-bg { fill: #9a6700; }
    .amber { fill: #b7791f; }
    .violet { fill: #7c5cbf; }
    .featured-card { fill: #fdf7e8; stroke: #e8dcc0; }
    .featured-badge, .afdian-badge { fill: #f5ecd8; stroke: #e8dcc0; }
    .featured-monogram { fill: #fffdf7; font-size: 16px; font-weight: 700; }
    .featured-name { font-size: 15.5px; font-weight: 650; }
    .patron-card { fill: #fffaf0; stroke: #ead9b5; }
    .patron-name { font-size: 14.5px; font-weight: 650; }
    .note { font-size: 12.5px; }
    .date, .featured-link { font-size: 12px; font-variant-numeric: tabular-nums; }
    .pill { fill: #f2eee5; stroke: #e6dfd3; stroke-width: 1; }
    .pill-name { font-size: 13px; }
    .scroll-rule, .colophon-rule { stroke: #e6dfd3; stroke-width: 1; }
    .companion-card { fill: #fbf8f1; stroke: #dfd3bc; stroke-width: 1; stroke-dasharray: 5 4; }
    .companion-emblem { fill: #f5ecd8; stroke: #e3d3b3; stroke-width: 1; }
    .companion-title { fill: #1f2328; font-size: 13.5px; font-weight: 650; }
    .companion-tiers { font-size: 12px; font-weight: 600; }
    .companion-sub { fill: #6f6a60; font-size: 11.5px; }
    .colophon { fill: #6f6a60; font-size: 12px; }
    .colophon-strong { fill: #9a6700; font-weight: 650; }
    .empty-card { fill: #fbf9f5; stroke: #e6dfd3; stroke-width: 1; stroke-dasharray: 5 5; }
    .empty-title { fill: #1f2328; font-size: 16px; font-weight: 600; }
    .empty-sub { fill: #6f6a60; font-size: 12.5px; }
    @media (prefers-color-scheme: dark) {
      .card { fill: #16181d; stroke: #2d3139; }
      .ink, .featured-name, .patron-name, .pill-name { fill: #e6edf3; }
      .muted, .date, .note { fill: #9aa4b2; }
      .accent, .featured-link, .featured-monogram-bg { fill: #e3b341; }
      .amber { fill: #e0b060; }
      .violet { fill: #b392f0; }
      .featured-card { fill: #241f17; stroke: #574523; }
      .featured-badge, .afdian-badge { fill: #322918; stroke: #574523; }
      .featured-monogram { fill: #16181d; }
      .patron-card { fill: #1d2027; stroke: #3a3324; }
      .pill { fill: #1d2027; stroke: #2d3139; }
      .scroll-rule, .colophon-rule { stroke: #2d3139; }
      .companion-card { fill: #1b1d23; stroke: #3d3526; }
      .companion-emblem { fill: #2a2419; stroke: #574523; }
      .companion-title { fill: #e6edf3; }
      .companion-sub { fill: #9aa4b2; }
      .colophon { fill: #9aa4b2; }
      .colophon-strong { fill: #e3b341; }
      .empty-card { fill: #191c22; stroke: #2d3139; }
      .empty-title { fill: #e6edf3; }
      .empty-sub { fill: #9aa4b2; }
    }`;

/** Only emitted when the roster is capped, so small rosters stay byte-identical. */
const SVG_OVERFLOW_STYLE = `
    .overflow-rule { stroke: #e6dfd3; stroke-width: 1; }
    .overflow-note { fill: #6f6a60; font-size: 12.5px; font-weight: 600; }
    @media (prefers-color-scheme: dark) {
      .overflow-rule { stroke: #2d3139; }
      .overflow-note { fill: #9aa4b2; }
    }`;

function sponsorDate(sponsor) {
  return utc8DateString(new Date(sponsor.lastSponsoredAt));
}

/** Constrain variable-width glyphs to the space reserved before a badge or date. */
function sizedText(className, x, y, label, size) {
  const width = Math.ceil(estimateTextWidth(label, size));
  return `<text class="${className}" x="${x}" y="${y}" textLength="${width}" lengthAdjust="spacingAndGlyphs">${escapeXml(label)}</text>`;
}

function featuredLines(sponsor) {
  const width = CARD_WIDTH - 62 - 14;
  const lines = [];
  let line = "";
  for (const character of singleLineNote(sponsor.note)) {
    if (estimateTextWidth(line + character, 12.5) > width) {
      lines.push(line);
      line = "";
    }
    line += character;
  }
  if (line) lines.push(line);
  const url = sponsorUrl(sponsor.url);
  const link = url ? `${truncateToWidth(formatSponsorUrlLabel(url), 12, width - 20)} ↗` : "";
  return { sponsor, lines, link };
}

function drawFeatured(body, { sponsor, lines, link }, x, y, height) {
  const centerY = y + height / 2;
  const rows = lines.length + Number(Boolean(link));
  const headerY = centerY - (rows ? 13 + (rows - 1) * 9 : 0);
  const textX = x + 62;
  const dateX = x + CARD_WIDTH - 14;
  const name = truncateToWidth(sponsor.name, 15.5, dateX - textX - 84 - 66);
  const badgeX = textX + Math.ceil(estimateTextWidth(name, 15.5)) + 8;
  body.push(
    `<g class="featured">`,
    `<rect class="featured-card" x="${x}" y="${y}" width="${CARD_WIDTH}" height="${height}" rx="14"/>`,
    `<rect class="accent" x="${x + 1}" y="${y + 1}" width="${CARD_WIDTH - 2}" height="3" rx="1.5" opacity="0.8"/>`,
    `<circle class="featured-monogram-bg" cx="${x + 34}" cy="${centerY}" r="19"/>`,
    `<text class="featured-monogram" x="${x + 34}" y="${centerY + 5.5}" text-anchor="middle">${escapeXml([...sponsor.name][0])}</text>`,
    sizedText("featured-name", textX, headerY + 5.5, name, 15.5),
    `<rect class="featured-badge" x="${badgeX}" y="${headerY - 10}" width="58" height="20" rx="10"/>`,
    `<text class="accent" x="${badgeX + 29}" y="${headerY + 4}" text-anchor="middle" font-size="12" font-weight="650">年度星火</text>`,
    `<text class="date" x="${dateX}" y="${headerY + 4}" text-anchor="end">${sponsorDate(sponsor)}</text>`,
  );
  lines.forEach((line, index) => body.push(sizedText("note", textX, headerY + 30 + index * 18, line, 12.5)));
  if (link) body.push(sizedText("featured-link", textX, headerY + 30 + lines.length * 18, link, 12));
  body.push(`</g>`);
}

function drawPatron(body, sponsor, x, y) {
  const note = singleLineNote(sponsor.note);
  const width = CARD_WIDTH - 40 - 14;
  const name = truncateToWidth(sponsor.name, 14.5, width - 84 - (note ? 0 : 55));
  const baseline = y + (note ? 27 : 40);
  body.push(
    `<g class="patron">`,
    `<rect class="patron-card" x="${x}" y="${y}" width="${CARD_WIDTH}" height="${PATRON_HEIGHT}" rx="12"/>`,
    `<circle class="amber" cx="${x + 25}" cy="${baseline - 5}" r="4.5"/>`,
    sizedText("patron-name", x + 40, baseline, name, 14.5),
    `<text class="date" x="${x + CARD_WIDTH - 14}" y="${baseline}" text-anchor="end">${sponsorDate(sponsor)}</text>`,
    note ? sizedText("note", x + 40, y + 48, truncateToWidth(note, 12.5, width), 12.5)
      : `<text class="amber" x="${x + 47 + Math.ceil(estimateTextWidth(name, 14.5))}" y="${baseline}" font-size="12">执灯支持</text>`,
    `</g>`,
  );
}

function drawHeading(body, y, color, title) {
  body.push(`<text class="${color}" x="${SVG_PADDING}" y="${y + 22}" font-size="15" font-weight="650">${title}</text>`);
  return y + SECTION_HEAD;
}

function drawCompanion(body, x, y, height) {
  const centerY = y + height / 2;
  const textX = x + 64;
  body.push(
    `<g class="featured-companion">`,
    `<rect class="companion-card" x="${x}" y="${y}" width="${CARD_WIDTH}" height="${height}" rx="14"/>`,
    `<circle class="companion-emblem" cx="${x + 34}" cy="${centerY}" r="18"/>`,
    `<text class="accent" x="${x + 34}" y="${centerY + 5}" text-anchor="middle" font-size="15">✦</text>`,
    `<text class="companion-title" x="${textX}" y="${centerY - 17}">虚位以待 · 感谢点亮一方安静的阅读角落</text>`,
    `<text class="companion-tiers" x="${textX}" y="${centerY + 4}"><tspan class="accent">✦ 星火鸣谢</tspan><tspan class="muted"> · </tspan><tspan class="amber">◈ 执灯支持</tspan><tspan class="muted"> · </tspan><tspan class="violet">微光同行</tspan></text>`,
    `<text class="companion-sub" x="${textX}" y="${centerY + 24}">永久收录于 SPONSORS.md 与每个发行版「关于」页</text>`,
    `</g>`,
  );
}

function drawCards(body, y, cards, featured) {
  if (!cards.length) return y;
  y = featured ? drawHeading(body, y, "accent", "✦ 星火鸣谢 · BENEFACTORS")
    : drawHeading(body, y, "amber", "◈ 执灯支持 · PATRONS");
  for (let index = 0; index < cards.length; index += 2) {
    const pair = cards.slice(index, index + 2);
    const row = featured ? pair.map(featuredLines) : pair;
    // Only a two-line quote plus a link needs a third line below the header.
    const extra = featured && row.some(({ lines, link }) => lines.length === 2 && link);
    const height = featured ? FEATURED_HEIGHT + (extra ? 18 : 0) : PATRON_HEIGHT;
    row.forEach((item, column) => {
      const x = SVG_PADDING + column * (CARD_WIDTH + CARD_GAP);
      if (featured) drawFeatured(body, item, x, y, height);
      else drawPatron(body, item, x, y);
    });
    if (featured && row.length === 1) {
      drawCompanion(body, SVG_PADDING + CARD_WIDTH + CARD_GAP, y, height);
    }
    y += height + CARD_GAP;
  }
  return y - CARD_GAP + SECTION_TAIL;
}

function drawSupporters(body, y, sponsors) {
  if (!sponsors.length) return y;
  y = drawHeading(body, y, "violet", "微光同行 · SUPPORTERS");
  for (const row of layoutPills(sponsors.map((sponsor) => sponsor.name))) {
    let x = SVG_PADDING;
    for (const pill of row) {
      const label = truncateToWidth(pill.name, 13, pill.width - 32);
      const inset = (pill.width - Math.ceil(estimateTextWidth(label, 13))) / 2;
      body.push(`<rect class="pill" x="${x}" y="${y}" width="${pill.width}" height="${PILL_HEIGHT}" rx="17"/>`);
      body.push(sizedText("pill-name", x + inset, y + 22, label, 13));
      x += pill.width + PILL_GAP_X;
    }
    y += PILL_HEIGHT + PILL_GAP_Y;
  }
  return y - PILL_GAP_Y + SECTION_TAIL;
}

function drawEmpty(body, y) {
  body.push(
    `<rect class="empty-card" x="${SVG_PADDING}" y="${y}" width="${SVG_CONTENT_WIDTH}" height="${EMPTY_HEIGHT - 16}" rx="16"/>`,
    `<text class="empty-title" x="430" y="${y + 48}" text-anchor="middle">虚位以待 · 每一份在爱发电的支持都会在每日自动同步后永久收录于此</text>`,
    `<text class="empty-sub" x="430" y="${y + 78}" text-anchor="middle">Every supporter on Afdian will be listed here permanently after daily sync.</text>`,
  );
  return y + EMPTY_HEIGHT;
}

function svgHeader(height) {
  return [
    `<rect class="card" x="0.5" y="0.5" width="${SVG_WIDTH - 1}" height="${height - 1}" rx="18"/>`,
    `<text class="ink" x="${SVG_PADDING}" y="48" font-size="22" font-weight="700">赞助致谢 · Sponsors</text>`,
    `<text class="muted" x="${SVG_PADDING}" y="74" font-size="12.5">感谢每一位在爱发电支持 SeLis 持续开发与维护的读者 · 永久收录（按赞助时间倒序）</text>`,
    `<rect class="afdian-badge" x="700" y="24" width="124" height="30" rx="15"/>`,
    `<text class="accent" x="714" y="44" font-size="12">♥</text>`,
    `<text class="muted" x="730" y="44" font-size="12" font-weight="600">Afdian · 爱发电</text>`,
    `<line class="scroll-rule" x1="${SVG_PADDING}" y1="90.5" x2="${SVG_WIDTH - SVG_PADDING}" y2="90.5"/>`,
  ];
}

function drawColophon(body, height) {
  const ruleY = height - COLOPHON_HEIGHT + 0.5;
  const baseline = height - 17;
  body.push(
    `<line class="colophon-rule" x1="${SVG_PADDING}" y1="${ruleY}" x2="${SVG_WIDTH - SVG_PADDING}" y2="${ruleY}"/>`,
    `<text class="colophon" x="${SVG_PADDING}" y="${baseline}"><tspan class="accent">✦</tspan> 每日自爱发电自动同步 · 点击画卷查看完整致谢名册</text>`,
    `<text class="colophon" x="${SVG_WIDTH - SVG_PADDING}" y="${baseline}" text-anchor="end">社区测试致谢 · <tspan class="colophon-strong">@mcss1314</tspan>（主要测试人员 / Primary Tester）</text>`,
  );
}

/** Pure renderer: only permanent tiers determine placement and overflow. */
export function renderSponsorsSvg(snapshot, {
  maxFeatured = SVG_MAX_FEATURED, maxPatrons = SVG_MAX_PATRONS, maxSupporters = SVG_MAX_SUPPORTERS,
} = {}) {
  const { featured, patrons, supporters } = creditsFor(snapshot);
  const total = featured.length + patrons.length + supporters.length;
  const visibleFeatured = featured.slice(0, Math.max(0, maxFeatured));
  const visiblePatrons = patrons.slice(0, Math.max(0, maxPatrons));
  const visibleSupporters = supporters.slice(0, Math.max(0, maxSupporters));
  const hiddenCount = total - visibleFeatured.length - visiblePatrons.length - visibleSupporters.length;
  const body = [];
  let y = drawCards(body, HEADER_HEIGHT, visibleFeatured, true);
  y = drawCards(body, y, visiblePatrons, false);
  y = drawSupporters(body, y, visibleSupporters);
  if (!total) y = drawEmpty(body, y);
  const height = y + 2 + (hiddenCount ? OVERFLOW_HEIGHT : 0) + COLOPHON_HEIGHT;
  if (hiddenCount) {
    const ruleY = height - COLOPHON_HEIGHT - OVERFLOW_HEIGHT + 0.5;
    body.push(`<line class="overflow-rule" x1="${SVG_PADDING}" y1="${ruleY}" x2="${SVG_WIDTH - SVG_PADDING}" y2="${ruleY}"/>`);
    body.push(`<text class="overflow-note" x="${SVG_WIDTH / 2}" y="${height - COLOPHON_HEIGHT - 18}" text-anchor="middle">${escapeXml(overflowNote(hiddenCount))}</text>`);
  }
  drawColophon(body, height);
  const label = "SeLis 赞助致谢 · Sponsors";
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SVG_WIDTH}" height="${height}" viewBox="0 0 ${SVG_WIDTH} ${height}" role="img" aria-label="${escapeXml(label)}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', sans-serif">`,
    `  <title>${escapeXml(label)}</title>`,
    `  <defs>`,
    `    <style>${hiddenCount > 0 ? SVG_STYLE + SVG_OVERFLOW_STYLE : SVG_STYLE}`,
    `    </style>`,
    `  </defs>`,
    ...[...svgHeader(height), ...body].map((line) => `  ${line}`),
    `</svg>`,
    ``,
  ].join("\n");
}

export async function writeSponsorsSvg(rootDir, snapshot) {
  const path = join(rootDir, SPONSORS_SVG_PATH);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, renderSponsorsSvg(snapshot), "utf8");
}

/* ---- SPONSORS.md ---- */

/**
 * Escapes an arbitrary Afdian nickname for a Markdown inline context: line
 * breaks and tabs collapse to single spaces, then Markdown/HTML metacharacters
 * are backslash-escaped so a nickname can never break the list or inject HTML.
 */
export function escapeMarkdownInline(value) {
  return String(value)
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .replace(/[\\`*_{}\[\]<>#|~]/g, (character) => `\\${character}`);
}

function markdownBullet(sponsor) {
  const url = isFeatured(sponsor.tier) ? sponsorUrl(sponsor.url) : null;
  const name = `**${escapeMarkdownInline(sponsor.name)}**`;
  const target = url?.replace(/[()<>\s\\]/gu, (character) => `%${character.codePointAt(0).toString(16).toUpperCase()}`);
  const label = target ? `[${name}](${target})` : name;
  const note = sponsor.tier !== "supporter" && singleLineNote(sponsor.note);
  return `- ${label} · \`${sponsorDate(sponsor)}\`${note ? ` — _“${escapeMarkdownInline(note)}”_` : ""}`;
}

/** The full, uncapped permanent honor roll, newest first within each section. */
export function renderSponsorsMarkdown(snapshot) {
  const { featured, patrons, supporters } = creditsFor(snapshot);
  const syncedOn = syncedOnDate(snapshot?.syncedOn);
  const bulletList = (sponsors, emptyLine) => (sponsors.length > 0
    ? sponsors.map(markdownBullet).join("\n")
    : emptyLine);

  return [
    `# 赞助与致谢名册 · Sponsors & Credits`,
    ``,
    `感谢每一位在 [爱发电 (Afdian)](${AFDIAN_SPONSOR_URL}) 支持 **SeLis** 持续开发与维护的读者，也感谢协助测试与反馈问题的社区贡献者。`,
    ``,
    `Thank you to every reader supporting the ongoing craft and maintenance of **SeLis** on [Afdian](${AFDIAN_SPONSOR_URL}), and to the community contributors helping test and improve each release.`,
    ``,
    `> 本名册由 GitHub Actions 每日自爱发电自动同步生成，仅记录展示昵称、档位与最近赞助日期（按时间倒序排列，后赞助者排在上方），不收集或公开任何原始账号 ID、订单号与具体金额。`,
    `>`,
    `> Automatically synced daily from Afdian in reverse chronological order (newest first). Raw account IDs, order numbers, and exact amounts are never stored or published.`,
    ``,
    `## ✦ 星火鸣谢 · Starlight Benefactors`,
    ``,
    bulletList(featured, `_暂无星火鸣谢记录 · None yet._`),
    ``,
    `## ◈ 执灯支持 · Lantern Patrons`,
    ``,
    bulletList(patrons, `_暂无执灯支持记录 · None yet._`),
    ``,
    `## 微光同行 · Supporters`,
    ``,
    bulletList(supporters, `_暂无微光同行记录 · None yet._`),
    ``,
    `## 贡献与测试致谢 · Contributors & Testing`,
    ``,
    `- [**mcss1314**](https://github.com/mcss1314) — 主要测试人员（Primary Tester），持续承担版本测试、问题复现，并提供详细反馈与改进建议。`,
    ``,
    `---`,
    ``,
    `${syncedOn ? `最近同步日期 · Last synced: \`${syncedOn}\` · ` : ""}[前往爱发电支持 SeLis · Support SeLis on Afdian](${AFDIAN_SPONSOR_URL}) · [简体中文说明](README.zh.md) · [繁體中文說明](README.zh-TW.md) · [English README](README.md)`,
    ``,
  ].join("\n");
}

export async function writeSponsorsMarkdown(rootDir, snapshot) {
  const path = join(rootDir, SPONSORS_MD_PATH);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, renderSponsorsMarkdown(snapshot), "utf8");
}

/** --render-only: no network, no secrets; the bundled snapshot is the source. */
export async function renderOnly(rootDir = SCRIPT_ROOT) {
  const snapshot = await readSponsorsSnapshot(rootDir);
  await writeSponsorsSvg(rootDir, snapshot);
  await writeSponsorsMarkdown(rootDir, snapshot);
  return snapshot;
}

/* ---- Sync ---- */

export async function writeSponsorsSnapshot(rootDir, snapshot) {
  const path = join(rootDir, SPONSORS_JSON_PATH);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
}

async function fetchAfdianData({
  env = process.env, fetchImpl = globalThis.fetch, clock = Date.now,
} = {}) {
  const userId = text(env.AFDIAN_USER_ID);
  const token = text(env.AFDIAN_TOKEN);
  if (!userId || !token) throw new Error("AFDIAN_USER_ID and AFDIAN_TOKEN are required for a sync");
  const request = { userId, token, fetchImpl, clock };
  const sponsors = await fetchAfdianPages({ ...request, endpoint: "query-sponsor" });
  const orders = await fetchAfdianPages({ ...request, endpoint: "query-order" });
  return { sponsors, orders };
}

/** Local-only output: raw remarks are never used to construct a public profile. */
export async function reviewRemarks(options) {
  const { sponsors, orders } = await fetchAfdianData(options);
  const { sponsorsById, ordersById } = indexAfdianData(sponsors, orders);
  const result = [];
  for (const [userId, paid] of ordersById) {
    const sponsor = sponsorsById.get(userId);
    for (const order of paid) {
      if (!order.remark) continue;
      const tier = orderTier(order, FEATURED_THRESHOLD_CNY, PATRON_THRESHOLD_CNY);
      result.push({
        id: anonymizeUserId(userId), name: sponsor?.name ?? "", tier,
        paidOn: utc8DateString(new Date(order.paidAt * 1000)), remark: order.remark,
      });
    }
  }
  return result;
}

export async function syncSponsors({ rootDir = SCRIPT_ROOT, now = new Date(), ...request } = {}) {
  const { sponsors, orders } = await fetchAfdianData(request);
  const overrides = await readSponsorsOverrides(rootDir);
  const previousSnapshot = await readPreviousSnapshot(rootDir);
  const lastReleasedOn = await readLatestReleasedOn(rootDir, utc8DateString(now));
  const snapshot = buildSponsorsSnapshot({ sponsors, orders, overrides, now, lastReleasedOn, previousSnapshot });
  await writeSponsorsSnapshot(rootDir, snapshot);
  await writeSponsorsSvg(rootDir, snapshot);
  await writeSponsorsMarkdown(rootDir, snapshot);
  return snapshot;
}

async function main() {
  const rootDir = process.env.SELIS_SPONSORS_ROOT ? resolve(process.env.SELIS_SPONSORS_ROOT) : SCRIPT_ROOT;
  if (process.argv.includes("--render-only")) {
    const snapshot = await renderOnly(rootDir);
    const { featured, patrons, supporters } = creditsFor(snapshot);
    console.log(`sponsors: rendered ${SPONSORS_SVG_PATH} + ${SPONSORS_MD_PATH} (${featured.length} featured, ${patrons.length} patrons, ${supporters.length} supporters)`);
    return;
  }
  if (process.argv.includes("--review-remarks")) {
    console.log(JSON.stringify(await reviewRemarks(), null, 2));
    return;
  }
  const snapshot = await syncSponsors({ rootDir });
  console.log(`sponsors: synced ${snapshot.sponsors.length} entries to ${SPONSORS_JSON_PATH}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`sponsors: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
