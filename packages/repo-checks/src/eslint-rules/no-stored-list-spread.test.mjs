import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";

const RULE = "storytree/no-stored-list-spread";
const MESSAGE = "This call spreads a list read from stored data as its arguments, so past about 125,000 items it overflows the stack (escape_d03847c62d91): loop over the list, or reduce it, instead";

const code = (...lines) => `${lines.join("\n")}\n`;
const lineOf = (text, needle) => {
  const at = text.split("\n").findIndex((line) => line.includes(needle));
  assert.notEqual(at, -1, `no line holds ${needle}:\n${text}`);
  return at + 1;
};
const inFile = (text, file = "packages/x/src/case.ts") => ({ text, file, calls: [] });
const refused = (text, ...calls) => ({ ...inFile(text), calls });

const HELD_ADD = code(
  `export class Held {`,
  `  readonly changes: Change[] = [];`,
  `  readonly lines: Line[] = [];`,
  `  add({ changes, lines }: News): News {`,
  `    const added: News = { changes: [], lines: [] };`,
  `    for (const change of changes) added.changes.push(thinned(change));`,
  `    added.lines.push(...lines.map(heldLine));`,
  `    this.changes.push(...added.changes);`,
  `    this.lines.push(...added.lines.filter(({ kind }) => READ_ONE_BY_ONE.has(kind)));`,
  `    return added;`,
  `  }`,
  `}`,
);

const CATCH_UP = code(
  `export async function catchUp(lines: readonly Line[]): Promise<void> {`,
  `  const strangers = held.fold.strangers(lines);`,
  `  if (strangers.length === 0 || reads.sessionLines === undefined) return;`,
  `  const earlier = await reads.sessionLines(project, strangers);`,
  `  const from = Math.min(...lines.map(({ seq }) => seq));`,
  `  held.fold.foldEarlier(earlier.filter(({ seq }) => seq < from).map(heldLine));`,
  `}`,
);

const HOOK_TIMES = code(
  `export async function hookTimes(log: Pick<ActivityLog, "lines">, project: string, since: number) {`,
  `  const lines = await log.lines(project, { kinds: ["hook-times"] });`,
  `  const groups = new Map<string, { totals: number[]; parts: Map<string, number[]> }>();`,
  `  for (const line of lines) {`,
  `    if (line.kind !== "hook-times") continue;`,
  `    for (const reading of line.readings) {`,
  `      if (Date.parse(reading.at) < since) continue;`,
  `      const key = JSON.stringify([reading.harness, reading.event]);`,
  `      const group = groups.get(key) ?? { totals: [] as number[], parts: new Map<string, number[]>() };`,
  `      groups.set(key, group);`,
  `      group.totals.push(reading.total);`,
  `      for (const [part, ms] of Object.entries(reading.parts)) if (ms !== undefined) group.parts.set(part, [...(group.parts.get(part) ?? []), ms]);`,
  `    }`,
  `  }`,
  `  const rows = [...groups.values()].map(({ totals, parts }) => ({`,
  `    count: totals.length, median: percentile(totals, 0.5),`,
  `    worst: Math.max(...totals),`,
  `    parts: Object.fromEntries([...parts].map(([part, values]) => [part, percentile(values, 0.5)])),`,
  `  })).sort((a, b) => b.worst - a.worst);`,
  `  const table = [["count", "worst"], ...rows.map((row) => [String(row.count), String(row.worst)])];`,
  `  const widths = table[0]!.map((_, column) => Math.max(...table.map((cells) => cells[column]!.length)));`,
  `  return table.map((cells) => cells.map((cell, column) => cell.padEnd(widths[column]!)).join("  "));`,
  `}`,
);

