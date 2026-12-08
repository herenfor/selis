import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { DOMParser } from "@xmldom/xmldom";

import {
  FEATURED_THRESHOLD_CNY,
  SPONSORS_JSON_PATH,
  SPONSORS_SVG_PATH,
  afdianRequest,
  afdianSign,
  afdianSignInput,
  aggregateFeaturedYears,
  anonymizeUserId,
  buildSponsorsSnapshot,
  escapeXml,
  estimateTextWidth,
  md5Hex,
  parseSponsorsSnapshot,
  readSponsorsSnapshot,
  renderOnly,
  renderSponsorsSvg,
  utc8DateString,
  utc8Year,
} from "./sync-sponsors.mjs";

const scriptPath = resolve(dirname(fileURLToPath(import.meta.url)), "sync-sponsors.mjs");
const seconds = (iso) => Math.floor(Date.parse(iso) / 1000);

function sponsorItem({ userId = "raw-user", name = "Reader", amount = "100.00", lastPay = "2025-05-01T04:00:00Z" }) {
  return {
    user: { user_id: userId, name },
    all_sum_amount: amount,
    last_pay_time: seconds(lastPay),
  };
}

function orderItem({ userId = "raw-user", amount = "88.00", paidAt = "2025-05-01T04:00:00Z", status = 2, orderId = "order-secret" }) {
  return {
    user_id: userId,
    out_trade_no: orderId,
    status,
    total_amount: amount,
    show_amount: amount,
    create_time: seconds(paidAt),
    pay_time: seconds(paidAt),
  };
}

function renderSvg(snapshot) {
  return renderSponsorsSvg(snapshot);
}

function parseSvg(source) {
  const errors = [];
  const parser = new DOMParser({ onError: (level, message) => errors.push(`${level}:${message}`) });
  const document = parser.parseFromString(source, "image/svg+xml");
  assert.deepEqual(errors, []);
  assert.equal(document.documentElement.tagName, "svg");
  return document;
}

function snapshotOf(sponsors, overrides) {
  return buildSponsorsSnapshot({
    sponsors: Array.isArray(sponsors) ? sponsors : [sponsors],
    orders: [],
    overrides,
    now: new Date("2025-06-01T00:00:00Z"),
  });
}

describe("Afdian signing", () => {
  it("uses standard 32-char lowercase MD5", () => {
    assert.equal(md5Hex(""), "d41d8cd98f00b204e9800998ecf8427e");
    assert.equal(md5Hex("abc"), "900150983cd24fb0d6963f7d28e17f72");
    assert.match(md5Hex("SeLis"), /^[0-9a-f]{32}$/);
  });

  it("signs exactly token + params + ts + user_id", () => {
    const params = '{"page":1,"per_page":100}';
    assert.equal(
      afdianSignInput("test-token", params, 1700000000, "user-1"),
      'test-tokenparams{"page":1,"per_page":100}ts1700000000user_iduser-1',
    );
    assert.equal(
      afdianSign({ token: "test-token", params, ts: 1700000000, userId: "user-1" }),
      "97035710febbe9a79befc751363ea9d7",
    );
    // Objects and pre-serialized params sign the same payload.
    assert.equal(
      afdianSign({ token: "test-token", params: { page: 1, per_page: 100 }, ts: 1700000000, userId: "user-1" }),
      "97035710febbe9a79befc751363ea9d7",
    );
  });

  it("posts the documented form payload and reads data.list", async () => {
    let request;
    const result = await afdianRequest({
      endpoint: "query-sponsor",
      params: { page: 1, per_page: 100 },
      userId: "user-1",
      token: "test-token",
      clock: () => 1700000000 * 1000,
      fetchImpl: async (url, init) => {
        request = { url, init };
        return { ok: true, status: 200, json: async () => ({ ec: 200, em: "", data: { list: [{ user_id: "u" }], total_page: 1 } }) };
      },
    });
    assert.equal(request.url, "https://afdian.com/api/open/query-sponsor");
    assert.equal(request.init.method, "POST");
    const body = new URLSearchParams(request.init.body);
    assert.equal(body.get("user_id"), "user-1");
    assert.equal(body.get("params"), '{"page":1,"per_page":100}');
    assert.equal(body.get("ts"), "1700000000");
    assert.equal(body.get("sign"), afdianSign({ token: "test-token", params: { page: 1, per_page: 100 }, ts: 1700000000, userId: "user-1" }));
    assert.deepEqual(result.list, [{ user_id: "u" }]);
  });

  it("rejects a non-200 Afdian envelope", async () => {
    await assert.rejects(
      afdianRequest({
        endpoint: "query-order",
        params: { page: 1 },
        userId: "user-1",
        token: "token",
        fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ec: 400, em: "invalid sign" }) }),
      }),
      /invalid sign/,
    );
  });
});

