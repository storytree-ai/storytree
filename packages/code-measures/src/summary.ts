import { VerbRefusal } from "@storytree/library/verbs";

import { STATISTICS, type Statistic } from "./kind.js";
import { laneLine, number, plural, xmr, type Beside, type LaneCost, type Limits, type MeasureDefinition, type Reads, type SeriesReading, type Window } from "./over-time.js";
import type { MeasureReadingsDb } from "./readings.js";

export const DOOR_HEADLINE: readonly Statistic[] = ["latest", "median", "iqr"];
export const MOST_DAYS = 90;
export const DEFAULT_LIMIT = 30;
export const MOST_LIMIT = 200;
const MOST_TARGETS = 20;

export interface Row extends SeriesReading {
  readonly story: string;
  readonly measure: string;
  readonly version: number;
  readonly machine: string;
  readonly unit: string;
}

export async function readingsIn(db: MeasureReadingsDb, of: Window & { readonly project: string }): Promise<Row[]> {
  const { rows } = await db.query<Omit<Row, "committed" | "detail"> & { committed: Date; detail: string | null }>(
    `SELECT story, measure, version, machine, unit, commit, committed, value, runs, spread, detail
      FROM measure_readings
      WHERE project = $1 AND (committed AT TIME ZONE 'UTC')::date BETWEEN $2::date AND $3::date
      ORDER BY committed, commit`,
    [of.project, of.from, of.to],
  );
  return rows.map(({ detail, ...row }) => ({ ...row, committed: row.committed.toISOString(), ...(detail === null ? {} : { detail }) }));
}

export interface Stats {
  latest?: { value: number; committed: string; runs: number; detail?: string };
  median?: number;
  iqr?: [number, number];
  mean?: number;
  min?: number;
  max?: number;
  p10?: number;
  p25?: number;
  p75?: number;
  p90?: number;
}

function quantile(sorted: readonly number[], share: number): number {
  const at = (sorted.length - 1) * share;
  const below = Math.floor(at);
  return sorted[below]! + (sorted[Math.ceil(at)]! - sorted[below]!) * (at - below);
}

type Quantile = "median" | "p10" | "p25" | "p75" | "p90";

function quantileOf(key: Quantile, share: number, label: string): { read(rows: readonly Row[], sorted: readonly number[]): Stats; say(stats: Stats): string } {
  return { read: (_rows, sorted) => ({ [key]: quantile(sorted, share) }), say: (stats) => `${label} ${number(stats[key]!)}` };
}

const STATISTIC: Record<Statistic, { read(rows: readonly Row[], sorted: readonly number[]): Stats; say(stats: Stats): string }> = {
  latest: {
    read: (rows) => {
      const { value, committed, runs, detail } = rows[rows.length - 1]!;
      return { latest: { value, committed, runs, ...(detail === undefined ? {} : { detail }) } };
    },
    say: ({ latest }) => `latest ${number(latest!.value)} on ${latest!.committed.slice(0, 10)}${latest!.runs > 1 ? ` (${plural(latest!.runs, "run")})` : ""}${latest!.detail === undefined ? "" : ` (${latest!.detail})`}`,
  },
  median: quantileOf("median", 0.5, "median"),
  iqr: {
    read: (_rows, sorted) => ({ iqr: [quantile(sorted, 0.25), quantile(sorted, 0.75)] }),
    say: ({ iqr }) => `interquartile range ${number(iqr![0])} to ${number(iqr![1])}`,
  },
  mean: { read: (_rows, sorted) => ({ mean: sorted.reduce((sum, value) => sum + value, 0) / sorted.length }), say: ({ mean }) => `mean ${number(mean!)}` },
  min: { read: (_rows, sorted) => ({ min: sorted[0]! }), say: ({ min }) => `lowest ${number(min!)}` },
  max: { read: (_rows, sorted) => ({ max: sorted[sorted.length - 1]! }), say: ({ max }) => `highest ${number(max!)}` },
  p10: quantileOf("p10", 0.1, "10th percentile"),
  p25: quantileOf("p25", 0.25, "25th percentile"),
  p75: quantileOf("p75", 0.75, "75th percentile"),
  p90: quantileOf("p90", 0.9, "90th percentile"),
};

