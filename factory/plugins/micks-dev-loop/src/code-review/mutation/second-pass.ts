import { writeFileSync } from "node:fs";
import path from "node:path";

import type { Break, Survivor } from "./mutation.js";
import { OUT_OF_TIME, OUT_OF_TIME_AFTER_CHANGED, OUT_OF_TIME_AFTER_EARLIER, OUT_OF_TIME_AFTER_OWN } from "./not-run.js";
import { blindOutcome, creditedOutcome, plantedOutcome, type Planting, type Unbroken } from "./probe.js";
import type { Reach } from "./reach.js";

export type Outcome = "caught" | "survived" | "out";

export type Tried = (one: Break, judge: (key: string) => Promise<Outcome>) => Promise<Outcome>;

export interface Later {
  readonly file: string;
  readonly damage: number;
  readonly tests: readonly string[];
  readonly passing: readonly string[];
  readonly missed: readonly Break[];
  readonly tried: Tried;
  readonly passingOf: (some: readonly string[]) => Promise<string[] | undefined>;
  readonly planting: Planting;
  readonly rest?: readonly string[];
  readonly limitOf?: (some: readonly string[], names?: readonly string[]) => Promise<number | undefined>;
}

export interface SecondPassResult {
  readonly caught: number;
  readonly notRun: { file: string; line: number; why: string }[];
  readonly survivors: Survivor[];
  readonly leftOut?: { file: string; tests: string[] };
  readonly leftOutEvidence?: Record<string, string>;
}

export function creditedLimit(at: { copy: string; file: string; original: string; planting: Planting; timings: Map<string, number | undefined>; planted: () => string | undefined }): (some: readonly string[], names?: readonly string[]) => Promise<number | undefined> {
  const { copy, file, original, planting, timings, planted } = at;
  return async (some, names) => {
    const id = JSON.stringify([[...some].sort(), names === undefined ? null : [...names].sort()]);
    if (!timings.has(id) && planting.left() > 0) {
      const broken = planted();
      writeFileSync(path.join(copy, file), original);
      try {
        const timing = await planting.run(some, planting.left(), { stop: [], ...(names === undefined ? {} : { names }) });
        timings.set(id, timing.timedOut ? undefined : timing.ms);
      } finally {
        if (broken !== undefined) writeFileSync(path.join(copy, file), broken);
      }
    }
    const ms = timings.get(id);
    return ms === undefined ? undefined : Math.min(planting.left(), Math.max(20_000, 3 * ms + 5_000));
  };
}

export function loadedByCache(left: () => number, measure: (test: string) => Promise<{ found: Set<string>; cut: boolean }>): (file: string, some: readonly string[]) => Promise<string[] | undefined> {
  const loaded = new Map<string, { found: Set<string>; cut: boolean }>();
  return async (file, some) => {
    for (const test of some) if (!loaded.has(test) && left() > 0) loaded.set(test, await measure(test));
    const found = some.filter((test) => loaded.get(test)?.found.has(file));
    return found.length === 0 && some.some((test) => loaded.get(test)?.cut !== false) ? undefined : found;
  };
}

export async function withLoaded(later: readonly Later[], importing: ReadonlySet<string>, candidates: Reach["candidates"], loadedBy: (file: string, some: readonly string[]) => Promise<string[] | undefined>): Promise<Later[]> {
  const extended: Later[] = [];
  for (const entry of later) {
    extended.push(entry.missed.length > 0 && importing.has(entry.file) ? { ...entry, rest: [...(entry.rest ?? []), ...(await loadedBy(entry.file, candidates?.(entry.file) ?? []) ?? [])] } : entry);
  }
  return extended;
}

export function ownFirst(tests: readonly string[], changed: ReadonlySet<string>): [string[], string[]] {
  const own = tests.filter((test) => changed.has(test));
  const first = own.length > 0 ? own : [...tests];
  return [first, tests.filter((test) => !first.includes(test))];
}

async function restPass(entry: Later, rest: readonly string[], limitOf: NonNullable<Later["limitOf"]>, notRun: { file: string; line: number; why: string }[], changed: ReadonlySet<string>): Promise<{ caught: number; entry: Later }> {
  const afterFirst = entry.tests.some((test) => changed.has(test)) ? OUT_OF_TIME_AFTER_CHANGED : OUT_OF_TIME_AFTER_OWN;
  const why = entry.passing.length > 0 ? afterFirst : OUT_OF_TIME;
  const restPassing = await entry.passingOf(rest);
  const missed: Break[] = [];
  let caught = 0;
  for (const one of entry.missed) {
    const outcome = restPassing === undefined ? "out" : restPassing.length === 0 ? "survived" : await entry.tried(one, (key) => creditedOutcome(entry.planting, key, restPassing, limitOf));
    if (outcome === "out") notRun.push({ file: entry.file, line: one.line, why });
    else if (outcome === "survived") missed.push(one);
    else caught++;
  }
  return { caught, entry: { ...entry, tests: [...entry.tests, ...rest], passing: [...entry.passing, ...(restPassing ?? [])], missed } };
}

