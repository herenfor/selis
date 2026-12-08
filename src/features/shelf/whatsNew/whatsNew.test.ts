import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { findReleaseNote, type ReleaseNote } from "../../../config/releaseNotes";
import type { SponsorsSnapshot } from "../../../config/sponsors";
import { createReactDomHarness } from "../../../test/reactDomHarness";
import { UiLanguageProvider } from "../../../ui/localization/UiLanguageProvider";
import { createUiLanguageStore } from "../../../ui/localization/core";
import { WhatsNewDialog, type WhatsNewKind } from "./WhatsNewDialog";

const note = findReleaseNote("0.4.16") as ReleaseNote;

const sponsors: SponsorsSnapshot = {
  schemaVersion: 1,
  syncedOn: "2026-01-02",
  featuredThresholdCny: 88,
  sponsors: [
    { id: "alpha", name: "Year Alpha", tier: "featured", lastSponsoredAt: "2026-01-01T00:00:00.000Z", featuredYears: [2026] },
    { id: "beta", name: "Year Beta", tier: "title", lastSponsoredAt: "2026-03-01T00:00:00.000Z", featuredYears: [2026] },
    { id: "old", name: "Old Year", tier: "featured", lastSponsoredAt: "2025-03-01T00:00:00.000Z", featuredYears: [2025] },
    { id: "supporter", name: "Older Supporter", tier: "supporter", lastSponsoredAt: "2026-02-01T00:00:00.000Z" },
  ],
};

interface RenderOptions {
  kind?: WhatsNewKind;
  open?: boolean;
  year?: number;
  snapshot?: SponsorsSnapshot;
  fromVersion?: string;
  onAcknowledge?: () => void;
  onClose?: () => void;
  onViewAllSponsors?: () => void;
}

async function renderDialog(options: RenderOptions = {}) {
  const dom = createReactDomHarness();
  const store = createUiLanguageStore({ read: () => "zh-CN", write: () => {}, systemLanguages: () => [] });
  const handlers = {
    onAcknowledge: options.onAcknowledge ?? vi.fn(),
    onClose: options.onClose ?? vi.fn(),
    onViewAllSponsors: options.onViewAllSponsors ?? vi.fn(),
  };
  await dom.render(createElement(UiLanguageProvider, {
    store,
    children: createElement(WhatsNewDialog, {
      open: options.open ?? true,
      kind: options.kind ?? "welcome",
      version: "0.4.16",
      releaseNote: note,
      fromVersion: options.fromVersion,
      year: options.year ?? 2026,
      sponsorsSnapshot: options.snapshot ?? sponsors,
      ...handlers,
    }),
  }));
  return { dom, handlers, store };
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
  return Array.from(container.querySelectorAll("button"))
    .find((button) => button.textContent?.includes(text)) as HTMLButtonElement;
}