const INVALID = {
  "the page reading's add, as it was": refused(HELD_ADD, "added.lines.push(", "this.changes.push(", "this.lines.push("),
  "the page reading's catch-up, as it was": refused(CATCH_UP, "Math.min("),
  "the hook times' worst total": refused(HOOK_TIMES, "worst: Math.max(...totals)"),
  "a Changes value's field, the spread not the first argument": refused(code(`export const latest = (result: Changes) => Math.max(0, ...result.changes.map(({ seq }) => seq));`), "Math.max("),
  "a LinesSince value's field": refused(code(`export function carry(missed: LinesSince, all: number[]) {`, `  all.push(...missed.lines.map(({ seq }) => seq));`, `}`), "all.push("),
  "a LinesStart value's destructured field": refused(code(`export function first({ sessions }: LinesStart) {`, `  return Math.min(...sessions.map(({ seq }) => seq));`, `}`), "Math.min("),
  "a LogReading value's field, into a plain function": refused(code(`export const shown = (log: LogReading) => summed(...log.lines);`), "summed("),
  "a Change array parameter, into unshift": refused(code(`export function prepend(changes: Change[], into: unknown[]) {`, `  into.unshift(...changes);`, `}`), "into.unshift("),
  "a lines call, through a const": refused(code(`export async function last(log, project, filter) {`, `  const found = await log.lines(project, filter);`, `  return Math.max(...found.map(({ seq }) => seq));`, `}`), "Math.max("),
  "a lines call, spread directly": refused(code(`export async function copy(log, project, filter, into) {`, `  into.push(...(await log.lines(project, filter)));`, `}`), "into.push("),
  "a sessionLines call": refused(code(`export async function copy(reads, project, sessions, into) {`, `  const earlier = await reads.sessionLines(project, sessions);`, `  into.push(...earlier);`, `}`), "into.push("),
  "a linesSince result's field": refused(code(`export async function copy(reads, project, cursor, into) {`, `  const missed = await reads.linesSince(project, cursor);`, `  into.push(...missed.lines);`, `}`), "into.push("),
  "a linesStart result, destructured": refused(code(`export async function first(reads, project, kinds) {`, `  const { sessions } = await reads.linesStart(project, kinds);`, `  return Math.min(...sessions.map(({ seq }) => seq));`, `}`), "Math.min("),
  "a changesSince result, destructured under another name": refused(code(`export async function copy(reads, project, cursor, into) {`, `  const { changes: missed } = await reads.changesSince(project, cursor);`, `  into.push(...missed);`, `}`), "into.push("),
  "a since result's field": refused(code(`export async function last(log, project, cursor) {`, `  const found = await log.since(project, cursor);`, `  return Math.max(...found.lines.map(({ seq }) => seq));`, `}`), "Math.max("),
  "a list filled by push in a loop over a lines call": refused(code(`export async function last(log, project, filter) {`, `  const seqs: number[] = [];`, `  for (const line of await log.lines(project, filter)) seqs.push(line.seq);`, `  return Math.max(...seqs);`, `}`), "Math.max("),
  "a list filled by unshift in a loop over a Line array": refused(code(`export function newest(lines: readonly Line[]) {`, `  const seqs: number[] = [];`, `  for (const line of lines) {`, `    seqs.unshift(line.seq);`, `  }`, `  return Math.max(...seqs);`, `}`), "Math.max("),
  "through an array spread": refused(code(`export function last(lines: readonly Line[], one: Line) {`, `  const all = [one, ...lines];`, `  return Math.max(...all.map(({ seq }) => seq));`, `}`), "Math.max("),
  "through the first branch of a conditional": refused(code(`export function copy(lines: readonly Line[], wanted: boolean, into: unknown[]) {`, `  const some = wanted ? lines : [];`, `  into.push(...some);`, `}`), "into.push("),
  "through the second branch of a conditional": refused(code(`export function copy(lines: readonly Line[], empty: boolean, into: unknown[]) {`, `  into.push(...(empty ? [] : lines));`, `}`), "into.push("),
  "through ??": refused(code(`export function copy(lines: readonly Line[], given: unknown[] | undefined, into: unknown[]) {`, `  into.push(...(given ?? lines));`, `}`), "into.push("),
  "through filter and toSorted": refused(code(`export function last(lines: readonly Line[]) {`, `  const merged = lines.filter(({ kind }) => kind === "merged").toSorted((a, b) => a.seq - b.seq);`, `  keep(...merged);`, `}`), "keep("),
  "cut by slice with one argument, or none": refused(code(`export function copy(lines: readonly Line[], into: Line[]) {`, `  into.push(...lines.slice(1));`, `  into.unshift(...lines.slice());`, `}`), "into.push(", "into.unshift("),
  "a list filled in a loop over one that a later loop fills from stored lines, beside a field": refused(code(`export function heard(into: Held) {`, `  const kept: number[] = [];`, `  const seqs: number[] = [];`, `  return {`, `    newest() {`, `      for (const seq of kept) seqs.push(seq);`, `      return Math.max(...seqs);`, `    },`, `    hear(lines: readonly Line[]) {`, `      for (const line of lines) {`, `        kept.push(line.seq);`, `        into.sessions.push(line.session);`, `      }`, `    },`, `  };`, `}`), "Math.max("),
  "a field filled by push in a loop over stored lines, spread directly as a member": refused(code(`export function worst(lines: readonly Line[], group: { totals: number[] }) {`, `  for (const line of lines) group.totals.push(line.seq);`, `  return Math.max(...group.totals);`, `}`), "Math.max("),
  "in a factory plugin's source": { ...refused(CATCH_UP, "Math.min("), file: "factory/plugins/voice/src/case.ts" },
};

