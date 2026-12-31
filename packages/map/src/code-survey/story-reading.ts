import path from "node:path";

import type { StorySurvey } from "@storytree/library";

import { CAPABILITY_JSON } from "./capability-json.js";
import { dependenciesOf, isCodeFile, isTestFile, packagesOf, readersReady, readsFile, storyEdges, surveyStory, type CoverageMap, type SourceFile, type SurveyPackage } from "./code-survey.js";
import { nestedParts } from "./nested-parts.js";
import { pyprojectFrom } from "./pyproject.js";
import { manifestFrom, SKIPPED, type SurveySource } from "./survey-source.js";
import { packageFolders } from "./package-of.js";
import type { AnnotatedTree } from "./plan-health.js";

const COVERAGE_MAP = "survey-coverage.json";

type ReadPackage = SurveyPackage & Required<Pick<SurveyPackage, "imports" | "deps">>;

export type Kept = { readonly version: string; readonly file: SourceFile };

export type SurveyedStory = { readonly files: readonly SourceFile[]; readonly capabilities: string; readonly packages: string; readonly survey: StorySurvey };

export type StoryRead = readonly [string, StorySurvey, ReadPackage[], SourceFile[], string];

export type ReadContext = {
  readonly source: SurveySource;
  readonly checkout: string;
  readonly seen: Map<string, Kept>;
  readonly kept: Map<string, Kept>;
  readonly positioned: WeakMap<SourceFile, SourceFile>;
  readonly surveyed: Map<string, SurveyedStory>;
  readonly alsoOwned: Readonly<Record<string, readonly string[]>>;
};

type Story = AnnotatedTree["stories"][number];

function coverageFrom(text: string): CoverageMap {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as CoverageMap) : {};
  } catch {
    return {};
  }
}

async function fileAt(kept: Map<string, Kept>, source: SurveySource, root: string, full: string, seen: Map<string, Kept>, testSupport?: true): Promise<SourceFile | undefined> {
  const found = await source.file(full);
  if (found === undefined) return undefined;
  const { version } = found;
  const last = kept.get(full);
  const now = last !== undefined && last.version === version && last.file.testSupport === testSupport
    ? last
    : { version, file: { path: path.relative(root, full).split(path.sep).join("/"), text: await found.read(), ...(testSupport ? { testSupport } : {}) } };
  seen.set(full, now);
  return now.file;
}

async function filesUnder(kept: Map<string, Kept>, source: SurveySource, root: string, dir: string, seen: Map<string, Kept>): Promise<SourceFile[]> {
  const entries = await source.entries(dir);
  const found = await Promise.all(entries.map(async (entry): Promise<SourceFile[]> => {
    const full = path.join(dir, entry.name);
    if (entry.directory) return SKIPPED.has(entry.name) ? [] : filesUnder(kept, source, root, full, seen);
    if (!readsFile(entry.name) && entry.name !== CAPABILITY_JSON) return [];
    const file = await fileAt(kept, source, root, full, seen);
    return file === undefined ? [] : [file];
  }));
  return found.flat();
}

async function codeBeside(source: SurveySource, root: string, dir: string): Promise<string[]> {
  const entries = await source.entries(dir);
  const found = await Promise.all(entries.map(async (entry): Promise<string[]> => {
    const full = path.join(dir, entry.name);
    if (entry.directory) return SKIPPED.has(entry.name) || (dir === root && entry.name === "src") ? [] : codeBeside(source, root, full);
    return entry.file && readsFile(entry.name) ? [full] : [];
  }));
  return found.flat();
}

export async function declaredPlumbing(source: SurveySource, checkout: string): Promise<ReadonlyMap<string, "build step" | "cleanup">> {
  const found = await source.file(path.join(checkout, "storytree.check.json"));
  if (found === undefined) return new Map();
  let declared: unknown;
  try {
    declared = JSON.parse(await found.read());
  } catch {
    return new Map();
  }
  const calls = (declared as { placement?: { plumbing?: unknown } } | null)?.placement?.plumbing;
  if (!Array.isArray(calls)) return new Map();
  return new Map(calls.flatMap((call: { from?: unknown; to?: unknown; kind?: unknown }) =>
    typeof call?.from === "string" && typeof call.to === "string" && (call.kind === "build step" || call.kind === "cleanup")
      ? [[`${path.posix.normalize(call.from)} ${call.to}`, call.kind] as const] : []));
}

