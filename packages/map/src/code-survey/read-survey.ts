import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { gitText, importedSource, noMergedMain, surveySourceReader, type SurveySource } from "./survey-source.js";
import { mappedCode, mappedSurveyReader, type ImportedFolder, type MappedStory } from "./mapped-survey.js";
import { usePythonParser } from "./python-reader.js";
import { parsePythonNow, pythonLanguage } from "./tree-sitter.js";
import { pytestTestedNumbers } from "./python-tests.js";
import { packageFolder, packageFolders } from "./package-of.js";
import { folderLanguages } from "./folder-languages.js";
import { drawImportedStory, manifestsOf, type Drawing } from "./drawing.js";
import { declaredPlumbing, surveyOwnStory, withDerivedEdges, type Kept, type SurveyedStory } from "./story-reading.js";
import { CAPABILITY_JSON, capabilityJsonFrom, foldersAbove, homeOf, isCapabilityJson, sameTitle, titleNumber, type CapabilityJson } from "./capability-json.js";

import { renameIntoPlace } from "@storytree/file-replacement";
import type { StorySurvey } from "@storytree/library";

import { ALSO_OWNED, declaredNumberOf, isCodeFile, isTestFile, packageOf, packagesOf, readersReady, surveyStory, type SourceFile } from "./code-survey.js";
import type { AnnotatedTree } from "./plan-health.js";

usePythonParser({ load: pythonLanguage, parse: parsePythonNow });

export type ProjectSurvey = Readonly<Record<string, StorySurvey>>;

export { declaredNumberOf, folderLanguages, noMergedMain, packageOf, packagesOf };
export { isCodeFile, isTestFile };
export { CAPABILITY_JSON, capabilityJsonFrom, foldersAbove, isCapabilityJson, type CapabilityJson };
export { languageList, SURVEYED_LANGUAGES } from "./languages.js";
export type { SharedStore, StoreTable } from "./stores.js";

type AlsoOwned = Readonly<Record<string, readonly string[]>>;

export interface FileOwner {
  readonly capability: string;
  readonly inferred: boolean;
  readonly also?: readonly string[];
}

export async function capabilitiesOfFiles(root: string, files: readonly string[], tree: AnnotatedTree, {
  readText = (file: string) => readFileSync(path.join(root, file), "utf8"),
  readBase,
  alsoOwned = ALSO_OWNED,
  survey = (plan: AnnotatedTree) => codeSurveyReader({ checkout: "current", alsoOwned }).read(root, plan),
}: { readText?(file: string): string | undefined; readBase?(file: string): string | undefined; alsoOwned?: AlsoOwned; survey?(tree: AnnotatedTree): Promise<ProjectSurvey> } = {}): Promise<Map<string, FileOwner>> {
  const owners = new Map<string, FileOwner>();
  const undeclared: string[] = [];
  const read = (file: string): string | undefined => {
    try {
      return readText(file);
    } catch {
      return undefined;
    }
  };
  const declarations = new Map<string, CapabilityJson | undefined>();
  const declarationAt = (folder: string): CapabilityJson | undefined => {
    if (!declarations.has(folder)) {
      const text = read(path.posix.join(folder, CAPABILITY_JSON));
      declarations.set(folder, text === undefined ? undefined : capabilityJsonFrom(text));
    }
    return declarations.get(folder);
  };
  for (const raw of files) {
    const file = raw.replaceAll("\\", "/");
    const holding = storyHolding(tree, file, alsoOwned);
    if (holding === undefined) continue;
    const { story } = holding;
    const titled = (title: string) => story.capabilities.find((own) => titleNumber(own.title) === titleNumber(title) && sameTitle(title, own.title));
    if (isCapabilityJson(file)) {
      const declaration = declarationAt(path.posix.dirname(file));
      const before = readBase === undefined ? undefined : capabilityJsonFrom(baseOf(readBase, file) ?? "");
      const named = changedTitles(before, declaration).flatMap((title) => (title === undefined ? [] : [titled(title)?.id]));
      const [capability, ...also] = [...new Set(named.filter((id) => id !== undefined))];
      if (capability !== undefined) owners.set(file, { capability, inferred: false, ...(also.length === 0 ? {} : { also }) });
      continue;
    }
    const text = read(file);
    if (text !== undefined && onlyReExports(file, text)) continue;
    const home = !isTestFile(file) && file.startsWith(`${holding.folder}/src/`) ? homeOf(file, declarationAt) : undefined;
    if (text === undefined && home === undefined) continue;
    const number = home === undefined ? declaredNumberOf({ path: file, text: text! }, packagesOf(story, alsoOwned), new Set(story.capabilities.flatMap(({ title }) => titleNumber(title) ?? []))) : titleNumber(home.title);
    const numbered = number === undefined ? undefined : story.capabilities.find(({ title }) => titleNumber(title) === number);
    const declared = home !== undefined ? titled(home.title) : numbered;
    if (declared === undefined) undeclared.push(file);
    else owners.set(file, { capability: declared.id, inferred: false });
  }
  if (undeclared.length === 0) return owners;
  const surveyed = await survey(tree);
  const inferred = new Map<string, string>();
  for (const story of tree.stories) {
    const base = packageFolder(story);
    for (const found of surveyed[story.id]?.files ?? []) if (found.capability !== undefined) inferred.set(path.posix.join(base, found.path), found.capability);
  }
  for (const file of undeclared) if (inferred.has(file)) owners.set(file, { capability: inferred.get(file)!, inferred: true });
  return owners;
}

