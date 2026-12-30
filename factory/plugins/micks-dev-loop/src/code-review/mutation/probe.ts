import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { parse } from "@babel/parser";

import type { Break, TestRun } from "./mutation.js";

export interface ProbeReading {
  readonly loose: readonly string[];
  readonly tops: Readonly<Record<string, readonly string[]>>;
  readonly heap?: number;
  readonly seen?: readonly string[];
}

export type ProbeTargets = Readonly<Record<string, readonly (readonly [number, number, readonly (readonly [number, number])[], later?: readonly number[]])[]>>;

export function programOf(file: string, text: string): unknown {
  try {
    return parse(text, { sourceType: "unambiguous", plugins: /\.[cm]?tsx?$/.test(file) ? (file.endsWith("x") ? ["typescript", "jsx"] : ["typescript"]) : ["jsx"] }).program;
  } catch {
    return undefined;
  }
}

const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression", "ObjectMethod", "ClassMethod", "ClassPrivateMethod"]);

function probeTargets(file: string, text: string, breaks: readonly Break[]): [number, number, [number, number][], number[]][] {
  const program = programOf(file, text);
  const functions: [number, number][] = [];
  const starts = new Set<number>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (value === null || typeof value !== "object" || !("type" in value)) return;
    const node = value as { type: string; start?: number; end?: number };
    if (node.start !== undefined) starts.add(node.start);
    if (FUNCTIONS.has(node.type) && node.start !== undefined && node.end !== undefined) functions.push([node.start, node.end]);
    for (const [key, child] of Object.entries(value)) if (key !== "loc" && key !== "leadingComments" && key !== "trailingComments") visit(child);
  };
  visit(program);
  const places = new Map(breaks.map((one) => {
    const start = text.lastIndexOf("\n", one.at - 1) + 1;
    const newline = text.indexOf("\n", one.at);
    const end = newline === -1 ? text.length : newline;
    const fences = functions.filter(([from, to]) => !(from <= one.at && one.at < to) && from < end && to > start).map(([from, to]): [number, number] => [Math.max(from, start) - start, Math.min(to, end) - start]);
    const later = [...new Set([...starts].filter((at) => at > one.at && at < end && !fences.some(([from, to]) => from <= at - start && at - start < to)).map((at) => at - start))];
    return [one.line, [one.at - start, fences, later] as const] as const;
  }));
  return [...places].map(([line, [column, fences, later]]) => [line, column, fences, later]);
}

export function probeOf(root: string, byFile: ReadonlyMap<string, readonly Break[]>): ProbeTargets {
  return Object.fromEntries([...byFile].map(([file, some]) => [file, probeTargets(file, readFileSync(path.join(root, file), "utf8"), some)]));
}

