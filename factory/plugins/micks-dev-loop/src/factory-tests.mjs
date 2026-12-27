import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { candidateFiles, noneOutside, packageOf, parseSource, pluginSources, pluginsOutside, reachCalls, resolveFile } from "./factory-types.mjs";
import { changedIn } from "./owner-applies.mjs";
import { onStop, sweepLeft } from "./stopped-run.mjs";

const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

const COMMAND_LINE = ["packages", "cli", "src", "bins", "storytree.ts"];
const COMMAND_LINE_PATH = COMMAND_LINE.join("/");

function runsOf(values) {
  for (let at = 0; at + COMMAND_LINE.length <= values.length; at += 1) {
    if (COMMAND_LINE.every((segment, offset) => values[at + offset]?.type === "StringLiteral" && values[at + offset].value === segment)) return true;
  }
  return false;
}

function joinedRuns(args) {
  const runs = [];
  let run = [];
  for (const arg of [...args, undefined]) {
    if (arg?.type === "StringLiteral") run.push(arg.value);
    else {
      if (run.length > 1) runs.push(run.join("/"));
      run = [];
    }
  }
  return runs;
}

function scan(body) {
  const specifiers = [];
  const imported = new Set();
  const strings = [];
  const tails = [];
  const runs = [];
  let commandLine = false;
  const visit = (node) => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const specifier = /^(Import|ExportAll|ExportNamed)Declaration$/.test(node.type) ? node.source : node.type === "CallExpression" && node.callee.type === "Import" ? node.arguments[0] : undefined;
    if (specifier?.type === "StringLiteral") {
      specifiers.push(specifier.value);
      imported.add(specifier);
    }
    if (node.type === "StringLiteral" && node.value.includes(COMMAND_LINE_PATH)) commandLine = true;
    if (node.type === "StringLiteral" && !imported.has(node)) strings.push(node.value);
    if (node.type === "TemplateLiteral") (node.expressions.length === 0 ? strings : tails).push(node.quasis.at(-1).value.raw);
    if (node.arguments !== undefined) runs.push(...joinedRuns(node.arguments));
    if (runsOf(node.arguments ?? node.elements ?? [])) commandLine = true;
    for (const [key, value] of Object.entries(node)) if (key !== "loc") visit(value);
  };
  visit(body);
  return { specifiers, strings, tails, runs, reaches: once(() => reachCalls(body)), commandLine };
}

function once(read) {
  const known = new Map();
  return (key) => {
    if (!known.has(key)) known.set(key, read(key));
    return known.get(key);
  };
}

const TEST_SOURCE = /\.test\.m?[jt]s$/;

function testFiles(factory) {
  const plugins = path.join(factory, "plugins");
  return existsSync(plugins) ? pluginSources(plugins, TEST_SOURCE) : [];
}

const relativeTo = (factory, file) => path.relative(factory, file).split(path.sep).join("/");
const byFile = (a, b) => (a.file < b.file ? -1 : 1);

function linkedFolder(factory, target) {
  const inside = path.relative(path.join(factory, "storytree", "packages"), target);
  return inside.startsWith("..") || path.isAbsolute(inside) ? undefined : inside.split(path.sep)[0];
}

function sources(factory) {
  return once((file) => {
    const body = parseSource(file);
    const info = body === undefined ? undefined : scan(body);
    const imports = (info?.specifiers ?? []).map((specifier) => {
      if (!specifier.startsWith(".")) return { specifier };
      const target = path.resolve(path.dirname(file), specifier);
      const folder = linkedFolder(factory, target);
      return { specifier, target, folder, resolved: folder === undefined ? resolveFile(target) : undefined };
    });
    return { info, imports };
  });
}

function* reachedFrom(test, sourceOf) {
  const seen = new Set([test]);
  const stack = [test];
  while (stack.length > 0) {
    const file = stack.pop();
    const { info, imports } = sourceOf(file);
    yield { file, info, imports };
    for (const { resolved } of imports) {
      if (resolved !== undefined && !seen.has(resolved)) {
        seen.add(resolved);
        stack.push(resolved);
      }
    }
  }
}

