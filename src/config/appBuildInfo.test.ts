import { describe, expect, it } from "vitest";
import { APP_BUILD_INFO_PROTOCOL_VERSION, AppBuildMismatchError, validateAppBuildInfo } from "./appBuildInfo";

const valid = {
  version: "0.4.34",
  edition: "core" as const,
  protocolVersion: APP_BUILD_INFO_PROTOCOL_VERSION,
  target: "x86_64-pc-windows-msvc",
  profile: "release",
  debug: false,
};

describe("app_build_info contract", () => {
  it("accepts a complete Core payload", () => {
    expect(validateAppBuildInfo(valid)).toEqual(valid);
  });

  it("rejects a backend that is not Core", () => {
    expect(() => validateAppBuildInfo({ ...valid, edition: "ai" }))
      .toThrow("前端为 core，后端为 ai");
    // The failure page recognises the mismatch by type, not by its wording.
    expect(() => validateAppBuildInfo({ ...valid, edition: "ai" })).toThrow(AppBuildMismatchError);
  });

  it("rejects malformed or incompatible payloads", () => {
    expect(() => validateAppBuildInfo(null)).toThrow("无效数据");
    expect(() => validateAppBuildInfo({ ...valid, protocolVersion: 2 }))
      .toThrow("协议版本不兼容");
    expect(() => validateAppBuildInfo({ ...valid, debug: "false" }))
      .toThrow("debug");
  });
});