describe("privacy and UTC+8 calendar math", () => {
  it("pseudonymizes ids and never keeps raw user ids", () => {
    const id = anonymizeUserId("raw-user-42");
    assert.match(id, /^[0-9a-f]{16}$/);
    assert.notEqual(id, "raw-user-42");
    const snapshot = snapshotOf(sponsorItem({ userId: "raw-user-42", name: "Anonymous" }));
    const serialized = JSON.stringify(snapshot);
    assert.equal(snapshot.sponsors[0].id, id);
    assert.ok(!serialized.includes("raw-user-42"));
    assert.ok(!renderSvg(snapshot).includes("raw-user-42"));
  });

  it("assigns the order year in UTC+8, not UTC", () => {
    // 23:30 on Dec 31 in Shanghai (15:30 UTC) still belongs to 2024.
    assert.equal(utc8Year(seconds("2024-12-31T15:30:00Z")), 2024);
    // 00:30 on Jan 1 in Shanghai (16:30 UTC on Dec 31) belongs to 2025.
    assert.equal(utc8Year(seconds("2024-12-31T16:30:00Z")), 2025);
    assert.equal(utc8DateString(new Date("2024-12-31T16:30:00Z")), "2025-01-01");
    assert.equal(utc8DateString(new Date("2024-12-31T15:59:59Z")), "2024-12-31");
  });

  it("aggregates paid orders per UTC+8 year and thresholds each year", () => {
    const orders = [
      orderItem({ amount: "50.00", paidAt: "2024-12-31T15:00:00Z" }),
      orderItem({ amount: "38.00", paidAt: "2024-12-31T15:30:00Z" }),
      orderItem({ amount: "90.00", paidAt: "2024-12-31T16:30:00Z" }),
    ];
    assert.deepEqual([...aggregateFeaturedYears(orders).get("raw-user")], [2024, 2025]);
    assert.equal(aggregateFeaturedYears([orderItem({ amount: "87.99", paidAt: "2025-05-01T04:00:00Z" })]).size, 0);
    // Refunded/unpaid rows never count.
    assert.equal(aggregateFeaturedYears([orderItem({ status: 1 })]).size, 0);
  });
});