function editedPackages(root, changed) {
  const folders = new Set(changed === undefined ? readdirSync(path.join(root, "packages")) : []);
  for (const file of changed ?? []) if (file.startsWith("packages/")) folders.add(file.split("/")[1]);
  const names = new Set();
  for (const folder of folders) {
    try {
      const { name } = JSON.parse(readFileSync(path.join(root, "packages", folder, "package.json"), "utf8"));
      if (typeof name === "string") names.add(name);
    } catch {
      continue;
    }
  }
  return { folders, names };
}

export function affectedFactoryTests(root, factory, changed) {
  const { folders, names } = editedPackages(root, changed);
  if (folders.size === 0) return [];
  const cliEdited = folders.has("cli");
  const sourceOf = sources(factory);
  const picked = [];
  for (const test of pluginsOutside(root, factory).flatMap((name) => pluginSources(path.join(factory, "plugins", name), TEST_SOURCE))) {
    const why = new Set();
    const addPackage = (specifier) => {
      const { name } = packageOf(specifier);
      if (names.has(name)) why.add(`reaches ${name}`);
    };
    for (const { info, imports } of reachedFrom(test, sourceOf)) {
      if (info === undefined) continue;
      for (const { specifier, target, folder } of imports) {
        if (target === undefined) addPackage(specifier);
        else if (folders.has(folder)) why.add(`reaches packages/${folder}/ through the factory's storytree link`);
      }
      for (const { specifier, through } of info.reaches()) for (const hop of [specifier, ...through]) addPackage(hop);
      if (cliEdited && info.commandLine) why.add(`names storytree's command line (${COMMAND_LINE_PATH})`);
    }
    if (why.size > 0) picked.push({ file: relativeTo(factory, test), why: [...why].join("; ") });
  }
  return picked.sort(byFile);
}

const REACHES_EVERY_TEST = /^(scripts\/|(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|plugins\/[^/]+\/package\.json)$)/;

function endsInName(value, name) {
  return value.endsWith(name) && !/[\p{L}\p{N}_.-]$/u.test(value.slice(0, -name.length));
}

const NOT_FACTORY_FILES = new Set(["node_modules", ".git", ".claude", ".pgtest"]);

function* factoryFiles(factory, folder = "") {
  for (const entry of readdirSync(path.join(factory, folder), { withFileTypes: true })) {
    if (NOT_FACTORY_FILES.has(entry.name) || (folder === "" && entry.name === "storytree")) continue;
    const relative = folder === "" ? entry.name : `${folder}/${entry.name}`;
    if (entry.isDirectory()) yield* factoryFiles(factory, relative);
    else yield relative;
  }
}

function changesIn(factory, changed) {
  const all = [...factoryFiles(factory)];
  return changed.map((file) => {
    const name = path.posix.basename(file);
    return { file, name, at: path.resolve(factory, file), shared: all.some((other) => other !== file && path.posix.basename(other) === name) };
  });
}

function namedIn(factory, file, { strings, tails, runs }, { name, at, shared }) {
  if (!shared) return [...strings, ...tails].some((value) => endsInName(value, name));
  const [top, plugin, ...below] = relativeTo(factory, file).split("/");
  const roots = top === "plugins" && below.length > 0 ? [factory, path.join(factory, top, plugin)] : [factory];
  const leads = (value, folders) => value.endsWith(name) && folders.some((folder) => path.resolve(folder, value) === at);
  const fromRoots = (value) => path.posix.normalize(value).includes("/") && leads(value, roots);
  return [...strings, ...runs].some((value) => leads(value, [path.dirname(file)]) || fromRoots(value))
    || tails.some((value) => value.startsWith("/") && fromRoots(value.slice(1)));
}

