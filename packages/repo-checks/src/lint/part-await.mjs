import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { WORKSPACE_ROOTS } from "@storytree/base-dev-loop/test-scope";
import { parseSync } from "oxc-parser";

import { parseManifest } from "./workspace-manifest.mjs";

const ESCAPE = "escape_52f3a00865d7";
const SCRIPT_FILE = /\.(?:[cm]?[jt]s|tsx|jsx)$/;
const WORKSPACE_IMPORT = /^(@storytree\/[^/]+)(\/.*)?$/;
const NOT_REACHED = /Function|MethodDefinition|PropertyDefinition|StaticBlock/;

const isFile = (root, file) => existsSync(path.join(root, file)) && statSync(path.join(root, file)).isFile();

function workspacePackages(root) {
  const packages = new Map();
  for (const group of WORKSPACE_ROOTS) {
    const base = path.join(root, group);
    if (!existsSync(base)) continue;
    for (const name of readdirSync(base).sort()) {
      const manifest = path.join(base, name, "package.json");
      if (!existsSync(manifest)) continue;
      const json = parseManifest(`${group}/${name}/package.json`, readFileSync(manifest, "utf8"));
      if (typeof json.name === "string") packages.set(json.name, { json, dir: `${group}/${name}` });
    }
  }
  return packages;
}

function resolveSpecifier(root, packages, from, specifier) {
  if (specifier.startsWith(".")) {
    const written = path.posix.join(path.posix.dirname(from), specifier);
    if (isFile(root, written)) return written;
    const candidates = [...(written.endsWith(".js") ? [`${written.slice(0, -3)}.ts`] : []), ...[".ts", ".mjs", ".js", "/index.ts"].map((extension) => written + extension)];
    return candidates.find((file) => isFile(root, file)) ?? null;
  }
  if (specifier.startsWith("#")) {
    const owner = [...packages.values()].find(({ dir }) => from.startsWith(`${dir}/`));
    const mapped = owner?.json.imports?.[specifier];
    return typeof mapped === "string" ? path.posix.join(owner.dir, mapped) : null;
  }
  const found = WORKSPACE_IMPORT.exec(specifier);
  const target = found && packages.get(found[1]);
  const exported = target?.json.exports?.[`.${found[2] ?? ""}`];
  return typeof exported === "string" ? path.posix.join(target.dir, exported) : null;
}

function topLevelAwaits(node, text, lines = []) {
  if (node === null || typeof node !== "object") return lines;
  if (Array.isArray(node)) {
    for (const item of node) topLevelAwaits(item, text, lines);
    return lines;
  }
  if (NOT_REACHED.test(node.type ?? "")) return lines;
  if (node.type === "AwaitExpression" || (node.type === "ForOfStatement" && node.await)) lines.push(text.slice(0, node.start).split("\n").length);
  for (const value of Object.values(node)) topLevelAwaits(value, text, lines);
  return lines;
}

function scan(root, file) {
  const text = readFileSync(path.join(root, file), "utf8");
  const { program, module } = parseSync(file, text, { sourceType: "module" });
  const requests = [...module.staticImports.map((entry) => entry.moduleRequest), ...module.staticExports.flatMap((exported) => exported.entries.map((entry) => entry.moduleRequest))];
  return { lines: topLevelAwaits(program.body, text), specifiers: requests.filter(Boolean).map((request) => request.value) };
}

function parts(packages) {
  return [...packages.values()].flatMap(({ json, dir }) => Object.entries(json.storytree ?? {})
    .filter(([, entries]) => Array.isArray(entries))
    .flatMap(([kind, entries]) => entries.filter((entry) => typeof entry?.from === "string" && typeof json.exports?.[entry.from] === "string")
      .map((entry) => ({ pkg: json.name, kind, from: entry.from, file: path.posix.join(dir, json.exports[entry.from]) }))));
}

export function partAwaitProblems(root) {
  const packages = workspacePackages(root);
  const scanned = new Map();
  const reported = new Set();
  const problems = [];
  for (const { pkg, kind, from, file } of parts(packages)) {
    const chains = new Map([[file, [file]]]);
    for (const module of chains.keys()) {
      if (!SCRIPT_FILE.test(module) || !isFile(root, module)) continue;
      if (!scanned.has(module)) scanned.set(module, scan(root, module));
      const { lines, specifiers } = scanned.get(module);
      for (const line of lines) {
        if (reported.has(`${module}:${line}`)) continue;
        reported.add(`${module}:${line}`);
        problems.push(`${module}:${line} holds a top-level await, and ${pkg}'s ${kind} part ${from} reaches it by static import (${chains.get(module).join(" → ")}), so a factory plugin standing in for ${pkg} cannot load that part: the plugin loader requires it synchronously, which refuses a top-level await (${ESCAPE}); run a script entry without await (main(...).then(...)) or reach the module by a dynamic import`);
      }
      for (const specifier of specifiers) {
        const next = resolveSpecifier(root, packages, module, specifier);
        if (next !== null && !chains.has(next)) chains.set(next, [...chains.get(module), next]);
      }
    }
  }
  return problems;
}