function packagesRead(base: string, manifests: readonly (SourceFile | undefined)[], pyprojects: readonly (SourceFile | undefined)[]): ReadPackage[] {
  const rootOf = (file: SourceFile) => path.posix.dirname(path.posix.join(base, file.path)) + "/";
  return manifests.flatMap((file) => {
    const manifest = file === undefined ? undefined : manifestFrom(file.text);
    return manifest === undefined ? [] : [{ ...manifest, root: rootOf(file!) }];
  }).concat(pyprojects.flatMap((file) => {
    const project = file === undefined ? undefined : pyprojectFrom(file.text);
    return project === undefined ? [] : [{ ...project, imports: {}, parts: {}, root: rootOf(file!) }];
  }));
}

type Located = {
  readonly inCheckout: (file: string) => string;
  readonly inPackage: (file: string) => string;
  readonly inRepository: (file: SourceFile) => SourceFile;
};

function locating(positioned: WeakMap<SourceFile, SourceFile>, base: string): Located {
  const inCheckout = (file: string) => path.posix.normalize(`${base}/${file}`);
  const inPackage = (file: string) => path.posix.relative(base, file);
  const inRepository = (file: SourceFile): SourceFile => {
    let located = positioned.get(file);
    if (located === undefined) {
      located = { ...file, path: inCheckout(file.path) };
      positioned.set(file, located);
    }
    return located;
  };
  return { inCheckout, inPackage, inRepository };
}

type Reached = {
  readonly paths: ReadonlySet<string>;
  readonly loaded: Map<string, SourceFile>;
  readonly outside: ReadonlyMap<string, string>;
  readonly read: readonly ReadPackage[];
  readonly at: Located;
};

async function followTests(context: ReadContext, root: string, sources: SourceFile[], { paths, loaded, outside, read, at }: Reached): Promise<void> {
  const queue = [...paths].filter(isTestFile);
  const visited = new Set(queue);
  for (const name of queue) {
    let file = loaded.get(name);
    if (file === undefined) {
      file = await fileAt(context.kept, context.source, root, outside.get(name)!, context.seen, true);
      if (file === undefined) continue;
      loaded.set(name, file);
      sources.push(file);
    }
    for (const dependency of dependenciesOf(at.inRepository(file), paths, read)) {
      if (visited.has(dependency)) continue;
      visited.add(dependency);
      queue.push(dependency);
    }
  }
}

function freshSurvey(story: Story, owned: readonly string[], sources: readonly SourceFile[], maps: readonly (SourceFile | undefined)[], read: readonly ReadPackage[], at: Located): StorySurvey {
  const coverage = Object.fromEntries(maps.flatMap((map) => map === undefined ? [] : Object.entries(coverageFrom(map.text)).map(([file, counts]) => [at.inCheckout(path.posix.join(path.posix.dirname(map.path), file)), counts] as const)));
  const measured = surveyStory(sources.map(at.inRepository), story.capabilities, coverage, owned, read);
  const relativeImport = ({ from, to }: { from: string; to: string }) => ({ from: at.inPackage(from), to: at.inPackage(to) });
  const fresh: StorySurvey = {
    files: measured.files.map((file) => ({ ...file, path: at.inPackage(file.path), ...(file.declaredIn === undefined ? {} : { declaredIn: at.inPackage(file.declaredIn) }) })),
    imports: measured.imports.map(relativeImport),
    tests: (measured.tests ?? []).map((file) => ({ ...file, path: at.inPackage(file.path), imports: file.imports.map(relativeImport) })),
  };
  const parts = nestedParts(fresh, read.length === 0 ? [""] : read.map((pkg) => at.inPackage(pkg.root)));
  if (parts !== undefined) Object.assign(fresh, { parts });
  return fresh;
}

async function storySources(context: ReadContext, storyPackage: string, roots: readonly string[], root: string): Promise<SourceFile[]> {
  const { kept, source, checkout, seen } = context;
  const sources = (await Promise.all(roots.map((dir) => filesUnder(kept, source, root, path.join(dir, "src"), seen)))).flat();
  if (storyPackage === "app") sources.push(...await filesUnder(kept, source, root, path.join(checkout, "apps", "desktop", "src"), seen));
  return sources;
}

