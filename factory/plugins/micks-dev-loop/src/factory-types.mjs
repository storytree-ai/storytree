import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parse } from "@babel/parser";

import { changedIn } from "./owner-applies.mjs";

export function pluginsOutside(root, factory) {
  const plugins = path.join(factory, "plugins");
  if (!existsSync(plugins)) return [];
  return readdirSync(plugins, { withFileTypes: true })
    .filter((entry) => !entry.isFile() && !existsSync(path.join(root, "factory", "plugins", entry.name)) && typeof readManifest(path.join(plugins, entry.name))?.frozen !== "string")
    .map((entry) => entry.name)
    .sort();
}

export const noneOutside = (factory) => ({ run: false, reason: `the factory folder ${factory} holds no plugin to check: what is left there is frozen copies or plugins that also stand in this checkout's factory/plugins` });

export function factoryTypesFor(root, changed, factory) {
  if (factory !== undefined && pluginsOutside(root, factory).length === 0) return noneOutside(factory);
  try {
    const files = changed(root).filter((file) => file.startsWith("packages/"));
    if (files.length === 0) return { run: false, reason: "this branch changes no file under packages/" };
    return { run: true, reason: `${files.length} file${files.length === 1 ? "" : "s"} under packages/ changed` };
  } catch {
    return { run: true, reason: "Git cannot say what this branch changes; checking conservatively" };
  }
}

function branchPaths(root) {
  const paths = {};
  const packages = path.join(root, "packages");
  if (!existsSync(packages)) return paths;
  for (const folder of readdirSync(packages)) {
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(path.join(packages, folder, "package.json"), "utf8"));
    } catch {
      continue;
    }
    if (typeof manifest.name !== "string") continue;
    const exports = typeof manifest.exports === "string" ? { ".": manifest.exports } : manifest.exports;
    for (const [key, value] of Object.entries(exports ?? {})) {
      const file = typeof value === "string" ? value : undefined;
      if (file === undefined || key.includes("*") || file.includes("*") || !key.startsWith(".")) continue;
      paths[key === "." ? manifest.name : `${manifest.name}/${key.slice(2)}`] = [path.resolve(packages, folder, file)];
    }
  }
  return paths;
}

const isFile = (file) => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

const typecheckPaths = (paths) => Object.fromEntries(Object.entries(paths).map(([specifier, [file]]) => {
  const declaration = file.replace(/\.(m?)js$/, ".d.$1ts");
  return [specifier, [isFile(declaration) ? declaration : file]];
}));

export function candidateFiles(base) {
  const stem = base.replace(/\.m?js$/, "");
  const index = ["index.ts", "index.mjs", "index.js"].map((name) => path.join(base, name));
  return [base, `${stem}.ts`, `${stem}.mts`, `${base}.ts`, `${base}.mts`, `${base}.mjs`, `${base}.js`, ...index];
}

export function resolveFile(base) {
  return candidateFiles(base).find(isFile);
}

function linkedPaths(plugin, specifier) {
  const [scope, name, ...rest] = specifier.split("/");
  const folder = path.join(plugin, "node_modules", scope, name);
  try {
    const manifest = JSON.parse(readFileSync(path.join(folder, "package.json"), "utf8"));
    const exports = typeof manifest.exports === "string" ? { ".": manifest.exports } : manifest.exports;
    const target = exports?.[rest.length === 0 ? "." : `./${rest.join("/")}`];
    return typeof target === "string" ? path.resolve(realpathSync(folder), target) : undefined;
  } catch {
    return undefined;
  }
}

const nameOf = (node) => node.name ?? node.value;

function patternNames(node, out) {
  if (node === null || node === undefined) return;
  if (node.type === "Identifier") out.push(node.name);
  else if (node.type === "ObjectPattern") for (const property of node.properties) patternNames(property.value ?? property.argument, out);
  else if (node.type === "ArrayPattern") for (const element of node.elements) patternNames(element, out);
  else if (node.type === "AssignmentPattern") patternNames(node.left, out);
  else if (node.type === "RestElement") patternNames(node.argument, out);
}

export function parseSource(file) {
  if (!/\.m?[jt]s$/.test(file)) return undefined;
  try {
    return parse(readFileSync(file, "utf8"), { sourceType: "module", plugins: /\.m?ts$/.test(file) ? ["typescript"] : [] }).program.body;
  } catch {
    return undefined;
  }
}

