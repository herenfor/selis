import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, isAbsolute, relative, resolve, sep } from "node:path";
import { tsImport } from "tsx/esm/api";

// This script also runs as a plain Node child of build-frontend.mjs.
const { frontendOutDir, normalizeAppPlatform, shellForPlatform } =
  await tsImport("../src/config/platformValue.ts", import.meta.url);

// Core is the only supported edition; a mistyped argument still fails.
const edition = (process.argv[2] ?? process.env.VITE_EDITION ?? "core").trim().toLowerCase();
if (edition !== "core") throw new Error("edition must be core");
const platform = normalizeAppPlatform(process.env.VITE_APP_PLATFORM ?? "windows");
const shell = shellForPlatform(platform);
const outDir = join(process.cwd(), frontendOutDir(platform));
function* filesIn(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* filesIn(path);
    else yield path;
  }
}
if (!existsSync(outDir)) throw new Error(`missing ${outDir}`);
const files = [...filesIn(outDir)];
if (!existsSync(join(outDir, "edition-manifest.json"))) throw new Error("missing edition-manifest.json");
const manifest = JSON.parse(readFileSync(join(outDir, "edition-manifest.json"), "utf8"));
const mobiFormat = /^(?:1|on|true)$/i.test(process.env.VITE_MOBI_FORMAT ?? "");
const expected = { schemaVersion: 1, edition, platform, shell, version: JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")).version, expectedBackendFeature: edition, identifier: platform === "android" ? "dev.herenfor.epubreader" : "dev.epubreader.app", mobiFormat };
for (const [key, value] of Object.entries(expected)) if (manifest[key] !== value) throw new Error(`edition manifest mismatch: ${key}`);
const fileNames = files.map((p) => p.slice(outDir.length + 1)).join("\n");
const text = files.filter((p) => /\.(?:m?js|css|html|json)$/i.test(p)).map((p) => readFileSync(p, "utf8")).join("\n");
const has = (needle) => text.includes(needle);
if (has("ai_hardware_probe") || has("硬件与资源探测")) throw new Error("Core artifact contains hardware probe");
if (has("epub-reader-model-lock-probe")) throw new Error("Core artifact contains model lock diagnostics");
// Retired local-AI assets must never return to the Core bundle.
for (const needle of ["c57-dev-probe", "ai_model_", "ai_preparation", "ai_semantic", "ai_chat_stream", "epub-reader-rag-preparation", "PreparationSection", ".preparation-citation", "semantic-section", "SemanticSection", "ModelAssetsDevelopmentSection", "AiFoundationPanel", "ai-foundation-panel", ".ai-foundation-", ".model-assets-", "dev.epubreader.ai", "EPUB Reader AI", "CompanionPanel", "companion-panel", "epub-reader-ai-companion-v1", "/__ai-companion/", "pixi.js", "@pixi/", "live2d", "hiyori_free_t08"]) {
  if (has(needle) || fileNames.includes(needle)) throw new Error(`Core artifact contains local AI marker: ${needle}`);
}
if (files.some(path => /\.(?:vrm|moc3)$/i.test(path) || /live2dcubismcore/i.test(path))) {
  throw new Error("Local-only companion materials must not enter a build");
}
if (!has("corpusWorker")) throw new Error("Core artifact is missing corpusWorker");
// Record the Cargo target directory that was actually used. An explicit
// CARGO_TARGET_DIR (e.g. the Android entry point's src-tauri/target-android-core)
// must not be reported as the desktop default: downstream checks would look for
// the native artifacts in the wrong place. Directories inside the project become
// a project-relative path; directories outside it are kept verbatim, because a
// shortened "relative" path would silently point somewhere else.
const configuredTargetDir = (process.env.CARGO_TARGET_DIR ?? "").trim();
let targetDir = `src-tauri/target-${edition}`;
if (configuredTargetDir !== "") {
  const projectRelative = relative(process.cwd(), resolve(configuredTargetDir));
  const outsideProject = projectRelative === "" || projectRelative === ".." || projectRelative.startsWith(`..${sep}`) || isAbsolute(projectRelative);
  targetDir = outsideProject ? configuredTargetDir : projectRelative.split(sep).join("/");
}
const artifactManifest = { schemaVersion: 1, edition, platform, shell, profile: edition, identifier: expected.identifier, expectedBackendFeature: expected.expectedBackendFeature, tauriConfig: `src-tauri/tauri.${edition}.conf.json`, targetDir };
for (const dir of new Set([resolve("src-tauri/target-core/release"), resolve(targetDir, "release")])) {
  if (!existsSync(dir)) continue;
  for (const file of filesIn(dir)) {
    if (/^(?:lib)?(?:directml|onnxruntime).*\.(?:dll|dylib|so(?:\.\d+)*)$/i.test(basename(file))) {
      throw new Error(`Core release contains AI native library: ${file}`);
    }
  }
}
writeFileSync(join(outDir, "artifact-manifest.json"), JSON.stringify(artifactManifest, null, 2) + "\n", "utf8");
console.log(`PASS: ${edition}/${platform} edition artifacts (${outDir})`);
