import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire, registerHooks, stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { pluginSchema, type PluginPlan, type PluginPlanHeld, type PluginRecordKind } from "@storytree/library";
import type { OutsideWriter } from "@storytree/library/outside-writer";
import type { VerbContext } from "@storytree/library/verbs";

import { isServiceRun, type ServiceRun } from "../manifests/manifests.js";
import { pluginAt, standInPlaces, type Composition, type PartsGraph } from "../switch/switch.js";

export type { ServiceRun };

export interface StandIns {
  readonly folder?: string;
  readonly factories?: readonly string[];
  readonly plugins: Readonly<Record<string, string>>;
}

export const PLUGIN_INTERFACE = 1;

const requireFrom = createRequire((import.meta.url as string | undefined) ?? pathToFileURL(__filename).href);

let hooked = false;

function resolveTsForJs(): void {
  if (hooked) return;
  hooked = true;
  registerHooks({
    resolve(specifier, context, next) {
      try {
        return next(specifier, context);
      } catch (error) {
        const sibling = /^\.\.?\//.test(specifier) && specifier.endsWith(".js") && context.parentURL?.endsWith(".ts");
        if ((error as { code?: string }).code === "ERR_MODULE_NOT_FOUND" && sibling) return next(`${specifier.slice(0, -3)}.ts`, context);
        throw error;
      }
    },
    load(url, context, next) {
      const loaded = next(url, context);
      const format = loaded.format as string | null | undefined;
      if (format !== "module-typescript" && format !== "commonjs-typescript") return loaded;
      return { ...loaded, format: format === "module-typescript" ? "module" : "commonjs", source: stripped(Buffer.from(loaded.source as Uint8Array).toString("utf8"), url) };
    },
  });
}

function stripped(code: string, sourceUrl: string): string {
  const emit = process.emitWarning;
  process.emitWarning = () => undefined;
  try {
    return stripTypeScriptTypes(code, { mode: "transform", sourceUrl });
  } finally {
    process.emitWarning = emit;
  }
}

function load(file: string): unknown {
  resolveTsForJs();
  return requireFrom(file);
}

function pluginPackage(folder: string | undefined, plugin: string): { dir: string; pkg: { exports?: unknown; storytree?: unknown } } {
  if (folder === undefined) throw new Error("no factory folder is chosen on this computer (storytree settings set factory <folder>)");
  if (plugin === "" || plugin === "." || plugin === ".." || /[\\/]/.test(plugin)) throw new Error(`${JSON.stringify(plugin)} is not a plugin's name`);
  const dir = path.join(folder, "plugins", plugin);
  const file = path.join(dir, "package.json");
  if (!existsSync(file)) throw new Error(`the factory has no plugin called ${plugin} (no ${file})`);
  return { dir, pkg: JSON.parse(readFileSync(file, "utf8")) as { exports?: unknown; storytree?: unknown } };
}

export function pluginFolder(standIns: Pick<StandIns, "folder" | "factories"> & { readonly plugins?: unknown }, plugin: string): string | undefined {
  return standIns.factories?.find((folder) => existsSync(path.join(folder, "plugins", plugin, "package.json"))) ?? standIns.folder;
}

export function pluginExport(folder: string | undefined, plugin: string, from: string): string {
  const { dir, pkg } = pluginPackage(folder, plugin);
  return exported(dir, plugin, pkg, from);
}

function exported(dir: string, plugin: string, pkg: { exports?: unknown }, from: string): string {
  const target = typeof pkg.exports === "object" && pkg.exports !== null && Object.hasOwn(pkg.exports, from) ? (pkg.exports as Record<string, unknown>)[from] : undefined;
  if (typeof target !== "string") throw new Error(`${plugin} does not export ${JSON.stringify(from)}`);
  const file = path.resolve(dir, target);
  const within = path.relative(dir, file);
  if (within === "" || within.startsWith("..") || path.isAbsolute(within)) throw new Error(`${plugin} exports ${JSON.stringify(from)} as ${target}, outside its own folder`);
  return file;
}

function pluginManifest(folder: string | undefined, plugin: string): { dir: string; pkg: { exports?: unknown }; manifest: Record<string, unknown> } {
  const { dir, pkg } = pluginPackage(folder, plugin);
  const manifest = pkg.storytree;
  if (typeof manifest !== "object" || manifest === null) throw new Error(`${plugin}'s package.json has no storytree manifest`);
  const written = (manifest as Record<string, unknown>).interface;
  if (written === undefined) throw new Error(`${plugin}'s storytree manifest names no plugin interface version; this storytree honours interface ${PLUGIN_INTERFACE}`);
  if (written !== PLUGIN_INTERFACE) throw new Error(`${plugin} was written for storytree's plugin interface ${JSON.stringify(written)}; this storytree honours interface ${PLUGIN_INTERFACE}`);
  return { dir, pkg, manifest: manifest as Record<string, unknown> };
}