function sourceExports(body) {
  const names = new Set();
  const stars = [];
  for (const node of body) {
    if (node.type === "ExportDefaultDeclaration") names.add("default");
    else if (node.type === "ExportAllDeclaration" && node.exportKind !== "type") stars.push(node.source.value);
    else if (node.type === "ExportNamedDeclaration" && node.exportKind !== "type") {
      const declaration = node.declaration;
      if (declaration?.type === "VariableDeclaration") {
        const found = [];
        for (const declarator of declaration.declarations) patternNames(declarator.id, found);
        for (const name of found) names.add(name);
      } else if (declaration !== null && declaration !== undefined && declaration.id && !/^TS(Interface|TypeAlias)/.test(declaration.type)) names.add(declaration.id.name);
      for (const specifier of node.specifiers) if (specifier.exportKind !== "type") names.add(nameOf(specifier.exported));
    }
  }
  return { names, stars };
}

function exportReader(bare) {
  const scanned = new Map();
  const read = (file, stack) => {
    if (!scanned.has(file)) {
      const body = parseSource(file);
      scanned.set(file, body === undefined ? undefined : sourceExports(body));
    }
    const own = scanned.get(file);
    if (own === undefined) return undefined;
    const names = new Set(own.names);
    for (const star of own.stars) {
      const target = star.startsWith(".") ? resolveFile(path.resolve(path.dirname(file), star)) : bare(star);
      if (target === undefined) return undefined;
      if (stack.has(target)) continue;
      const inner = read(target, new Set([...stack, target]));
      if (inner === undefined) return undefined;
      for (const name of inner) if (name !== "default") names.add(name);
    }
    return names;
  };
  return (file) => read(file, new Set([file]));
}

export function pluginSources(folder, pattern = /\.m?js$/) {
  const found = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory() && entry.name !== "node_modules") found.push(...pluginSources(file, pattern));
    else if (entry.isFile() && pattern.test(entry.name)) found.push(file);
  }
  return found.sort();
}

function storytreeNames(body) {
  const found = [];
  for (const node of body) {
    if (node.type === "ImportDeclaration" && node.importKind !== "type") {
      for (const specifier of node.specifiers) {
        if (specifier.importKind === "type" || specifier.type === "ImportNamespaceSpecifier") continue;
        found.push({ specifier: node.source.value, name: specifier.type === "ImportDefaultSpecifier" ? "default" : nameOf(specifier.imported), line: specifier.loc.start.line });
      }
    } else if (node.type === "ExportNamedDeclaration" && node.source && node.exportKind !== "type") {
      for (const specifier of node.specifiers) {
        if (specifier.type === "ExportSpecifier" && specifier.exportKind !== "type") found.push({ specifier: node.source.value, name: nameOf(specifier.local), line: specifier.loc.start.line });
      }
    }
  }
  return found;
}

function plainImports(root, factory, paths) {
  const failing = [];
  const shared = [];
  const plugins = path.join(factory, "plugins");
  let linkedRoot;
  try {
    linkedRoot = realpathSync(path.join(factory, "storytree"));
  } catch {
    linkedRoot = undefined;
  }
  const branchRead = exportReader((specifier) => paths[specifier]?.[0]);
  for (const name of pluginsOutside(root, factory)) {
    const plugin = path.join(plugins, name);
    let sources;
    try {
      sources = pluginSources(plugin);
    } catch {
      continue;
    }
    const linkedRead = exportReader((specifier) => linkedPaths(plugin, specifier));
    for (const file of sources) {
      const body = parseSource(file);
      if (body === undefined) continue;
      for (const { specifier, name: imported, line } of storytreeNames(body)) {
        let linkedFile;
        let branchFile;
        if (specifier.startsWith("@storytree/")) {
          linkedFile = linkedPaths(plugin, specifier);
          branchFile = paths[specifier]?.[0];
        } else if (specifier.startsWith(".") && linkedRoot !== undefined) {
          const target = resolveFile(path.resolve(path.dirname(file), specifier));
          const real = target === undefined ? undefined : realpathSync(target);
          if (real === undefined || !real.startsWith(linkedRoot + path.sep)) continue;
          linkedFile = real;
          branchFile = resolveFile(path.join(root, path.relative(linkedRoot, real)));
        }
        if (linkedFile === undefined || branchFile === undefined) continue;
        const branchNames = branchRead(branchFile);
        const linkedNames = linkedRead(linkedFile);
        if (branchNames === undefined || linkedNames === undefined || branchNames.has(imported)) continue;
        const where = `${name}: ${path.relative(plugin, file).split(path.sep).join("/")}:${line}`;
        if (linkedNames.has(imported)) failing.push(`  ${where} imports ${imported} from ${specifier}, which this branch's storytree no longer exports`);
        else shared.push(`${where} imports ${imported} from ${specifier}, which the plugin's storytree and this branch's both lack (the plugin has this with or without this branch)`);
      }
    }
  }
  return { failing, shared };
}

