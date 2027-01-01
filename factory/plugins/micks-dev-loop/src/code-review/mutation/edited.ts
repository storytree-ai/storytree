import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { oldTestName, type Break, type EditedTest, type MutationWeakening, type TestRun } from "./mutation.js";
import { OUT_OF_TIME } from "./not-run.js";
import { heapCeilingMb, runSlots } from "./memory.js";
import { breakHolders, probedIn, probeOf, programOf, type ProbeReading, type Unbroken } from "./probe.js";
import { BROWSER_TEST } from "./reach.js";

type Tops = ReadonlyMap<string, readonly string[]>;

export interface Judging {
  readonly root: string;
  readonly copy: string;
  readonly run: TestRun;
  readonly left: () => number;
  readonly env: () => Promise<NodeJS.ProcessEnv>;
  readonly machine?: { memoryBytes: number; cores: number };
}

interface Baseline {
  readonly before: string;
  readonly news: readonly string[];
  readonly oldPassing: readonly string[];
  readonly newPassing: readonly string[];
  readonly ms: number;
  readonly tops: ReadonlyMap<string, string>;
  readonly readings: ReadonlyMap<string, ProbeReading | undefined>;
  readonly selection?: { readonly tops: Tops; readonly others: readonly string[]; readonly rest: (unplanted: Unplanted) => Promise<Rest | undefined> };
}

type Unplanted = <T>(run: () => Promise<T>) => Promise<T>;

interface Rest {
  readonly passing: readonly string[];
  readonly ms: number;
  readonly reading?: ProbeReading;
}

type Verdict = "timedOut" | "unnamed" | "outOfTime" | "unjudged" | { readonly caught: readonly string[]; readonly kept: boolean };

type Statement = { type: string; start: number; end: number; source?: { value: string }; expression?: { type: string; callee?: { type: string; name?: string }; arguments?: { type: string; value?: string }[] } };

const ADDED = new Set(["ImportDeclaration", "VariableDeclaration", "FunctionDeclaration", "ClassDeclaration", "TSTypeAliasDeclaration", "TSInterfaceDeclaration"]);
const TEST_CALLS = new Set(["test", "it", "describe", "suite"]);
const NEW_FAILS = "its new version fails with nothing broken";
const UNNAMED = "its test run could not name the tests that passed";

export const STANDS_WHOLE = "no break can be weakened: every top-level statement of its version before the change stands unchanged in the new one, which only adds tests, imports and declarations";

export function passingIn(test: string, passing: readonly string[] | undefined): string[] | undefined {
  return passing?.filter((name) => name.startsWith(`${test}:`));
}

export function keepNamedWhole(unbroken: Map<string, Unbroken>, unknown: readonly string[], whole: Awaited<ReturnType<TestRun>>, topOf: Map<string, string>): string[] {
  if (whole.timedOut || whole.passing === undefined) return [...unknown];
  const failing = whole.failing ?? [];
  const kept = unknown.filter((test) => passingIn(test, whole.passing)!.length > 0 && !failing.some((name) => name.startsWith(`${test}:`)));
  for (const test of kept) unbroken.set(test, { passed: true, ms: whole.ms / unknown.length, passing: passingIn(test, whole.passing), ...(whole.output === undefined ? {} : { evidence: whole.output }), ...probedIn(test, whole, topOf) });
  return unknown.filter((test) => !kept.includes(test));
}

type Node = { type: string; [key: string]: unknown };

const NUMBER = /^(?:[a-z][a-z0-9-]*\s+)?\d+\.\d+(?![\d.])/;
const HELPER_NUMBER = /^(?:[a-z][a-z0-9-]*\s+)?\d+\.\d+$/;

function wordsOf(title: string): string {
  return title.replace(NUMBER, "").replace(/^\s*·?\s*/, "").trim();
}

