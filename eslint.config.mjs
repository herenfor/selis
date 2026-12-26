import tsParser from "@typescript-eslint/parser";
import tsPlugin from "@typescript-eslint/eslint-plugin";
import reactHooks from "eslint-plugin-react-hooks";

// Fast feedback on direct imports. layerBoundaries.test.ts also resolves barrels
// and walks the full dependency graph of the two headless feature entry points.
function layerBoundary(layer, forbidden) {
  return {
    name: `reader/layers/${layer}`,
    files: [`src/${layer}/**/*.{ts,tsx}`],
    ignores: ["**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [{
          regex: String.raw`^(?:\.{1,2}/|@/|/?src/)+(?:${forbidden})(?:[./?#]|$)`,
          message: `Keep ${layer} independent of higher layers. Move shared logic down instead.`,
        }],
      }],
    },
  };
}

export default [
  {
    ignores: ["dist/**", "src-tauri/**", "docs/**", "scripts/**", ".*/**"],
  },
  layerBoundary("config", "core|platform|render|features|ui|App"),
  layerBoundary("core", "platform|render|features|ui|App"),
  layerBoundary("platform", "render|features|ui|App"),
  layerBoundary("render", String.raw`ui|App|features(?!/chapter-pipeline(?:/|$)|/reader-runtime/interactionIdleGate(?:\.ts)?$)`),
  {
    name: "reader/react-hooks",
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["**/*.test.ts", "src/test/**"],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: "latest",
      sourceType: "module",
    },
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      // Ref-owned lifetimes need individual review, not automatic dependency additions.
      "react-hooks/exhaustive-deps": "warn",
    },
  },
  {
    name: "reader/strict-non-ai",
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["**/*.test.ts", "src/test/**"],
    languageOptions: {
      parser: tsParser,
      parserOptions: { project: "./tsconfig.json", tsconfigRootDir: import.meta.dirname },
    },
    plugins: { "@typescript-eslint": tsPlugin },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "no-empty": ["error", { allowEmptyCatch: false }],
    },
  },
];
