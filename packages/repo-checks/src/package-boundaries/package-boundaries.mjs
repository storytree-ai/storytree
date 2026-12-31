import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { packageProblems } from "../rules/package-rule/package-rule.ts";
import { HEALTH } from "./health-imports.mjs";
import { libraryNameProblems } from "./library-names.mjs";
import { WORK } from "./work-imports.mjs";

const STORY_ID = /^story_[0-9a-f]{12}$/;

function packagesIn(root, group) {
  let folders;
  try {
    folders = readdirSync(path.join(root, group), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  } catch {
    return [];
  }
  return folders.flatMap((folder) => {
    const manifest = readManifest(path.join(root, group, folder, "package.json"));
    if (manifest === undefined) return [];
    const story = manifest?.story;
    return [{ folder, dir: `${group}/${folder}`, story: typeof story === "string" && STORY_ID.test(story) ? story : undefined }];
  });
}

const markedPackages = (root, group = "packages") => packagesIn(root, group).filter(({ story }) => story !== undefined);

function sharedStoryProblems(marked) {
  const byStory = new Map();
  for (const { dir, story } of marked) byStory.set(story, [...(byStory.get(story) ?? []), dir]);
  return [...byStory]
    .filter(([, dirs]) => dirs.length > 1)
    .map(([story, dirs]) => `${dirs.join(" and ")} name the same story ${story} in their package.json: a story owns exactly one package (ADR-1078 rule 4)`);
}

function readManifest(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return undefined;
  }
}

function workspaceManifests(root) {
  const manifests = [];
  for (const group of ["packages", "apps"]) {
    let folders;
    try {
      folders = readdirSync(path.join(root, group), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    } catch {
      continue;
    }
    for (const folder of folders) {
      const manifest = readManifest(path.join(root, group, folder, "package.json"));
      if (manifest && typeof manifest.name === "string") manifests.push({ manifest, dir: path.join(root, group, folder) });
    }
  }
  return manifests;
}

const IMPORT_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'](\.[^"']*)["']/g;
const VERBS_HALVES = [
  { half: "command", host: "@storytree/cli", pattern: /\bcommand:\s*\{(?!\s*absent\s*:)/ },
  { half: "tool", host: "@storytree/mcp-server", pattern: /\btool:\s*\{(?!\s*absent\s*:)/ },
];

function readSource(file) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

function reachedSource(dir, entry) {
  const inside = (file) => !path.relative(dir, file).startsWith("..");
  const seen = new Set();
  const queue = [entry];
  let text = "";
  while (queue.length > 0) {
    const file = queue.shift();
    if (seen.has(file) || !inside(file)) continue;
    seen.add(file);
    const source = readSource(file);
    if (source === undefined) continue;
    text += `${source}\n`;
    for (const [, specifier] of source.matchAll(IMPORT_SPECIFIER)) {
      const base = path.resolve(path.dirname(file), specifier);
      const found = [base, base.replace(/\.js$/, ".ts"), `${base}.ts`, path.join(base, "index.ts")].find((candidate) => inside(candidate) && readSource(candidate) !== undefined);
      if (found) queue.push(found);
    }
  }
  return text;
}

function exportedFile(dir, manifest, from) {
  const target = manifest.exports?.[from];
  const file = typeof target === "string" ? target : target?.import ?? target?.default;
  return typeof file === "string" ? path.resolve(dir, file) : undefined;
}

function unmountedHalfProblems(declarer, dir, hosts) {
  const problems = [];
  for (const { from } of declarer.storytree.verbs ?? []) {
    const entry = exportedFile(dir, declarer, from);
    if (!entry) continue;
    const source = reachedSource(dir, entry);
    for (const { half, host: hostName, pattern } of VERBS_HALVES) {
      const host = hosts.find((candidate) => candidate.label === hostName);
      if (!host || dependsOn(host.manifest, declarer.name) || !pattern.test(source)) continue;
      problems.push({ name: declarer.name, kind: "verbs", text: `${declarer.name} declares verbs whose ${half} half (${from}) is mounted only by ${hostName}, which does not depend on it, so it is never offered: add it to the dependencies or devDependencies of ${hostName} (escape_9160ef47f89d)` });
    }
  }
  return problems;
}

const dependsOn = (manifest, name) => name in { ...manifest.devDependencies, ...manifest.dependencies };

export function undiscoveredPartProblems(root) {
  const workspace = workspaceManifests(root);
  const manifests = workspace.map(({ manifest }) => manifest);
  const hostsByKind = new Map();
  const addHost = (kind, host) => hostsByKind.set(kind, [...(hostsByKind.get(kind) ?? []), host]);
  for (const manifest of manifests) {
    for (const key of Object.keys(manifest.imports ?? {})) {
      if (key.startsWith("#parts/")) addHost(key.slice("#parts/".length), { label: manifest.name, manifest });
    }
    if (manifest.name === "@storytree/service-host") addHost("services", { label: manifest.name, manifest });
  }
  addHost("gateSteps", { label: "the root package.json", manifest: readManifest(path.join(root, "package.json")) ?? {} });
  const problems = [];
  for (const { manifest: declarer, dir } of workspace) {
    for (const kind of Object.keys(declarer.storytree ?? {})) {
      const hosts = hostsByKind.get(kind);
      if (!hosts) continue;
      if (hosts.some((host) => dependsOn(host.manifest, declarer.name))) {
        if (kind === "verbs") problems.push(...unmountedHalfProblems(declarer, dir, hosts));
        continue;
      }
      const labels = hosts.map((host) => host.label).sort();
      problems.push({ name: declarer.name, kind, text: `${declarer.name} declares ${kind} in its package.json storytree block, but no host that discovers ${kind} depends on it, so they are never mounted: add it to the dependencies or devDependencies of ${labels.join(" or ")} (escape_9160ef47f89d)` });
    }
  }
  return problems.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : a.text < b.text ? -1 : a.text > b.text ? 1 : 0)).map((problem) => problem.text);
}

export const STORIES = markedPackages(fileURLToPath(new URL("../../../..", import.meta.url))).map(({ folder }) => folder);

export const NOT_YET_MOVED = [];

const DECLARED = JSON.parse(readFileSync(new URL("../../../../storytree.check.json", import.meta.url), "utf8"));
export const FRAMES = DECLARED.frames;

export const EDGES = { edges: DECLARED.edges };

export function boundaryProblems(root) {
  const marked = markedPackages(root);
  const stories = marked.map(({ folder }) => folder);
  const plugins = packagesIn(root, "factory/plugins");
  const storyless = plugins.filter(({ story }) => story === undefined).map(({ dir }) => `${dir} names no story in its package.json: every package belongs to a story (ADR-0805 D5)`);
  return [...sharedStoryProblems([...marked, ...plugins.filter(({ story }) => story !== undefined)]), ...storyless, ...packageProblems(root, { stories, frames: FRAMES, notYetMoved: NOT_YET_MOVED, edges: EDGES }), ...undiscoveredPartProblems(root), ...libraryNameProblems(root, [WORK, HEALTH])];
}