function titlesOf(file: string, text: string): string[] {
  const titles: string[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (node === null || typeof node !== "object" || typeof (node as Node).type !== "string") return;
    const at = node as Node;
    if (at.type === "CallExpression") {
      const callee = at["callee"] as Node;
      const base = callee.type === "MemberExpression" ? (callee["object"] as Node) : callee;
      const args = at["arguments"] as Node[];
      const title = args[0];
      if (base.type === "Identifier" && ["test", "it"].includes(base["name"] as string) && title?.type === "StringLiteral") titles.push(title["value"] as string);
      else if (title?.type === "StringLiteral" && HELPER_NUMBER.test(title["value"] as string) && args[1]?.type === "StringLiteral") titles.push(`${title["value"]} · ${args[1]["value"]}`);
    }
    for (const [key, value] of Object.entries(at)) if (key !== "loc") visit(value);
  };
  visit(programOf(file, text));
  return titles;
}

export function movedInto(file: string, old: string, text: string, added: ReadonlyMap<string, string>): string[] {
  const now = titlesOf(file, text);
  const held = new Set(now);
  const numbers = new Set(now.flatMap((title) => NUMBER.exec(title)?.[0] ?? []));
  const lost = titlesOf(file, old).filter((title) => !held.has(title));
  const titles = new Set(lost);
  const lostNumbers = new Set(lost.flatMap((title) => NUMBER.exec(title)?.[0] ?? []).filter((number) => !numbers.has(number)));
  const lostWords = new Set(lost.map(wordsOf).filter(Boolean));
  return [...added].filter(([name, body]) => titlesOf(name, body).some((title) => titles.has(title) || lostNumbers.has(NUMBER.exec(title)?.[0] ?? "") || lostWords.has(wordsOf(title)))).map(([name]) => name).sort();
}

const isTest = (one: Statement): boolean => one.type === "ExpressionStatement" && one.expression?.type === "CallExpression" && TEST_CALLS.has(one.expression.callee?.name ?? "");

function readEdited(file: string, old: string, text: string): { gone: Statement[]; added: Statement[]; others: Statement[] } | undefined {
  const before = (programOf(file, old) as { body?: Statement[] } | undefined)?.body;
  const after = (programOf(file, text) as { body?: Statement[] } | undefined)?.body;
  if (before === undefined || after === undefined) return undefined;
  const was = new Set(before.map((one) => old.slice(one.start, one.end)));
  const now = new Set(after.map((one) => text.slice(one.start, one.end)));
  const modules = new Set(after.flatMap((one) => one.type === "ImportDeclaration" ? [one.source!.value] : []));
  const stands = before.every((one) => isTest(one) || (one.type === "ImportDeclaration" ? modules.has(one.source!.value) : now.has(old.slice(one.start, one.end))))
    && after.every((one) => was.has(text.slice(one.start, one.end)) || ADDED.has(one.type) || isTest(one));
  if (!stands) return undefined;
  return {
    gone: before.filter((one) => isTest(one) && !now.has(old.slice(one.start, one.end))),
    added: after.filter((one) => isTest(one) && !was.has(text.slice(one.start, one.end))),
    others: after.filter((one) => isTest(one) && was.has(text.slice(one.start, one.end))),
  };
}

export function standsWhole(file: string, old: string, text: string): boolean {
  return readEdited(file, old, text)?.gone.length === 0;
}

export interface Touched {
  readonly gone: readonly string[];
  readonly added: readonly string[];
  readonly others: readonly string[];
}

export function touchedIn(file: string, old: string, text: string): Touched | undefined {
  const read = readEdited(file, old, text);
  if (read === undefined) return undefined;
  const titled = (some: readonly Statement[]): (string | undefined)[] => some.map((one) => one.expression?.arguments?.[0]?.type === "StringLiteral" ? one.expression.arguments[0].value : undefined);
  const [gone, added, others] = [read.gone, read.added, read.others].map(titled) as [string[], string[], string[]];
  if ([...gone, ...added, ...others].some((title) => title === undefined)) return undefined;
  const touched = new Set([...gone, ...added]);
  return { gone: [...new Set(gone)], added: [...new Set(added)], others: [...new Set(others.filter((title) => !touched.has(title)))] };
}