describe("what's new dialog", () => {
  it("greets a first launch and starts reading", async () => {
    const { dom, handlers } = await renderDialog({ kind: "welcome" });
    try {
      const dialog = dom.container.querySelector('[role="dialog"]')!;
      expect(dialog.getAttribute("aria-modal")).toBe("true");
      expect(dom.container.textContent).toContain("欢迎使用 SeLis");
      expect(dom.container.textContent).toContain("一款安静、纯粹的本地阅读器");
      expect(dom.container.querySelector(".whats-new-version")?.textContent).toBe("v0.4.16");
      expect(dom.container.textContent).toContain("2026-12-06 发布");
      const primary = buttonByText(dom.container, "开始阅读");
      await dom.click(primary);
      expect(handlers.onAcknowledge).toHaveBeenCalledTimes(1);
    } finally {
      await dom.dispose();
    }
  });

  it("explains an upgrade from the previous version", async () => {
    const { dom, handlers } = await renderDialog({ kind: "updated", fromVersion: "0.4.14" });
    try {
      expect(dom.container.textContent).toContain("SeLis 已更新至 0.4.16");
      expect(dom.container.textContent).toContain("自 0.4.14 升级");
      expect(buttonByText(dom.container, "知道了")).toBeDefined();
      expect(dom.container.querySelector(".whats-new-featured")).not.toBeNull();
      expect(handlers.onAcknowledge).not.toHaveBeenCalled();
    } finally {
      await dom.dispose();
    }
  });

  it("replays the release from About without an upgrade lead", async () => {
    const { dom } = await renderDialog({ kind: "manual" });
    try {
      expect(dom.container.textContent).toContain("SeLis 0.4.16 更新说明");
      expect(dom.container.textContent).not.toContain("升级");
      expect(buttonByText(dom.container, "知道了")).toBeDefined();
    } finally {
      await dom.dispose();
    }
  });

  it("lists this release's notes by category", async () => {
    const { dom } = await renderDialog();
    try {
      const groups = Array.from(dom.container.querySelectorAll(".whats-new-group"), (group) => group.textContent);
      expect(groups).toHaveLength(3);
      expect(groups[0]).toContain("新增");
      expect(groups[0]).toContain("手机端底栏");
      expect(groups[1]).toContain("改进");
      expect(groups[2]).toContain("修复");
      expect(dom.container.querySelectorAll(".whats-new-list li").length).toBe(note.items.length);
    } finally {
      await dom.dispose();
    }
  });

  it("puts this year's featured sponsors in reverse chronological order", async () => {
    const onViewAllSponsors = vi.fn();
    const { dom } = await renderDialog({ year: 2026, onViewAllSponsors });
    try {
      const body = dom.container.querySelector(".whats-new-body")!;
      const featured = body.querySelector(".whats-new-featured")!;
      expect(dom.container.querySelector(".whats-new-body .whats-new-featured")).not.toBeNull();
      expect(body.lastElementChild).toBe(featured);
      expect(featured.textContent).toContain("2026 年度特别鸣谢");
      expect(featured.textContent).toContain("感谢以下读者的慷慨赞助");
      expect(Array.from(featured.querySelectorAll(".whats-new-sponsor-name"), (node) => node.textContent))
        .toEqual(["Year Beta", "Year Alpha"]);
      expect(featured.textContent).not.toContain("Old Year");
      expect(featured.textContent).not.toContain("Older Supporter");
      await dom.click(buttonByText(featured as HTMLElement, "查看完整致谢名单"));
      expect(onViewAllSponsors).toHaveBeenCalledTimes(1);
    } finally {
      await dom.dispose();
    }
  });

  it("omits the featured block entirely when the year has none", async () => {
    const { dom } = await renderDialog({ year: 2024 });
    try {
      expect(dom.container.querySelector(".whats-new-featured")).toBeNull();
      expect(dom.container.textContent).not.toContain("年度特别鸣谢");
      expect(dom.container.textContent).not.toContain("查看完整致谢名单");
      const dialog = dom.container.querySelector(".whats-new-dialog")!;
      expect(dialog.lastElementChild?.className).toBe("whats-new-footer");
    } finally {
      await dom.dispose();
    }
  });

  it("closes on the close button, Escape and the backdrop", async () => {
    const { dom, handlers } = await renderDialog();
    const window = dom.window;
    try {
      await dom.click(dom.container.querySelector(".whats-new-close")!);
      expect(handlers.onClose).toHaveBeenCalledTimes(1);

      const escape = new window.Event("keydown", { cancelable: true });
      Object.defineProperty(escape, "key", { value: "Escape" });
      await dom.run(() => { window.dispatchEvent(escape); });
      expect(handlers.onClose).toHaveBeenCalledTimes(2);

      await dom.click(dom.container.querySelector(".whats-new-backdrop")!);
      expect(handlers.onClose).toHaveBeenCalledTimes(3);
      expect(dom.container.querySelector('[role="dialog"]')?.getAttribute("aria-labelledby")).toBeTruthy();
    } finally {
      await dom.dispose();
    }
  });

  it("renders nothing while closed", async () => {
    const { dom } = await renderDialog({ open: false });
    try {
      expect(dom.container.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      await dom.dispose();
    }
  });
});
