import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("Core rejects nested native AI libraries in the default and configured release trees", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "edition-artifacts-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const dist = join(cwd, "dist/core");
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(cwd, "package.json"), '{"version":"test"}');
  writeFileSync(join(dist, "edition-manifest.json"), JSON.stringify({
    schemaVersion: 1, edition: "core", platform: "windows", shell: "desktop",
    version: "test", expectedBackendFeature: "core", identifier: "dev.epubreader.app",
    mobiFormat: false,
  }));
  writeFileSync(join(dist, "main.js"), "/* corpusWorker */");
  const verify = () => spawnSync(process.execPath, [fileURLToPath(new URL("./verify-edition-artifacts.mjs", import.meta.url)), "core"], {
    cwd, encoding: "utf8", env: { ...process.env, CARGO_TARGET_DIR: "custom", VITE_APP_PLATFORM: "windows" },
  });
  assert.equal(verify().status, 0);
  for (const [target, library] of [["src-tauri/target-core", "DirectML.DlL"], ["custom", "ONNXRuntime_providers_shared.dll"]]) {
    const nested = join(cwd, target, "release/build/deps");
    mkdirSync(nested, { recursive: true });
    const file = join(nested, library);
    writeFileSync(file, "");
    const result = verify();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Core release contains AI native library/);
    assert.ok(result.stderr.includes(file));
    rmSync(file);
  }
});
