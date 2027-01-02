import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../../test/reactDomHarness";
import type { CloudSyncStatus } from "../../platform/cloudSyncNative";
import { CloudSyncPanel, cloudSyncFailureText } from "./CloudSyncPanel";
import { adoptCloudSyncStatus, resetCloudSyncStoreForTest } from "./cloudSyncStore";
import { recoverCloudBookUpload, resetCloudBookUploadStoreForTest } from "./cloudBookUploadStore";

const { invoke, runtime } = vi.hoisted(() => ({ invoke: vi.fn(), runtime: { platform: "windows" } }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../../platform/runtimeCapabilities", () => ({
  getRuntimeCapabilities: () => ({ platform: runtime.platform, supportsCloudSync: true }),
}));

const disconnected: CloudSyncStatus = {
  nativeReady: true, connection: null, phase: "error", lastSuccessAtMs: null,
  retryAtMs: null, lastError: null, pending: false, localChanged: false,
  issues: [], deviceCount: 0, cloudOnlyBookCount: 0, localRecoverySaved: false,
};

beforeEach(() => {
  resetCloudSyncStoreForTest();
  resetCloudBookUploadStoreForTest();
  invoke.mockReset();
  runtime.platform = "windows";
});

it("damaged sync state can be explicitly isolated before reconnecting, without a live connection", async () => {
  const problem = { ...disconnected, lastError: { code: "local-state-invalid", remote: null, repositoryCode: null } };
  const recovered = { ...disconnected, phase: "disconnected", localRecoverySaved: true };
  invoke.mockImplementation(async (command: string) => command === "cloud_sync_disconnect" ? recovered : problem);
  const dom = createReactDomHarness();
  try {
    await dom.render(createElement(CloudSyncPanel, { active: true }));
    expect(dom.container.textContent).toContain("本机同步记录已损坏");
    expect(dom.container.querySelector("input")).toBeNull();
    const button = (text: string) => Array.from(dom.container.querySelectorAll("button"))
      .find((item) => item.textContent === text)!;
    await dom.click(button("断开连接"));
    expect(invoke.mock.calls.filter(([command]) => command === "cloud_sync_disconnect")).toHaveLength(0);
    await dom.click(button("断开连接"));
    expect(invoke.mock.calls.filter(([command]) => command === "cloud_sync_disconnect")).toHaveLength(1);
    expect(dom.container.textContent).toContain("已另存");
    expect(dom.container.querySelector("input[type=password]")).not.toBeNull();
    expect(invoke.mock.calls.some(([command]) => command === "cloud_sync_test_connection" || command === "cloud_sync_connect")).toBe(false);
  } finally {
    await dom.dispose();
  }
});

it("a newer sync sidecar is shown as blocked, without a destructive recovery or connection form", async () => {
  invoke.mockResolvedValue({ ...disconnected, lastError: { code: "unsupported-local-version", remote: null, repositoryCode: null } });
  const dom = createReactDomHarness();
  try {
    await dom.render(createElement(CloudSyncPanel, { active: true }));
    expect(dom.container.textContent).toContain("请先更新本应用");
    expect(dom.container.querySelector("input")).toBeNull();
    expect(dom.container.querySelector("button")).toBeNull();
    expect(invoke.mock.calls).toEqual([["cloud_sync_get_status"]]);
  } finally {
    await dom.dispose();
  }
});