describe("sponsor tiers and years", () => {
  it("features an all-time sum of 88 or more", () => {
    const snapshot = snapshotOf([
      sponsorItem({ userId: "a", name: "Featured", amount: "88.00", lastPay: "2025-05-02T04:00:00Z" }),
      sponsorItem({ userId: "b", name: "Supporter", amount: "87.99", lastPay: "2025-05-01T04:00:00Z" }),
      sponsorItem({ userId: "c", name: "Zero", amount: "0" }),
    ]);
    assert.deepEqual(snapshot.sponsors.map((sponsor) => [sponsor.name, sponsor.tier]), [
      ["Featured", "featured"],
      ["Supporter", "supporter"],
    ]);
    assert.equal(snapshot.featuredThresholdCny, FEATURED_THRESHOLD_CNY);
  });

  it("keeps each qualifying order year as featuredYears", () => {
    const snapshot = buildSponsorsSnapshot({
      sponsors: [sponsorItem({ amount: "200.00", lastPay: "2025-05-01T04:00:00Z" })],
      orders: [
        orderItem({ amount: "88.00", paidAt: "2023-07-01T04:00:00Z" }),
        orderItem({ amount: "20.00", paidAt: "2024-07-01T04:00:00Z" }),
        orderItem({ amount: "100.00", paidAt: "2025-02-01T04:00:00Z" }),
      ],
      now: new Date("2025-06-01T00:00:00Z"),
    });
    assert.deepEqual(snapshot.sponsors[0].featuredYears, [2023, 2025]);
  });

  it("falls back to the current UTC+8 year only when no orders disprove it", () => {
    const sponsor = sponsorItem({ amount: "120.00", lastPay: "2025-03-01T04:00:00Z" });
    const fallback = buildSponsorsSnapshot({ sponsors: [sponsor], orders: [], now: new Date("2025-06-01T00:00:00Z") });
    assert.deepEqual(fallback.sponsors[0].featuredYears, [2025]);

    const disproved = buildSponsorsSnapshot({
      sponsors: [sponsor],
      orders: [orderItem({ amount: "10.00", paidAt: "2025-03-01T04:00:00Z" })],
      now: new Date("2025-06-01T00:00:00Z"),
    });
    assert.equal(disproved.sponsors[0].featuredYears, undefined);

    const pastYear = buildSponsorsSnapshot({
      sponsors: [sponsorItem({ amount: "120.00", lastPay: "2023-03-01T04:00:00Z" })],
      orders: [],
      now: new Date("2025-06-01T00:00:00Z"),
    });
    assert.equal(pastYear.sponsors[0].featuredYears, undefined);
  });

  it("orders sponsors newest first with a deterministic id tie-break", () => {
    const snapshot = snapshotOf([
      sponsorItem({ userId: "old", name: "Old", lastPay: "2023-01-01T00:00:00Z" }),
      sponsorItem({ userId: "new", name: "New", lastPay: "2026-01-01T00:00:00Z" }),
      sponsorItem({ userId: "tie-b", name: "Tie B", lastPay: "2025-01-01T00:00:00Z" }),
      sponsorItem({ userId: "tie-a", name: "Tie A", lastPay: "2025-01-01T00:00:00Z" }),
    ]);
    const tieOrder = ["tie-a", "tie-b"]
      .sort((left, right) => anonymizeUserId(left) < anonymizeUserId(right) ? -1 : 1)
      .map((userId) => userId === "tie-a" ? "Tie A" : "Tie B");
    assert.deepEqual(snapshot.sponsors.map((sponsor) => sponsor.name), ["New", ...tieOrder, "Old"]);
  });

  it("sets syncedOn in UTC+8", () => {
    const snapshot = buildSponsorsSnapshot({ sponsors: [], orders: [], now: new Date("2024-12-31T16:30:00Z") });
    assert.equal(snapshot.syncedOn, "2025-01-01");
  });
});

describe("overrides", () => {
  it("hides, renames, retiers and merges manual sponsors", () => {
    const hiddenId = anonymizeUserId("hidden");
    const renamedId = anonymizeUserId("renamed");
    const retieredId = anonymizeUserId("retiered");
    const snapshot = buildSponsorsSnapshot({
      sponsors: [
        sponsorItem({ userId: "hidden", name: "Hidden" }),
        sponsorItem({ userId: "renamed", name: "Old Name", lastPay: "2025-02-01T00:00:00Z" }),
        sponsorItem({ userId: "retiered", name: "Retiered", amount: "10.00", lastPay: "2025-03-01T00:00:00Z" }),
      ],
      orders: [],
      now: new Date("2025-06-01T00:00:00Z"),
      overrides: {
        schemaVersion: 1,
        hiddenIds: [hiddenId],
        renameById: { [renamedId]: "New Name" },
        tierOverrides: { [retieredId]: "title" },
        manualSponsors: [{
          id: "manual-colophon",
          name: "Manual Sponsor",
          tier: "supporter",
          lastSponsoredAt: "2026-01-01T00:00:00Z",
          featuredYears: [2026],
        }],
      },
    });
    assert.deepEqual(snapshot.sponsors.map((sponsor) => [sponsor.name, sponsor.tier]), [
      ["Manual Sponsor", "supporter"],
      ["Retiered", "title"],
      ["New Name", "featured"],
    ]);
    assert.deepEqual(snapshot.sponsors[0].featuredYears, [2026]);
    assert.ok(!JSON.stringify(snapshot).includes(hiddenId));
  });

  it("ignores malformed manual sponsors and unknown override fields", () => {
    const snapshot = buildSponsorsSnapshot({
      sponsors: [],
      orders: [],
      overrides: {
        hiddenIds: "nope",
        renameById: null,
        tierOverrides: { missing: "made-up" },
        manualSponsors: [{ id: "", name: "Broken" }, { id: "ok", name: "Fine", tier: "supporter", lastSponsoredAt: "not a date" }],
      },
    });
    assert.deepEqual(snapshot.sponsors, []);
  });
});