export function pluginFor(folder: string | undefined, plugin: string): string | undefined {
  const named = pluginManifest(folder, plugin).manifest.for;
  return typeof named === "string" && named !== "" ? named : undefined;
}

export function pluginParts(folder: string | undefined, plugin: string, kind: string): unknown[] {
  const { dir, pkg, manifest } = pluginManifest(folder, plugin);
  const entries = manifest[kind];
  if (entries === undefined) return [];
  if (!Array.isArray(entries)) throw new Error(`${plugin}'s storytree manifest names ${kind} with no list`);
  return entries.flatMap((entry: { from?: unknown; export?: unknown }) => {
    const from = String(entry?.from);
    let file: string;
    try {
      file = exported(dir, plugin, pkg, from);
    } catch (error) {
      throw new Error(`${plugin}'s storytree manifest names ${JSON.stringify(from)} for ${kind}, which ${(error as Error).message.replace(`${plugin} `, "it ")}`);
    }
    const module = load(file) as Record<string, unknown>;
    const declared = module[String(entry.export)];
    if (!Array.isArray(declared)) throw new Error(`${plugin}'s ${path.relative(dir, file)} exports no list called ${String(entry.export)} for ${kind}`);
    return declared as unknown[];
  });
}

export interface UnnamedPlugin {
  readonly plugin: string;
  readonly part: string;
}

const UNMOUNTED_FIELDS = new Set(["interface", "for", "plan"]);

function pluginsIn(folder: string): string[] {
  try {
    return readdirSync(path.join(folder, "plugins"));
  } catch {
    return [];
  }
}

export function unnamedPlugins(standIns: StandIns): UnnamedPlugin[] {
  const folders = standIns.factories ?? (standIns.folder === undefined ? [] : [standIns.folder]);
  const named = new Set(Object.values(standIns.plugins));
  const plugins = [...new Set(folders.flatMap(pluginsIn))].sort();
  return plugins.filter((plugin) => !named.has(plugin)).flatMap((plugin) => {
    try {
      const folder = pluginFolder(standIns, plugin);
      const { manifest } = pluginManifest(folder, plugin);
      if (Object.keys(manifest).every((field) => UNMOUNTED_FIELDS.has(field))) return [];
      return [{ plugin, part: pluginFor(folder, plugin) ?? plugin }];
    } catch {
      return [];
    }
  });
}

export function unnamedOwnerOf(standIns: StandIns, kind: string, name: string): UnnamedPlugin | undefined {
  return unnamedPlugins(standIns).find(({ plugin }) => {
    try {
      return pluginParts(pluginFolder(standIns, plugin), plugin, kind).some((one) => typeof one === "object" && one !== null && (one as { name?: unknown }).name === name);
    } catch {
      return false;
    }
  });
}

export function standIn<Part>(composition: Composition<Part>, kind: string, standIns: StandIns): Composition<Part> {
  const parts = [...composition.parts];
  const owners = [...composition.owners];
  const fromPlugin = composition.owners.map((_, index) => pluginAt(composition, index));
  const standsIn: Record<string, string> = { ...composition.standsIn };
  const failed: Record<string, string> = { ...composition.failed };
  for (const [part, plugin] of Object.entries(standIns.plugins)) {
    let declared: unknown[];
    try {
      declared = pluginParts(pluginFolder(standIns, plugin), plugin, kind);
    } catch (error) {
      failed[part] = `its stand-in ${plugin} could not be loaded: ${(error as Error).message}`;
      continue;
    }
    standsIn[plugin] = part;
    const at = owners.lastIndexOf(part) + 1 || owners.length;
    parts.splice(at, 0, ...declared as Part[]);
    owners.splice(at, 0, ...declared.map(() => plugin));
    fromPlugin.splice(at, 0, ...declared.map(() => plugin));
  }
  return { parts, owners, graph: composition.graph, standsIn, fromPlugin, failed };
}