export function namePattern(name: string): string {
  return `^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
}

const PROBE = `import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { findSourceMap } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { getHeapStatistics, setFlagsFromString } from "node:v8";
const given = process.env.ST_MUTATION_PROBE;
delete process.env.ST_MUTATION_PROBE;
if (given !== undefined && process.env.NODE_TEST_CONTEXT !== undefined) {
  setFlagsFromString("--no-maglev --no-turbofan");
  const { out, targets } = JSON.parse(given);
  const { Session } = await import("node:inspector/promises");
  const { beforeEach, afterEach, after } = await import("node:test");
  const session = new Session();
  session.connect();
  await session.post("Profiler.enable");
  await session.post("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  const spelt = (url) => url.replace(/%(?:7E|5B|5D|7C)/g, decodeURIComponent);
  const named = new Map(Object.keys(targets).flatMap((file) => [[spelt(pathToFileURL(file).href), file], [file, file]]));
  const urls = Object.keys(targets).map((file) => spelt(pathToFileURL(file).href));
  const children = mkdtempSync(join(dirname(out), "st-mutation-children-"));
  process.env.NODE_V8_COVERAGE = children;
  const DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const places = new Map();
  const seen = new Set();
  const placesOf = (file, key, mapOf, index) => {
    if (places.has(key)) return places.get(key);
    const at = new Map();
    const map = mapOf();
    if (map === undefined) {
      const starts = [0];
      for (const text of readFileSync(file, "utf8").split("\\n")) starts.push(starts[starts.length - 1] + text.length + 1);
      for (const [line, column, , later = []] of targets[file]) at.set(line, [column, ...later].map((one) => starts[line - 1] + one));
    } else {
      const segments = new Map(targets[file].map(([line]) => [line, []]));
      const starts = [0];
      for (const length of map.lineLengths) starts.push(starts[starts.length - 1] + length + 1);
      let line = 0;
      let original = 0;
      let source = 0;
      map.payload.mappings.split(";").forEach((group, generated) => {
        let column = 0;
        for (const segment of group.split(",")) {
          const values = [];
          let value = 0;
          let shift = 0;
          for (const char of segment) {
            const digit = DIGITS.indexOf(char);
            value += (digit & 31) << shift;
            if (digit & 32) shift += 5;
            else {
              values.push(value & 1 ? -(value >>> 1) : value >>> 1);
              value = 0;
              shift = 0;
            }
          }
          if (values.length === 0) continue;
          column += values[0];
          if (values.length < 4) continue;
          source += values[1];
          line += values[2];
          original += values[3];
          if (index === undefined || source === index) segments.get(line + 1)?.push([original, starts[generated] + column]);
        }
      });
      for (const [line, column, fences] of targets[file]) {
        const here = segments.get(line).filter(([one]) => !fences.some(([from, to]) => from <= one && one < to));
        const before = here.filter(([one]) => one <= column);
        const pick = before.length > 0 ? Math.max(...before.map(([one]) => one)) : Math.min(...here.map(([one]) => one));
        at.set(line, here.filter(([one]) => one >= pick).map(([, offset]) => offset));
      }
    }
    places.set(key, at);
    return at;
  };
  const credit = (hits, script, key, mapOf, file, index) => {
    seen.add(file);
    const ranges = script.functions.flatMap((one) => one.ranges);
    const ran = (offset) => {
      let inner;
      for (const range of ranges) if (range.startOffset <= offset && offset < range.endOffset && (inner === undefined || range.endOffset - range.startOffset <= inner.endOffset - inner.startOffset)) inner = range;
      return inner !== undefined && inner.count > 0;
    };
    const lines = [...placesOf(file, key, mapOf, index)].filter(([, offsets]) => offsets.some(ran)).map(([line]) => line);
    if (lines.length > 0) hits[file] = [...new Set([...(hits[file] ?? []), ...lines])];
  };
  const take = async () => {
    const { result } = await session.post("Profiler.takePreciseCoverage");
    const hits = {};
    for (const script of result) {
      const file = named.get(spelt(script.url.split("?")[0]));
      if (file !== undefined) credit(hits, script, script.url, () => findSourceMap(script.url) ?? findSourceMap(pathToFileURL(file).href), file);
    }
    const texts = Object.keys(targets).map((file) => readFileSync(file, "utf8"));
    const escaped = texts.map((one) => JSON.stringify(one).slice(1, -1));
    const names = urls.map((url) => url.slice(url.lastIndexOf("/")));
    for (const name of readdirSync(children)) {
      const at = join(children, name);
      const text = readFileSync(at, "utf8");
      const plain = spelt(text);
      if (urls.some((url) => plain.includes(url)) || escaped.some((one) => text.includes(one)) || names.some((one) => plain.includes(one + '"'))) {
        let child;
        try {
          child = JSON.parse(text);
        } catch {
          continue;
        }
        const cache = Object.fromEntries(Object.entries(child["source-map-cache"] ?? {}).map(([url, one]) => [spelt(url), one]));
        for (const script of child.result ?? []) {
          const url = spelt(script.url);
          const entry = cache[url] ?? cache[url.split("?")[0]];
          const own = named.get(url.split("?")[0]);
          if (own !== undefined) credit(hits, script, "child " + script.url, () => entry?.data ? { lineLengths: entry.lineLengths, payload: entry.data } : undefined, own);
          else Object.keys(targets).forEach((file, at) => {
            const index = (entry?.data?.sources ?? []).findIndex((source, one) => spelt(source) === urls[at] ||entry.data.sourcesContent?.[one] === texts[at]);
            const copy = !entry?.data && url.split("?")[0].endsWith(names[at]) && script.functions[0]?.ranges[0].endOffset === texts[at].length;
            if (index !== -1 || copy) credit(hits, script, "child " + script.url + " " + file, () => copy ? undefined : { lineLengths: entry.lineLengths, payload: entry.data }, file, index);
          });
        }
      } else if (!text.trimEnd().endsWith("}")) continue;
      rmSync(at, { force: true });
    }
    return hits;
  };
  let heap = 0;
  const write = (entry) => {
    heap = Math.max(heap, getHeapStatistics().total_heap_size);
    appendFileSync(out, JSON.stringify({ ...entry, heap, seen: [...seen] }) + "\\n");
  };
  const fileOf = (t) => t?.filePath ?? process.argv[1];
  const topOf = (t) => (t.fullName ?? t.name).split(" > ")[0];
  let open;
  let depth = 0;
  beforeEach(async (t) => {
    const hits = await take();
    const top = topOf(t);
    if (open !== undefined && open !== top) write({ file: fileOf(t), overlap: true });
    write({ file: fileOf(t), top: open === top ? top : null, hits });
    if (open === undefined || open === top) {
      open = top;
      depth++;
    }
  });
  afterEach(async (t) => {
    const hits = await take();
    const top = topOf(t);
    write({ file: fileOf(t), top: open === top ? top : null, hits });
    if (open === top && --depth === 0) open = undefined;
  });
  after(async (t) => write({ file: fileOf(t), top: null, hits: await take() }));
  process.once("beforeExit", async () => write({ file: process.argv[1], top: null, hits: await take() }));
}
`;

export function probeRun(root: string, temp: string, probe: ProbeTargets | undefined, env: NodeJS.ProcessEnv): { args: string[]; reading: (relative: (file: string) => string) => { reading?: Record<string, ProbeReading> } } {
  if (probe === undefined) return { args: [], reading: () => ({}) };
  const out = path.join(temp, "st-mutation-probe.jsonl");
  const module = path.join(temp, "st-mutation-probe.mjs");
  const targets = new Map(Object.keys(probe).map((file) => [path.join(realpathSync(root), file), file]));
  writeFileSync(module, PROBE);
  env["ST_MUTATION_PROBE"] = JSON.stringify({ out, targets: Object.fromEntries([...targets].map(([at, file]) => [at, probe[file]])) });
  return { args: ["--import", pathToFileURL(module).href], reading: (relative) => ({ reading: readingIn(out, targets, relative) }) };
}

function readingIn(out: string, targets: ReadonlyMap<string, string>, relative: (file: string) => string): Record<string, ProbeReading> {
  const reading: Record<string, { loose: string[]; tops: Record<string, string[]>; heap?: number; seen?: string[] }> = {};
  const fileOf = (at: string) => targets.get(at) ?? at;
  const overlapped = new Set<string>();
  for (const one of existsSync(out) ? readFileSync(out, "utf8").split("\n").filter(Boolean) : []) {
    const { file, top, hits = {}, overlap, heap, seen } = JSON.parse(one) as { file: string; top?: string | null; hits?: Record<string, number[]>; overlap?: true; heap?: number; seen?: string[] };
    const test = relative(file).split(path.sep).join("/");
    const here = reading[test] ??= { loose: [], tops: {} };
    if (overlap === true) overlapped.add(test);
    if (typeof heap === "number") here.heap = Math.max(here.heap ?? 0, heap);
    if (seen !== undefined) here.seen = [...new Set([...(here.seen ?? []), ...seen.map(fileOf)])];
    const lines = Object.entries(hits).flatMap(([at, some]) => some.map((line) => `${targets.get(at)}:${line}`));
    if (top === undefined || top === null) here.loose.push(...lines);
    else (here.tops[top] ??= []).push(...lines);
  }
  for (const test of overlapped) reading[test] = { loose: [...reading[test]!.loose, ...Object.values(reading[test]!.tops).flat()], tops: {}, ...(reading[test]!.heap === undefined ? {} : { heap: reading[test]!.heap }), ...(reading[test]!.seen === undefined ? {} : { seen: reading[test]!.seen }) };
  return reading;
}

type Namer = (file: string, line: number | undefined, column: number | undefined, title: string) => string;

const MESSAGE_CAP = 500;

export function resultsIn(lines: readonly string[], name: Namer): { passing: string[]; failing: string[]; messages: Record<string, string>; tops: Record<string, string> } {
  const passing: string[] = [];
  const failing: string[] = [];
  const messages: Record<string, string> = {};
  const tops: Record<string, string> = {};
  for (const one of lines) {
    const [file, line, column, title, passed, said, top] = JSON.parse(one) as [string, number | undefined, number | undefined, string, boolean, unknown, string | undefined];
    const named = name(file, line, column, title);
    (passed === false ? failing : passing).push(named);
    const message = [...String(said ?? "").replace(/\p{Cs}/gu, "\uFFFD").replace(/[\s\p{Cc}]+/gu, " ").trim()].slice(0, MESSAGE_CAP).join("");
    if (passed === false && message !== "") messages[named] = message;
    if (top !== undefined) tops[named] = top;
  }
  return { passing, failing, messages, tops };
}

export function watchStop(results: string, stop: readonly string[], name: Namer, onStop: () => void): NodeJS.Timeout | undefined {
  const named = new Set(stop);
  let stopped = false;
  return named.size === 0 ? undefined : setInterval(() => {
    const lines = existsSync(results) ? readFileSync(results, "utf8").split("\n").slice(0, -1) : [];
    if (stopped || !resultsIn(lines, name).failing.some((one) => named.has(one))) return;
    stopped = true;
    onStop();
  }, 250);
}

export function probedIn(test: string, result: { tops?: Record<string, string>; reading?: Record<string, ProbeReading> }, topOf: Map<string, string>): { reading?: ProbeReading } {
  for (const [name, top] of Object.entries(result.tops ?? {})) topOf.set(name, top);
  const reading = result.tops === undefined ? undefined : result.reading?.[test];
  return reading === undefined ? {} : { reading };
}

export function breakHolders(key: string, passing: readonly string[], readingOf: (test: string) => ProbeReading | undefined): { whole: string[]; named: Map<string, readonly string[]>; blind: string[] } {
  const holding = (test: string): "whole" | string[] => {
    const reading = readingOf(test);
    if (reading === undefined || reading.loose.includes(key)) return "whole";
    return Object.keys(reading.tops).filter((top) => reading.tops[top]!.includes(key));
  };
  const held = passing.some((test) => readingOf(test) !== undefined && holding(test).length > 0);
  const whole = held ? passing.filter((test) => holding(test) === "whole") : [...passing];
  const named = new Map(held ? passing.flatMap((test) => {
    const tops = holding(test);
    return tops !== "whole" && tops.length > 0 ? [[test, tops] as const] : [];
  }) : []);
  const file = key.slice(0, key.lastIndexOf(":"));
  const blind = held ? passing.filter((test) => {
    const seen = readingOf(test)?.seen;
    return seen !== undefined && !seen.includes(file) && holding(test).length === 0;
  }) : [];
  return { whole, named, blind };
}

export type Unbroken = { passed: boolean; ms: number; passing: string[] | undefined; reading?: ProbeReading; evidence?: string };

export type Planting = { unbroken: ReadonlyMap<string, Unbroken>; topOf: ReadonlyMap<string, string>; left: () => number; run: (some: readonly string[], limitMs: number, options: { names?: readonly string[]; stop: readonly string[] }) => ReturnType<TestRun> };

type LimitOf = (some: readonly string[], names?: readonly string[]) => Promise<number | undefined>;

async function plantedRun(at: Planting, some: readonly string[], tops?: ReadonlyMap<string, readonly string[]>, limitOf?: LimitOf): Promise<"caught" | "survived" | "out" | "unselected"> {
  const names = tops === undefined ? undefined : [...new Set([...tops.values()].flat())];
  const slowest = some.reduce((sum, test) => sum + at.unbroken.get(test)!.ms, 0);
  const before = some.map((test) => at.unbroken.get(test)!.passing?.filter((name) => tops === undefined || tops.get(test)!.includes(at.topOf.get(name) ?? "")));
  const result = await at.run(some, (await limitOf?.(some, names)) ?? Math.min(at.left(), Math.max(20_000, 3 * slowest + 5_000)), { ...(names === undefined ? {} : { names }), stop: before.flatMap((one) => one ?? []) });
  if (result.timedOut) return at.left() <= 0 ? "out" : "caught";
  if (result.stopped) return "caught";
  if (tops !== undefined && result.passing !== undefined && !(result.failing ?? []).some((name) => !names!.includes(result.tops?.[name] ?? ""))) {
    const ran = [...result.passing, ...(result.failing ?? [])];
    if ([...tops].some(([test, own]) => own.some((top) => !ran.some((name) => name.startsWith(`${test}:`) && result.tops?.[name] === top)))) return "unselected";
  }
  if (result.passing === undefined || before.some((names) => names === undefined)) return result.passed ? "survived" : "caught";
  const now = new Set(result.passing);
  return before.flat().some((name) => !now.has(name!)) ? "caught" : "survived";
}

export async function creditedOutcome(at: Planting, key: string, passing: readonly string[], limitOf?: LimitOf): Promise<"caught" | "survived" | "out"> {
  const { whole, named } = breakHolders(key, passing, (test) => at.unbroken.get(test)!.reading);
  for (const [some, tops] of [[whole, undefined], [[...named.keys()], named]] as const) {
    if (some.length === 0) continue;
    let outcome = await plantedRun(at, some, tops, limitOf);
    if (outcome === "unselected") outcome = await plantedRun(at, some, undefined, limitOf);
    if (outcome === "caught" || outcome === "out") return outcome;
  }
  return "survived";
}

export async function blindOutcome(at: Planting, key: string, passing: readonly string[]): Promise<"caught" | "survived" | "out"> {
  const { blind } = breakHolders(key, passing, (test) => at.unbroken.get(test)!.reading);
  if (blind.length === 0) return "survived";
  const outcome = await plantedRun(at, blind);
  return outcome === "caught" || outcome === "out" ? outcome : "survived";
}

export async function plantedOutcome(at: Planting, key: string, passing: readonly string[]): Promise<"caught" | "survived" | "out"> {
  const outcome = await creditedOutcome(at, key, passing);
  return outcome === "survived" ? blindOutcome(at, key, passing) : outcome;
}