describe("privacy redaction", () => {
  it("writes no raw user id, order id or exact amount", () => {
    const snapshot = buildSponsorsSnapshot({
      sponsors: [
        sponsorItem({ userId: "raw-secret-uid", name: "Private Reader", amount: "123.45" }),
        sponsorItem({ userId: "raw-secret-uid-2", name: "Other Reader", amount: "99.99", lastPay: "2025-04-01T00:00:00Z" }),
      ],
      orders: [
        orderItem({ userId: "raw-secret-uid", amount: "123.45", orderId: "ORDER-PRIVATE-1", paidAt: "2025-05-01T04:00:00Z" }),
      ],
      now: new Date("2025-06-01T00:00:00Z"),
    });
    const json = JSON.stringify(snapshot);
    const svg = renderSponsorsSvg(snapshot);
    for (const secret of ["raw-secret-uid", "raw-secret-uid-2", "ORDER-PRIVATE-1", "123.45", "99.99", "all_sum_amount", "last_pay_time"]) {
      assert.ok(!json.includes(secret), `JSON leaked ${secret}`);
      assert.ok(!svg.includes(secret), `SVG leaked ${secret}`);
    }
    assert.equal(snapshot.sponsors[0].id, anonymizeUserId("raw-secret-uid"));
    assert.deepEqual(snapshot.sponsors[0].featuredYears, [2025]);
    assert.equal(snapshot.sponsors[0].lastSponsoredAt, "2025-05-01T04:00:00.000Z");
  });
});

describe("SVG rendering", () => {
  const featured = (overrides = {}) => ({
    id: `featured-${overrides.id ?? "a"}`,
    name: "Featured Reader",
    tier: "featured",
    lastSponsoredAt: "2025-05-01T00:00:00.000Z",
    ...overrides,
  });
  const supporter = (overrides = {}) => ({
    id: `supporter-${overrides.id ?? "a"}`,
    name: "Supporter",
    tier: "supporter",
    lastSponsoredAt: "2025-04-01T00:00:00.000Z",
    ...overrides,
  });
  const snapshot = (sponsors) => ({ schemaVersion: 1, syncedOn: "2025-06-01", featuredThresholdCny: 88, sponsors });

  it("renders the documented headings, palette and dynamic size as valid XML", () => {
    const source = renderSponsorsSvg(snapshot([
      featured({ id: "older", name: "Older Featured", lastSponsoredAt: "2025-01-01T00:00:00.000Z" }),
      featured({ id: "newer", name: "Newer Featured", lastSponsoredAt: "2025-06-01T00:00:00.000Z" }),
      supporter({ id: "one", name: "Supporter One" }),
    ]));
    const document = parseSvg(source);
    assert.equal(document.documentElement.getAttribute("width"), "860");
    assert.ok(Number(document.documentElement.getAttribute("height")) > 200);
    assert.ok(source.includes("赞助致谢 · Sponsors"));
    assert.ok(source.includes("感谢每一位在爱发电支持 SeLis 持续开发与维护的读者（按赞助时间倒序）"));
    assert.ok(source.includes("✦ 特别鸣谢 · Featured Sponsors"));
    assert.ok(source.includes("发电支持 · Supporters"));
    assert.ok(source.includes("#faf8f4"));
    assert.ok(source.includes("@media (prefers-color-scheme: dark)"));
    assert.ok(source.includes("#16181d"));

    // Featured section (and its newest badge) comes before the supporter section.
    const featuredAt = source.indexOf("✦ 特别鸣谢 · Featured Sponsors");
    const newerAt = source.indexOf("Newer Featured");
    const olderAt = source.indexOf("Older Featured");
    const supportersAt = source.indexOf("发电支持 · Supporters");
    assert.ok(featuredAt > 0 && newerAt > featuredAt && olderAt > newerAt && supportersAt > olderAt);
    assert.ok(Math.abs(estimateTextWidth("A", 10) - 5.6) < 1e-9);
  });

  it("escapes every name and leaves the XML parseable", () => {
    const tricky = `A & B <tag> "q" 'x'`;
    const source = renderSponsorsSvg(snapshot([featured({ name: tricky }), supporter({ name: tricky })]));
    const document = parseSvg(source);
    assert.ok(!source.includes("<script>"));
    assert.ok(source.includes("&amp;"));
    assert.ok(source.includes("&lt;tag&gt;"));
    assert.ok(source.includes("&quot;"));
    assert.ok(source.includes("&apos;"));
    const texts = Array.from(document.getElementsByTagName("text"), (node) => node.textContent);
    assert.ok(texts.includes(tricky));
    assert.equal(escapeXml(tricky), `A &amp; B &lt;tag&gt; &quot;q&quot; &apos;x&apos;`);
  });

  it("renders the empty state only when both sections are empty", () => {
    const empty = renderSponsorsSvg(snapshot([]));
    parseSvg(empty);
    assert.ok(empty.includes("虚位以待 · 每一份在爱发电的支持都会在每日自动同步后收录于此"));
    assert.ok(empty.includes("Every supporter on Afdian will be listed here automatically."));
    assert.ok(!empty.includes("✦ 特别鸣谢 · Featured Sponsors"));
    assert.ok(!empty.includes("发电支持 · Supporters"));

    const withSupporters = renderSponsorsSvg(snapshot([supporter({})]));
    assert.ok(!withSupporters.includes("虚位以待"));
    assert.ok(withSupporters.includes("发电支持 · Supporters"));
  });

  it("grows with the number of rows", () => {
    const one = parseSvg(renderSponsorsSvg(snapshot([featured({})])));
    const many = parseSvg(renderSponsorsSvg(snapshot(Array.from({ length: 9 }, (_, index) => featured({ id: String(index), name: `Reader ${index}` })))));
    assert.ok(Number(many.documentElement.getAttribute("height")) > Number(one.documentElement.getAttribute("height")));
  });
});