export function pluginRecordKinds(folder: string | undefined, plugin: string): PluginRecordKind[] {
  const declared = pluginManifest(folder, plugin).manifest.recordKinds;
  if (declared === undefined) return [];
  if (!Array.isArray(declared)) throw new Error(`${plugin}'s storytree manifest names recordKinds with no list`);
  for (const entry of declared as { kind?: unknown; writers?: unknown }[]) {
    const kind = JSON.stringify(entry?.kind);
    if (typeof entry?.kind !== "string" || !entry.kind.startsWith(`${plugin}.`)) throw new Error(`${plugin}'s record kind ${kind} is not named ${plugin}.<kind>`);
    if (!Array.isArray(entry.writers) || entry.writers.length === 0 || !entry.writers.every((writer) => typeof writer === "string" && writer !== "")) {
      throw new Error(`${plugin}'s record kind ${kind} names no writers (the database roles that may write it)`);
    }
  }
  const kinds = declared as PluginRecordKind[];
  try {
    pluginSchema(kinds);
  } catch (error) {
    throw new Error(`${plugin}'s ${(error as Error).message.replace(/^the /, "")}`);
  }
  return kinds;
}

export function pluginPlan(folder: string | undefined, plugin: string): PluginPlan | undefined {
  const named = planFile(folder, plugin);
  if (named === undefined) return undefined;
  const { file, within } = named;
  if (!existsSync(file)) throw new Error(`${plugin}'s plan ${within} is not there (no ${file})`);
  let plan: unknown;
  try {
    plan = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${plugin}'s plan ${within} is not JSON: ${(error as Error).message}`);
  }
  const { story, capabilities } = (typeof plan === "object" && plan !== null ? plan : {}) as { story?: unknown; capabilities?: unknown };
  const listed = Array.isArray(capabilities) && capabilities.every((capability: { contracts?: unknown } | null) => Array.isArray(capability?.contracts));
  if (typeof story !== "object" || story === null || !listed) throw new Error(`${plugin}'s plan ${within} is not { story, capabilities: [{ …, contracts: […] }] }`);
  return plan as PluginPlan;
}

function planFile(folder: string | undefined, plugin: string): { file: string; within: string } | undefined {
  const { dir, manifest } = pluginManifest(folder, plugin);
  const named = manifest.plan;
  if (named === undefined) return undefined;
  if (typeof named !== "string" || named === "") throw new Error(`${plugin}'s storytree manifest names its plan as ${JSON.stringify(named)}, not a file in its folder`);
  const file = path.resolve(dir, named);
  const within = path.relative(dir, file);
  if (within === "" || within.startsWith("..") || path.isAbsolute(within)) throw new Error(`${plugin}'s plan ${named} is outside its own folder`);
  return { file, within };
}

export function pluginPlanHeld(folder: string | undefined, plugin: string): (PluginPlanHeld & { committed: boolean; file: string }) | undefined {
  const named = planFile(folder, plugin);
  if (named === undefined) return undefined;
  const git: Git = (args, input) => {
    try {
      return execFileSync("git", args, { cwd: path.dirname(named.file), stdio: ["pipe", "pipe", "ignore"], maxBuffer: 1 << 30, ...(input === undefined ? {} : { input }) });
    } catch {
      return undefined;
    }
  };
  const prefix = git(["rev-parse", "--show-prefix"])?.toString().trim();
  if (prefix === undefined) return undefined;
  const relative = `${prefix}${path.basename(named.file)}`;
  const touching = (args: string[]): string[] => gitLines(git(["log", "--format=%H", ...args, "--", `:(top)${relative}`]));
  const commits = touching(["HEAD"]);
  const base = branchBase(git);
  const own = base === undefined ? [] : touching(["--full-history", "--no-merges", `${base}..HEAD`]);
  const pairs = own.flatMap((commit) => [`${commit}^`, commit]);
  const texts = blobs(git, [...commits, ...(base === undefined ? [] : [base, ...pairs])].map((commit) => `${commit}:${relative}`));
  const current = existsSync(named.file) ? readFileSync(named.file, "utf8") : undefined;
  const versions = [...texts.slice(0, commits.length), current].flatMap((text) => {
    const read = parsedPlan(text);
    return text === undefined || read === undefined ? [] : [read.plan];
  });
  const [baseText, ...ownTexts] = texts.slice(commits.length);
  const changes = base === undefined ? undefined : [[baseText, current], ...own.map((_, at) => ownTexts.slice(2 * at, 2 * at + 2))].flatMap(([before, after]) => {
    const from = parsedPlan(before);
    const to = parsedPlan(after);
    return from === undefined || to === undefined ? [] : [{ from: from.plan, to: to.plan }];
  });
  const status = git(["status", "--porcelain", "--ignored", "--", `:(top)${relative}`]);
  const capabilities = new Set<number>();
  const contracts = new Set<string>();
  for (const version of versions) {
    const listed = (version as { capabilities?: unknown } | null)?.capabilities;
    for (const capability of Array.isArray(listed) ? listed : []) {
      const number = /^(\d+) · /.exec(String(capability?.title))?.[1];
      if (number !== undefined) capabilities.add(Number(number));
      for (const contract of Array.isArray(capability?.contracts) ? capability.contracts : []) {
        const own = /^(\d+\.\d+)(?![\d.])/.exec(String(contract?.title))?.[1];
        if (own !== undefined) contracts.add(own);
      }
    }
  }
  return { capabilities: [...capabilities], contracts: [...contracts], versions, ...(changes === undefined ? {} : { changes }), committed: status !== undefined && status.length === 0, file: named.within };
}