function baseOf(readBase: (file: string) => string | undefined, file: string): string | undefined {
  try {
    return readBase(file);
  } catch {
    return undefined;
  }
}

function entriesOf(declaration: CapabilityJson | undefined): Map<string, string> {
  return new Map([...(declaration?.capability === undefined ? [] : [["", declaration.capability] as const]), ...Object.entries(declaration?.exceptions ?? {}).map(([key, title]) => [`exception:${key}`, title] as const)]);
}

function changedTitles(before: CapabilityJson | undefined, after: CapabilityJson | undefined): (string | undefined)[] {
  const was = entriesOf(before);
  const now = entriesOf(after);
  return [...new Set([...was.keys(), ...now.keys()])].flatMap((key) => (was.get(key) === now.get(key) ? [] : [was.get(key), now.get(key)]));
}

const RE_EXPORT = /^\s*export\s+(?:type\s+)?(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\s*(["'])[^"']*\1\s*;?/;

function onlyReExports(file: string, text: string): boolean {
  if (!/\.[cm]?[jt]sx?$/.test(file) || isTestFile(file)) return false;
  let rest = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(?<!\/)\/\/.*$/gm, "");
  let found = false;
  for (let match = RE_EXPORT.exec(rest); match !== null; match = RE_EXPORT.exec(rest)) {
    rest = rest.slice(match[0].length);
    found = true;
  }
  return found && rest.trim() === "";
}

function storyHolding(tree: AnnotatedTree, file: string, alsoOwned: AlsoOwned): { story: AnnotatedTree["stories"][number]; folder: string } | undefined {
  for (const story of tree.stories) {
    if (story.mapped !== undefined) continue;
    const folder = packageFolders(story, alsoOwned).find((one) => file.startsWith(`${one}/`));
    if (folder !== undefined) return { story, folder };
    if (packageOf(story) === "app" && file.startsWith("apps/desktop/")) return { story, folder: "apps/desktop" };
    if (story.plugin !== undefined && file.startsWith(`plugins/${story.plugin}/`)) return { story, folder: `plugins/${story.plugin}` };
  }
  return undefined;
}

export interface FilePlace {
  readonly file: string;
  readonly path: string;
  readonly story?: { readonly id: string; readonly title: string };
  readonly package?: string;
  readonly capability?: string;
  readonly inferred?: boolean;
  readonly also?: readonly string[];
}

export async function placeFiles(folder: string, paths: readonly string[], tree: AnnotatedTree, options: Parameters<typeof capabilitiesOfFiles>[3] & { readonly from?: "top" } = {}): Promise<FilePlace[]> {
  const root = realOf(await checkoutTop(realOf(folder)));
  const tops = new Map<string, Promise<string>>();
  const topOf = (at: string): Promise<string> => {
    if (!tops.has(at)) tops.set(at, gitText(at, ["rev-parse", "--show-toplevel"]).then(realOf, () => root));
    return tops.get(at)!;
  };
  const located = await Promise.all(paths.map(async (given) => {
    const real = realOf(path.resolve(options.from === "top" ? root : folder, given));
    const top = await topOf(existingFolder(path.dirname(real)));
    return { top, at: path.relative(top, real).split(path.sep).join("/") };
  }));
  const alsoOwned = options.alsoOwned ?? ALSO_OWNED;
  const owners = new Map<string, Map<string, FileOwner>>();
  for (const top of new Set(located.map(({ top }) => top))) {
    owners.set(top, await capabilitiesOfFiles(top, located.filter((one) => one.top === top).map(({ at }) => at), tree, options));
  }
  return paths.map((file, index) => {
    const { top, at } = located[index]!;
    const holding = storyHolding(tree, at, alsoOwned);
    const owner = owners.get(top)!.get(at);
    return {
      file, path: at,
      ...(holding === undefined ? {} : { story: { id: holding.story.id, title: holding.story.title }, package: holding.folder }),
      ...(owner === undefined ? {} : { capability: owner.capability, inferred: owner.inferred, ...(owner.also === undefined ? {} : { also: owner.also }) }),
    };
  });
}

function existingFolder(folder: string): string {
  let at = folder;
  while (!existsSync(at)) at = path.dirname(at);
  return at;
}

function realOf(file: string): string {
  try {
    return realpathSync.native(file);
  } catch {
    const parent = path.dirname(file);
    return parent === file ? file : path.join(realOf(parent), path.basename(file));
  }
}

async function importFolder(root: string, from: string, imports: readonly ImportedFolder[]): Promise<string | undefined> {
  const top = await checkoutTop(root);
  if (samePlace(top, from)) return top;
  const remotes = (await gitText(top, ["remote"]).catch(() => "")).split("\n").filter(Boolean);
  const name = remotes.includes("origin") ? "origin" : remotes[0];
  if (name !== undefined && (await gitText(top, ["remote", "get-url", name]).catch(() => undefined)) === from) return top;
  return imports.find(({ folder, repository }) => repository === from || folder === from)?.folder;
}

function samePlace(one: string, other: string): boolean {
  const final = (folder: string) => {
    const resolved = path.resolve(folder);
    try {
      return realpathSync.native(resolved);
    } catch {
      return resolved;
    }
  };
  const [a, b] = [final(one), final(other)];
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

async function checkoutTop(folder: string): Promise<string> {
  return gitText(folder, ["rev-parse", "--show-toplevel"]).catch(() => folder);
}

export async function testedNumbers(root: string, tree: AnnotatedTree, capability: string, options: Parameters<typeof storyTests>[3] = {}): Promise<string[]> {
  return (await storyTests(root, tree, capability, options)).numbers;
}

export async function drawImport(story: Pick<MappedStory, "mapped">, folder: string, stories: Parameters<typeof mappedCode>[2], readText: (file: string) => Promise<string> = (file) => readFile(file, "utf8")): Promise<Drawing> {
  const code = await mappedCode(story, folder, stories, readText);
  await readersReady(code.map((file) => file.path));
  const manifests = await manifestsOf(code, (file) => readText(path.join(folder, file)).catch(() => undefined));
  return drawImportedStory({ folder: story.mapped.package, files: [...code, ...manifests] });
}

export async function drawsItself(root: string, story: Pick<MappedStory, "mapped">, stories: Parameters<typeof mappedCode>[2], imports: readonly ImportedFolder[] = []): Promise<boolean> {
  const from = await importFolder(root, story.mapped.from, imports);
  if (from === undefined) return false;
  return (await drawImport(story, from, stories)).capabilities.length > 0;
}

export type { Drawing, DrawnCapability } from "./drawing.js";

export async function storyTests(root: string, tree: AnnotatedTree, capability: string, {
  alsoOwned = ALSO_OWNED,
  survey = (plan: AnnotatedTree) => codeSurveyReader({ checkout: "current", alsoOwned }).read(root, plan),
  imports = [],
}: { alsoOwned?: AlsoOwned; survey?(tree: AnnotatedTree): Promise<ProjectSurvey>; imports?: readonly ImportedFolder[] } = {}): Promise<{ numbers: string[]; seen: boolean; unreadable?: string[] }> {
  const story = tree.stories.find((one) => one.capabilities.some((part) => part.id === capability));
  if (story === undefined) return { numbers: [], seen: false };
  const own = packagesOf(story, alsoOwned);
  if (story.mapped !== undefined) {
    const mapped = story as MappedStory;
    const from = await importFolder(root, mapped.mapped.from, imports);
    if (from === undefined) return { numbers: [], seen: false };
    const code = await mappedCode(mapped, from, tree.stories, (file) => readFile(file, "utf8"));
    await readersReady(code.map((file) => file.path));
    const measured = surveyStory(code, story.capabilities, {}, own);
    const numbers = (measured.tests ?? []).flatMap((test) => test.titles.filter((title) => title.package === undefined || own.includes(title.package)).map((title) => title.number));
    return { numbers, seen: true };
  }
  const surveyed = (await survey({ ...tree, stories: [story] }))[story.id];
  const numbered = (surveyed?.tests ?? []).flatMap((test) => test.titles.filter((title) => title.package === undefined || own.includes(title.package)).map((title) => title.number));
  const pytest = await pytestTestedNumbers(root, tree, story.id, surveyed === undefined ? [] : packageFolders(story, alsoOwned));
  const seen = surveyed !== undefined || pytest.length > 0;
  const languages = seen ? undefined : await folderLanguages(root).catch(() => undefined);
  const unreadable = languages !== undefined && languages.read.length === 0 && languages.unread.length > 0 ? languages.unread : undefined;
  return { numbers: [...numbered, ...pytest], seen, ...(unreadable === undefined ? {} : { unreadable }) };
}

export function untestedContracts(tree: AnnotatedTree, capability: string, tested: readonly string[]): string[] {
  const proven = new Set(tested);
  const contracts = tree.stories.flatMap((story) => story.capabilities).find((part) => part.id === capability)?.contracts ?? [];
  return contracts.filter((contract) => {
    const number = /^(\d+\.\d+) · /.exec(contract.title)?.[1];
    const ran = contract.provedBy !== undefined && contract.health?.verified.state !== undefined && contract.health.verified.state !== "not-checked";
    return number !== undefined && !proven.has(number) && !ran;
  }).map((contract) => contract.title);
}

export interface CodeSurveyReader {
  read(folder: string, tree: AnnotatedTree, imports?: readonly ImportedFolder[]): Promise<ProjectSurvey>;
}

export type { ImportedFolder };

export interface SurveyKeep {
  readonly folder: string;
  readonly code: string;
}

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");

type Witness = { readonly entries: readonly (readonly [string, string])[]; readonly files: readonly (readonly [string, string | null])[] };

type KeptSurvey = { readonly key: string; readonly survey: ProjectSurvey; readonly witness?: Witness };

async function keptSurvey(file: string): Promise<KeptSurvey | undefined> {
  try {
    const kept = JSON.parse(await readFile(file, "utf8")) as Partial<KeptSurvey>;
    return typeof kept.key === "string" && kept.survey !== undefined ? kept as KeptSurvey : undefined;
  } catch {
    return undefined;
  }
}

async function keepSurvey(file: string, kept: KeptSurvey): Promise<void> {
  try {
    await mkdir(path.dirname(file), { recursive: true });
    const writing = `${file}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(writing, JSON.stringify(kept));
    await renameIntoPlace(writing, file);
  } catch {}
}

type Entries = Awaited<ReturnType<SurveySource["entries"]>>;
const listing = (entries: Entries) => entries.map(({ name, directory, file }) => `${directory ? "d" : file ? "f" : "o"}:${name}`).sort().join("\0");

function witnessing(source: SurveySource): { source: SurveySource; witness(): Witness } {
  const entries = new Map<string, string>();
  const files = new Map<string, string | null>();
  const byPath = (a: readonly [string, unknown], b: readonly [string, unknown]) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  return {
    source: {
      ...source,
      async entries(directory) {
        const found = await source.entries(directory);
        entries.set(directory, listing(found));
        return found;
      },
      async file(full) {
        const found = await source.file(full);
        files.set(full, found?.version ?? null);
        return found;
      },
    },
    witness: () => ({ entries: [...entries].sort(byPath), files: [...files].sort(byPath) }),
  };
}

async function stillWitnessed(source: SurveySource, witness: Witness): Promise<boolean> {
  const checks = [
    ...witness.entries.map(async ([directory, was]) => listing(await source.entries(directory)) === was),
    ...witness.files.map(async ([full, was]) => ((await source.file(full))?.version ?? null) === was),
  ];
  return (await Promise.all(checks)).every(Boolean);
}

const CODE_FILE = /\.[cm]?[jt]sx?$/;
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

export function surveyCodeName(at: string | URL = import.meta.url): string | undefined {
  try {
    const folder = path.dirname(typeof at === "string" && !at.startsWith("file:") ? at : fileURLToPath(at));
    const names = readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isFile() && CODE_FILE.test(entry.name) && !TEST_FILE.test(entry.name)).map(({ name }) => name).sort();
    if (names.length === 0) return undefined;
    const hash = createHash("sha256");
    for (const name of names) hash.update(`${name}\0${readFileSync(path.join(folder, name), "utf8")}\0`);
    return hash.digest("hex");
  } catch {
    return undefined;
  }
}

type CurrentKeepOptions = {
  readonly checkoutScope: "main" | "current";
  readonly codeName: (() => string | undefined) | undefined;
  readonly alsoOwned: AlsoOwned;
  readonly gitDirectories: Map<string, Promise<string | undefined>>;
  readonly memo: { code?: { readonly name: string | undefined } };
};

const planKey = (tree: AnnotatedTree): unknown => tree.stories.map(({ id, title, capabilities }) => [id, title, capabilities.map((part) => [part.id, part.title])]);

async function currentKeep({ checkoutScope, codeName, alsoOwned, gitDirectories, memo }: CurrentKeepOptions, checkout: string, tree: AnnotatedTree): Promise<{ file: string; key: string } | undefined> {
  if (checkoutScope !== "current" || codeName === undefined || tree.stories.some((story) => story.mapped !== undefined)) return undefined;
  memo.code ??= { name: codeName() };
  if (memo.code.name === undefined) return undefined;
  if (!gitDirectories.has(checkout)) gitDirectories.set(checkout, gitText(checkout, ["rev-parse", "--path-format=absolute", "--git-dir"]).catch(() => undefined));
  const gitDirectory = await gitDirectories.get(checkout)!;
  if (gitDirectory === undefined) return undefined;
  return {
    file: path.join(gitDirectory, "storytree", "current-survey.json"),
    key: hashOf(JSON.stringify([memo.code.name, alsoOwned, planKey(tree)])),
  };
}

async function reusableCurrent(keptCurrent: Map<string, KeptSurvey>, current: { file: string; key: string } | undefined, opened: SurveySource): Promise<ProjectSurvey | undefined> {
  if (current === undefined) return undefined;
  const last = keptCurrent.get(current.file) ?? await keptSurvey(current.file);
  if (last?.key !== current.key || last.witness === undefined || !await stillWitnessed(opened, last.witness)) return undefined;
  keptCurrent.set(current.file, last);
  return last.survey;
}

function keepingOf(keep: SurveyKeep | undefined, source: SurveySource, checkout: string, tree: AnnotatedTree): { file: string; key: string } | undefined {
  if (keep === undefined || source.commit === undefined || tree.stories.some((story) => story.mapped !== undefined)) return undefined;
  return {
    file: path.join(keep.folder, `${hashOf(checkout).slice(0, 16)}.json`),
    key: hashOf(JSON.stringify([keep.code, source.commit, planKey(tree)])),
  };
}

async function keptAnswer(keptKeys: Map<string, string>, keeping: { file: string; key: string } | undefined): Promise<ProjectSurvey | undefined> {
  if (keeping === undefined) return undefined;
  const found = keptKeys.get(keeping.file) === keeping.key || !keptKeys.has(keeping.file) ? await keptSurvey(keeping.file) : undefined;
  if (found?.key !== keeping.key) return undefined;
  keptKeys.set(keeping.file, keeping.key);
  return found.survey;
}

async function rememberAnswer(
  memos: { readonly keptKeys: Map<string, string>; readonly keptCurrent: Map<string, KeptSurvey> },
  { keeping, current, recording }: { readonly keeping: { file: string; key: string } | undefined; readonly current: { file: string; key: string } | undefined; readonly recording: { witness(): Witness } | undefined },
  answer: ProjectSurvey,
): Promise<void> {
  if (keeping !== undefined && memos.keptKeys.get(keeping.file) !== keeping.key) {
    memos.keptKeys.set(keeping.file, keeping.key);
    await keepSurvey(keeping.file, { key: keeping.key, survey: answer });
  }
  if (current !== undefined) {
    const now: KeptSurvey = { key: current.key, survey: answer, witness: recording!.witness() };
    const last = memos.keptCurrent.get(current.file);
    memos.keptCurrent.set(current.file, now);
    if (last?.key !== now.key || JSON.stringify(last.witness) !== JSON.stringify(now.witness)) await keepSurvey(current.file, now);
  }
}

export function codeSurveyReader({ readFile: readText = (file: string) => readFile(file, "utf8"), checkout: checkoutScope = "main", keep, codeName, startFromFetched = false, alsoOwned = ALSO_OWNED }: {
  readFile?(file: string): Promise<string>;
  alsoOwned?: AlsoOwned;
  checkout?: "main" | "current";
  keep?: SurveyKeep;
  codeName?(): string | undefined;
  startFromFetched?: boolean;
} = {}): CodeSurveyReader {
  const sourceAt = surveySourceReader(checkoutScope, readText, startFromFetched);
  const kept = new Map<string, Kept>();
  const positioned = new WeakMap<SourceFile, SourceFile>();
  const surveyed = new Map<string, SurveyedStory>();
  const running = new Map<string, Promise<ProjectSurvey>>();
  const edged = new Map<string, { readonly base: StorySurvey; readonly survey: StorySurvey }>();
  const mappedReader = mappedSurveyReader(readText);

  const keptKeys = new Map<string, string>();
  const keptCurrent = new Map<string, KeptSurvey>();
  const gitDirectories = new Map<string, Promise<string | undefined>>();
  const memo: { code?: { readonly name: string | undefined } } = {};

  async function survey(folder: string, tree: AnnotatedTree, imports: readonly ImportedFolder[]): Promise<ProjectSurvey> {
    const opened = await sourceAt(folder);
    const checkout = opened.root;
    const current = await currentKeep({ checkoutScope, codeName, alsoOwned, gitDirectories, memo }, checkout, tree);
    const reused = await reusableCurrent(keptCurrent, current, opened);
    if (reused !== undefined) return reused;
    const recording = current === undefined ? undefined : witnessing(opened);
    const source = recording?.source ?? opened;
    const keeping = keepingOf(keep, source, checkout, tree);
    const found = await keptAnswer(keptKeys, keeping);
    if (found !== undefined) return found;
    const seen = new Map<string, Kept>();
    const mapped = mappedReader.read(tree.stories, imports);
    mapped.catch(() => {});
    const context = { source, checkout, seen, kept, positioned, surveyed, alsoOwned };
    const surveys = (await Promise.all(tree.stories.filter((story) => story.mapped === undefined).map((story) => surveyOwnStory(context, story)))).flat();
    const mappedRead = await mapped;
    const storyOf = new Map([...mappedRead.storyOf, ...surveys.flatMap(([id, , read]) => read.map(({ name }) => [name, id] as const))]);
    const withEdges = withDerivedEdges(surveys, storyOf, await declaredPlumbing(source, checkout), edged);
    for (const full of kept.keys()) if (full.startsWith(checkout + path.sep) && !seen.has(full)) kept.delete(full);
    for (const [full, now] of seen) kept.set(full, now);
    const answer = { ...Object.fromEntries(withEdges), ...Object.fromEntries(mappedRead.surveys) };
    await rememberAnswer({ keptKeys, keptCurrent }, { keeping, current, recording }, answer);
    return answer;
  }

  return {
    read(folder, tree, imports = []) {
      const now = running.get(folder) ?? survey(folder, tree, imports).finally(() => running.delete(folder));
      running.set(folder, now);
      return now;
    },
  };
}

const shared = codeSurveyReader();

export function readCodeSurvey(folder: string, tree: AnnotatedTree, imports?: readonly ImportedFolder[]): Promise<ProjectSurvey> {
  return shared.read(folder, tree, imports);
}

export function offThreadSurveyReader(workerFile: string | URL, options: { execArgv?: string[]; keptIn?: string; startFromFetched?: boolean } = {}) {
  const codeName = options.keptIn === undefined ? undefined : surveyCodeName(workerFile);
  const keep: SurveyKeep | undefined = options.keptIn === undefined || codeName === undefined ? undefined : { folder: options.keptIn, code: codeName };
  let worker: Worker | undefined;
  let closed = false;
  const refusal = () => new Error("The code survey reader is closed.");
  let next = 0;
  const waiting = new Map<number, { resolve: (survey: ProjectSurvey) => void; reject: (error: Error) => void }>();
  const failAll = (error: Error) => {
    for (const { reject } of waiting.values()) reject(error);
    waiting.clear();
    worker = undefined;
  };
  const started = (): Worker => {
    if (worker !== undefined) return worker;
    const made = new Worker(workerFile, { execArgv: options.execArgv, workerData: { keep, startFromFetched: options.startFromFetched === true } });
    made.on("message", ({ id, survey, error }: { id: number; survey?: ProjectSurvey; error?: string }) => {
      const asked = waiting.get(id);
      waiting.delete(id);
      if (error === undefined) asked?.resolve(survey!);
      else asked?.reject(new Error(error));
      if (waiting.size === 0) made.unref();
    });
    made.on("error", failAll);
    made.on("exit", (code) => { if (worker === made) failAll(new Error(`the survey worker stopped (exit ${code})`)); });
    made.unref();
    worker = made;
    return made;
  };
  return {
    read(folder: string, tree: AnnotatedTree, imports?: readonly ImportedFolder[]): Promise<ProjectSurvey> {
      return new Promise((resolve, reject) => {
        if (closed) return reject(refusal());
        const id = next++;
        waiting.set(id, { resolve, reject });
        const asking = started();
        asking.ref();
        asking.postMessage({ id, folder, tree, imports });
      });
    },
    async close(): Promise<void> {
      closed = true;
      const stopping = worker;
      failAll(refusal());
      await stopping?.terminate();
    },
  };
}
