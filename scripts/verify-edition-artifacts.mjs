import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, isAbsolute, relative, resolve, sep } from "node:path";
import { tsImport } from "tsx/esm/api";

// This script also runs as a plain Node child of build-frontend.mjs.
const { frontendOutDir, normalizeAppPlatform, shellForPlatform } =
  await tsImport("../src/config/platformValue.ts", import.meta.url);

const edition = (process.argv[2] ?? process.env.VITE_EDITION ?? "core").toLowerCase();
if (!new Set(["core", "ai"]).has(edition)) throw new Error("edition must be core or ai");
const platform = normalizeAppPlatform(process.env.VITE_APP_PLATFORM ?? "windows");
const shell = shellForPlatform(platform);
const outDir = join(process.cwd(), frontendOutDir(edition, platform));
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
const expected = { schemaVersion: 1, edition, platform, shell, version: JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")).version, expectedBackendFeature: edition, identifier: platform === "android" ? (edition === "ai" ? "dev.herenfor.epubreader.ai" : "dev.herenfor.epubreader") : (edition === "ai" ? "dev.epubreader.ai" : "dev.epubreader.app") };
for (const [key, value] of Object.entries(expected)) if (manifest[key] !== value) throw new Error(`edition manifest mismatch: ${key}`);
const fileNames = files.map((p) => p.slice(outDir.length + 1)).join("\n");
const text = files.filter((p) => /\.(?:m?js|css|html|json)$/i.test(p)).map((p) => readFileSync(p, "utf8")).join("\n");
const has = (needle) => text.includes(needle);
if (edition === "core" && (has("ai_hardware_probe") || has("硬件与资源探测"))) throw new Error("Core artifact contains hardware probe");
if (edition === "core" && has("epub-reader-model-lock-probe")) throw new Error("Core artifact contains model lock diagnostics");
const companionMarker = /pixi\.js|@pixi\/|pixi-live2d-display|live2d|CompanionPanel|companion-panel|ai_chat_stream|epub-reader-ai-companion-v1|\/__ai-companion\/|hiyori_free_t08/i;
const leakedMarker = fileNames.match(companionMarker) ?? text.match(companionMarker);
if (leakedMarker) throw new Error(`${edition} release contains experimental companion: ${leakedMarker[0]}`);
if (edition === "core") {
  // `ai_semantic*` is the C-58B native embedding/index IPC surface; Core must
  // never bundle a caller, and `semantic-section` marks the real UI entry.
  for (const needle of ["c57-dev-probe", "ai_model_", "ai_preparation", "ai_semantic", "epub-reader-rag-preparation", "PreparationSection", ".preparation-citation", "semantic-section", "SemanticSection", "ModelAssetsDevelopmentSection", "AiFoundationPanel", "ai-foundation-panel", ".ai-foundation-", ".model-assets-", "dev.epubreader.ai", "EPUB Reader AI"]) if (has(needle) || fileNames.includes(needle)) throw new Error(`Core artifact contains AI marker: ${needle}`);
  if (!has("corpusWorker")) throw new Error("Core artifact is missing corpusWorker");
} else {
  if (!existsSync(join(outDir, "c57-dev-probe", "probe.txt"))) throw new Error("AI artifact is missing the AI development probe");
  // Model management ships; preparation/semantic probe panels are debug UI.
  for (const needle of ["ai_hardware_probe", "ai_preparation", "ai_model_lock_probe", "ai_semantic_probe"]) if (has(needle)) throw new Error(`AI release contains debug probe: ${needle}`);
  for (const needle of ["AiFoundationPanel", "ai-foundation-panel", ".ai-foundation-", ".model-assets-", "ai_model_package_register_linked", "ai_model_download_enqueue"]) if (!has(needle) && !fileNames.includes(needle)) throw new Error(`AI artifact is missing marker: ${needle}`);
  if (!has("corpusWorker")) throw new Error("AI artifact is missing corpusWorker");
}
if (files.some(path => /\.(?:vrm|moc3)$/i.test(path) || /live2dcubismcore/i.test(path))) {
  throw new Error("Local-only companion materials must not enter a build");
}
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
if (edition === "core") {
  for (const dir of new Set([resolve("src-tauri/target-core/release"), resolve(targetDir, "release")])) {
    if (!existsSync(dir)) continue;
    for (const file of filesIn(dir)) {
      if (/^(?:lib)?(?:directml|onnxruntime).*\.(?:dll|dylib|so(?:\.\d+)*)$/i.test(basename(file))) {
        throw new Error(`Core release contains AI native library: ${file}`);
      }
    }
  }
}
writeFileSync(join(outDir, "artifact-manifest.json"), JSON.stringify(artifactManifest, null, 2) + "\n", "utf8");
console.log(`PASS: ${edition}/${platform} edition artifacts (${outDir})`);