export async function surveyOwnStory(context: ReadContext, story: Story): Promise<StoryRead[]> {
  const { kept, source, checkout, seen, surveyed } = context;
  const owned = packagesOf(story, context.alsoOwned);
  const storyPackage = owned[0]!;
  const folders = packageFolders(story, context.alsoOwned);
  const base = folders[0]!;
  const root = path.join(checkout, base);
  const roots = folders.map((folder) => path.join(checkout, folder));
  const sources = await storySources(context, storyPackage, roots, root);
  if (sources.length === 0) return [];
  const beside = (await Promise.all(roots.map((dir) => codeBeside(source, dir, dir)))).flat();
  const manifestPaths = [...roots.map((dir) => path.join(dir, "package.json")), ...(storyPackage === "app" ? [path.join(checkout, "apps", "desktop", "package.json")] : [])];
  const manifests = await Promise.all(manifestPaths.map((file) => fileAt(kept, source, root, file, seen)));
  const pyprojects = await Promise.all(roots.map((dir) => fileAt(kept, source, root, path.join(dir, "pyproject.toml"), seen)));
  const maps = await Promise.all(roots.map((dir) => fileAt(kept, source, root, path.join(dir, COVERAGE_MAP), seen)));
  const capabilities = JSON.stringify(story.capabilities.map(({ id, title }) => [id, title]));
  const last = surveyed.get(story.id);
  const read = packagesRead(base, manifests, pyprojects);
  const at = locating(context.positioned, base);
  const outside = new Map(beside.map(full => [path.relative(checkout, full).split(path.sep).join("/"), full]));
  const loaded = new Map(sources.map(file => [at.inCheckout(file.path), file]));
  const paths = new Set([...loaded.keys(), ...outside.keys()].filter(isCodeFile));
  await readersReady(paths);
  await followTests(context, root, sources, { paths, loaded, outside, read, at });
  const files = [...sources, ...maps.flatMap((map) => map === undefined ? [] : [map])];
  const packages = JSON.stringify(read.filter(pkg => Object.keys(pkg.exports).length > 0 || Object.keys(pkg.imports).length > 0).map(({ root, name, exports, imports }) => ({ root, name, exports, imports })));
  if (last !== undefined && last.capabilities === capabilities && last.packages === packages && last.files.length === files.length && last.files.every((file, index) => file === files[index])) return [[story.id, last.survey, read, sources.map(at.inRepository), base]];
  const fresh = freshSurvey(story, owned, sources, maps, read, at);
  surveyed.set(story.id, { files, capabilities, packages, survey: fresh });
  return [[story.id, fresh, read, sources.map(at.inRepository), base]];
}

type EdgedSurvey = { readonly base: StorySurvey; readonly survey: StorySurvey };

export function withDerivedEdges(
  surveys: readonly StoryRead[],
  storyOf: ReadonlyMap<string, string>,
  plumbingOf: ReadonlyMap<string, "build step" | "cleanup">,
  edged: Map<string, EdgedSurvey>,
): (readonly [string, StorySurvey])[] {
  const baseOf = new Map(surveys.map(([id, , , , base]) => [id, base] as const));
  const derived = storyEdges(surveys.map(([id, survey, read, files, base]) => ({
    id, files, packages: read,
    owners: new Map(survey.files.flatMap((file) => file.capability === undefined ? [] : [[path.posix.normalize(`${base}/${file.path}`), file.capability] as const])),
  })));
  return surveys.map(([id, base, read]) => {
    const dependsOn = read.length === 0 ? undefined : [...new Set(read.flatMap(({ deps }) => deps).flatMap((dep) => { const other = storyOf.get(dep); return other === undefined || other === id ? [] : [other]; }))];
    const edges = (derived.get(id) ?? []).map((edge) => ({
      ...edge,
      files: edge.files.map((file) => {
        const plumbing = plumbingOf.get(`${file.from} ${path.posix.basename(baseOf.get(edge.story)!)}`);
        return { ...file, from: path.posix.relative(baseOf.get(id)!, file.from), ...(file.to === undefined ? {} : { to: path.posix.relative(baseOf.get(edge.story)!, file.to) }), ...(plumbing === undefined ? {} : { plumbing }) };
      }),
    }));
    const last = edged.get(id);
    if (last !== undefined && last.base === base && JSON.stringify([last.survey.dependsOn, last.survey.edges]) === JSON.stringify([dependsOn, edges])) return [id, last.survey] as const;
    const survey = { ...base, edges, ...(dependsOn === undefined ? {} : { dependsOn }) };
    edged.set(id, { base, survey });
    return [id, survey] as const;
  });
}
