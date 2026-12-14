import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { clearAppBuildSession, setAppBuildSession, type AppBuildSession } from "../config/appBuildSession";
import {
  AFDIAN_SPONSOR_URL, GITHUB_SPONSORS_ROSTER_URL, formatSponsorUrlLabel, parseSponsorsSnapshot,
  resolveReaderTier, selectSponsorsForCredits,
} from "../config/sponsors";
import * as appUpdate from "./appUpdate/appUpdateStore";
import { createReactDomHarness } from "../test/reactDomHarness";
import { AboutInfo, projectAboutInfo } from "./AboutInfo";
import { SponsorsPanel } from "../features/shelf/whatsNew/SponsorsPanel";
import { UiLanguageProvider } from "./localization/UiLanguageProvider";
import { createUiLanguageStore } from "./localization/core";

const nativeSession: AppBuildSession = {
  source: "desktop",
  edition: "core",
  debug: false,
  platform: "android",
  shell: "mobile",
  buildInfo: {
    version: "0.2.8",
    edition: "core",
    protocolVersion: 1,
    target: "aarch64-linux-android",
    profile: "release",
    debug: false,
  },
};

const browserSession: AppBuildSession = {
  source: "browser",
  edition: "core",
  debug: false,
  platform: "web",
  shell: "browser",
  buildInfo: null,
};

describe("about info projection", () => {
  it("uses handshake buildInfo for native sessions", () => {
    const result = projectAboutInfo(nativeSession, { version: "0.0.0", edition: "ai" });
    expect(result).toMatchObject({
      productName: "SeLis",
      version: "0.2.8",
      edition: "Core",
      channel: "Android 原生",
    });
  });

  it("uses the Vite compile-time version for browser previews", () => {
    const result = projectAboutInfo(browserSession, { version: "0.2.8", edition: "ai" });
    expect(result).toMatchObject({
      productName: "SeLis AI",
      version: "0.2.8",
      edition: "AI",
      channel: "Web 预览",
    });
  });

  it("never fakes a version without a bootstrap session", () => {
    expect(projectAboutInfo(null, { version: "0.2.8", edition: "core" })).toBeNull();
    expect(projectAboutInfo({ ...nativeSession, buildInfo: null } as AppBuildSession, { version: "0.2.8", edition: "core" })).toBeNull();
  });
});

it("updates the open 0.4.14 release notes when the UI language changes", async () => {
  const dom = createReactDomHarness();
  const store = createUiLanguageStore({ read: () => "zh-CN", write: () => {}, systemLanguages: () => [] });
  setAppBuildSession({
    source: "desktop",
    buildInfo: { ...nativeSession.buildInfo!, version: "0.4.14", target: "x86_64-pc-windows-msvc" },
  });
  try {
    await dom.render(createElement(UiLanguageProvider, { store, children: createElement(AboutInfo) }));
    const disclosure = dom.container.querySelector('button[aria-expanded="false"]')!;
    await dom.click(disclosure);
    const panel = dom.container.querySelector(".about-release-panel")!;
    const bullets = () => Array.from(panel.querySelectorAll("li"), (item) => item.textContent);
    const simplified = bullets();
    expect(simplified).toHaveLength(3);
    expect(simplified[0]).toContain("书架设置新增");

    await dom.run(() => { store.setPreference("en"); });
    expect(disclosure.querySelector("strong")?.textContent).toBe("What’s New");
    expect(dom.container.querySelector(".about-release-panel")).toBe(panel);
    expect(bullets()).toEqual([
      expect.stringContaining("Shortcuts and key features"),
      expect.stringContaining("Save Original Image"),
      expect.stringContaining("on one line"),
    ]);

    await dom.run(() => { store.setPreference("zh-TW"); });
    expect(bullets()).toEqual([
      expect.stringContaining("書架設定新增"),
      expect.stringContaining("儲存原圖"),
      expect.stringContaining("維持單行"),
    ]);

    await dom.run(() => { store.setPreference("zh-CN"); });
    expect(bullets()).toEqual(simplified);
  } finally {
    clearAppBuildSession();
    await dom.dispose();
  }
});

