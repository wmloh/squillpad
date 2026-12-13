import assert from "node:assert/strict";
import { builtinModules } from "node:module";
import { readdir, readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const nodeBuiltins = new Set(builtinModules.filter((name) => !name.startsWith("_")));

/**
 * Workspace packages and what their source may import. Browser-bound code must not import Node
 * built-ins; `forbiddenWorkspace` keeps host and persistence code out of browser builds.
 */
const packages = [
  {
    directory: "packages/core-model",
    browser: true,
    forbiddenDependencies: ["react", "react-dom", "electron"],
  },
  {
    directory: "packages/storage",
    browser: false,
    forbiddenDependencies: ["react", "react-dom", "electron"],
  },
  { directory: "packages/synchronization", browser: true, forbiddenDependencies: ["electron"] },
  { directory: "packages/ui", browser: true, forbiddenDependencies: ["electron"] },
  {
    directory: "apps/web",
    browser: true,
    forbiddenDependencies: ["electron", "node:fs", "node:fs/promises"],
    forbiddenWorkspace: ["@squillpad/storage", "@squillpad/server"],
  },
  { directory: "apps/server", browser: false, forbiddenDependencies: ["electron"] },
];

const failures = [];

for (const rule of packages) {
  const manifest = JSON.parse(
    await readFile(resolve(root, rule.directory, "package.json"), "utf8"),
  );
  const declared = {
    ...manifest.dependencies,
    ...manifest.devDependencies,
    ...manifest.peerDependencies,
  };
  for (const dependency of rule.forbiddenDependencies) {
    if (dependency in declared) failures.push(`${rule.directory} must not depend on ${dependency}`);
  }
  for (const dependency of rule.forbiddenWorkspace ?? []) {
    if (dependency in declared) failures.push(`${rule.directory} must not depend on ${dependency}`);
  }

  const sourceRoot = resolve(root, rule.directory, "src");
  for (const file of await sourceFiles(sourceRoot)) {
    const source = await readFile(file, "utf8");
    const location = relative(root, file);
    for (const specifier of importSpecifiers(source)) {
      if (specifier.startsWith(".")) {
        // Relative imports stay inside the package source; other packages are imported by name.
        if (relative(sourceRoot, resolve(file, "..", specifier)).startsWith("..")) {
          failures.push(`${location} imports ${specifier} from outside its package source`);
        }
        continue;
      }
      if (specifier.startsWith("@squillpad/")) {
        const name = specifier.split("/").slice(0, 2).join("/");
        if (rule.forbiddenWorkspace?.includes(name)) {
          failures.push(`${location} must not import ${name}`);
        } else if (name !== manifest.name && !(name in declared)) {
          failures.push(`${location} imports undeclared workspace package ${name}`);
        }
        continue;
      }
      if (rule.browser && isNodeBuiltin(specifier)) {
        failures.push(`${location} is browser code and must not import ${specifier}`);
      }
    }
  }
}

assert.deepEqual(failures, [], `Package boundary violations:\n${failures.join("\n")}`);

async function sourceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(
    entries.map((entry) => {
      const path = resolve(directory, entry.name);
      return entry.isDirectory() ? sourceFiles(path) : [path];
    }),
  );
  return files.flat().filter((path) => /\.[cm]?[jt]sx?$/.test(path));
}

/** Returns static and dynamic import and re-export specifiers. */
function importSpecifiers(source) {
  const pattern =
    /(?:\bimport\s*(?:type\s+)?(?:[\w*{}\s,$]+\s+from\s+)?|\bexport\s+(?:type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s+from\s+|\bimport\s*\(\s*)["']([^"']+)["']/gu;
  return [...source.matchAll(pattern)].map((match) => match[1]);
}

function isNodeBuiltin(specifier) {
  return specifier.startsWith("node:") || nodeBuiltins.has(specifier.split("/")[0]);
}