export async function restPasses(later: Later[], notRun: { file: string; line: number; why: string }[], changed: ReadonlySet<string>): Promise<number> {
  let caught = 0;
  for (const [index, entry] of later.entries()) {
    if (entry.rest === undefined || entry.rest.length === 0 || entry.missed.length === 0 || entry.limitOf === undefined) continue;
    const result = await restPass(entry, entry.rest, entry.limitOf, notRun, changed);
    caught += result.caught;
    later[index] = result.entry;
  }
  return caught;
}

export async function secondPass(later: Later, around: { reach: Reach; unbroken: ReadonlyMap<string, Unbroken>; counts: (test: string) => boolean }): Promise<SecondPassResult> {
  const { file, damage, tests, passing, missed: crossed, tried, passingOf, planting } = later;
  const { reach, unbroken, counts } = around;
  const notRun: { file: string; line: number; why: string }[] = [];
  const survivors: Survivor[] = [];
  let caught = 0;
  const failing = (some: readonly string[]): string => `the ${some.length} test file${some.length === 1 ? "" : "s"} reaching ${file} fail with nothing broken (${some.join(", ")})`;
  const afterOwn = passing.length > 0;
  const outOfTime = afterOwn ? OUT_OF_TIME_AFTER_OWN : OUT_OF_TIME;
  const missed: Break[] = [];
  for (const one of crossed) {
    const outcome = afterOwn ? await tried(one, (key) => blindOutcome(planting, key, passing)) : "survived";
    if (outcome === "out") notRun.push({ file, line: one.line, why: outOfTime });
    else if (outcome === "survived") missed.push(one);
    else caught++;
  }
  const further = missed.length === 0 ? [] : reach.downstream(file).filter((test) => !tests.includes(test));
  const downstream = further.length === 0 ? [] : await passingOf(further);
  const unjudged = passing.length === 0 ? failing([...tests, ...further])
    : further.length > 0 && downstream?.length === 0 ? `it survived the tests in its own package, and ${failing(further)}` : undefined;
  const surviving: Break[] = [];
  for (const one of missed) {
    const outcome = downstream === undefined ? "out" : downstream.length === 0 ? (unjudged === undefined ? "survived" : "unjudged") : await tried(one, (key) => plantedOutcome(planting, key, downstream));
    if (outcome === "out") notRun.push({ file, line: one.line, why: outOfTime });
    else if (outcome === "unjudged") notRun.push({ file, line: one.line, why: unjudged! });
    else if (outcome === "survived") surviving.push(one);
    else caught++;
  }
  const fallback = surviving.length === 0 ? [] : (reach.downstreamFallback?.(file) ?? []).filter((test) => !tests.includes(test) && !further.includes(test));
  const fallbackPassing = fallback.length === 0 ? [] : await passingOf(fallback);
  const fallbackUnjudged = fallback.length > 0 && fallbackPassing?.length === 0 ? `it survived the earlier tests that ran against it, and ${failing(fallback)}` : undefined;
  for (const one of surviving) {
    const outcome = fallbackPassing === undefined ? "out" : fallbackPassing.length === 0 ? (fallbackUnjudged === undefined ? "survived" : "unjudged") : await tried(one, (key) => plantedOutcome(planting, key, fallbackPassing));
    if (outcome === "out") notRun.push({ file, line: one.line, why: OUT_OF_TIME_AFTER_EARLIER });
    else if (outcome === "unjudged") notRun.push({ file, line: one.line, why: fallbackUnjudged! });
    else if (outcome === "survived") survivors.push({ file, line: one.line, source: one.source, what: one.what, ...(one.pattern === undefined ? {} : { pattern: one.pattern }), damage });
    else caught++;
  }
  const judged = passing.length > 0 || (downstream?.length ?? 0) > 0 || (fallbackPassing?.length ?? 0) > 0;
  const red = [...tests, ...(downstream === undefined ? [] : further), ...(fallbackPassing === undefined ? [] : fallback)].filter((test) => unbroken.has(test) && !counts(test));
  const evidence = Object.fromEntries(red.flatMap((test) => {
    const output = unbroken.get(test)?.evidence;
    return output === undefined ? [] : [[test, output]];
  }));
  return {
    caught, notRun, survivors,
    ...(judged && red.length > 0 ? { leftOut: { file, tests: red } } : {}),
    ...(judged && red.length > 0 && Object.keys(evidence).length > 0 ? { leftOutEvidence: evidence } : {}),
  };
}