describe("snapshot reading and --render-only", () => {
  it("validates a stored snapshot with fallbacks for missing fields", () => {
    const parsed = parseSponsorsSnapshot({
      syncedOn: "2025-06-01",
      sponsors: [
        { id: "a", name: "Ok", tier: "supporter", lastSponsoredAt: "2025-01-01T00:00:00.000Z" },
        { id: "b", name: "Bad tier", tier: "vip", lastSponsoredAt: "2025-02-01T00:00:00.000Z", featuredYears: [2025, 2025, 2024] },
        { id: "c", name: "", lastSponsoredAt: "2025-03-01T00:00:00.000Z" },
        { name: "Missing id" },
      ],
    });
    assert.equal(parsed.featuredThresholdCny, FEATURED_THRESHOLD_CNY);
    assert.deepEqual(parsed.sponsors.map((sponsor) => sponsor.name), ["Ok", "Bad tier"]);
    assert.equal(parsed.sponsors[1].tier, "supporter");
    assert.deepEqual(parsed.sponsors[1].featuredYears, [2024, 2025]);
  });

  it("renders the existing sponsors.json without network access or rewrites", async () => {
    const root = await mkdtemp(join(tmpdir(), "selis-sponsors-"));
    try {
      await mkdir(join(root, "src/config"), { recursive: true });
      const snapshot = {
        schemaVersion: 1,
        syncedOn: "2025-06-01",
        featuredThresholdCny: 88,
        sponsors: [
          { id: "new-featured", name: "New Featured", tier: "featured", lastSponsoredAt: "2025-05-01T00:00:00.000Z", featuredYears: [2025] },
          { id: "supporter", name: "Quiet Supporter", tier: "supporter", lastSponsoredAt: "2025-04-01T00:00:00.000Z" },
        ],
      };
      const jsonPath = join(root, SPONSORS_JSON_PATH);
      await writeFile(jsonPath, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
      const before = await readFile(jsonPath, "utf8");

      const read = await readSponsorsSnapshot(root);
      assert.equal(read.sponsors.length, 2);
      await renderOnly(root);
      const fromCli = spawnSync(process.execPath, [scriptPath, "--render-only"], {
        env: { ...process.env, AFDIAN_USER_ID: "", AFDIAN_TOKEN: "", SELIS_SPONSORS_ROOT: root },
        encoding: "utf8",
      });
      assert.equal(fromCli.status, 0, fromCli.stderr);
      assert.match(fromCli.stdout, /rendered .*sponsors\.svg/);

      const svg = await readFile(join(root, SPONSORS_SVG_PATH), "utf8");
      parseSvg(svg);
      assert.ok(svg.includes("New Featured"));
      assert.ok(svg.includes("Quiet Supporter"));
      assert.equal(await readFile(jsonPath, "utf8"), before);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refuses a network sync without secrets", async () => {
    const root = await mkdtemp(join(tmpdir(), "selis-sponsors-nosecret-"));
    try {
      const fromCli = spawnSync(process.execPath, [scriptPath], {
        env: { ...process.env, AFDIAN_USER_ID: "", AFDIAN_TOKEN: "", SELIS_SPONSORS_ROOT: root },
        encoding: "utf8",
      });
      assert.equal(fromCli.status, 1);
      assert.match(fromCli.stderr, /AFDIAN_USER_ID and AFDIAN_TOKEN are required/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
