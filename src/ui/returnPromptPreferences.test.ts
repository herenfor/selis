import { afterEach, expect, it, vi } from "vitest";
import { readReturnPromptAutoHide, writeReturnPromptAutoHide } from "./returnPromptPreferences";

afterEach(() => vi.unstubAllGlobals());

it("defaults to on and persists an explicit choice in device-local storage only", () => {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: data.get.bind(data), setItem: data.set.bind(data) });
  expect(readReturnPromptAutoHide()).toBe(true);
  writeReturnPromptAutoHide(false);
  expect([...data]).toEqual([["epub-reader:return-prompt-auto-hide", "false"]]);
  expect(readReturnPromptAutoHide()).toBe(false);
  writeReturnPromptAutoHide(true);
  expect(readReturnPromptAutoHide()).toBe(true);
});

it("still works with storage unavailable", () => {
  vi.stubGlobal("localStorage", undefined);
  expect(readReturnPromptAutoHide()).toBe(true);
  expect(() => writeReturnPromptAutoHide(false)).not.toThrow();
});