const sponsorsFixture = {
  schemaVersion: 1,
  syncedOn: "2025-06-01",
  featuredThresholdCny: 88,
  sponsors: [
    { id: "older-featured", name: "Older Featured", tier: "featured", lastSponsoredAt: "2024-01-01T00:00:00.000Z" },
    { id: "newest-featured", name: "Newest Featured", tier: "title", lastSponsoredAt: "2025-02-01T00:00:00.000Z",
      note: "Keep reading", url: "https://github.com/linjian-notes/" },
    { id: "older-patron", name: "Older Patron", tier: "patron", lastSponsoredAt: "2024-01-01T00:00:00.000Z" },
    { id: "newer-patron", name: "Newer Patron", tier: "featured", readerTier: "patron", note: "For all readers",
      url: "https://example.org", lastSponsoredAt: "2025-04-01T00:00:00.000Z" },
    { id: "expired", name: "Expired", tier: "featured", readerTier: null, lastSponsoredAt: "2024-01-01T00:00:00.000Z" },
    { id: "newer-supporter", name: "Newer Supporter", tier: "supporter", lastSponsoredAt: "2025-01-01T00:00:00.000Z" },
    { id: "older-supporter", name: "Older Supporter", tier: "supporter", lastSponsoredAt: "2023-01-01T00:00:00.000Z" },
  ],
} as const;

