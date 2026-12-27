import { afterEach, describe, expect, it, vi } from "vitest";
import { parseHTML } from "linkedom";
import {
  confirmImpact,
  installDomHaptics,
  isHapticsEnabled,
  isHapticsSupported,
  lightImpact,
  parseHapticStyle,
  selectionImpact,
  setHapticsEnabled,
  triggerHaptic,
  type HapticStyle,
} from "./index";
import { setHapticsDriverForTest } from "../../platform/haptics";

afterEach(() => {
  setHapticsDriverForTest(null);
  setHapticsEnabled(true);
});

describe("standalone haptics module", () => {
  it("stays a silent no-op on unsupported desktop/web platforms", () => {
    expect(isHapticsSupported()).toBe(false);
    const impact = vi.fn();
    setHapticsDriverForTest({ isSupported: () => false, impact });
    lightImpact();
    confirmImpact();
    selectionImpact();
    expect(impact).not.toHaveBeenCalled();
  });

  it("dispatches light/confirm/selection with cooldown throttling and central enable toggle", () => {
    const impact = vi.fn();
    setHapticsDriverForTest({ isSupported: () => true, impact });
    expect(isHapticsSupported()).toBe(true);
    expect(isHapticsEnabled()).toBe(true);

    triggerHaptic("light", 100);
    // Within 40ms cooldown -> ignored so rapid double firing never double-buzzes.
    triggerHaptic("confirm", 120);
    // Past cooldown -> fires cleanly.
    triggerHaptic("confirm", 150);
    triggerHaptic("selection", 210);
    expect(impact.mock.calls).toEqual([["light"], ["confirm"], ["selection"]]);

    setHapticsEnabled(false);
    expect(isHapticsEnabled()).toBe(false);
    triggerHaptic("light", 400);
    expect(impact).toHaveBeenCalledTimes(3);
  });

  it("parses declarative data-haptic values with light default", () => {
    expect(parseHapticStyle(null)).toBe("light");
    expect(parseHapticStyle("")).toBe("light");
    expect(parseHapticStyle("light")).toBe("light");
    expect(parseHapticStyle("confirm")).toBe("confirm");
    expect(parseHapticStyle("selection")).toBe("selection");
    expect(parseHapticStyle("unknown")).toBe("light");
  });

  it("installs zero DOM listeners on unsupported platforms", () => {
    const addEventListener = vi.fn();
    const removeEventListener = vi.fn();
    const dispose = installDomHaptics(
      { addEventListener, removeEventListener },
      { isSupported: () => false },
    );
    expect(addEventListener).not.toHaveBeenCalled();
    dispose();
    expect(removeEventListener).not.toHaveBeenCalled();
  });

  it("delegates only to enabled elements marked with data-haptic and cleans up cleanly", () => {
    const { document, Event } = parseHTML(`
      <div>
        <button id="plain">Plain</button>
        <button id="del" data-haptic="light"><span id="del-icon">X</span></button>
        <button id="save" data-haptic="confirm">Save</button>
        <button id="bare" data-haptic>Bare</button>
        <button id="off" data-haptic="light" disabled>Disabled</button>
        <button id="aria-off" data-haptic="light" aria-disabled="true">AriaDisabled</button>
      </div>
    `);
    const fired: HapticStyle[] = [];
    const dispose = installDomHaptics(document, {
      isSupported: () => true,
      trigger: (style) => fired.push(style),
    });

    const click = (id: string) => {
      document.getElementById(id)!.dispatchEvent(new Event("click", { bubbles: true }));
    };

    click("plain");
    click("del-icon");
    click("save");
    click("bare");
    click("off");
    click("aria-off");
    expect(fired).toEqual(["light", "confirm", "light"]);

    dispose();
    click("del");
    expect(fired).toEqual(["light", "confirm", "light"]);
  });
});