export interface Summary {
  readonly measure: string;
  readonly title: string;
  readonly story: string;
  readonly base?: true;
  readonly version: number;
  readonly machine: string;
  readonly unit: string;
  readonly better: string;
  readonly held: number;
  readonly stats: Stats;
  readonly trend?: { readonly reads: Reads; readonly limits?: Limits };
  readonly earlier: readonly { readonly version: number; readonly readings: number }[];
  readonly mismatches: readonly { readonly unit: string; readonly readings: number }[];
  readonly last?: string;
  readonly beside?: Beside;
  readonly readings?: readonly SeriesReading[];
  readonly more?: number;
}

export interface Reading {
  readonly db: MeasureReadingsDb;
  readonly project: string;
  readonly window: Window;
  readonly rows: readonly Row[];
  readonly records: readonly MeasureDefinition[];
  readonly stat?: readonly Statistic[];
  readonly besides?: Readonly<Record<string, string>>;
  readonly limit?: number;
}

function tally<K extends string | number>(rows: readonly Row[], key: (row: Row) => K): [K, number][] {
  const counts = new Map<K, number>();
  for (const row of rows) counts.set(key(row), (counts.get(key(row)) ?? 0) + 1);
  return [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

async function lastBefore(read: Reading, of: { story: string; measure: string; version: number; machine: string; unit: string }): Promise<string | undefined> {
  const { rows } = await read.db.query<{ committed: Date | null }>(
    `SELECT max(committed) AS committed FROM measure_readings
      WHERE project = $1 AND story = $2 AND measure = $3 AND version = $4 AND machine = $5 AND unit = $6
        AND (committed AT TIME ZONE 'UTC')::date < $7::date`,
    [read.project, of.story, of.measure, of.version, of.machine, of.unit, read.window.from],
  );
  return rows[0]?.committed?.toISOString();
}

function besideOf(read: Reading, measure: string, story: string, machine: string): Beside {
  const title = String(read.records.find(({ id }) => id === measure)?.fields["title"] ?? measure);
  const found = read.rows.filter((row) => row.story === story && row.measure === measure && row.machine === machine).pop();
  return { measure, title, ...(found === undefined ? {} : { latest: found.value, unit: found.unit }) };
}

export async function summarise(read: Reading, { id, fields }: MeasureDefinition, story: string): Promise<Summary[]> {
  const own = read.rows.filter((row) => row.story === story && row.measure === id);
  const version = Number(fields["version"]);
  const unit = String(fields["unit"]);
  const machines = own.length === 0 ? [String(fields["machine"])] : [...new Set(own.map(({ machine }) => machine))].sort();
  const names = read.stat ?? (Array.isArray(fields["headline"]) ? (fields["headline"] as Statistic[]) : DOOR_HEADLINE);
  const beside = read.besides?.[id];
  return Promise.all(machines.map(async (machine) => {
    const here = own.filter((row) => row.machine === machine);
    const counted = here.filter((row) => row.version === version && row.unit === unit);
    const sorted = counted.map(({ value }) => value).sort((a, b) => a - b);
    const stats = counted.length === 0 ? {} : Object.assign({}, ...names.map((name) => STATISTIC[name].read(counted, sorted))) as Stats;
    const { reads, limits } = counted.length === 0 ? { reads: undefined, limits: undefined } : xmr(counted.map(({ value }) => value));
    const last = counted.length === 0 ? await lastBefore(read, { story, measure: id, version, machine, unit }) : undefined;
    const page = read.limit === undefined ? undefined : counted.slice().reverse().slice(0, read.limit);
    return {
      measure: id,
      title: String(fields["title"] ?? id),
      story,
      ...(fields["base"] === true ? { base: true as const } : {}),
      version,
      machine,
      unit,
      better: String(fields["better"]),
      held: counted.length,
      stats,
      ...(reads === undefined ? {} : { trend: { reads, ...(limits === undefined ? {} : { limits }) } }),
      earlier: tally(here.filter((row) => row.version < version), (row) => row.version).map(([earlier, readings]) => ({ version: earlier, readings })),
      mismatches: tally(here.filter((row) => row.version === version && row.unit !== unit), (row) => row.unit).map(([other, readings]) => ({ unit: other, readings })),
      ...(last === undefined ? {} : { last }),
      ...(beside === undefined ? {} : { beside: besideOf(read, beside, story, machine) }),
      ...(page === undefined ? {} : { readings: page.map(({ commit, committed, value, runs, spread, detail }) => ({ commit, committed, value, runs, spread, ...(detail === undefined ? {} : { detail }) })), more: counted.length - page.length }),
    };
  }));
}

export function summaryLines(one: Summary, titles: ReadonlyMap<string, string>, window: Window): string[] {
  const lines = [`${one.title} (${titles.get(one.story) ?? one.story}, version ${one.version}, ${one.unit}, ${one.better} is better) on ${one.machine}`];
  if (one.held === 0) lines.push(`  ${one.last === undefined ? "no readings yet" : `no readings in the window, the last on ${one.last.slice(0, 10)}`}`);
  else {
    const limits = one.trend?.limits === undefined ? "" : ` (limits ${number(one.trend.limits.lower)} to ${number(one.trend.limits.upper)} around ${number(one.trend.limits.centre)})`;
    lines.push(`  ${(Object.keys(one.stats) as Statistic[]).map((name) => STATISTIC[name].say(one.stats)).join("; ")}`, `  trend: ${one.trend!.reads}${limits}`, `  ${plural(one.held, "reading")} held`);
  }
  if (one.earlier.length > 0) lines.push(`  earlier versions, not counted: ${one.earlier.map(({ version, readings }) => `version ${version} (${plural(readings, "reading")})`).join(", ")}`);
  if (one.mismatches.length > 0) lines.push(`  mismatched units, not counted: ${one.mismatches.map(({ unit, readings }) => `${unit} (${plural(readings, "reading")})`).join(", ")}`);
  if (one.readings !== undefined && one.readings.length > 0) {
    lines.push("  readings, newest first:", ...one.readings.map(({ committed, value, runs, spread, detail }) => `    ${committed.slice(0, 10)}  ${number(value)}${runs > 1 ? ` (${plural(runs, "run")}, spread ${spread === null ? "none" : number(spread)})` : ""}${detail === undefined ? "" : ` (${detail})`}`));
    lines.push(`  ${number(one.more!)} more in the window, ${window.from} to ${window.to}`);
  }
  if (one.beside !== undefined) lines.push(one.beside.latest === undefined ? `  beside ${one.beside.title}: no readings` : `  beside ${one.beside.title} ${number(one.beside.latest)} ${one.beside.unit}`);
  return lines;
}

export interface Asked {
  readonly days: number;
  readonly raw: boolean;
  readonly limit: number;
  readonly stat?: readonly Statistic[];
}

export function asked(input: { days?: number; raw?: boolean; limit?: number; stat?: string }): Asked {
  const days = input.days ?? 30;
  if (days < 1 || days > MOST_DAYS) throw new VerbRefusal(`--days ${days} is outside 1 to ${MOST_DAYS}: a window holds at least one and at most ${MOST_DAYS} committed days.`, { misuse: true });
  if (input.limit !== undefined && input.raw !== true) throw new VerbRefusal("--limit says how many readings --raw lists: give --raw with it.", { misuse: true });
  const limit = input.limit ?? DEFAULT_LIMIT;
  if (limit < 1 || limit > MOST_LIMIT) throw new VerbRefusal(`--limit ${limit} is outside 1 to ${MOST_LIMIT}.`, { misuse: true });
  const names = input.stat?.split(",").map((name) => name.trim());
  const unknown = names?.filter((name) => !(STATISTICS as readonly string[]).includes(name));
  if (unknown !== undefined && unknown.length > 0) throw new VerbRefusal(`--stat names ${unknown.map((name) => `"${name}"`).join(", ")}, which is not a statistic: give ${STATISTICS.join(", ")}.`, { misuse: true });
  return { days, raw: input.raw === true, limit, ...(names === undefined ? {} : { stat: [...new Set(names as Statistic[])] }) };
}

interface Door {
  readonly library: { list(kind: string): Promise<readonly { id: string; fields: unknown }[]> };
  readonly records: readonly MeasureDefinition[];
  readonly stories: readonly { id: string; title: string }[];
  readonly rows: readonly Row[];
}

interface Target {
  readonly record: MeasureDefinition;
  readonly story: string;
}

export async function targetsOf({ words, of }: { words: readonly string[]; of?: string }, { library, records, stories, rows }: Door): Promise<Target[]> {
  const titleOf = ({ fields }: MeasureDefinition): string => String(fields["title"] ?? "").toLowerCase();
  const holds = (record: MeasureDefinition): boolean => words.every((word) => titleOf(record).includes(word.toLowerCase()));
  const isBase = ({ fields }: MeasureDefinition): boolean => fields["base"] === true;
  const read = (record: MeasureDefinition): Target[] => {
    if (!isBase(record)) return [{ record, story: String(record.fields["story"]) }];
    const titles = new Map(stories.map(({ id, title }) => [id, title]));
    const of = [...new Set(rows.filter(({ measure }) => measure === record.id).map(({ story }) => story))].sort((a, b) => (titles.get(a) ?? a).localeCompare(titles.get(b) ?? b));
    return (of.length === 0 ? [String(record.fields["story"])] : of).map((story) => ({ record, story }));
  };
  if (of === undefined) return records.filter(words.length === 0 ? ({ fields }) => fields["factoryHealth"] === true : holds).flatMap(read);
  const measure = records.find(({ id }) => id === of);
  if (measure !== undefined) return read(measure);
  const story = stories.find(({ id, title }) => id === of || title === of);
  if (story !== undefined) {
    return records.filter((record) => holds(record) && (isBase(record) ? words.length > 0 : record.fields["story"] === story.id)).map((record) => ({ record, story: story.id }));
  }
  if ((await library.list("capability")).some(({ id }) => id === of)) {
    return records.filter((record) => holds(record) && Array.isArray(record.fields["links"]) && record.fields["links"].includes(of)).flatMap(read);
  }
  throw new VerbRefusal(`Nothing in the plan is "${of}": name a story by its id or exact title, a capability or a measure by its id.`, { misuse: true });
}

export async function measureAnswer(
  input: { words: readonly string[]; of?: string; asked: Asked; json: boolean },
  window: Window,
  context: { readonly library: Door["library"]; readonly project: string; readonly db: MeasureReadingsDb; readonly records: readonly MeasureDefinition[]; readonly stories: readonly { id: string; title: string }[] },
): Promise<{ text: string; raw?: true }> {
  const rows = await readingsIn(context.db, { project: context.project, ...window });
  const targets = await targetsOf(input, { library: context.library, records: context.records, stories: context.stories, rows });
  if (targets.length > MOST_TARGETS) throw new VerbRefusal(`This reads ${targets.length} measures, and a call reads at most ${MOST_TARGETS}: narrow it with --of a story, or with more words.`, { misuse: true });
  const read: Reading = { db: context.db, project: context.project, window, rows, records: context.records, ...(input.asked.stat === undefined ? {} : { stat: input.asked.stat }), ...(input.asked.raw ? { limit: input.asked.limit } : {}) };
  const summaries = (await Promise.all(targets.map(({ record, story }) => summarise(read, record, story)))).flat();
  if (input.json) return { text: JSON.stringify({ window, summaries }, null, 2), raw: true };
  const titles = new Map(context.stories.map(({ id, title }) => [id, title]));
  const head = `Measure summaries, readings committed ${window.from} to ${window.to} (report only).`;
  if (summaries.length === 0) return { text: `${head}\nNo measure is marked factory health: mark one with \`storytree library edit <measure> --factoryHealth true\`, or name measures with --of or words.` };
  const closing = input.asked.raw ? [] : ["", "Add --raw to list the readings behind each summary."];
  return { text: [head, ...summaries.flatMap((one) => ["", ...summaryLines(one, titles, window)]), ...closing].join("\n") };
}

export interface StorySummaries {
  readonly id: string;
  readonly title: string;
  readonly measures: readonly Summary[];
  readonly lane?: LaneCost;
}

export async function storySummaries(read: Reading, input: { stories: readonly { id: string; title: string }[]; lanes: readonly LaneCost[] }): Promise<StorySummaries[]> {
  const base = read.records.filter(({ fields }) => fields["base"] === true);
  return Promise.all(input.stories.map(async ({ id, title }) => {
    const own = read.records.filter(({ fields }) => fields["base"] !== true && fields["story"] === id);
    const measures = (await Promise.all([...base, ...own].map((record) => summarise(read, record, id)))).flat();
    const lane = input.lanes.find((one) => one.id === id);
    return { id, title, measures, ...(lane === undefined ? {} : { lane }) };
  }));
}

export function storySummariesText(window: Window, stories: readonly StorySummaries[]): string {
  const head = `Measures over time per story, readings committed ${window.from} to ${window.to} (report only: each measure summarised; --raw lists its readings).`;
  if (stories.length === 0) return `${head}\nNo story in the plan.`;
  const titles = new Map(stories.map(({ id, title }) => [id, title]));
  return [head, ...stories.flatMap((story) => ["", `${story.title} (${story.id})`, ...story.measures.flatMap((one) => summaryLines(one, titles, window).map((line) => `  ${line}`)), laneLine(story.lane)])].join("\n");
}
