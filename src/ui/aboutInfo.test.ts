import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { clearAppBuildSession, setAppBuildSession, type AppBuildSession } from "../config/appBuildSession";
import { createReactDomHarness } from "../test/reactDomHarness";
import { AboutInfo, projectAboutInfo } from "./AboutInfo";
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