export function mergedFactoryTests(factory, changed) {
  const everything = changed.find((file) => REACHES_EVERY_TEST.test(file));
  if (everything !== undefined) return { whole: `${everything} changed, which reaches every test` };
  const sourceOf = sources(factory);
  const files = new Set(changed);
  const changes = changesIn(factory, [...files]);
  const reachedBy = once((file) => {
    const { info, imports } = sourceOf(file);
    const found = [];
    for (const { target, folder, resolved } of imports) {
      if (target === undefined || folder !== undefined) continue;
      const first = candidateFiles(target).find((candidate) => candidate === resolved || files.has(relativeTo(factory, candidate)));
      if (first !== undefined && files.has(relativeTo(factory, first))) found.push([relativeTo(factory, first), "reaches"]);
    }
    if (info !== undefined) for (const change of changes) if (namedIn(factory, file, info, change)) found.push([change.file, "names"]);
    return found;
  });
  const reached = new Set();
  const picks = [];
  for (const test of testFiles(factory)) {
    const why = new Set();
    const hit = (changedFile, how) => {
      reached.add(changedFile);
      why.add(`${how} ${changedFile}`);
    };
    for (const { file } of reachedFrom(test, sourceOf)) {
      const own = relativeTo(factory, file);
      if (files.has(own)) hit(own, file === test ? "is the changed file" : "reaches");
      for (const [changedFile, how] of reachedBy(file)) hit(changedFile, how);
    }
    if (why.size > 0) picks.push({ file: relativeTo(factory, test), why: [...why].join("; ") });
  }
  return { picks: picks.sort(byFile), unreached: [...files].filter((file) => !reached.has(file)).sort() };
}

const never = new Promise(() => {});

function children(killTree) {
  let stopped = false;
  let child;
  let ended;
  return {
    async run(command, args, options) {
      if (stopped) return never;
      child = spawn(command, args, options);
      ended = new Promise((resolve) => {
        child.once("error", () => resolve(null));
        child.once("exit", resolve);
      });
      const status = await ended;
      return stopped ? never : status;
    },
    async stop() {
      stopped = true;
      if (child !== undefined) killTree(child);
      await ended;
    },
  };
}

function runTests(run, folder, files) {
  return run(process.execPath, ["--import", tsx, "scripts/test.mjs", ...files], { cwd: folder, env: { ...process.env, NODE_TEST_CONTEXT: undefined }, stdio: "inherit" });
}

export async function testMerge(factory, tested, { log = console.log, error = console.error } = {}) {
  const refuse = (why) => {
    error(`pnpm test:merge ran nothing: ${why}`);
    return 1;
  };
  if (tested === undefined) return refuse("name the commit whose whole run passed");
  const git = (folder, ...args) => execFileSync("git", ["-C", folder, ...args], { stdio: "pipe", encoding: "utf8" });
  let root;
  let changed;
  try {
    root = git(factory, "rev-parse", "--show-toplevel").trim();
    const commit = git(root, "rev-parse", "--verify", "--end-of-options", `${tested}^{commit}`).trim();
    const differing = (range) => git(root, "diff", "--name-only", "--no-renames", "-z", range, "--").split("\0").filter((file) => file !== "");
    changed = [...new Set([...differing(`${commit}..HEAD`), ...differing("origin/main...HEAD")])];
  } catch {
    return refuse(`Git cannot say what changed since commit ${tested} and against origin/main; name a commit this checkout has`);
  }
  const { whole, picks, unreached } = mergedFactoryTests(root, changed);
  if (whole !== undefined) {
    log(`running the whole suite: ${whole}`);
    return (await runTests(children().run, root, [])) ?? 1;
  }
  for (const file of unreached) log(`no factory test reaches ${file}`);
  if (picks.length === 0) {
    log("no factory test reaches a changed file, so there is nothing to run");
    return 0;
  }
  log(`running ${picks.length} factory test file${picks.length === 1 ? "" : "s"} this merge reaches:`);
  for (const { file, why } of picks) log(`  ${file}: ${why}`);
  return (await runTests(children().run, root, picks.map(({ file }) => file))) ?? 1;
}

export function factoryTestsFor(root, changed, factory) {
  if (pluginsOutside(root, factory).length === 0) return noneOutside(factory);
  let files;
  try {
    files = changed(root);
  } catch {
    return { run: true, reason: "Git cannot say what this branch changes; checking conservatively" };
  }
  const found = affectedFactoryTests(root, factory, files);
  if (found.length === 0) return { run: false, reason: "this branch changes no storytree package a factory test reaches" };
  return { run: true, reason: `${found.length} factory test file${found.length === 1 ? "" : "s"} reach a package this branch changes` };
}

