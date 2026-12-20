import { beforeEach, describe, expect, it } from "vitest";
import {
  clearAppBuildSession,
  getAppBuildSession,
  setAppBuildSession,
} from "./appBuildSession";

describe("application build session", () => {
  beforeEach(() => clearAppBuildSession());

  it("stores an immutable desktop build projection", () => {
    const buildInfo = {
      version: "0.4.28",
      edition: "core" as const,
      protocolVersion: 1 as const,
      target: "x86_64-pc-windows-msvc",
      profile: "debug",
      debug: true,
    };
    const session = setAppBuildSession({ source: "desktop", buildInfo });
    expect(session).toEqual({ source: "desktop", edition: "core", debug: true, platform: "windows", shell: "desktop", buildInfo });
    expect(Object.isFrozen(session)).toBe(true);
    expect(Object.isFrozen(session.buildInfo)).toBe(true);
    expect(getAppBuildSession()).toBe(session);
  });

  it("marks a browser session as a web preview", () => {
    setAppBuildSession({ source: "browser", edition: "core", debug: true });
    expect(getAppBuildSession()).toEqual({
      source: "browser", edition: "core", debug: true, platform: "web", shell: "browser", buildInfo: null,
    });
  });

  it("does not retain session policy after reset", () => {
    setAppBuildSession({ source: "browser", edition: "core", debug: true });
    clearAppBuildSession();
    expect(getAppBuildSession()).toBeNull();
  });
});
