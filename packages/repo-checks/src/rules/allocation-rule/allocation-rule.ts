import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { CAPABILITY_JSON, capabilityJsonFrom, codeSurveyReader, foldersAbove, isCodeFile, isTestFile, type CapabilityJson, type CodeSurveyReader, type ProjectSurvey } from "@storytree/map/code-survey";

import { packageFolder } from "@storytree/map/package-of";

import { pluginStories, storiesOf } from "../package-rule/package-rule.js";

type SurveyedFile = ProjectSurvey[string]["files"][number];

const NUMBERS = Array.from({ length: 99 }, (_, at) => at + 1);

export interface Unallocated {
  readonly file: string;
  readonly lines: number;
}

export interface Misdeclared {
  readonly file: string;
  readonly declared: number;
  readonly reachedBy: readonly number[];
}

const withPlugins = (root: string, stories: readonly string[]): { readonly id: string; readonly title: string; readonly plugin?: string }[] =>
  [...stories.map((id) => ({ id, title: id })), ...pluginStories(root)];

async function surveyed(root: string, stories: readonly string[]): Promise<SurveyedFile[]> {
  const named = withPlugins(root, stories);
  const folders = new Map(named.map((story) => [story.id, packageFolder(story)]));
  const tree = { arcs: [], stories: named.map((story) => ({ ...story, capabilities: NUMBERS.map((n) => ({ id: `${story.id}#${n}`, title: `${n} · ${n}` })) })) };
  const survey = await codeSurveyReader({ checkout: "current" }).read(root, tree as unknown as Parameters<CodeSurveyReader["read"]>[1]);
  return Object.entries(survey).flatMap(([id, { files }]) => files.map((file) => ({
    ...file, path: path.posix.join(folders.get(id)!, file.path),
    ...(file.declaredIn === undefined ? {} : { declaredIn: path.posix.join(folders.get(id)!, file.declaredIn) }),
  })))
    .sort((a, b) => a.path.localeCompare(b.path));
}

const unallocatedOf = (files: readonly SurveyedFile[]): Unallocated[] =>
  files.filter((file) => !file.capability).map((file) => ({ file: file.path, lines: file.lines }));

const misdeclaredOf = (files: readonly SurveyedFile[]): (Misdeclared & { readonly declaredIn?: string })[] =>
  files.flatMap(({ path: file, declared, declaredIn, reachedBy = [] }) => declared === undefined || reachedBy.length === 0 || reachedBy.includes(declared) ? [] : [{ file, declared, reachedBy, ...(declaredIn === undefined ? {} : { declaredIn }) }]);

function capabilityJsons(root: string, stories: readonly string[]): Map<string, CapabilityJson> {
  const found = new Map<string, CapabilityJson>();
  const sources = withPlugins(root, stories).map(packageFolder).flatMap((folder) => folder === "packages/app" ? [`${folder}/src`, "apps/desktop/src"] : [`${folder}/src`]);
  for (const folder of sources) {
    const src = path.join(root, folder);
    if (!existsSync(src)) continue;
    for (const entry of readdirSync(src, { recursive: true, encoding: "utf8" })) {
      const at = entry.split(path.sep).join("/");
      if (path.posix.basename(at) !== CAPABILITY_JSON || at.split("/").includes("node_modules")) continue;
      const declared = capabilityJsonFrom(readFileSync(path.join(src, entry), "utf8"));
      if (declared !== undefined) found.set(path.posix.join(folder, path.posix.dirname(at)), declared);
    }
  }
  return found;
}

function homesOf(file: string, declarations: ReadonlyMap<string, CapabilityJson>): string[] {
  const listing: string[] = [];
  let inherited: string | undefined;
  for (const folder of foldersAbove(file)) {
    const declared = declarations.get(folder);
    if (declared === undefined) continue;
    const at = path.posix.join(folder, CAPABILITY_JSON);
    if (Object.hasOwn(declared.exceptions, path.posix.relative(folder, file))) listing.push(at);
    else if (listing.length === 0 && inherited === undefined && declared.capability !== undefined) inherited = at;
  }
  return inherited === undefined ? listing : [inherited, ...listing];
}

const manyHomesOf = (files: readonly SurveyedFile[], declarations: ReadonlyMap<string, CapabilityJson>): string[] =>
  files.flatMap(({ path: file }) => {
    const homes = homesOf(file, declarations);
    return homes.length < 2 ? [] : [`${file} has more than one home: ${homes.join(" and ")} each place it (ADR-1417 D3, ADR-1421 D3). Keep one: drop it from the exceptions of the others, or list it in the capability.json nearest it.`];
  });