async function attempt(at: Judging, env: NodeJS.ProcessEnv, files: readonly string[], limitMs: number, readings: Baseline["readings"], tops?: Tops): Promise<{ result: Awaited<ReturnType<TestRun>>; selecting?: Tops }> {
  const names = tops === undefined ? undefined : [...new Set([...tops.values()].flat())];
  const ceiling = heapCeilingMb(files.map((file) => readings.get(file)?.heap));
  const result = await at.run(at.copy, files, limitMs, env, { ...(names === undefined ? {} : { names }), ...(ceiling === undefined ? {} : { heapMb: ceiling, slots: runSlots(ceiling, at.machine?.memoryBytes, at.machine?.cores) }) });
  if (tops !== undefined && result.passing !== undefined && !(result.failing ?? []).some((name) => !names!.includes(result.tops?.[name] ?? ""))) {
    const ran = [...result.passing, ...(result.failing ?? [])];
    if ([...tops].some(([file, own]) => own.some((top) => !ran.some((name) => name.startsWith(`${file}:`) && result.tops?.[name] === top)))) return attempt(at, env, files, limitMs, readings);
  }
  return { result, ...(tops === undefined ? {} : { selecting: tops }) };
}

function plantedLimit(at: Judging, base: Baseline): number {
  return Math.min(at.left(), Math.max(20_000, 3 * base.ms + 5_000));
}

async function caughtAgain(at: Judging, env: NodeJS.ProcessEnv, base: Baseline, caught: readonly string[], selecting: Tops | undefined): Promise<string[] | "timedOut" | "unnamed" | "outOfTime"> {
  if (at.left() <= 0) return "outOfTime";
  const tops = selecting === undefined ? undefined : new Map([[base.before, selecting.get(base.before)!]]);
  const { result } = await attempt(at, env, [base.before], plantedLimit(at, base), base.readings, tops);
  if (result.timedOut) return "timedOut";
  if (result.passing === undefined) return "unnamed";
  const still = new Set(result.passing);
  return caught.filter((name) => !still.has(name));
}

async function othersCatch(at: Judging, env: NodeJS.ProcessEnv, one: Break, base: Baseline, limitMs: number, unplanted: Unplanted): Promise<boolean | "outOfTime"> {
  const { selection } = base;
  if (selection === undefined || selection.others.length === 0) return false;
  const rest = await selection.rest(unplanted);
  if (rest === undefined) return "outOfTime";
  if (rest.passing.length === 0) return false;
  const { reading } = rest;
  const holding = reading === undefined || reading.loose.includes(`${one.file}:${one.line}`) ? selection.others : Object.keys(reading.tops).filter((top) => reading.tops[top]!.includes(`${one.file}:${one.line}`));
  const names = holding.length === 0 && reading?.seen?.includes(one.file) !== true ? selection.others : holding;
  if (names.length === 0) return false;
  const { result } = await attempt(at, env, base.news, limitMs, base.readings, new Map([[base.news[0]!, names]]));
  if (result.timedOut || result.passing === undefined) return true;
  const still = new Set(result.passing);
  return rest.passing.some((name) => names.includes(base.tops.get(name) ?? "") && !still.has(name));
}

async function wholeCatches(at: Judging, env: NodeJS.ProcessEnv, base: Baseline, unplanted: Unplanted): Promise<boolean | "outOfTime" | "unjudged"> {
  const { selection } = base;
  const rest = selection?.others.length ? await selection.rest(unplanted) : undefined;
  const passing = [...base.newPassing, ...(rest?.passing ?? [])];
  if (passing.length === 0) return selection!.others.length > 0 ? "unjudged" : false;
  if (at.left() <= 0) return "outOfTime";
  const { result } = await attempt(at, env, base.news, Math.min(at.left(), Math.max(20_000, 3 * (base.ms + (rest?.ms ?? 0)) + 5_000)), base.readings);
  if (result.timedOut && at.left() <= 0) return "outOfTime";
  if (result.timedOut || result.passing === undefined) return true;
  const still = new Set(result.passing);
  return passing.some((name) => !still.has(name));
}