function destructuredKeys(pattern) {
  const keys = [];
  for (const property of pattern.properties) {
    if (property.type !== "ObjectProperty" || property.computed) continue;
    if (property.key.type === "Identifier") keys.push({ name: property.key.name, line: property.loc.start.line });
    else if (property.key.type === "StringLiteral") keys.push({ name: property.key.value, line: property.loc.start.line });
  }
  return keys;
}

export function reachCalls(body) {
  const found = [];
  const destructured = new Map();
  const visit = (node) => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (node === null || typeof node !== "object") return;
    if (node.type === "VariableDeclarator" && node.id.type === "ObjectPattern" && node.init?.type === "AwaitExpression") destructured.set(node.init.argument, destructuredKeys(node.id));
    if (node.type === "CallExpression" && node.callee.type === "Identifier" && node.callee.name === "reach") {
      const at = node.arguments.findIndex((argument) => argument.type === "StringLiteral");
      if (at >= 0) {
        const next = node.arguments[at + 1];
        const hops = next?.type === "ArrayExpression" && next.elements.every((element) => element?.type === "StringLiteral") ? next.elements.map((element) => element.value) : [];
        found.push({ specifier: node.arguments[at].value, through: hops, line: node.loc.start.line, names: destructured.get(node) ?? [] });
      }
    }
    for (const [key, value] of Object.entries(node)) if (key !== "loc") visit(value);
  };
  visit(body);
  return found;
}

const readManifest = (folder) => {
  try {
    return JSON.parse(readFileSync(path.join(folder, "package.json"), "utf8"));
  } catch {
    return undefined;
  }
};

function workspacePackages(root) {
  const found = new Map();
  const packages = path.join(root, "packages");
  for (const folder of existsSync(packages) ? readdirSync(packages) : []) {
    const manifest = readManifest(path.join(packages, folder));
    if (typeof manifest?.name === "string") found.set(manifest.name, manifest);
  }
  return found;
}

export const packageOf = (specifier) => {
  const parts = specifier.split("/");
  const count = specifier.startsWith("@") ? 2 : 1;
  return { name: parts.slice(0, count).join("/"), subpath: parts.length > count ? `./${parts.slice(count).join("/")}` : "." };
};

function exportsSubpath(manifest, subpath) {
  const exports = manifest.exports;
  if (exports === undefined || exports === null) return true;
  const table = typeof exports === "string" ? { ".": exports } : exports;
  const keys = Object.keys(table);
  if (!keys.some((key) => key.startsWith("."))) return subpath === ".";
  return keys.includes(subpath);
}

const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

function reachProblem(root, specifier, through) {
  const workspace = workspacePackages(root);
  let current = readManifest(root);
  if (current === undefined) return undefined;
  let from = "the root package.json";
  for (const hop of [...through, specifier]) {
    const { name, subpath } = packageOf(hop);
    if (!DEPENDENCY_FIELDS.some((field) => current[field]?.[name] !== undefined)) return `${from} does not depend on ${name}`;
    const manifest = workspace.get(name);
    if (manifest === undefined) return undefined;
    if (!exportsSubpath(manifest, subpath)) return `${name} does not export ${subpath}`;
    current = manifest;
    from = name;
  }
  return undefined;
}

function reachImports(root, factory) {
  const failing = [];
  const shared = [];
  const plugins = path.join(factory, "plugins");
  let linkedRoot;
  try {
    linkedRoot = realpathSync(path.join(factory, "storytree"));
  } catch {
    return { failing, shared };
  }
  const branchTable = branchPaths(root);
  const linkedTable = branchPaths(linkedRoot);
  const branchRead = exportReader((specifier) => branchTable[specifier]?.[0]);
  const linkedRead = exportReader((specifier) => linkedTable[specifier]?.[0]);
  for (const name of pluginsOutside(root, factory)) {
    const plugin = path.join(plugins, name);
    let sources;
    try {
      sources = pluginSources(plugin, /\.m?[jt]s$/);
    } catch {
      continue;
    }
    for (const file of sources) {
      const body = parseSource(file);
      if (body === undefined) continue;
      for (const { specifier, through, line, names } of reachCalls(body)) {
        const branch = reachProblem(root, specifier, through);
        const relative = path.relative(plugin, file).split(path.sep).join("/");
        if (branch === undefined) {
          const branchFile = branchTable[specifier]?.[0];
          const linkedFile = linkedTable[specifier]?.[0];
          if (names.length === 0 || branchFile === undefined || linkedFile === undefined) continue;
          const branchNames = branchRead(branchFile);
          const linkedNames = linkedRead(linkedFile);
          if (branchNames === undefined || linkedNames === undefined) continue;
          for (const { name: destructured, line: at } of names) {
            if (branchNames.has(destructured)) continue;
            const here = `${name}: ${relative}:${at}`;
            if (linkedNames.has(destructured)) failing.push(`  ${here} destructures ${destructured} from reach of ${specifier}, which this branch's storytree no longer exports`);
            else shared.push(`${here} destructures ${destructured} from reach of ${specifier}, which the plugin's storytree and this branch's both lack (the plugin has this with or without this branch)`);
          }
          continue;
        }
        const where = `${name}: ${relative}:${line}`;
        const call = `reach of ${specifier}${through.length === 0 ? "" : ` through ${through.join(", ")}`}`;
        if (reachProblem(linkedRoot, specifier, through) === undefined) failing.push(`  ${where} ${call}: ${branch} in this branch's checkout, though the plugin's storytree resolves it`);
        else shared.push(`${where} ${call}: ${branch} (the plugin's storytree and this branch's both fail it, so it fails with or without this branch)`);
      }
    }
  }
  return { failing, shared };
}