const VALID = {
  "looped over, and reduced": inFile(code(`export function last(lines: readonly Line[], into: Line[]) {`, `  for (const line of lines) into.push(line);`, `  return lines.reduce((most, { seq }) => Math.max(most, seq), 0);`, `}`)),
  "spread into an array": inFile(code(`export const withOne = (lines: readonly Line[], one: Line) => [...lines, one];`)),
  "cut by slice(from, to)": inFile(code(`export function first(lines: readonly Line[], into: Line[]) {`, `  into.push(...lines.slice(0, 500));`, `  return Math.min(...lines.slice(0, 500).map(({ seq }) => seq));`, `}`)),
  "a list pushed in a loop over no stored data": inFile(code(`export function longest(paths: readonly string[]) {`, `  const sizes: number[] = [];`, `  for (const path of paths) sizes.push(path.length);`, `  return Math.max(...sizes);`, `}`)),
  "parameters of other types": inFile(code(`export const widest = (points: Point[], names: string[]) => Math.max(...points.map(({ x }) => x), ...names.map((name) => name.length));`)),
  "a field of another type": inFile(code(`export function copy(page: Page, into: string[]) {`, `  into.push(...page.lines);`, `}`)),
  "printed lines, untyped": inFile(code(`export const widest = (lines) => Math.max(...lines.map((line) => line.length));`, `export function tallest(printed) {`, `  const lines = printed.split("\\n");`, `  return Math.max(...lines.map((line) => line.length));`, `}`)),
  "another function's lines under the same name": inFile(code(`export function hear(lines: readonly Line[]) {`, `  for (const line of lines) keep(line);`, `}`, `export function widest(lines: string[]) {`, `  return Math.max(...lines.map((line) => line.length));`, `}`)),
  "a query's own rows": inFile(code(`export async function last(db) {`, `  const { rows } = await db.query("SELECT seq FROM line");`, `  return Math.max(...rows.map(({ seq }) => seq));`, `}`)),
  "a Map's set in a loop over stored lines": inFile(code(`export function last(lines: readonly Line[]) {`, `  const latest = new Map<string, number>();`, `  for (const line of lines) latest.set(line.session, line.seq);`, `  return Math.max(...latest.values());`, `}`)),
  "another list's element by number, after a fill under a computed key": inFile(code(`export function byKind(lines: readonly Line[], groups: Record<string, Line[]>, table: number[][]) {`, `  for (const line of lines) groups[line.kind].push(line);`, `  return Math.max(...table[0]);`, `}`)),
  "another list's element by string, after a fill under a computed key": inFile(code(`export function byKind(lines: readonly Line[], groups: Record<string, Line[]>, table: Record<string, number[]>) {`, `  for (const line of lines) groups[line.kind].push(line);`, `  return Math.max(...table["k"]);`, `}`)),
  "a field named as the variable a list was filled under": inFile(code(`export function ofKind(lines: readonly Line[], groups: Record<string, Line[]>, kind: string, box: { kind: number[] }) {`, `  for (const line of lines) groups[kind].push(line);`, `  return Math.max(...box.kind);`, `}`)),
  "an element under a variable named as a filled field": inFile(code(`export function row(lines: readonly Line[], group: Group, table: Record<string, number[]>, totals: string) {`, `  for (const line of lines) group.totals.push(line.seq);`, `  return Math.max(...table[totals]);`, `}`)),
  "a value destructured under a computed key held in a variable named as a filled field": inFile(code(`export function row(lines: readonly Line[], group: Group, table: Record<string, number[]>, totals: string) {`, `  for (const line of lines) group.totals.push(line.seq);`, `  const { [totals]: other } = table;`, `  return Math.max(...other);`, `}`)),
  "a test file": inFile(CATCH_UP, "packages/x/src/case.test.ts"),
};

test("8.69 · outside a test file, storytree/no-stored-list-spread reports, at the call's line, a call given a spread of a list read from the activity log or the library's changes, naming escape_d03847c62d91 and a loop or reduce; a loop, an array spread, slice(from, to) and a spread of any other list pass", () => {
  const cases = Object.entries({ ...VALID, ...INVALID });
  const results = oxlint.ruleHits(cases.map(([, { file, text }]) => ({ file, text })));
  assert.equal(results.length, cases.length);
  const reported = cases.map(([name], at) => [name, results[at]
    .filter(({ rule }) => rule === RULE)
    .map(({ line, message }) => ({ line, message }))
    .sort((a, b) => a.line - b.line)]);
  const expected = cases.map(([name, { text, calls }]) => [name, calls.map((needle) => ({ line: lineOf(text, needle), message: MESSAGE }))]);
  assert.deepEqual(Object.fromEntries(reported), Object.fromEntries(expected));
});
