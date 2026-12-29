import { createElement, useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../render/settings";
import { DEFAULT_VISUAL_PREFERENCES } from "../../render/visual/readerVisualPreferences";
import { createReactDomHarness } from "../../test/reactDomHarness";
import { DEFAULT_SPATIAL_PREFS } from "../../features/shelf/spatial/spatialTypes";
import {
  hasLegacyCustomShelvesToMigrate,
  loadCustomShelves,
  markLegacyCustomShelvesMigrated,
  type CustomShelf,
} from "../../features/shelf/customShelves";
import { useCustomShelves } from "../../features/shelf/useCustomShelves";
import {
  applyCommand,
  emptyOrganization,
  type OrganizationCommand,
  type OrganizationEnvelope,
} from "../libraryOrganization";
import { DEFAULT_READER_TAP_PREFERENCES } from "../readerTapRegions";
import { DEFAULT_SHARE_OPTIONS } from "../share/shareCardModel";
import type { ShelfEntry } from "../shelf/types";
import { onShelfPreferencesRestored } from "../shelfView/preferences";
import { uiText } from "../localization/UiLanguageProvider";
import type { ShelfNotice } from "../useShelfLibrary";
import { collectSettingsBackupPayload } from "./settingsSnapshot";
import { useSettingsBackupFlow } from "./useSettingsBackupFlow";

const bridgeMocks = vi.hoisted(() => ({
  inspectSettingsBackup: vi.fn(),
  exportSettingsBackup: vi.fn(),
  importSettingsBackupFonts: vi.fn(),
}));

vi.mock("./settingsBackupBridge", () => bridgeMocks);

const DEVICE_A = "00000000-0000-4000-8000-00000000000a";
const HASH_1 = "1".repeat(64);
const SHELF_ID = "33333333-3333-4333-8333-333333333371";
const FOLDER_ID = "44444444-4444-4444-8444-444444444471";

const entries: ShelfEntry[] = [
  {
    id: "b1",
    title: "Book 1",
    creator: "Author",
    fileName: "b1.epub",
    fileSize: 1,
    coverMime: "image/jpeg",
    addedAtMs: 1_000,
    lastReadAtMs: 0,
    spineIndex: 0,
    page: 0,
    progressPct: 0,
    anchorIndex: null,
    anchorRatio: null,
    contentHash: HASH_1,
    isNew: false,
  },
];

function makeBackupJson(customShelves: CustomShelf[]): string {
  return JSON.stringify(collectSettingsBackupPayload({
    settings: DEFAULT_SETTINGS,
    uiScale: 1,
    customThemes: { themes: [], selectedId: null },
    display: {
      textProjection: { mode: "original", rules: [] },
      visual: DEFAULT_VISUAL_PREFERENCES,
    },
    preferences: {
      uiLanguage: "zh-CN",
      uiMotion: "full",
      tapRegions: DEFAULT_READER_TAP_PREFERENCES,
      highlight: { style: "highlight", color: "yellow", custom: "#fff59d" },
      shareOptions: DEFAULT_SHARE_OPTIONS,
      batteryIndicator: false,
      returnPromptAutoHide: false,
      titlebarAutoHide: false,
      androidVolumeKeyTurn: false,
      androidVolumeKeyReverse: false,
      androidHideStatusBar: false,
      androidKeepScreenOn: false,
      shelfDensity: "standard",
      folderSort: null,
      spatialShelf: DEFAULT_SPATIAL_PREFS,
      customShelves,
    },
  }));
}

function makeHostProps(
  setShelfNotice: (notice: ShelfNotice | ((prev: ShelfNotice) => ShelfNotice)) => void,
  organization = emptyOrganization(),
): Parameters<typeof useSettingsBackupFlow>[0] {
  return {
    settings: DEFAULT_SETTINGS,
    settingsActions: {
      replaceFromBackup: vi.fn(),
    } as unknown as Parameters<typeof useSettingsBackupFlow>[0]["settingsActions"],
    uiScale: 1,
    displayPrefs: {
      customThemes: { stored: { themes: [], selectedId: null }, replaceAll: vi.fn() },
      textProjectionPreferences: { mode: "original", rules: [] },
      visualPreferences: DEFAULT_VISUAL_PREFERENCES,
      updateTextProjectionPreferences: vi.fn(),
      updateVisualPreferences: vi.fn(),
    } as unknown as Parameters<typeof useSettingsBackupFlow>[0]["displayPrefs"],
    commitThemeSettings: (apply: () => void) => apply(),
    fontLibrary: {
      userFonts: [],
      refreshFonts: vi.fn().mockResolvedValue([]),
    } as unknown as Parameters<typeof useSettingsBackupFlow>[0]["fontLibrary"],
    platformPrefs: {
      tapRegions: { preferences: DEFAULT_READER_TAP_PREFERENCES },
      batteryIndicatorEnabled: false,
      returnPromptAutoHide: false,
      volumeKeyTurn: false,
      volumeKeyReverse: false,
      hideReaderSystemStatusBar: false,
      keepScreenOnWhileReading: false,
      changeTapRegionPreferences: vi.fn(),
      changeBatteryIndicatorEnabled: vi.fn(),
      changeReturnPromptAutoHide: vi.fn(),
      changeVolumeKeyTurn: vi.fn(),
      changeVolumeKeyReverse: vi.fn(),
      changeHideReaderSystemStatusBar: vi.fn(),
      changeKeepScreenOnWhileReading: vi.fn(),
    } as unknown as Parameters<typeof useSettingsBackupFlow>[0]["platformPrefs"],
    readerZenMode: false,
    onReaderZenModeChange: vi.fn(),
    highlightPreferences: { style: "highlight", color: "yellow", custom: "#fff59d" },
    updateHighlightPreferences: vi.fn(),
    setShelfNotice,
    organization,
  };
}

function sampleBackupShelves(): CustomShelf[] {
  const stamp = { counter: 1, deviceId: DEVICE_A };
  return [
    {
      id: SHELF_ID,
      name: "专题",
      kind: "manual",
      bookHashes: [HASH_1],
      createdAtMs: 1_000,
      folders: {
        [FOLDER_ID]: { name: { value: "科幻", stamp }, parentId: { value: null, stamp } },
      },
      bookFolders: {
        [HASH_1]: { value: FOLDER_ID, stamp },
      },
    },
  ];
}

describe("useSettingsBackupFlow custom-shelf restoration", () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
      removeItem: (key: string) => { values.delete(key); },
    });
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("awaits importRestoredCustomShelves before announcing backup import success", async () => {
    const backupShelves = sampleBackupShelves();
    bridgeMocks.inspectSettingsBackup.mockResolvedValue({
      source: null,
      settingsJson: makeBackupJson(backupShelves),
      fontCount: 0,
      fontBytes: 0,
    });
    markLegacyCustomShelvesMigrated();

    let env: OrganizationEnvelope = { deviceId: DEVICE_A, counter: 0, state: emptyOrganization() };
    const known = new Set([HASH_1]);
    let releaseFolder!: () => void;
    const folderGate = new Promise<void>((resolve) => { releaseFolder = resolve; });
    const onApplyOrganization = vi.fn(async (cmd: OrganizationCommand) => {
      if (cmd.type === "createFolder") await folderGate;
      env = applyCommand(env, cmd, known);
    });

    const notices: ShelfNotice[] = [];
    const setShelfNotice = vi.fn((next: ShelfNotice | ((prev: ShelfNotice) => ShelfNotice)) => {
      notices.push(typeof next === "function" ? next(notices.at(-1) ?? null) : next);
    });

    let flow!: ReturnType<typeof useSettingsBackupFlow>;
    function Harness() {
      const custom = useCustomShelves({
        entries,
        organization: env.state,
        migrationReady: true,
        isPrivateSpace: false,
        onApplyOrganization,
      });
      useEffect(() => onShelfPreferencesRestored(({ customShelves }) => {
        if (Array.isArray(customShelves)) void custom.importRestoredCustomShelves(customShelves).catch(() => undefined);
      }), [custom]);
      flow = useSettingsBackupFlow(makeHostProps(setShelfNotice, env.state));
      return flow.dialog;
    }

    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(Harness));
      await dom.run(() => flow.onImportSettingsBackup());

      const confirmBtn = dom.container.querySelector<HTMLButtonElement>("button.primary");
      expect(confirmBtn).not.toBeNull();
      await dom.run(async () => {
        confirmBtn!.click();
        await new Promise((r) => setTimeout(r, 10));
      });

      // Still awaiting custom-shelf folder creation: MUST NOT announce success yet!
      expect(notices).toEqual([]);
      expect(flow.busy).toBe(true);

      await dom.run(async () => {
        releaseFolder();
        await new Promise((r) => setTimeout(r, 20));
      });

      expect(notices).toEqual([{ kind: "ok", text: uiText("shelfSettings.backup.imported") }]);
      expect(flow.busy).toBe(false);
      expect(hasLegacyCustomShelvesToMigrate()).toBe(false);
      expect(env.state.shelves?.[SHELF_ID]?.folders?.[FOLDER_ID]?.name.value).toBe("科幻");
      expect(env.state.shelves?.[SHELF_ID]?.bookFolders?.[HASH_1]?.value).toBe(FOLDER_ID);
    } finally {
      await dom.dispose();
    }
  });

  it("surfaces an error notice instead of false success when custom-shelf restoration is rejected as busy", async () => {
    const backupShelves = sampleBackupShelves();
    bridgeMocks.inspectSettingsBackup.mockResolvedValue({
      source: null,
      settingsJson: makeBackupJson(backupShelves),
      fontCount: 0,
      fontBytes: 0,
    });
    markLegacyCustomShelvesMigrated();

    let env: OrganizationEnvelope = { deviceId: DEVICE_A, counter: 0, state: emptyOrganization() };
    const known = new Set([HASH_1]);
    const onApplyOrganization = vi.fn(async (cmd: OrganizationCommand) => {
      if (cmd.type === "createFolder") {
        throw Object.assign(new Error(uiText("common.error.busy")), { code: "busy" });
      }
      env = applyCommand(env, cmd, known);
    });

    const notices: ShelfNotice[] = [];
    const setShelfNotice = vi.fn((next: ShelfNotice | ((prev: ShelfNotice) => ShelfNotice)) => {
      notices.push(typeof next === "function" ? next(notices.at(-1) ?? null) : next);
    });

    let flow!: ReturnType<typeof useSettingsBackupFlow>;
    function Harness() {
      const custom = useCustomShelves({
        entries,
        organization: env.state,
        migrationReady: true,
        isPrivateSpace: false,
        onApplyOrganization,
      });
      useEffect(() => onShelfPreferencesRestored(({ customShelves }) => {
        if (Array.isArray(customShelves)) void custom.importRestoredCustomShelves(customShelves).catch(() => undefined);
      }), [custom]);
      flow = useSettingsBackupFlow(makeHostProps(setShelfNotice, env.state));
      return flow.dialog;
    }

    const dom = createReactDomHarness();
    try {
      await dom.render(createElement(Harness));
      await dom.run(() => flow.onImportSettingsBackup());

      const confirmBtn = dom.container.querySelector<HTMLButtonElement>("button.primary");
      expect(confirmBtn).not.toBeNull();
      await dom.run(async () => {
        confirmBtn!.click();
        await new Promise((r) => setTimeout(r, 20));
      });

      expect(notices).toEqual([
        {
          kind: "error",
          text: uiText("shelfSettings.backup.failed", { error: uiText("common.error.busy") }),
        },
      ]);
      expect(hasLegacyCustomShelvesToMigrate()).toBe(true);
      expect(loadCustomShelves().map((s) => s.id)).toEqual([SHELF_ID]);
    } finally {
      await dom.dispose();
    }
  });
});