describe("thanks & sponsors", () => {
  it("validates both credit tracks and only keeps permitted, single-line profile fields", () => {
    const base = { name: "Reader", lastSponsoredAt: "2026-03-15", note: ` a\n\t\u0000b ${"📖".repeat(45)}`, url: "https://example.org/" };
    const snapshot = parseSponsorsSnapshot({ sponsors: [
      { ...base, id: "a", tier: "featured", readerTier: null },
      { ...base, id: "b", tier: "patron", readerTier: "invalid" },
      { ...base, id: "c", tier: "unknown" },
      { ...base, id: "d", tier: "supporter", readerTier: "title" },
      { ...base, id: "e", tier: "supporter", readerTier: "patron", note: "  \t" },
      { ...base, id: "a", tier: "supporter" },
    ] });
    const [expired, patron, supporter, promoted, blank] = snapshot.sponsors;
    expect(snapshot.sponsors).toHaveLength(5);
    expect(expired.note).toBe(`a b ${"📖".repeat(36)}`);
    expect(expired.url).toBe(base.url);
    expect(resolveReaderTier(expired)).toBeNull();
    expect(resolveReaderTier(patron)).toBe("patron");
    expect(patron.readerTier).toBeUndefined();
    expect(patron.note).toBe(expired.note);
    expect(patron.url).toBeUndefined();
    expect(supporter.tier).toBe("supporter");
    expect(supporter.note).toBeUndefined();
    expect(supporter.url).toBeUndefined();
    expect(promoted.url).toBe(base.url);
    expect(blank.note).toBeUndefined();
    expect(selectSponsorsForCredits(snapshot)).toEqual({ featured: [promoted], patrons: [patron, blank], supporters: [supporter] });
    expect(formatSponsorUrlLabel("https://github.com/linjian-notes/")).toBe("github.com/linjian-notes");
    for (const url of ["http://example.org", "javascript:alert(1)", "data:text/plain,x", "/page", "https://", base.url + "x".repeat(200)]) {
      const result = parseSponsorsSnapshot({ sponsors: [{ ...base, id: "x", tier: "featured", url }] });
      expect(result.sponsors[0].url).toBeUndefined();
    }
  });

  it("renders only active credits in three tiers, each newest first, and opens approved external links", async () => {
    const dom = createReactDomHarness();
    const store = createUiLanguageStore({ read: () => "zh-CN", write: () => {}, systemLanguages: () => [] });
    const open = vi.spyOn(appUpdate, "openExternalPage").mockImplementation(() => {});
    try {
      await dom.render(createElement(UiLanguageProvider, { store, children: createElement(SponsorsPanel, { snapshot: sponsorsFixture }) }));
      const featured = dom.container.querySelector(".about-sponsors-section.is-featured")!;
      const titles = () => Array.from(dom.container.querySelectorAll(".about-sponsors-title"), (node) => node.textContent);
      expect(titles()).toEqual(["✦ 星火鸣谢", "◈ 执灯支持", "微光同行", "贡献与测试致谢"]);
      expect(dom.container.textContent).not.toMatch(/¥88|¥20|¥5|展位|Expired/);
      expect(dom.container.querySelector(".about-sponsors-hint")).toBeNull();
      expect(featured.querySelectorAll(".about-sponsor-monogram")).toHaveLength(2);
      expect(featured.querySelector(".about-sponsor-tier")?.textContent).toBe("年度星火");
      expect(featured.querySelector(".about-sponsor-note")?.textContent).toBe("Keep reading");
      const plain = featured.querySelector(".about-sponsor-card.is-compact")!;
      expect(plain.querySelector("button, p")).toBeNull();
      const patrons = dom.container.querySelector(".about-patron-list")!;
      expect(patrons.querySelector(".about-patron-note")?.textContent).toBe("For all readers");
      expect(patrons.querySelectorAll(".about-patron-badge")).toHaveLength(2);
      expect(patrons.querySelector("button")).toBeNull();
      expect(patrons.querySelector(".about-patron-card.is-compact")!.querySelector("p")).toBeNull();
      expect(dom.container.querySelectorAll(".about-sponsor-chip")).toHaveLength(2);
      expect(Array.from(dom.container.querySelectorAll(".about-sponsor-name"), (node) => node.textContent)).toEqual([
        "Newest Featured",
        "Older Featured",
        "Newer Patron",
        "Older Patron",
        "Newer Supporter",
        "Older Supporter",
      ]);
      expect(dom.container.querySelector(".about-sponsors-snapshot")?.textContent).toContain("2025-06-01");
      expect(dom.container.querySelector(".about-sponsor-contributor-name")?.textContent).toBe("mcss1314");
      expect(dom.container.querySelector(".about-sponsor-contributor-role")?.textContent).toContain("主要测试");
      expect(dom.container.textContent).toContain("前往爱发电支持 SeLis");
      expect(dom.container.querySelector(".about-sponsors-empty")).toBeNull();
      const profile = featured.querySelector("button.about-sponsor-link")!;
      expect(profile.getAttribute("aria-label")).toBe("访问 Newest Featured 的主页");
      expect(profile.textContent).toBe("github.com/linjian-notes");
      const roster = dom.container.querySelector("button.about-sponsors-roster")!;
      expect(roster.textContent).toBe("查看 GitHub 完整永久致谢名册");
      await dom.click(profile);
      await dom.click(roster);
      await dom.click(dom.container.querySelector("button.about-sponsors-afdian")!);
      expect(open.mock.calls).toEqual([["https://github.com/linjian-notes/"], [GITHUB_SPONSORS_ROSTER_URL], [AFDIAN_SPONSOR_URL]]);
      await dom.run(() => { store.setPreference("zh-TW"); });
      expect(titles().slice(0, 2)).toEqual(["✦ 星火鳴謝", "◈ 執燈支持"]);
      await dom.run(() => { store.setPreference("en"); });
      expect(titles().slice(0, 3)).toEqual(["✦ Starlight Benefactors", "◈ Lantern Patrons", "Supporters"]);
    } finally {
      open.mockRestore();
      await dom.dispose();
    }
  });

  it("distinguishes a patrons-only snapshot from one with only expired sponsors", async () => {
    const dom = createReactDomHarness();
    const renderOnly = (id: string) => dom.render(createElement(SponsorsPanel, {
      snapshot: { ...sponsorsFixture, sponsors: sponsorsFixture.sponsors.filter((record) => record.id === id) },
    }));
    try {
      await renderOnly("newer-patron");
      expect(dom.container.querySelector(".about-sponsors-empty")).toBeNull();
      expect(dom.container.querySelector(".about-patron-card")).not.toBeNull();
      await renderOnly("expired");
      expect(dom.container.querySelector(".about-sponsors-empty")).not.toBeNull();
      expect(dom.container.querySelector("[data-sponsor-id]")).toBeNull();
      expect(dom.container.querySelector(".about-sponsors-roster")).not.toBeNull();
    } finally {
      await dom.dispose();
    }
  });

  it("shows the empty invitation only when the wall has no sponsor yet", async () => {
    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(SponsorsPanel, {
        snapshot: { schemaVersion: 1, syncedOn: null, featuredThresholdCny: 88, sponsors: [] },
      }));
      expect(dom.container.querySelector(".about-sponsors-empty")?.textContent).toContain("虚位以待");
      expect(dom.container.querySelector(".about-sponsors-section.is-featured")).toBeNull();
      expect(dom.container.querySelector(".about-sponsors-chips")).toBeNull();
      expect(dom.container.querySelector(".about-sponsors-snapshot")?.textContent).toContain("静态收录");
      expect(dom.container.textContent).not.toContain("截至");
    } finally {
      await dom.dispose();
    }
  });

  it("expands from its own SettingsRow, and can open on request", async () => {
    const dom = createReactDomHarness();
    const store = createUiLanguageStore({ read: () => "zh-CN", write: () => {}, systemLanguages: () => [] });
    setAppBuildSession({
      source: "desktop",
      buildInfo: { ...nativeSession.buildInfo!, version: "0.4.14", target: "x86_64-pc-windows-msvc" },
    });
    try {
      const element = (props: { initialSponsorsOpen?: boolean; sponsorsOpenRequestNonce?: number }) =>
        createElement(UiLanguageProvider, { store, children: createElement(AboutInfo, props) });
      await dom.render(element({ sponsorsOpenRequestNonce: 0 }));
      const row = Array.from(dom.container.querySelectorAll("button.shelf-settings-row"))
        .find((button) => button.textContent?.includes("致谢与赞助"))!;
      expect(row.getAttribute("aria-expanded")).toBe("false");
      expect(dom.container.querySelector(".about-sponsors-panel")).toBeNull();

      await dom.click(row);
      expect(row.getAttribute("aria-expanded")).toBe("true");
      expect(dom.container.querySelector(".about-sponsors-panel")).not.toBeNull();

      await dom.click(row);
      expect(dom.container.querySelector(".about-sponsors-panel")).toBeNull();

      await dom.render(element({ initialSponsorsOpen: true }));
      expect(dom.container.querySelector(".about-sponsors-panel")).not.toBeNull();
    } finally {
      clearAppBuildSession();
      await dom.dispose();
    }
  });

  it("reopens the What's New dialog only when this release has notes", async () => {
    const dom = createReactDomHarness();
    const store = createUiLanguageStore({ read: () => "zh-CN", write: () => {}, systemLanguages: () => [] });
    const reopen = vi.fn();
    setAppBuildSession({
      source: "desktop",
      buildInfo: { ...nativeSession.buildInfo!, version: "0.4.14", target: "x86_64-pc-windows-msvc" },
    });
    try {
      await dom.render(createElement(UiLanguageProvider, { store, children: createElement(AboutInfo, { onReopenWhatsNew: reopen }) }));
      const row = Array.from(dom.container.querySelectorAll("button.shelf-settings-row"))
        .find((button) => button.textContent?.includes("查看版本弹窗"))!;
      expect(row.textContent).toContain("打开本版欢迎与更新说明卡片");
      await dom.click(row);
      expect(reopen).toHaveBeenCalledTimes(1);

      clearAppBuildSession();
      setAppBuildSession({
        source: "desktop",
        buildInfo: { ...nativeSession.buildInfo!, version: "9.9.9", target: "x86_64-pc-windows-msvc" },
      });
      await dom.render(createElement(UiLanguageProvider, { store, children: createElement(AboutInfo, { onReopenWhatsNew: reopen }) }));
      expect(Array.from(dom.container.querySelectorAll("button.shelf-settings-row"))
        .some((button) => button.textContent?.includes("查看版本弹窗"))).toBe(false);
    } finally {
      clearAppBuildSession();
      await dom.dispose();
    }
  });
});