const staleExceptionsOf = (root: string, files: readonly SurveyedFile[], declarations: ReadonlyMap<string, CapabilityJson>): string[] => {
  const sources = new Set(files.map(({ path: file }) => file));
  return [...declarations].flatMap(([folder, { exceptions }]) => Object.keys(exceptions).flatMap((key) => {
    const target = path.posix.normalize(path.posix.join(folder, key));
    return target.startsWith(`${folder}/`) && (sources.has(target) || (!isCodeFile(target) && !isTestFile(target) && existsSync(path.join(root, target)))) ? [] : [`${path.posix.join(folder, CAPABILITY_JSON)} lists the exception "${key}", which is no non-test file below its folder (ADR-1421 D1): a missing file, a path outside the folder or a test file. Correct the path, or remove the exception.`];
  }));
};

export interface Undeclared {
  readonly file: string;
  readonly suggested: number;
}

export interface AllocationOptions {
  readonly undeclaredFails?: boolean;
}

const undeclaredOf = (files: readonly SurveyedFile[]): Undeclared[] =>
  files.flatMap(({ path: file, declared, capability }) => declared !== undefined || !capability ? [] : [{ file, suggested: Number(capability.slice(capability.lastIndexOf("#") + 1)) }]);

export async function unallocatedCode(root: string, stories: readonly string[] = storiesOf(root)): Promise<Unallocated[]> {
  return unallocatedOf(await surveyed(root, stories));
}

export async function misdeclaredCode(root: string, stories: readonly string[] = storiesOf(root)): Promise<Misdeclared[]> {
  return misdeclaredOf(await surveyed(root, stories)).map(({ file, declared, reachedBy }) => ({ file, declared, reachedBy }));
}

export async function undeclaredCode(root: string, stories: readonly string[] = storiesOf(root)): Promise<Undeclared[]> {
  return undeclaredOf(await surveyed(root, stories));
}

function remeasure(root: string, file: string): string {
  const [, id = "", ...rest] = file.split("/");
  let map: Record<string, unknown>;
  try {
    map = JSON.parse(readFileSync(path.join(root, "packages", id, "survey-coverage.json"), "utf8")) as Record<string, unknown>;
  } catch {
    return "";
  }
  return Object.hasOwn(map, rest.join("/")) ? "" : ` Or, if a test reaches it only through a process it starts, re-measure ${id}'s coverage map, which has no entry for it: pnpm survey:coverage ${id}. That re-measure counts Node processes, and a browser proof only once it records its coverage, so a file only a browser proof reaches enters the map after that proof calls recordBrowserCoverage (@storytree/repo-checks/coverage-map) as it passes.`;
}

export async function allocationProblems(root: string, stories: readonly string[] = storiesOf(root), options: AllocationOptions = {}): Promise<string[]> {
  const files = await surveyed(root, stories);
  const declarations = capabilityJsons(root, stories);
  return [
    ...unallocatedOf(files).map(({ file, lines }) =>
      `${file} (${lines} lines) belongs to no capability: no numbered test reaches it (ADR-0838 D5). Three ways out: number a test that reaches it ("N.M · …" for capability N), plan a contract for its behaviour and write that test, or delete it if nothing needs it.${remeasure(root, file)}`),
    ...misdeclaredOf(files).map(({ file, declared, declaredIn, reachedBy }) =>
      `${file} declares capability ${declared} in ${declaredIn}, but no numbered test of capability ${declared} reaches it (ADR-0925 D2). The capabilities whose tests reach it: ${reachedBy.join(", ")}. Declare one of those, or number a test of capability ${declared} that reaches it.${remeasure(root, file)}`),
    ...(options.undeclaredFails ? undeclaredOf(files) : []).map(({ file, suggested }) =>
      `${file} declares no capability (ADR-1421 D3): no capability.json at or above its folder names one. Declare it in ${path.posix.join(path.posix.dirname(file), CAPABILITY_JSON)}, { "capability": "${suggested} · <title>" }, the capability the survey infers for it, or another whose numbered tests reach it.`),
    ...manyHomesOf(files, declarations),
    ...staleExceptionsOf(root, files, declarations),
  ];
}
