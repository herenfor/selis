import { defineConfig } from "vitest/config";
import { loadEnv } from "vite";
import { tsImport } from "tsx/esm/api";
import packageJson from "./package.json" with { type: "json" };
import { pdfAssets } from "./scripts/pdf-assets.mjs";
import react from "@vitejs/plugin-react";

type EditionValueModule = typeof import("./src/config/editionValue");
type PlatformValueModule = typeof import("./src/config/platformValue");
type AppUpdateSourceValueModule = typeof import("./src/config/appUpdateSourceValue");

const [
  { APP_PRODUCT_NAME, normalizeAppEdition },
  { frontendOutDir, normalizeAppPlatform, shellForPlatform },
  { resolveAppUpdateSource },
] = await Promise.all([
  tsImport("./src/config/editionValue.ts", import.meta.url) as Promise<EditionValueModule>,
  tsImport("./src/config/platformValue.ts", import.meta.url) as Promise<PlatformValueModule>,
  tsImport("./src/config/appUpdateSourceValue.ts", import.meta.url) as Promise<AppUpdateSourceValueModule>,
]);

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ".", "");
  // Core is the only supported edition; an explicit VITE_EDITION is still validated.
  const edition = normalizeAppEdition(env.VITE_EDITION ?? "core");
  const platform = normalizeAppPlatform(env.VITE_APP_PLATFORM ?? "windows");
  const shell = shellForPlatform(platform);
  const version = packageJson.version;
  const appTitle = APP_PRODUCT_NAME;
  // Android ships under its own application ID; Windows keeps the original
  // identifier because it names the existing app data directory.
  const identifier = platform === "android" ? "dev.herenfor.epubreader" : "dev.epubreader.app";
  // One resolved source feeds both the runtime constant and the build's
  // declaration, so the release script judges what the app will really call.
  const updateSource = resolveAppUpdateSource(env);
  // ER-0150: MOBI (MOBI6) stays hidden unless the build opts in; AZW3 is not gated.
  const mobiFormat = /^(?:1|on|true)$/i.test(env.VITE_MOBI_FORMAT ?? "");
  return {
    // Keep edition and target decisions in the compiled module graph. This
    // lets a desktop build remove Android-only branches instead of relying on
    // runtime DEV checks.
    define: {
      __APP_EDITION__: JSON.stringify(edition),
      __APP_PLATFORM__: JSON.stringify(platform),
      __APP_VERSION__: JSON.stringify(version),
      __APP_UPDATE_SOURCE__: JSON.stringify(updateSource),
      __MOBI_FORMAT__: JSON.stringify(mobiFormat),
    },
    plugins: [react(), pdfAssets(), {
      name: "edition-manifest",
      transformIndexHtml(html) {
        // The browser tab follows the product name; native windows keep the
        // title configured by their Tauri config.
        const withTitle = html.replace(/<title>[^<]*<\/title>/, `<title>${appTitle}</title>`);
        if (platform !== "android") return withTitle;
        // App settings own text/UI sizing; ImageViewer owns image pinch.
        return withTitle.replace(
          "width=device-width, initial-scale=1.0",
          "width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no",
        );
      },
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "edition-manifest.json",
          source: JSON.stringify({ schemaVersion: 1, edition, platform, shell, version, expectedBackendFeature: "core", identifier, mobiFormat }, null, 2) + "\n",
        });
        this.emitFile({
          type: "asset",
          fileName: "app-update-source.json",
          source: JSON.stringify({ schemaVersion: 1, ...updateSource }, null, 2) + "\n",
        });
      }
    }],
    publicDir: false,
    clearScreen: false,
    server: {
      // 注意：1420 曾被 Hyper-V 保留段占用；后改 5517，但 2025-08 电脑重启后
      // Track B (Zen UI 实验树) 锁定固定使用 5175，保持与浏览器 IndexedDB 存储源一致
      port: 5175,
      strictPort: true,
    },
    build: {
      target: "es2022",
      outDir: frontendOutDir(platform),
      emptyOutDir: true,
      rolldownOptions: {
        output: {
          assetFileNames: "assets/[name]-[hash][extname]",
        },
      },
    },
    // The corpus worker dynamically loads the cross-environment XML parser.
    // ES workers support the resulting split chunks; IIFE workers do not.
    worker: {
      format: "es",
    },
    test: {
      environment: "node",
      include: ["src/**/*.test.ts"],
    },
  };
});