type Git = (args: string[], input?: string) => Buffer | undefined;

function gitLines(out: Buffer | undefined): string[] {
  return (out?.toString() ?? "").split("\n").filter((line) => line !== "");
}

function branchBase(git: Git): string | undefined {
  const [head, branch] = gitLines(git(["rev-parse", "HEAD", "--symbolic-full-name", "HEAD"]));
  if (head === undefined || branch === "refs/heads/main") return undefined;
  const main = "refs/remotes/origin/main";
  const shared = gitLines(git(["merge-base", "HEAD", main]))[0];
  if (shared !== head) return shared;
  const after = new Set(gitLines(git(["rev-list", "--ancestry-path", `HEAD..${main}`])));
  const landing = gitLines(git(["rev-list", "--first-parent", "--parents", `HEAD..${main}`])).map((line) => line.split(" ")).filter(([commit]) => after.has(commit!)).at(-1);
  if (landing === undefined || landing[1] === head) return undefined;
  return gitLines(git(["merge-base", "HEAD", landing[1]!]))[0];
}

function blobs(git: Git, names: readonly string[]): (string | undefined)[] {
  const batch = (names.length === 0 ? undefined : git(["cat-file", "--batch"], names.map((name) => `${name}\n`).join(""))) ?? Buffer.alloc(0);
  const texts: (string | undefined)[] = [];
  for (let at = 0; at < batch.length; ) {
    const end = batch.indexOf(10, at);
    if (end < 0) break;
    const header = batch.subarray(at, end).toString();
    at = end + 1;
    if (header.endsWith(" missing")) {
      texts.push(undefined);
      continue;
    }
    const [, kind, size] = header.split(" ");
    texts.push(kind === "blob" ? batch.subarray(at, at + Number(size)).toString("utf8") : undefined);
    at += Number(size) + 1;
  }
  return texts;
}

function parsedPlan(text: string | undefined): { plan: unknown } | undefined {
  if (text === undefined) return { plan: undefined };
  try {
    return { plan: JSON.parse(text) };
  } catch {
    return undefined;
  }
}

export function pluginLibrarian(folder: string | undefined, plugin: string): OutsideWriter | undefined {
  const declared = pluginManifest(folder, plugin).manifest.librarian;
  if (declared === undefined) return undefined;
  const { role, update } = (typeof declared === "object" && declared !== null ? declared : {}) as { role?: unknown; update?: unknown };
  if (typeof role !== "string" || role === "") throw new Error(`${plugin}'s librarian names no role (the database role librarian-${plugin} connects as)`);
  if (update !== undefined && typeof update !== "boolean") throw new Error(`${plugin}'s librarian's update is ${JSON.stringify(update)}, not true or false`);
  const kinds = pluginRecordKinds(folder, plugin);
  if (kinds.length === 0) throw new Error(`${plugin}'s librarian has no kinds to keep: its manifest declares no recordKinds`);
  const door = kinds.find((kind) => kind.writers.includes(role));
  if (door !== undefined) throw new Error(`${plugin}'s librarian's role ${role} also writes ${door.kind}: give the librarian a role of its own, so the door that adds records never changes them`);
  return { role, kinds: kinds.map((kind) => kind.kind), ...(update === true ? { update } : {}) };
}

export function pluginFences(folder: string | undefined, plugin: string): OutsideWriter[] {
  const writes = new Map<string, string[]>();
  for (const { kind, writers } of pluginRecordKinds(folder, plugin)) for (const role of writers) writes.set(role, [...(writes.get(role) ?? []), kind]);
  const librarian = pluginLibrarian(folder, plugin);
  return [...[...writes].map(([role, kinds]) => ({ role, kinds })), ...(librarian === undefined ? [] : [librarian])];
}

