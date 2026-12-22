import { globSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { DOCS, full, HASH_SPECIFIER, isGuidance, isWorkflow, measuredRoot, normalized, readManifest, reads, RELATIVE_PATH, readersOf, rootReads, SOURCE, SPECIFIER, TEST_FILE, TYPE_ONLY, unreadableImport, WORKSPACE_ROOTS, withoutComments } from "./source-text.mjs";

const CONDITIONS = ["import", "default", "require"];

function pick(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(pick).find(Boolean);
  if (value && typeof value === "object") return CONDITIONS.map((condition) => pick(value[condition])).find(Boolean);
  return undefined;
}

function mapped(map, key) {
  if (map[key] !== undefined) return pick(map[key]);
  for (const [pattern, value] of Object.entries(map)) {
    const star = pattern.indexOf("*");
    if (star < 0 || !key.startsWith(pattern.slice(0, star)) || !key.endsWith(pattern.slice(star + 1))) continue;
    return pick(value)?.replaceAll("*", key.slice(star, key.length - (pattern.length - star - 1)));
  }
  return undefined;
}

function exportMap({ exports, main }) {
  if (exports === undefined) return main === undefined ? {} : { ".": main };
  if (typeof exports === "string" || Array.isArray(exports) || !Object.keys(exports).some((key) => key.startsWith("."))) return { ".": exports };
  return exports;
}

function readSources(root, workspace) {
  const sources = new Map();
  for (const pkg of workspace) {
    const files = globSync("**/*", { cwd: path.join(root, pkg.dir), exclude: (name) => ["node_modules", "dist"].includes(path.basename(String(name))) });
    for (const file of files) if (SOURCE.test(file)) sources.set(`${pkg.dir}/${file.split(path.sep).join("/")}`, pkg.dir);
  }
  return sources;
}

function fileResolver(root, workspace, sources) {
  const bare = (file) => file.replace(SOURCE, "");
  const byBare = new Map();
  for (const file of sources.keys()) if (!byBare.has(bare(file))) byBare.set(bare(file), file);
  return (target) => {
    if (target.startsWith("..")) return [];
    if (sources.has(target)) return [target];
    const sibling = byBare.get(bare(target));
    if (sibling) return [sibling];
    try {
      const stat = statSync(path.join(root, target));
      if (stat.isFile()) return [target];
      if (stat.isDirectory() && workspace.some((pkg) => target.startsWith(`${pkg.dir}/`))) return [`${target.replace(/\/$/, "")}/`];
    } catch {}
    return [];
  };
}

const LITERAL_DYNAMIC_IMPORT = /\bimport\s*\(\s*(["'`])[^"'`\r\n]*\1/g;

function edgeReader(root, workspace, sources, { staticOnly = false } = {}) {
  const resolveFile = fileResolver(root, workspace, sources);
  const manifests = new Map(workspace.map((pkg) => [pkg.dir, readManifest(path.join(root, pkg.dir, "package.json")) ?? {}]));
  const inPackage = (dir, found) => (found === undefined ? [] : resolveFile(path.posix.normalize(path.posix.join(dir, found))));
  const entryOf = (pkg, specifier) => {
    const subpath = specifier === pkg.name ? "." : `./${specifier.slice(pkg.name.length + 1)}`;
    const found = mapped(exportMap(manifests.get(pkg.dir)), subpath);
    const nodes = inPackage(pkg.dir, found ?? (subpath === "." ? undefined : subpath));
    return nodes.length > 0 ? nodes : [`${pkg.dir}/`];
  };
  const readEdges = (file) => {
    let text;
    try {
      text = readFileSync(path.join(root, file), "utf8");
    } catch {
      return { nodes: [] };
    }
    const readable = withoutComments(text).replace(TYPE_ONLY, "");
    const runs = staticOnly ? readable.replace(LITERAL_DYNAMIC_IMPORT, "") : readable;
    const dir = sources.get(file);
    const from = path.posix.dirname(file);
    const nodes = [...runs.matchAll(RELATIVE_PATH)]
      .filter(([, relative]) => /[^./]/.test(relative))
      .flatMap(([, relative]) => resolveFile(path.posix.normalize(path.posix.join(from, relative))));
    nodes.push(...rootReads(root, runs));
    for (const [, specifier] of runs.matchAll(SPECIFIER)) {
      const named = workspace.find((pkg) => specifier === pkg.name || specifier.startsWith(`${pkg.name}/`));
      if (named) nodes.push(...entryOf(named, specifier));
    }
    for (const [, specifier] of runs.matchAll(HASH_SPECIFIER)) {
      const found = mapped(manifests.get(dir).imports ?? {}, specifier);
      nodes.push(...(found === undefined ? [`${dir}/`] : inPackage(dir, found)));
    }
    return { nodes, widens: unreadableImport(runs, file) ? dir : undefined };
  };
  const edges = new Map();
  return (file) => {
    if (!edges.has(file)) edges.set(file, readEdges(file));
    return edges.get(file);
  };
}

function closureOf(entry, { sources, listed, edgesOf }, { widen = true } = {}) {
  const nodes = new Map();
  const stack = [];
  const expanded = new Set();
  const visit = (node, via, expand = false) => {
    if (!nodes.has(node)) {
      nodes.set(node, via);
      if (sources.has(node)) stack.push([node, via]);
    } else if (via === "") nodes.set(node, "");
    if (!expand || expanded.has(node)) return;
    expanded.add(node);
    for (const file of listed) if (file.startsWith(node) && !TEST_FILE.test(file)) visit(file, via);
  };
  visit(entry, "");
  while (stack.length > 0) {
    const [file, via] = stack.pop();
    const { nodes: next, widens } = edgesOf(file);
    for (const node of next) visit(node, via);
    if (widen && widens !== undefined) visit(`${widens}/`, file, true);
  }
  return nodes;
}

export function readImportGraph(root, workspace, { harness } = {}) {
  const sources = readSources(root, workspace);
  const walk = { sources, listed: [...sources.keys()], edgesOf: edgeReader(root, workspace, sources) };
  const tests = walk.listed
    .filter((file) => file.startsWith(`${sources.get(file)}/src/`) && /\.test\.(?:ts|mjs)$/.test(file))
    .map((file) => ({ file, dir: sources.get(file), nodes: closureOf(file, walk) }));
  return { tests, harness: harness === undefined ? undefined : closureOf(harness, { ...walk, edgesOf: edgeReader(root, workspace, sources, { staticOnly: true }) }, { widen: false }) };
}

function heldVia(nodes, file) {
  if (nodes.has(file) || TEST_FILE.test(file)) return nodes.get(file);
  for (let at = file.lastIndexOf("/"); at > 0; at = file.lastIndexOf("/", at - 1)) {
    const folder = file.slice(0, at + 1);
    if (nodes.has(folder)) return nodes.get(folder);
  }
  return undefined;
}

export function classifyGraph(files, workspace, graph) {
  const changed = normalized(files);
  if (changed.length === 0) return { mode: "graph", dirs: [], select: {}, reason: "no change against origin/main was found, so no test can reach one" };
  const docs = changed.filter((file) => file.startsWith(DOCS));
  const guidance = changed.filter(isGuidance);
  const workflows = changed.filter(isWorkflow);
  const select = new Map();
  const whole = new Set();
  const unheld = [];
  const widened = new Set();
  let renders = false;
  for (const file of changed) {
    if (measuredRoot(file)) continue;
    if (file === "pnpm-lock.yaml") return full(`${file} changed: the lockfile can change what every package runs`);
    if (path.posix.basename(file) === "package.json") {
      return full(`${file} changed: package manifests are the dependency graph this scope is read from`);
    }
    if (graph.harness !== undefined && heldVia(graph.harness, file) !== undefined) {
      return full(`${file} changed in the import closure of the test harness`);
    }
    const owner = workspace.find((p) => file.startsWith(`${p.dir}/`));
    if (owner === undefined) {
      const inWorkspace = WORKSPACE_ROOTS.some((base) => file.startsWith(`${base}/`));
      return full(inWorkspace ? `${file} changed and is in no workspace package` : `${file} changed outside the workspace packages`);
    }
    if (workspace.renderer?.includes(owner.dir) && !TEST_FILE.test(file)) renders = true;
    const holders = graph.tests.filter((test) => heldVia(test.nodes, file) !== undefined);
    if (holders.length === 0) {
      whole.add(owner.dir);
      unheld.push(file);
    }
    for (const test of holders) {
      if (!select.has(test.dir)) select.set(test.dir, new Set());
      select.get(test.dir).add(test.file);
      const via = heldVia(test.nodes, file);
      if (via) widened.add(via);
    }
  }
  const readers = workspace.filter((pkg) => docs.some((file) => reads(pkg, file))).map((pkg) => pkg.dir);
  for (const dir of readers) whole.add(dir);
  const readingPackages = (measured) => {
    const readingDirs = new Set();
    for (const pkg of workspace) {
      for (const file of measured) {
        if (!reads(pkg, file)) continue;
        readingDirs.add(pkg.dir);
        const sources = readersOf(pkg, file);
        if (sources.length === 0 || sources.some((at) => !TEST_FILE.test(at))) whole.add(pkg.dir);
        for (const at of sources.filter((at) => TEST_FILE.test(at))) {
          if (!select.has(pkg.dir)) select.set(pkg.dir, new Set());
          select.get(pkg.dir).add(at);
        }
      }
    }
    return readingDirs;
  };
  const guidanceReaders = readingPackages(guidance);
  const workflowReaders = readingPackages(workflows);
  const runners = renders ? workspace.filter((pkg) => pkg.runsPage && !whole.has(pkg.dir)).map((pkg) => pkg.dir) : [];
  for (const dir of runners) whole.add(dir);
  const chosen = {};
  for (const [dir, tests] of select) if (!whole.has(dir)) chosen[dir] = [...tests].sort();
  const dirs = [...new Set([...Object.keys(chosen), ...whole])].sort();
  const count = Object.values(chosen).flat().length;
  const parts = [];
  if (count) parts.push(`${count} test files reach the changed files`);
  if (unheld.length) parts.push(`${unheld.join(", ")} held by no test's imports, so ${[...new Set(unheld.map((file) => workspace.find((p) => file.startsWith(`${p.dir}/`)).dir))].sort().join(", ")} run whole`);
  if (widened.size) parts.push(`${[...widened].sort().join(", ")} imports by a name the graph cannot read, so tests reaching it depend on its whole package`);
  if (docs.length) parts.push(`${docs.length} under docs/, ${readers.length ? `read by ${readers.sort().join(", ")}` : "which no test reads"}`);
  if (guidance.length) parts.push(`${guidance.length} generated guidance files, ${guidanceReaders.size ? `read by ${[...guidanceReaders].sort().join(", ")}` : "which no test reads"}`);
  if (workflows.length) parts.push(`${workflows.length} workflow file${workflows.length === 1 ? "" : "s"}, ${workflowReaders.size ? `read by ${[...workflowReaders].sort().join(", ")}` : "which no test reads"}`);
  if (runners.length) parts.push(`running the page the renderer bundles: ${runners.sort().join(", ")}`);
  return { mode: "graph", dirs, select: chosen, reason: `import graph: ${parts.join("; ") || "no test reaches the change"}` };
}
