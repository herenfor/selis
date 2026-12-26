import { readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const root = resolve("src");
const sourcePath = (file: string) => relative(root, file).split(sep).join("/");
const options = { moduleResolution: ts.ModuleResolutionKind.Bundler, resolveJsonModule: true };

function dependency(from: string, specifier: string): string {
  const [id] = specifier.split(/[?#]/);
  if (!id.startsWith(".")) return `npm:${id}`;

  // Resolve .ts, .tsx and directory barrels like tsc; assets such as CSS use exact paths.
  const file = ts.resolveModuleName(id, from, options, ts.sys).resolvedModule?.resolvedFileName
    ?? resolve(dirname(from), id);
  if (!ts.sys.fileExists(file)) throw new Error(`Unresolved import: ${sourcePath(from)} -> ${specifier}`);
  return sourcePath(file);
}

function dependencies(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  const targets: string[] = [];
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
    const specifier = statement.moduleSpecifier;
    if (specifier && ts.isStringLiteral(specifier)) targets.push(dependency(file, specifier.text));
  }
  return targets;
}

const files = ts.sys.readDirectory(root, [".ts", ".tsx"], ["**/*.test.ts", "**/*.test.tsx", "test"]).sort();
const graph = new Map(files.map((file) => [sourcePath(file), dependencies(file)]));

function headlessFeature(path: string): boolean {
  return path.startsWith("features/chapter-pipeline/") || path === "features/reader-runtime/interactionIdleGate.ts";
}

function ui(path: string): boolean {
  return path.startsWith("ui/") || /^App(?:\.|\/)/.test(path);
}

describe("production layer boundaries", () => {
  const layers = ["config", "core", "platform"];
  layers.forEach((layer, index) => {
    it(`${layer} depends only on itself and lower layers`, () => {
      const allowed = layers.slice(0, index + 1);
      const violations: string[] = [];
      for (const [from, targets] of graph) {
        if (!from.startsWith(`${layer}/`)) continue;
        for (const to of targets) {
          if (layer !== "config" && to.startsWith("npm:")) continue;
          if (!allowed.includes(to.split("/")[0])) violations.push(`${from} -> ${to}`);
        }
      }
      expect(violations).toEqual([]);
    });
  });

  it("render never imports UI, App or non-headless features", () => {
    const violations: string[] = [];
    for (const [from, targets] of graph) {
      if (!from.startsWith("render/")) continue;
      for (const to of targets) {
        if (ui(to) || (to.startsWith("features/") && !headlessFeature(to))) violations.push(`${from} -> ${to}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("keeps the entire headless feature graph free of UI, App and React", () => {
    const reachable = new Set([...graph.keys()].filter(headlessFeature));
    expect(reachable.size).toBeGreaterThan(0);
    const violations: string[] = [];
    // Set iteration visits newly added dependencies once, including through cycles and re-exports.
    for (const from of reachable) {
      for (const to of graph.get(from) ?? []) {
        if (ui(to) || /^npm:react(?:-dom)?(?:\/|$)/.test(to)) violations.push(`${from} -> ${to}`);
        else if (graph.has(to)) reachable.add(to);
      }
    }
    expect(violations).toEqual([]);
  });
});