describe("Linux keyring not ready", () => {
  const notReady: CloudSyncStatus = { ...disconnected, nativeReady: false, phase: "disconnected" };
  const keyringFailure = { code: "native-bridge-unavailable", remote: null, repositoryCode: null };

  async function type(dom: ReturnType<typeof createReactDomHarness>, input: HTMLInputElement, text: string): Promise<void> {
    // Same value-change path as shelfFolderSearch.test: focus + key events on this DOM.
    Object.assign(input, { attachEvent() {}, detachEvent() {} });
    await dom.dispatch(input, new dom.window.Event("focusin", { bubbles: true }));
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, text);
    await dom.dispatch(input, new dom.window.Event("keyup", { bubbles: true }));
  }

  async function fill(dom: ReturnType<typeof createReactDomHarness>): Promise<HTMLButtonElement> {
    const inputs = Array.from(dom.container.querySelectorAll("input"));
    // Jianguoyun preset: username, password, folder, device name.
    await type(dom, inputs[0], "reader@example.com");
    await type(dom, dom.container.querySelector<HTMLInputElement>("input[type=password]")!, "app-password");
    return Array.from(dom.container.querySelectorAll("button")).find((item) => item.textContent === "测试连接")!;
  }

  it("keeps the form usable and says to unlock the keyring; a test retries it at once and the status is re-read", async () => {
    runtime.platform = "linux";
    invoke.mockImplementation(async (command: string) => {
      if (command === "cloud_sync_test_connection") throw keyringFailure;
      return notReady;
    });
    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(CloudSyncPanel, { active: true }));
      expect(dom.container.textContent).toContain("没有找到可用的系统密钥环");
      const inputs = Array.from(dom.container.querySelectorAll("input"));
      expect(inputs.length).toBeGreaterThan(0);
      expect(inputs.every((input) => !input.disabled)).toBe(true);
      expect(inputs.at(-1)!.value).toBe("Linux 电脑");
      const test = await fill(dom);
      expect(test.disabled).toBe(false);
      await dom.click(test);
      expect(dom.container.textContent).toContain("系统密钥环暂不可用。请启动并解锁密钥环后重试。");
      expect(invoke.mock.calls.map(([command]) => command)).toEqual(["cloud_sync_get_status", "cloud_sync_test_connection", "cloud_sync_get_status"]);
    } finally {
      await dom.dispose();
    }
  });

  it("once the retried test reaches the keyring the not-ready line goes away", async () => {
    runtime.platform = "linux";
    let ready = false;
    invoke.mockImplementation(async (command: string) => {
      if (command === "cloud_sync_test_connection") {
        ready = true;
        return { probeId: "p1", existingSpaceId: null, cloudBookCount: 0, devices: [], issues: [] };
      }
      return ready ? { ...notReady, nativeReady: true } : notReady;
    });
    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(CloudSyncPanel, { active: true }));
      await dom.click(await fill(dom));
      expect(dom.container.textContent).not.toContain("系统密钥环");
      expect(Array.from(dom.container.querySelectorAll("button")).some((item) => item.textContent === "创建并连接")).toBe(true);
    } finally {
      await dom.dispose();
    }
  });

  it("a locked keyring at save time names the keyring, not only a reconnect", () => {
    const t = ((key: string) => key) as unknown as Parameters<typeof cloudSyncFailureText>[0];
    const locked = { code: "credential-unavailable", remote: null, repositoryCode: null };
    runtime.platform = "linux";
    expect(cloudSyncFailureText(t, locked)).toBe("cloudSync.error.credential-unavailable.linux");
    runtime.platform = "windows";
    expect(cloudSyncFailureText(t, locked)).toBe("cloudSync.error.credential-unavailable");
  });

  it("Windows and Android keep blocking the form while secure storage is not ready", async () => {
    invoke.mockResolvedValue(notReady);
    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(CloudSyncPanel, { active: true }));
      expect(dom.container.textContent).toContain("这台设备的安全存储或证书校验暂不可用");
      expect(Array.from(dom.container.querySelectorAll("input")).every((input) => input.disabled)).toBe(true);
      expect(Array.from(dom.container.querySelectorAll("input")).at(-1)!.value).toBe("Windows 电脑");
    } finally {
      await dom.dispose();
    }
  });
});