async function installIn(folder, run) {
  const pnpm = async (...args) => (await run("pnpm", ["install", "--frozen-lockfile", ...args], { cwd: folder, stdio: "inherit", shell: process.platform === "win32" })) === 0;
  if (!(await pnpm("--offline")) && !(await pnpm())) throw new Error(`pnpm install --frozen-lockfile failed in ${folder}`);
}

function redFiles(folder) {
  try {
    const rows = readFileSync(path.join(folder, ".pgtest", "red-runs.jsonl"), "utf8").split("\n").filter((line) => line.trim() !== "");
    return [...new Set(rows.map((line) => JSON.parse(line).file))];
  } catch {
    return [];
  }
}

export async function checkFactoryTests(root, factory, changed, { log = console.log, error = console.error, install = installIn } = {}) {
  const picks = affectedFactoryTests(root, factory, changed);
  if (picks.length === 0) {
    log("no factory test reaches a package this branch changes");
    return 0;
  }
  log(`running ${picks.length} factory test file${picks.length === 1 ? "" : "s"} against this branch's packages:`);
  for (const { file, why } of picks) log(`  ${file}: ${why}`);
  const { killTree } = await import("@storytree/base-dev-loop/unit-run");
  const { pgCtl } = await import("@storytree/local-postgres");
  const git = (...args) => execFileSync("git", ["-C", factory, ...args], { stdio: "pipe" });
  const remove = async (parent) => {
    const data = path.join(parent, "factory", ".pgtest", "data");
    if (existsSync(path.join(data, "PG_VERSION"))) {
      try {
        await pgCtl(data, ["-m", "immediate", "-w", "stop"]);
      } catch {}
    }
    spawnSync("git", ["-C", factory, "worktree", "remove", "--force", path.join(parent, "factory")], { stdio: "ignore" });
    rmSync(parent, { recursive: true, force: true, maxRetries: 10 });
    spawnSync("git", ["-C", factory, "worktree", "prune"], { stdio: "ignore" });
  };
  await sweepLeft(tmpdir(), Date.now(), ["factory-tests-"], remove, log);
  const parent = mkdtempSync(path.join(tmpdir(), "factory-tests-"));
  const folder = path.join(parent, "factory");
  const { run, stop } = children(killTree);
  const stopListening = onStop(async () => {
    await stop();
    await remove(parent);
  });
  try {
    git("worktree", "add", "--detach", folder, "HEAD");
    symlinkSync(path.resolve(root), path.join(folder, "storytree"), "dir");
    await install(folder, run);
    const started = Date.now();
    const status = await runTests(run, folder, picks.map(({ file }) => file));
    log(`the factory tests ran in ${((Date.now() - started) / 1000).toFixed(1)}s`);
    if (status === 0) return 0;
    const red = redFiles(folder);
    const named = red.length === 0 ? "the factory test run exited non-zero and recorded no red test file" : `These factory tests go red against this branch's packages:\n${red.map((file) => `  ${file}`).join("\n")}`;
    error(`${named}\nThe lane builds the factory half on a factory branch. STORYTREE_FACTORY can name the factory worktree holding the fix, and the gate run again.`);
    return 1;
  } finally {
    await remove(parent);
    stopListening();
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  const merged = process.argv.indexOf("--merged");
  if (merged !== -1) process.exitCode = await testMerge(root, process.argv[merged + 1]);
  else {
    const changed = await changedIn(root);
    const { factoryFolder } = await import("@storytree/project-and-caller");
    const factory = factoryFolder().folder;
    if (process.argv.includes("--when")) console.log(JSON.stringify(factoryTestsFor(root, changed, factory)));
    else {
      let files;
      try {
        files = changed(root);
      } catch {
        files = undefined;
      }
      process.exitCode = await checkFactoryTests(root, factory, files);
    }
  }
}
