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
 *
 * Overrides use the anonymized id written to sponsors.json:
 *   src/config/sponsors-overrides.json
 *   { hiddenIds, renameById, tierOverrides, manualSponsors }
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const AFDIAN_API_BASE = "https://afdian.com/api/open";
export const AFDIAN_SPONSOR_URL = "https://afdian.com/a/herenfor";
export const FEATURED_THRESHOLD_CNY = 88;
export const PAGE_SIZE = 100;
export const SPONSORS_JSON_PATH = "src/config/sponsors.json";
export const SPONSORS_OVERRIDES_PATH = "src/config/sponsors-overrides.json";
export const SPONSORS_SVG_PATH = ".github/readme/sponsors.svg";
export const SPONSORS_MD_PATH = "SPONSORS.md";

/** The README card only shows a recent slice; SPONSORS.md keeps every entry. */
export const SVG_MAX_FEATURED = 12;
export const SVG_MAX_SUPPORTERS = 24;

const SCRIPT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TZ_OFFSET_SECONDS = 8 * 60 * 60;
const TIERS = new Set(["title", "featured", "supporter"]);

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

export function parseAfdianSponsor(item) {
  if (!isObject(item)) return null;
  const user = isObject(item.user) ? item.user : {};
  const rawUserId = text(item.user_id) || text(user.user_id);
  if (!rawUserId) return null;
  const amount = Number(item.all_sum_amount ?? 0);
  return {
    rawUserId,
    name: text(user.name) || text(item.user_name),
    allSumAmountCny: Number.isFinite(amount) && amount > 0 ? amount : 0,
    lastPayTime: normalizeUnixSeconds(item.last_pay_time),
  };
}

export function parseAfdianOrder(item) {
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
  return {
    rawUserId,
    amountCny: Number.isFinite(amount) && amount > 0 ? amount : 0,
    paidAt,
  };
}

/**
 * Per-sponsor paid totals grouped by UTC+8 calendar year. `paidOrderUserIds`
 * distinguishes "no orders" (fallback allowed) from "orders below the
 * threshold" (orders prove the sponsor was not featured that year).
 */
export function aggregateSponsorOrderYears(orders, thresholdCny = FEATURED_THRESHOLD_CNY) {
  const sumsByUser = new Map();
  const paidOrderUserIds = new Set();
  for (const item of Array.isArray(orders) ? orders : []) {
    const order = parseAfdianOrder(item);
    if (!order || order.amountCny <= 0 || order.paidAt <= 0) continue;
    paidOrderUserIds.add(order.rawUserId);
    const year = utc8Year(order.paidAt);
    const perYear = sumsByUser.get(order.rawUserId) ?? new Map();
    perYear.set(year, (perYear.get(year) ?? 0) + order.amountCny);
    sumsByUser.set(order.rawUserId, perYear);
  }
  const yearsByUser = new Map();
  for (const [rawUserId, perYear] of sumsByUser) {
    const years = [...perYear.entries()]
      .filter(([, sum]) => sum >= thresholdCny)
      .map(([year]) => year)
      .sort((left, right) => left - right);
    if (years.length > 0) yearsByUser.set(rawUserId, years);
  }
  return { yearsByUser, paidOrderUserIds };
}

/** Convenience view: only the featured years map. */
export function aggregateFeaturedYears(orders, thresholdCny = FEATURED_THRESHOLD_CNY) {
  return aggregateSponsorOrderYears(orders, thresholdCny).yearsByUser;
}

/* ---- Snapshot construction ---- */

function validTier(value) {
  return typeof value === "string" && TIERS.has(value) ? value : null;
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
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) ? date : null;
}