async function verdictOf(at: Judging, env: NodeJS.ProcessEnv, one: Break, base: Baseline, unplanted: Unplanted): Promise<Verdict> {
  const limitMs = plantedLimit(at, base);
  const key = `${one.file}:${one.line}`;
  const { selection } = base;
  const files = [base.before, ...base.news].filter((file) => selection?.tops.get(file)?.length !== 0);
  const readOf = (file: string) => base.readings.get(file);
  const reached = files.some((file) => readOf(file) === undefined || readOf(file)!.loose.includes(key) || Object.values(readOf(file)!.tops).some((lines) => lines.includes(key)));
  const seen = files.some((file) => readOf(file)?.seen?.includes(one.file));
  const { whole, named } = breakHolders(key, files, readOf);
  const groups: readonly (readonly [string[], Tops | undefined])[] = selection === undefined ? [[whole, undefined], [[...named.keys()], named]] : reached || !seen ? [[files, selection.tops]] : [];
  const still = new Set<string>();
  const judgedOld: string[] = [];
  const judgedNew: string[] = [];
  let oldSelecting: Tops | undefined;
  for (const [held, tops] of groups) {
    if (held.length === 0) continue;
    const { result, selecting } = await attempt(at, env, held, limitMs, base.readings, tops);
    if (result.timedOut) return "timedOut";
    if (result.passing === undefined) return "unnamed";
    for (const name of result.passing) still.add(name);
    if (held.includes(base.before)) oldSelecting = selecting;
    for (const [file, passing, judged] of [[base.before, base.oldPassing, judgedOld], ...base.news.map((news) => [news, passingIn(news, base.newPassing)!, judgedNew] as const)] as const) {
      if (held.includes(file)) judged.push(...passing.filter((name) => selecting === undefined || selecting.get(file)!.includes(base.tops.get(name) ?? "")));
    }
  }
  let caught = judgedOld.filter((name) => !still.has(name));
  let kept = judgedNew.every((name) => still.has(name));
  if (kept && caught.length > 0) {
    const repeated = await caughtAgain(at, env, base, caught, oldSelecting);
    if (typeof repeated === "string") return repeated;
    caught = repeated;
  }
  if (kept && caught.length > 0) {
    const others = await othersCatch(at, env, one, base, limitMs, unplanted);
    const caughtByNew = others === false ? await wholeCatches(at, env, base, unplanted) : others;
    if (typeof caughtByNew === "string") return caughtByNew;
    kept = !caughtByNew;
  }
  return { caught, kept };
}

async function plantedVerdict(at: Judging, env: NodeJS.ProcessEnv, one: Break, base: Baseline): Promise<Verdict> {
  const original = readFileSync(path.join(at.copy, one.file), "utf8");
  try {
    const planted = original.slice(0, one.at) + one.replacement + original.slice(one.at + one.length);
    writeFileSync(path.join(at.copy, one.file), planted);
    const unplanted: Unplanted = async (run) => {
      writeFileSync(path.join(at.copy, one.file), original);
      try {
        return await run();
      } finally {
        writeFileSync(path.join(at.copy, one.file), planted);
      }
    };
    return await verdictOf(at, env, one, base, unplanted);
  } finally {
    writeFileSync(path.join(at.copy, one.file), original);
  }
}

async function judgeBreaks(at: Judging, env: NodeJS.ProcessEnv, some: readonly Break[], base: Baseline): Promise<Pick<EditedTest, "caught" | "weakened" | "notRun" | "why">> {
  const weakened: MutationWeakening[] = [];
  let caught = 0;
  let notRun = 0;
  const reasons = new Set<string>();
  const skip = (reason = OUT_OF_TIME): void => {
    notRun++;
    reasons.add(reason);
  };
  for (const one of some) {
    if (at.left() <= 0) {
      skip();
      continue;
    }
    const verdict = await plantedVerdict(at, env, one, base);
    if (verdict === "timedOut") {
      if (at.left() <= 0) skip();
      else caught++;
    } else if (verdict === "unnamed") skip(UNNAMED);
    else if (verdict === "outOfTime") skip();
    else if (verdict === "unjudged") skip(NEW_FAILS);
    else if (verdict.caught.length > 0) {
      caught++;
      if (verdict.kept) weakened.push({ file: one.file, line: one.line, source: one.source, what: one.what, titles: [...new Set(verdict.caught.map((name) => name.slice(name.indexOf(" ", base.before.length) + 1)))] });
    }
  }
  return { caught, weakened, notRun, ...(notRun > 0 ? { why: [...reasons].join("; ") } : {}) };
}

