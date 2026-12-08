import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { clearAppBuildSession, setAppBuildSession, type AppBuildSession } from "../config/appBuildSession";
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
    { id: "newest-featured", name: "Newest Featured", tier: "title", lastSponsoredAt: "2025-02-01T00:00:00.000Z" },
    { id: "newer-supporter", name: "Newer Supporter", tier: "supporter", lastSponsoredAt: "2025-01-01T00:00:00.000Z" },
    { id: "older-supporter", name: "Older Supporter", tier: "supporter", lastSponsoredAt: "2023-01-01T00:00:00.000Z" },
  ],
} as const;

describe("thanks & sponsors", () => {
  it("renders featured sponsors above supporters, each newest first", async () => {
    const dom = createReactDomHarness();
    const store = createUiLanguageStore({ read: () => "zh-CN", write: () => {}, systemLanguages: () => [] });
    try {
      await dom.render(createElement(UiLanguageProvider, { store, children: createElement(SponsorsPanel, { snapshot: sponsorsFixture }) }));
      const featured = dom.container.querySelector(".about-sponsors-section.is-featured")!;
      const supporters = Array.from(dom.container.querySelectorAll(".about-sponsors-section"))
        .find((section) => section.textContent?.includes("发电支持"))!;
      expect(featured.textContent).toContain("特别鸣谢");
      expect(featured.textContent).toContain("慷慨支持（按赞助时间倒序）");
      expect(featured.querySelectorAll(".about-sponsor-monogram")).toHaveLength(2);
      expect(Array.from(dom.container.querySelectorAll(".about-sponsors-section"))[0]).toBe(featured);
      expect(supporters.textContent).toContain("发电支持");
      expect(Array.from(dom.container.querySelectorAll(".about-sponsor-name"), (node) => node.textContent)).toEqual([
        "Newest Featured",
        "Older Featured",
        "Newer Supporter",
        "Older Supporter",
      ]);
      expect(dom.container.querySelector(".about-sponsors-snapshot")?.textContent).toContain("2025-06-01");
      expect(dom.container.querySelector(".about-sponsor-contributor-name")?.textContent).toBe("mcss1314");
      expect(dom.container.querySelector(".about-sponsor-contributor-role")?.textContent).toContain("主要测试");
      expect(dom.container.textContent).toContain("前往爱发电支持 SeLis");
      expect(dom.container.querySelector(".about-sponsors-empty")).toBeNull();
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