describe("single-instance state toggle buttons", () => {
  async function typeInput(dom: ReturnType<typeof createReactDomHarness>, input: HTMLInputElement, text: string): Promise<void> {
    Object.assign(input, { attachEvent() {}, detachEvent() {} });
    await dom.dispatch(input, new dom.window.Event("focusin", { bubbles: true }));
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, text);
    await dom.dispatch(input, new dom.window.Event("keyup", { bubbles: true }));
  }

  it("ConnectForm preserves the primary action button DOM instance across test -> connect", async () => {
    const idleDisconnected: CloudSyncStatus = { ...disconnected, phase: "disconnected" };
    invoke.mockImplementation(async (command: string) => {
      if (command === "cloud_sync_test_connection") {
        return { probeId: "p1", existingSpaceId: null, cloudBookCount: 0, devices: [], issues: [] };
      }
      return idleDisconnected;
    });
    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(CloudSyncPanel, { active: true }));
      const inputs = Array.from(dom.container.querySelectorAll<HTMLInputElement>("input"));
      await typeInput(dom, inputs[0]!, "reader@example.com");
      await typeInput(dom, dom.container.querySelector<HTMLInputElement>("input[type=password]")!, "app-password");

      const actionBtnBefore = dom.container.querySelector<HTMLButtonElement>(".cloud-sync-form .shelf-settings-actions button")!;
      expect(actionBtnBefore.textContent).toBe("测试连接");

      await dom.click(actionBtnBefore);
      const actionBtnAfter = dom.container.querySelector<HTMLButtonElement>(".cloud-sync-form .shelf-settings-actions button")!;
      expect(actionBtnAfter).toBe(actionBtnBefore);
      expect(actionBtnAfter.textContent).toBe("创建并连接");
    } finally {
      await dom.dispose();
    }
  });

  it("ConnectedView preserves single button DOM instances across sync/stop confirm, identity reset confirm, and disconnect confirm", async () => {
    const connectedBase: CloudSyncStatus = {
      ...disconnected,
      phase: "idle",
      connection: {
        connectionId: "conn-1",
        baseUrl: "https://dav.jianguoyun.com/dav/",
        remoteRoot: "EPUBReader",
        username: "reader@example.com",
        deviceLabel: "Windows 电脑",
        spaceId: "space-1",
      },
      lastError: { code: "writer-identity-conflict", remote: null, repositoryCode: null },
      deviceCount: 1,
    };
    const syncingStatus: CloudSyncStatus = { ...connectedBase, phase: "syncing" };

    invoke.mockImplementation(async (command: string) => {
      if (command === "cloud_sync_get_status") return connectedBase;
      if (command === "cloud_sync_trigger") return syncingStatus;
      if (command === "cloud_sync_cancel") return connectedBase;
      if (command === "cloud_book_upload_current") {
        return { jobId: "upload-1", progress: null };
      }
      return connectedBase;
    });

    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(CloudSyncPanel, { active: true }));
      // Mark an active book transfer so stopping sync enters the two-step stop confirmation.
      await dom.run(async () => {
        await recoverCloudBookUpload();
      });

      const statusBtn = dom.container.querySelector<HTMLButtonElement>(".cloud-sync-status .shelf-settings-actions button")!;
      expect(statusBtn.textContent).toBe("立即同步");
      expect(statusBtn.className).toBe("ui-btn is-primary");

      // Idle -> syncing: same DOM button flips to Stop.
      await dom.click(statusBtn);
      const stopBtn = dom.container.querySelector<HTMLButtonElement>(".cloud-sync-status .shelf-settings-actions button")!;
      expect(stopBtn).toBe(statusBtn);
      expect(stopBtn.textContent).toBe("停止");
      expect(stopBtn.className).toBe("ui-btn");

      // Syncing -> stop confirmation (transferBusy = true): same DOM button flips to is-danger + sibling cancel mounts.
      await dom.click(stopBtn);
      const statusButtons = Array.from(dom.container.querySelectorAll<HTMLButtonElement>(".cloud-sync-status .shelf-settings-actions button"));
      expect(statusButtons).toHaveLength(2);
      expect(statusButtons[0]).toBe(statusBtn);
      expect(statusButtons[0]!.className).toBe("ui-btn is-danger");

      // Cancel stop confirmation -> idle: same DOM button preserved throughout.
      await dom.click(statusButtons[1]!);
      expect(dom.container.querySelector<HTMLButtonElement>(".cloud-sync-status .shelf-settings-actions button")).toBe(statusBtn);
      await dom.run(() => { adoptCloudSyncStatus(connectedBase); });
      const backToIdleBtn = dom.container.querySelector<HTMLButtonElement>(".cloud-sync-status .shelf-settings-actions button")!;
      expect(backToIdleBtn).toBe(statusBtn);
      expect(backToIdleBtn.textContent).toBe("立即同步");

      // Identity reset card: primary slot button stays the same DOM node when confirm text & cancel button appear.
      const cards = Array.from(dom.container.querySelectorAll<HTMLElement>(".shelf-settings-card"));
      const identityCard = cards.find((card) => card.querySelector("button")?.textContent === "生成本机新身份")!;
      const identityBtnBefore = identityCard.querySelector<HTMLButtonElement>(".shelf-settings-actions button")!;
      await dom.click(identityBtnBefore);
      const identityButtons = Array.from(identityCard.querySelectorAll<HTMLButtonElement>(".shelf-settings-actions button"));
      expect(identityButtons).toHaveLength(2);
      expect(identityButtons[0]).toBe(identityBtnBefore);
      expect(identityButtons[0]!.className).toBe("ui-btn is-danger");
      expect(identityCard.querySelector(".cloud-sync-confirm")).not.toBeNull();
      await dom.click(identityButtons[1]!);
      expect(identityCard.querySelector<HTMLButtonElement>(".shelf-settings-actions button")).toBe(identityBtnBefore);

      // Disconnect card: primary slot button stays the same DOM node across disconnect -> confirm -> cancel.
      const disconnectBtnBefore = dom.container.querySelector<HTMLButtonElement>(".cloud-sync-disconnect .shelf-settings-actions button")!;
      expect(disconnectBtnBefore.textContent).toBe("断开连接");
      await dom.click(disconnectBtnBefore);
      const disconnectButtons = Array.from(dom.container.querySelectorAll<HTMLButtonElement>(".cloud-sync-disconnect .shelf-settings-actions button"));
      expect(disconnectButtons).toHaveLength(2);
      expect(disconnectButtons[0]).toBe(disconnectBtnBefore);
      expect(disconnectButtons[0]!.className).toBe("ui-btn is-danger");
      await dom.click(disconnectButtons[1]!);
      expect(dom.container.querySelector<HTMLButtonElement>(".cloud-sync-disconnect .shelf-settings-actions button")).toBe(disconnectBtnBefore);
    } finally {
      await dom.dispose();
    }
  });
});