const tsc = () => path.join(path.dirname(createRequire(import.meta.url).resolve("typescript/package.json")), "bin", "tsc");

function typecheck(plugin, project) {
  const run = spawnSync(process.execPath, [tsc(), "--pretty", "false", "-p", project], { cwd: plugin, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const errors = [];
  for (const line of `${run.stdout}\n${run.stderr}`.split("\n")) {
    const found = /^(?:(.+?)\((\d+),(\d+)\): )?error (TS\d+): (.*)$/.exec(line.trim());
    if (found === null) continue;
    const [, file = "", row = "0", column = "0", code, message] = found;
    errors.push({ key: `${file}:${row}:${column}:${code}`, text: `${file === "" ? "" : `${file}:${row}:${column} `}${code} ${message}` });
  }
  if (errors.length === 0 && run.status !== 0) errors.push({ key: `run:${run.status}`, text: `tsc did not run: ${(run.stderr || run.error?.message || run.stdout || `exit ${run.status}`).trim()}` });
  return errors;
}

export function checkFactoryTypes(root, factory, { log = console.log, error = console.error } = {}) {
  const plugins = path.join(factory, "plugins");
  const names = pluginsOutside(root, factory).filter((name) => existsSync(path.join(plugins, name, "tsconfig.json")));
  const paths = branchPaths(root);
  const typed = typecheckPaths(paths);
  const fresh = [];
  for (const name of names) {
    const plugin = realpathSync(path.join(plugins, name));
    const before = typecheck(plugin, plugin);
    const temp = mkdtempSync(path.join(tmpdir(), "factory-types-"));
    let after;
    try {
      const compilerOptions = { paths: typed };
      if (existsSync(path.join(plugin, "node_modules", "@types"))) compilerOptions.typeRoots = [path.join(plugin, "node_modules", "@types")];
      writeFileSync(path.join(temp, "tsconfig.json"), JSON.stringify({ extends: path.join(plugin, "tsconfig.json"), compilerOptions }));
      after = typecheck(plugin, path.join(temp, "tsconfig.json"));
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
    const had = new Set(before.map(({ key }) => key));
    const added = new Set(after.filter(({ key }) => !had.has(key)).map(({ key }) => key));
    const now = new Set(after.map(({ key }) => key));
    for (const entry of before) if (now.has(entry.key)) log(`${name}: ${entry.text} (the plugin has this error with or without this branch)`);
    const unrun = (entry) => entry.key.startsWith("run:");
    const failing = new Set([...before.filter(unrun), ...after.filter((entry) => added.has(entry.key) || unrun(entry))].map((entry) => `  ${name}: ${entry.text}`));
    fresh.push(...failing);
  }
  const plain = plainImports(root, factory, paths);
  for (const line of plain.shared) log(line);
  fresh.push(...plain.failing);
  const reached = reachImports(root, factory);
  for (const line of reached.shared) log(line);
  fresh.push(...reached.failing);
  if (fresh.length === 0) {
    log(`the factory's plugins typecheck against this branch's packages (${names.join(", ") || "none typechecked"})`);
    return 0;
  }
  error(`This branch's packages break the factory's type check:\n${fresh.join("\n")}\nChange the factory's caller to fit the branch (a factory change, landed by the factory rule), or leave the storytree export it uses in place. STORYTREE_FACTORY can name a factory worktree holding the caller's fix, and the gate run again.`);
  return 1;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  const changed = await changedIn(root);
  const { factoryFolder } = await import("@storytree/project-and-caller");
  const factory = factoryFolder().folder;
  if (process.argv.includes("--when")) console.log(JSON.stringify(factoryTypesFor(root, changed, factory)));
  else process.exitCode = checkFactoryTypes(root, factory);
}