function compareNewestFirst(left, right) {
  const delta = Date.parse(right.lastSponsoredAt) - Date.parse(left.lastSponsoredAt);
  if (delta !== 0 && Number.isFinite(delta)) return delta;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

function normalizeManualSponsor(value) {
  if (!isObject(value)) return null;
  const id = text(value.id);
  const name = text(value.name);
  const lastSponsoredAt = isoTimestamp(text(value.lastSponsoredAt));
  if (!id || !name || !lastSponsoredAt) return null;
  const tier = validTier(value.tier) ?? "supporter";
  const featuredYears = validYears(value.featuredYears);
  return featuredYears
    ? { id, name, tier, lastSponsoredAt, featuredYears }
    : { id, name, tier, lastSponsoredAt };
}

/**
 * The one place tiering and override policy live. Pure: callers pass parsed
 * Afdian payloads, overrides and a clock.
 */
export function buildSponsorsSnapshot({
  sponsors = [],
  orders = [],
  overrides = {},
  now = new Date(),
  thresholdCny = FEATURED_THRESHOLD_CNY,
} = {}) {
  const { yearsByUser, paidOrderUserIds } = aggregateSponsorOrderYears(orders, thresholdCny);
  const currentYear = utc8Year(Math.floor(now.getTime() / 1000));
  const records = new Map();

  for (const item of Array.isArray(sponsors) ? sponsors : []) {
    const sponsor = parseAfdianSponsor(item);
    if (!sponsor || !sponsor.name || sponsor.allSumAmountCny <= 0 || sponsor.lastPayTime <= 0) continue;
    const id = anonymizeUserId(sponsor.rawUserId);
    const tier = sponsor.allSumAmountCny >= thresholdCny ? "featured" : "supporter";
    let featuredYears = yearsByUser.get(sponsor.rawUserId);
    // No order rows but an all-time sum over the threshold and a payment this
    // year: keep this year's credit. Real orders below the threshold disprove it.
    if (tier === "featured" && !featuredYears && !paidOrderUserIds.has(sponsor.rawUserId)
      && sponsor.lastPayTime > 0 && utc8Year(sponsor.lastPayTime) === currentYear) {
      featuredYears = [currentYear];
    }
    records.set(id, {
      id,
      name: sponsor.name,
      tier,
      lastSponsoredAt: new Date(sponsor.lastPayTime * 1000).toISOString(),
      ...(featuredYears && featuredYears.length > 0 ? { featuredYears } : {}),
    });
  }

  const hiddenIds = new Set(Array.isArray(overrides.hiddenIds) ? overrides.hiddenIds.map((id) => String(id)) : []);
  for (const id of hiddenIds) records.delete(id);

  if (isObject(overrides.renameById)) {
    for (const [id, name] of Object.entries(overrides.renameById)) {
      const record = records.get(id);
      const renamed = text(name);
      if (record && renamed) record.name = renamed;
    }
  }
  if (isObject(overrides.tierOverrides)) {
    for (const [id, tier] of Object.entries(overrides.tierOverrides)) {
      const record = records.get(id);
      const overridden = validTier(tier);
      if (record && overridden) record.tier = overridden;
    }
  }
  if (Array.isArray(overrides.manualSponsors)) {
    for (const sponsor of overrides.manualSponsors) {
      const record = normalizeManualSponsor(sponsor);
      if (record) records.set(record.id, record);
    }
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
      if (!isObject(item)) continue;
      const id = text(item.id);
      const name = text(item.name);
      const lastSponsoredAt = isoTimestamp(text(item.lastSponsoredAt));
      if (!id || !name || !lastSponsoredAt || seen.has(id)) continue;
      seen.add(id);
      const tier = validTier(item.tier) ?? "supporter";
      const featuredYears = validYears(item.featuredYears);
      sponsors.push(featuredYears
        ? { id, name, tier, lastSponsoredAt, featuredYears }
        : { id, name, tier, lastSponsoredAt });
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

export async function readSponsorsOverrides(rootDir = SCRIPT_ROOT) {
  try {
    const parsed = JSON.parse(await readFile(join(rootDir, SPONSORS_OVERRIDES_PATH), "utf8"));
    return isObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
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
  return String(value).replace(/[&<>"']/g, (character) => ({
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
  return codePoint >= 0x2e80 ? 1 : 0.56;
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
const HEADER_HEIGHT = 96;
const FEATURED_COLUMNS = 2;
const FEATURED_GAP = 12;
const FEATURED_BADGE_WIDTH = (SVG_CONTENT_WIDTH - FEATURED_GAP) / FEATURED_COLUMNS;
const FEATURED_BADGE_HEIGHT = 58;
const SECTION_HEAD = 30;
const SECTION_TAIL = 22;
const PILL_HEIGHT = 34;
const PILL_GAP_X = 10;
const PILL_GAP_Y = 10;

/** The one-line hint shown below a capped README card. */
function overflowNote(hiddenCount) {
  return `… 及另外 ${hiddenCount} 位支持者 · 点击卡片查看完整鸣谢名册 (SPONSORS.md) →`;
}

const EMPTY_HEIGHT = 128;
/** Extra band appended below the card content when the roster is capped. */
const OVERFLOW_HEIGHT = 42;

function pillWidth(name) {
  return Math.min(250, Math.max(96, Math.ceil(estimateTextWidth(name, 13) + 40)));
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
  const supporters = [];
  const sponsors = Array.isArray(snapshot?.sponsors) ? snapshot.sponsors : [];
  for (const sponsor of sponsors) {
    if (sponsor.tier === "title" || sponsor.tier === "featured") featured.push(sponsor);
    else if (sponsor.tier === "supporter") supporters.push(sponsor);
  }
  featured.sort(compareNewestFirst);
  supporters.sort(compareNewestFirst);
  return { featured, supporters };
}

const SVG_STYLE = `
    .card { fill: #faf8f4; stroke: #e6dfd3; stroke-width: 1; }
    .ink { fill: #1f2328; }
    .muted { fill: #6f6a60; }
    .accent { fill: #9a6700; }
    .violet { fill: #7c5cbf; }
    .featured-badge { fill: #fdf7e8; stroke: #e8dcc0; stroke-width: 1; }
    .featured-monogram-bg { fill: #9a6700; }
    .featured-monogram { fill: #fffdf7; font-size: 16px; font-weight: 700; }
    .featured-name { fill: #1f2328; font-size: 15px; font-weight: 600; }
    .pill { fill: #f2eee5; stroke: #e6dfd3; stroke-width: 1; }
    .pill-name { fill: #1f2328; font-size: 13px; }
    .empty-card { fill: #fbf9f5; stroke: #e6dfd3; stroke-width: 1; stroke-dasharray: 5 5; }
    .empty-title { fill: #1f2328; font-size: 16px; font-weight: 600; }
    .empty-sub { fill: #6f6a60; font-size: 12.5px; }
    @media (prefers-color-scheme: dark) {
      .card { fill: #16181d; stroke: #2d3139; }
      .ink { fill: #e6edf3; }
      .muted { fill: #9aa4b2; }
      .accent { fill: #e3b341; }
      .violet { fill: #b392f0; }
      .featured-badge { fill: #1d2027; stroke: #333844; }
      .featured-monogram-bg { fill: #e3b341; }
      .featured-monogram { fill: #16181d; }
      .featured-name { fill: #e6edf3; }
      .pill { fill: #1d2027; stroke: #2d3139; }
      .pill-name { fill: #e6edf3; }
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

/** Pure renderer: the same snapshot always produces the same SVG. */
export function renderSponsorsSvg(
  snapshot,
  { maxFeatured = SVG_MAX_FEATURED, maxSupporters = SVG_MAX_SUPPORTERS } = {},
) {
  const { featured, supporters } = creditsFor(snapshot);
  const visibleFeatured = featured.slice(0, Math.max(0, maxFeatured));
  const visibleSupporters = supporters.slice(0, Math.max(0, maxSupporters));
  const hiddenCount = Math.max(0, featured.length - visibleFeatured.length)
    + Math.max(0, supporters.length - visibleSupporters.length);
  const featuredRows = Math.ceil(visibleFeatured.length / FEATURED_COLUMNS);
  const featuredHeight = visibleFeatured.length > 0
    ? SECTION_HEAD + featuredRows * FEATURED_BADGE_HEIGHT + (featuredRows - 1) * FEATURED_GAP + SECTION_TAIL
    : 0;
  const supporterRows = layoutPills(visibleSupporters.map((sponsor) => sponsor.name));
  const supportersHeight = supporterRows.length > 0
    ? SECTION_HEAD + supporterRows.length * PILL_HEIGHT + (supporterRows.length - 1) * PILL_GAP_Y + SECTION_TAIL
    : 0;
  const emptyHeight = featured.length === 0 && supporters.length === 0 ? EMPTY_HEIGHT : 0;
  const overflowHeight = hiddenCount > 0 ? OVERFLOW_HEIGHT : 0;
  const height = HEADER_HEIGHT + featuredHeight + supportersHeight + emptyHeight + 18 + overflowHeight;

  const body = [];
  body.push(`<rect class="card" x="0.5" y="0.5" width="${SVG_WIDTH - 1}" height="${height - 1}" rx="18"/>`);
  body.push(`<text class="ink" x="${SVG_PADDING}" y="46" font-size="22" font-weight="700">赞助致谢 · Sponsors</text>`);
  body.push(`<text class="muted" x="${SVG_PADDING}" y="72" font-size="12.5">感谢每一位在爱发电支持 SeLis 持续开发与维护的读者（按赞助时间倒序）</text>`);

  let cursor = HEADER_HEIGHT;
  if (visibleFeatured.length > 0) {
    body.push(`<text class="accent" x="${SVG_PADDING}" y="${cursor + 18}" font-size="15" font-weight="650">✦ 特别鸣谢 · Featured Sponsors</text>`);
    const badgesTop = cursor + SECTION_HEAD;
    visibleFeatured.forEach((sponsor, index) => {
      const column = index % FEATURED_COLUMNS;
      const row = Math.floor(index / FEATURED_COLUMNS);
      const x = SVG_PADDING + column * (FEATURED_BADGE_WIDTH + FEATURED_GAP);
      const y = badgesTop + row * (FEATURED_BADGE_HEIGHT + FEATURED_GAP);
      const monogram = [...sponsor.name][0] ?? "✦";
      const label = truncateToWidth(sponsor.name, 15, FEATURED_BADGE_WIDTH - 58 - 20);
      body.push(`<g class="featured">`);
      body.push(`<rect class="featured-badge" x="${x}" y="${y}" width="${FEATURED_BADGE_WIDTH}" height="${FEATURED_BADGE_HEIGHT}" rx="14"/>`);
      body.push(`<circle class="featured-monogram-bg" cx="${x + 31}" cy="${y + FEATURED_BADGE_HEIGHT / 2}" r="17"/>`);
      body.push(`<text class="featured-monogram" x="${x + 31}" y="${y + FEATURED_BADGE_HEIGHT / 2 + 6}" text-anchor="middle">${escapeXml(monogram)}</text>`);
      body.push(`<text class="featured-name" x="${x + 58}" y="${y + FEATURED_BADGE_HEIGHT / 2 + 5}">${escapeXml(label)}</text>`);
      body.push(`</g>`);
    });
    cursor += featuredHeight;
  }

  if (supporterRows.length > 0) {
    body.push(`<text class="violet" x="${SVG_PADDING}" y="${cursor + 18}" font-size="15" font-weight="650">发电支持 · Supporters</text>`);
    const pillsTop = cursor + SECTION_HEAD;
    supporterRows.forEach((row, rowIndex) => {
      let x = SVG_PADDING;
      const y = pillsTop + rowIndex * (PILL_HEIGHT + PILL_GAP_Y);
      for (const pill of row) {
        const label = truncateToWidth(pill.name, 13, pill.width - 34);
        body.push(`<rect class="pill" x="${x}" y="${y}" width="${pill.width}" height="${PILL_HEIGHT}" rx="17"/>`);
        body.push(`<text class="pill-name" x="${x + 17}" y="${y + 22}">${escapeXml(label)}</text>`);
        x += pill.width + PILL_GAP_X;
      }
    });
    cursor += supportersHeight;
  }

  if (emptyHeight > 0) {
    const y = cursor;
    body.push(`<rect class="empty-card" x="${SVG_PADDING}" y="${y}" width="${SVG_CONTENT_WIDTH}" height="${EMPTY_HEIGHT - 16}" rx="16"/>`);
    body.push(`<text class="empty-title" x="${SVG_WIDTH / 2}" y="${y + 48}" text-anchor="middle">虚位以待 · 每一份在爱发电的支持都会在每日自动同步后收录于此</text>`);
    body.push(`<text class="empty-sub" x="${SVG_WIDTH / 2}" y="${y + 78}" text-anchor="middle">Every supporter on Afdian will be listed here automatically.</text>`);
  }

  if (hiddenCount > 0) {
    const ruleY = height - OVERFLOW_HEIGHT + 0.5;
    body.push(`<line class="overflow-rule" x1="${SVG_PADDING}" y1="${ruleY}" x2="${SVG_WIDTH - SVG_PADDING}" y2="${ruleY}"/>`);
    body.push(`<text class="overflow-note" x="${SVG_WIDTH / 2}" y="${height - 16}" text-anchor="middle">${escapeXml(overflowNote(hiddenCount))}</text>`);
  }

  const label = "SeLis sponsors — featured supporters and Afdian backers";
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SVG_WIDTH}" height="${height}" viewBox="0 0 ${SVG_WIDTH} ${height}" role="img" aria-label="${escapeXml(label)}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', sans-serif">`,
    `  <title>${escapeXml(label)}</title>`,
    `  <defs>`,
    `    <style>${hiddenCount > 0 ? SVG_STYLE + SVG_OVERFLOW_STYLE : SVG_STYLE}`,
    `    </style>`,
    `  </defs>`,
    ...body.map((line) => `  ${line}`),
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
  const date = utc8DateString(new Date(Date.parse(sponsor.lastSponsoredAt)));
  return `- **${escapeMarkdownInline(sponsor.name)}** · \`${date}\``;
}

/**
 * The full, uncapped honor roll. Unlike the README card this never truncates:
 * every featured sponsor and supporter is listed, newest first.
 */
export function renderSponsorsMarkdown(snapshot) {
  const { featured, supporters } = creditsFor(snapshot);
  const syncedOn = text(snapshot?.syncedOn);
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
    `## ✦ 特别鸣谢 · Featured Sponsors`,
    ``,
    bulletList(featured, `_暂无特别鸣谢记录（累计赞助满 88 元将置顶收录于此） · None yet (cumulative sponsorship of ¥88 or more is featured here)._`),
    ``,
    `## 发电支持 · Supporters`,
    ``,
    bulletList(supporters, `_虚位以待 · Every supporter on Afdian will be listed here automatically._`),
    ``,
    `## 贡献与测试致谢 · Contributors & Testing`,
    ``,
    `- [**mcss1314**](https://github.com/mcss1314) — 主要测试人员（Primary Tester），持续承担版本测试、问题复现，并提供详细反馈与改进建议。`,
    ``,
    `---`,
    ``,
    `${syncedOn ? `最近同步日期 · Last synced: \`${syncedOn}\` · ` : ""}[前往爱发电支持 SeLis · Support SeLis on Afdian](${AFDIAN_SPONSOR_URL}) · [中文说明](README.zh.md) · [English README](README.md)`,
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

export async function syncSponsors({
  rootDir = SCRIPT_ROOT,
  env = process.env,
  now = new Date(),
  fetchImpl = globalThis.fetch,
  clock = Date.now,
} = {}) {
  const userId = text(env.AFDIAN_USER_ID);
  const token = text(env.AFDIAN_TOKEN);
  if (!userId || !token) throw new Error("AFDIAN_USER_ID and AFDIAN_TOKEN are required for a sync");
  const request = { userId, token, fetchImpl, clock };
  const sponsors = await fetchAfdianPages({ ...request, endpoint: "query-sponsor" });
  const orders = await fetchAfdianPages({ ...request, endpoint: "query-order" });
  const overrides = await readSponsorsOverrides(rootDir);
  const snapshot = buildSponsorsSnapshot({ sponsors, orders, overrides, now });
  await writeSponsorsSnapshot(rootDir, snapshot);
  await writeSponsorsSvg(rootDir, snapshot);
  await writeSponsorsMarkdown(rootDir, snapshot);
  return snapshot;
}

async function main() {
  const rootDir = process.env.SELIS_SPONSORS_ROOT ? resolve(process.env.SELIS_SPONSORS_ROOT) : SCRIPT_ROOT;
  if (process.argv.includes("--render-only")) {
    const snapshot = await renderOnly(rootDir);
    const { featured, supporters } = creditsFor(snapshot);
    console.log(`sponsors: rendered ${SPONSORS_SVG_PATH} + ${SPONSORS_MD_PATH} (${featured.length} featured, ${supporters.length} supporters)`);
    return;
  }
  const snapshot = await syncSponsors({ rootDir });
  const featured = snapshot.sponsors.filter((sponsor) => sponsor.tier !== "supporter").length;
  console.log(`sponsors: synced ${snapshot.sponsors.length} entries (${featured} featured) to ${SPONSORS_JSON_PATH}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`sponsors: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