export async function judgeEdited(at: Judging, test: string, line: number, old: string, some: readonly Break[], moved: readonly string[] = []): Promise<EditedTest> {
  const before = oldTestName(test);
  const out = (judged: Omit<EditedTest, "test" | "at" | "planted">): EditedTest => ({ test, at: line, planted: some.length, ...judged });
  const none = (why: string): EditedTest => out({ caught: 0, weakened: [], notRun: some.length, why });
  writeFileSync(path.join(at.copy, before), old);
  try {
    const env = await at.env();
    if (at.left() <= 0) return none(OUT_OF_TIME);
    const breaksIn = new Map<string, Break[]>();
    for (const one of some) breaksIn.set(one.file, [...(breaksIn.get(one.file) ?? []), one]);
    const now = path.join(at.root, test);
    const selection = moved.length === 0 && existsSync(now) ? touchedIn(test, old, readFileSync(now, "utf8")) : undefined;
    const names = selection === undefined ? [] : [...new Set([...selection.gone, ...selection.added])];
    const holding = selection === undefined || selection.added.length > 0 ? [before, test, ...moved] : [before];
    const unbroken = await at.run(at.copy, holding, at.left(), env, { probe: probeOf(at.root, breaksIn), ...(selection === undefined ? {} : { names }) });
    if (unbroken.timedOut && at.left() <= 0) return none(OUT_OF_TIME);
    if (unbroken.passing === undefined) return none(UNNAMED);
    const oldPassing = passingIn(before, unbroken.passing)!;
    const ownPassing = passingIn(test, unbroken.passing)!;
    const newPassing = [test, ...moved].flatMap((file) => passingIn(file, unbroken.passing)!);
    if (oldPassing.length === 0) return none("its version before the change fails with nothing broken, so no break can be judged against it");
    if (ownPassing.length === 0 && (selection === undefined || selection.added.length > 0)) return none(NEW_FAILS);
    const tops = new Map<string, string>();
    const readings = new Map([before, test, ...moved].map((file) => [file, probedIn(file, unbroken, tops).reading] as const));
    const base: Baseline = { before, news: [test, ...moved], oldPassing, newPassing, ms: unbroken.ms, tops, readings };
    let selected: Baseline["selection"];
    if (selection !== undefined) {
      let made: Promise<Rest | undefined> | undefined;
      const rest = (unplanted: Unplanted): Promise<Rest | undefined> => made ??= (async () => {
        if (at.left() <= 0) return undefined;
        const ran = await unplanted(() => at.run(at.copy, [test], at.left(), env, { probe: probeOf(at.root, breaksIn), names: selection.others }));
        if (ran.timedOut) return undefined;
        return { passing: passingIn(test, ran.passing) ?? [], ms: ran.ms, ...probedIn(test, ran, tops) };
      })();
      selected = { tops: new Map([[before, selection.gone], [test, selection.added]]), others: selection.others, rest };
    }
    return out(await judgeBreaks(at, env, some, { ...base, ...(selected === undefined ? {} : { selection: selected }) }));
  } finally {
    rmSync(path.join(at.copy, before), { force: true });
  }
}

export interface EditedJudging {
  readonly test: string;
  readonly at: number;
  readonly old: string | null | undefined;
  readonly moved: readonly string[];
  readonly breaks: readonly Break[];
}

export async function judgeEachEdited(scene: Judging, from: string | undefined, judging: readonly EditedJudging[]): Promise<EditedTest[]> {
  const edited: EditedTest[] = [];
  for (const { test, at, old, moved, breaks: some } of judging) {
    const none = { test, at, planted: 0, caught: 0, weakened: [], notRun: 0 };
    if ([test, ...moved].some((file) => BROWSER_TEST.test(file))) edited.push({ ...none, why: "its tests are, or moved into, a browser test, which the report does not run" });
    else if (from === undefined) edited.push({ ...none, why: "no commit to read its version before the change from" });
    else if (old === undefined) edited.push({ ...none, why: `its version at ${from.slice(0, 12)} could not be read` });
    else if (old === null) edited.push({ ...none, why: `new on the branch: not in ${from.slice(0, 12)}, so there is no earlier version to compare` });
    else if (some.length === 0) edited.push({ ...none, why: "the source it reaches has no line a break fits" });
    else if (standsWhole(test, old, readFileSync(path.join(scene.root, test), "utf8"))) edited.push({ ...none, why: STANDS_WHOLE });
    else edited.push(await judgeEdited(scene, test, at, old, some, moved));
  }
  return edited;
}