export function recordKinds(graph: PartsGraph, standIns: StandIns, off: readonly string[]): { kinds: PluginRecordKind[]; failed: Record<string, string> } {
  const places = standInPlaces(graph, off);
  const kinds: PluginRecordKind[] = [];
  const failed: Record<string, string> = {};
  for (const [part, plugin] of Object.entries(standIns.plugins)) {
    if (!places.has(part)) continue;
    try {
      kinds.push(...pluginRecordKinds(pluginFolder(standIns, plugin), plugin));
    } catch (error) {
      failed[part] = `its stand-in ${plugin}'s record kinds could not be read: ${(error as Error).message}`;
    }
  }
  return { kinds, failed };
}

type Reading<Value> = { readonly value: Value; readonly source: "default" | "set" };

type ServiceSettings = {
  readonly "context-guidance": Reading<number>;
  readonly "idle-after": Reading<string>;
  readonly "leave-after": Reading<string>;
  readonly "health-memory": Reading<number>;
  readonly "health-load": Reading<number>;
  readonly "health-disk": Reading<number>;
  readonly library: ({ readonly location: "local" } | { readonly location: "postgres"; readonly address: string }) & { readonly source: "default" | "set" };
};

export interface ServiceHost {
  readonly folder: string;
  readonly settings: ServiceSettings;
  log(line: string): void;
  readonly stopping: AbortSignal;
  readonly context?: VerbContext;
}

export interface PluginService {
  readonly name: string;
  readonly run: ServiceRun;
  start(host: ServiceHost): Promise<void> | void;
}

export function pluginServices(folder: string | undefined, plugin: string): PluginService[] {
  const { dir, pkg, manifest } = pluginManifest(folder, plugin);
  const declared = manifest.services;
  if (declared === undefined) return [];
  if (!Array.isArray(declared)) throw new Error(`${plugin}'s storytree manifest names services with no list`);
  const named = new Set<string>();
  return declared.map((entry: { name?: unknown; from?: unknown; export?: unknown; run?: unknown }, at) => {
    const { name, run } = entry ?? {};
    if (typeof name !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error(`${plugin}'s service ${at + 1} has no name (lower-case letters, digits and dashes)`);
    if (named.has(name)) throw new Error(`${plugin} declares the service ${name} twice`);
    named.add(name);
    if (!isServiceRun(run)) throw new Error(`${plugin}'s service ${name} runs ${JSON.stringify(run)}, not "always" or { every: "<n>m" }`);
    const from = String(entry.from);
    let file: string;
    try {
      file = exported(dir, plugin, pkg, from);
    } catch (error) {
      throw new Error(`${plugin}'s service ${name} names ${JSON.stringify(from)}, which ${(error as Error).message.replace(`${plugin} `, "it ")}`);
    }
    const service = (load(file) as Record<string, unknown>)[String(entry.export)] as { start?: unknown } | undefined;
    if (typeof service?.start !== "function") throw new Error(`${plugin}'s service ${name}: ${path.relative(dir, file)} exports no { start(host) } called ${String(entry.export)}`);
    const start = service.start as PluginService["start"];
    return { name, run, start: (host: ServiceHost) => start.call(service, host) };
  });
}

const gitRun = promisify(execFile);

async function gitOut(folder: string, args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await gitRun("git", args, { cwd: folder, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, maxBuffer: 1 << 26 });
    return stdout;
  } catch {
    return undefined;
  }
}

export async function factoryStale(folder: string): Promise<string | undefined> {
  if ((await gitOut(folder, ["rev-parse", "--is-inside-work-tree"]))?.trim() !== "true") return undefined;
  const fetchHead = path.resolve(folder, (await gitOut(folder, ["rev-parse", "--git-path", "FETCH_HEAD"]))?.trim() ?? "FETCH_HEAD");
  if (!existsSync(fetchHead) || Date.now() - statSync(fetchHead).mtimeMs > 5 * 60_000) {
    spawn("git", ["fetch", "-q", "origin", "main"], { cwd: folder, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, detached: true, stdio: "ignore", windowsHide: true }).unref();
  }
  const behind = Number((await gitOut(folder, ["rev-list", "--count", "HEAD..origin/main"]))?.trim() ?? 0) || 0;
  const changed = (await gitOut(folder, ["status", "--porcelain"]) ?? "").split("\n").filter((line) => line !== "").length;
  if (behind === 0 && changed === 0) return undefined;
  const said = [
    ...(behind === 0 ? [] : [`is behind origin/main by ${behind} commit${behind === 1 ? "" : "s"}`]),
    ...(changed === 0 ? [] : [`has ${changed} changed path${changed === 1 ? "" : "s"}`]),
  ];
  return `storytree: the factory clone ${folder} ${said.join(" and ")}; to run from an up-to-date worktree, run with STORYTREE_FACTORY=<worktree>`;
}
