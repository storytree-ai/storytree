// Capability 4 · Measures over time per story
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { test, type TestContext } from "node:test";

import { connect, useStoryKinds, type Library, type Storytree } from "@storytree/library";
import { mounted, VerbRefusal, type DoorWords, type Verb, type VerbContext, type VerbInputs } from "@storytree/library/verbs";
import { forgetProjectActivity, openActivityLog, type ActivityLog } from "@storytree/session-management";
import { removeTemp } from "@storytree/test-waits";

import * as codeMeasures from "./index.js";
import { measureKinds } from "./kind.js";
import { CODE_MEASURES_FAMILIES } from "./verbs.js";

useStoryKinds(measureKinds);

interface ReadingsDb {
  query(text: string, values?: unknown[]): Promise<{ rows: object[] }>;
}

interface ReadingRow {
  readonly project: string;
  readonly story: string;
  readonly measure: string;
  readonly version: number;
  readonly value: number;
  readonly unit: string;
  readonly commit: string;
  readonly committed: string;
  readonly machine: string;
  readonly runs: number;
  readonly spread: number | null;
  readonly readAt: string;
}

interface ReadingsSeam {
  measureReadingsPool(server: Pick<Storytree, "ownDatabase">): Promise<ReadingsDb>;
  writeReadings(db: ReadingsDb, rows: readonly ReadingRow[]): Promise<void>;
}

interface Summary {
  readonly measure: string;
  readonly title: string;
  readonly story: string;
  readonly base?: true;
  readonly version: number;
  readonly machine: string;
  readonly unit: string;
  readonly better: string;
  readonly held: number;
  readonly stats: Record<string, unknown> & { latest?: { value: number; committed: string; runs: number } };
  readonly trend?: { reads: string; limits?: { centre: number; lower: number; upper: number } };
  readonly earlier: readonly { version: number; readings: number }[];
  readonly mismatches: readonly { unit: string; readings: number }[];
  readonly last?: string;
  readonly readings?: readonly { commit: string; committed: string; value: number; runs: number; spread: number | null }[];
  readonly more?: number;
}

interface Answer {
  readonly window: { from: string; to: string };
  readonly summaries: readonly Summary[];
}

const seam = codeMeasures as unknown as ReadingsSeam;
const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
const TO = "2026-11-30";

interface Seeded {
  readonly id: string;
  readonly fields: Record<string, unknown>;
}

interface World {
  readonly storytree: Storytree;
  readonly library: Library;
  readonly db: ReadingsDb;
  readonly context: VerbContext & { readonly log: ActivityLog };
  readonly project: string;
  readonly alpha: string;
  readonly beta: string;
  readonly seed: (records: readonly Seeded[]) => VerbContext;
}

function withMeasures(library: Library, records: readonly Seeded[]): Library {
  return new Proxy(library, {
    get(target, key) {
      const value = Reflect.get(target, key) as unknown;
      if (key === "list") {
        return async (kind: string, ...rest: unknown[]) =>
          kind === "measure" ? records : (value as (...args: unknown[]) => unknown).call(target, kind, ...rest);
      }
      if (key === "get") {
        return async (id: string, ...rest: unknown[]) => {
          const found = records.find((record) => record.id === id);
          return found === undefined ? (value as (...args: unknown[]) => unknown).call(target, id, ...rest) : { id, type: "measure", fields: found.fields };
        };
      }
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

async function world(t: TestContext): Promise<World> {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const project = `t-${randomBytes(4).toString("hex")}`;
  const library = await storytree.openProject(project);
  const log = await openActivityLog(storytree);
  const db = await seam.measureReadingsPool(storytree);
  const folder = mkdtempSync(path.join(tmpdir(), "measure-door-"));
  t.after(async () => {
    try {
      await log.close();
      await db.query("DELETE FROM measure_readings WHERE project = $1", [project]);
      await forgetProjectActivity(storytree, project);
      await storytree.dropProject(project);
      await removeTemp(folder);
    } finally {
      await storytree.close();
    }
  });
  const alpha = (await library.addStory({ title: "Alpha tools" })).id;
  const beta = (await library.addStory({ title: "Beta kit" })).id;
  const context = { folder, project, session: "s", library, server: storytree, log };
  return { storytree, library, db, context, project, alpha, beta, seed: (records) => ({ ...context, library: withMeasures(library, records) }) };
}

function doorVerb(): Verb<VerbInputs, VerbContext> {
  const family = CODE_MEASURES_FAMILIES.find((one) => one.name === "measure");
  assert.ok(family?.bare !== undefined && mounted(family.bare.command) && family.bare.command.name === "measure", "Code measures has a measure family with the bare measure verb");
  return family.bare as Verb<VerbInputs, VerbContext>;
}

async function ask(context: VerbContext, inputs: Record<string, unknown>): Promise<Answer> {
  return JSON.parse((await doorVerb().act({ json: true, to: TO, ...inputs }, context, WORDS)).text) as Answer;
}

async function say(context: VerbContext, inputs: Record<string, unknown>): Promise<string> {
  return (await doorVerb().act({ json: false, to: TO, ...inputs }, context, WORDS)).text;
}

async function refusal(context: VerbContext, inputs: Record<string, unknown>): Promise<VerbRefusal> {
  let caught: unknown;
  try {
    await doorVerb().act({ json: true, to: TO, ...inputs }, context, WORDS);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof VerbRefusal, `refused: ${JSON.stringify(inputs)}`);
  return caught;
}

function record(title: string, story: string, more: Record<string, unknown> = {}): Record<string, unknown> {
  return { title, description: `${title}, for the door test`, story, reads: title.toLowerCase(), unit: "s", better: "lower", howRead: "from the readings", machine: "mint", runs: 1, version: 1, ...more };
}

let sequence = 0;
const idOf = (): string => `measure_${(++sequence).toString(16).padStart(12, "0")}`;

const at = (day: number, hour = 12): string => new Date(Date.UTC(2026, 10, day, hour)).toISOString();

function readings(project: string, story: string, measure: string, values: readonly number[], more: Partial<ReadingRow> & { firstDay?: number } = {}): ReadingRow[] {
  const { firstDay = 2, ...rest } = more;
  return values.map((value, index) => ({
    project, story, measure, version: 1, value, unit: "s", commit: `${measure}${story}${rest.machine ?? "mint"}${rest.version ?? 1}${rest.unit ?? "s"}${index}`.slice(-40).padStart(40, "0"),
    committed: at(firstDay + index), machine: "mint", runs: 1, spread: null, readAt: "2026-11-30T06:00:00.000Z", ...rest,
  }));
}

const QUEUE_VALUES = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110];
const FRAME_VALUES = [100, 101, 100, 102, 101, 110];

test("4.6 · storytree measure summarises a measure by the statistics its record names as its headline, a measure naming none by the door's latest, median and interquartile range, always beside the XmR trend and the readings held, and any other statistic only when --stat names it", async (t) => {
  const { db, project, alpha, seed } = await world(t);
  const queue = idOf();
  const frames = idOf();
  const context = seed([
    { id: queue, fields: record("Merge queue time", alpha, { headline: ["median", "p90"] }) },
    { id: frames, fields: record("Frames drawn", alpha, { unit: "fps" }) },
  ]);
  await seam.writeReadings(db, [
    ...readings(project, alpha, queue, QUEUE_VALUES, { runs: 3 }),
    ...readings(project, alpha, frames, FRAME_VALUES, { runs: 4, unit: "fps" }),
  ]);

  const named = await ask(context, { of: queue });
  assert.deepEqual(named.window, { from: "2026-11-01", to: TO });
  assert.equal(named.summaries.length, 1);
  const one = named.summaries[0]!;
  assert.deepEqual([one.measure, one.title, one.story, one.version, one.machine, one.unit, one.better, one.held], [queue, "Merge queue time", alpha, 1, "mint", "s", "lower", 11]);
  assert.deepEqual(one.stats, { median: 60, p90: 100 }, "the headline's statistics, by linear interpolation between closest ranks, and no others");
  assert.equal(one.trend?.reads, "shifted up", "the trend is always beside the headline");
  assert.ok(one.trend?.limits !== undefined && Math.abs(one.trend.limits.centre - 55) < 1e-9 && Math.abs(one.trend.limits.upper - 81.6) < 1e-9 && Math.abs(one.trend.limits.lower - 28.4) < 1e-9, `limits ${JSON.stringify(one.trend?.limits)}`);

  const door = (await ask(context, { of: frames })).summaries[0]!;
  assert.deepEqual(Object.keys(door.stats).sort(), ["iqr", "latest", "median"], "a measure naming no headline gets the door's");
  assert.deepEqual([door.stats.latest?.value, door.stats.latest?.committed.slice(0, 10), door.stats.latest?.runs], [110, "2026-11-07", 4], "the latest reading with its date and runs");
  assert.equal(door.stats.median, 101);
  assert.deepEqual(door.stats.iqr, [100.25, 101.75]);
  assert.deepEqual([door.trend?.reads, door.held], ["shifted up", 6]);

  const asked = (await ask(context, { of: queue, stat: "mean,min" })).summaries[0]!;
  assert.deepEqual(asked.stats, { mean: 60, min: 10 }, "--stat replaces the headline");
  assert.deepEqual([asked.trend?.reads, asked.held], ["shifted up", 11], "and the trend and the readings held stay");
  assert.deepEqual((await ask(context, { of: queue, stat: "p10,p25,p75,p90,max" })).summaries[0]!.stats, { p10: 20, p25: 35, p75: 85, p90: 100, max: 110 });
  assert.equal((await refusal(context, { of: queue, stat: "median,p95" })).misuse, true, "an unknown statistic is a misuse");

  const text = await say(context, { of: frames });
  assert.match(text, /Frames drawn \(Alpha tools, version 1, fps, lower is better\) on mint/);
  assert.match(text, /latest 110 on 2026-11-07 \(4 runs\); median 101; interquartile range 100\.25 to 101\.75/);
  assert.match(text, /trend:[^\n]*shifted up/);
  assert.match(text, /6 readings held/);
  const headline = await say(context, { of: queue });
  assert.match(headline, /median 60; [^\n]*100/);
  assert.doesNotMatch(headline, /latest \d|interquartile/i, "only the headline's statistics");
  assert.match(headline, /trend:[^\n]*shifted up/);
  assert.match(headline, /11 readings held/);
});

test("4.7 · storytree measure with no argument summarises the factory health measures, --of a story its own measures (with words, also the base ones read of it whose titles hold them), --of a capability the measures linking it, --of a measure id that measure, and words alone the measures whose titles hold every word; an unknown --of is refused", async (t) => {
  const { library, db, project, alpha, beta, seed } = await world(t);
  const capability = (await library.addCapability({ title: "Beta cap", story: beta })).id;
  const [queue, tests, timing, reach, depth] = [idOf(), idOf(), idOf(), idOf(), idOf()] as const;
  const context = seed([
    { id: queue, fields: record("Merge queue time", alpha, { factoryHealth: true }) },
    { id: tests, fields: record("Test count", alpha, { base: true, factoryHealth: true, unit: "tests" }) },
    { id: timing, fields: record("Alpha timing", alpha, { unit: "ms" }) },
    { id: reach, fields: record("Beta reach", beta, { unit: "files" }) },
    { id: depth, fields: record("Queue depth", beta, { unit: "n", links: [capability] }) },
  ]);
  await seam.writeReadings(db, [
    ...readings(project, alpha, queue, [5, 6, 7]),
    ...readings(project, alpha, tests, [1, 2, 3], { unit: "tests" }),
    ...readings(project, beta, tests, [4, 5, 6], { unit: "tests" }),
    ...readings(project, alpha, timing, [7, 8, 9], { unit: "ms" }),
    ...readings(project, beta, reach, [1, 1, 1], { unit: "files" }),
    ...readings(project, beta, depth, [2, 3, 4], { unit: "n" }),
  ]);
  const targets = async (inputs: Record<string, unknown>): Promise<string[]> => (await ask(context, inputs)).summaries.map((one) => `${one.measure}@${one.story}`).sort();
  const pairs = (...of: [string, string][]): string[] => of.map(([measure, story]) => `${measure}@${story}`).sort();

  assert.deepEqual(await targets({}), pairs([queue, alpha], [tests, alpha], [tests, beta]), "no argument: the factory health measures, a base one once per story read");
  assert.deepEqual(await targets({ of: alpha }), pairs([queue, alpha], [timing, alpha]), "--of a story by id: its own measures, not the base ones");
  assert.deepEqual(await targets({ of: "Alpha tools" }), pairs([queue, alpha], [timing, alpha]), "--of a story by exact title");
  assert.deepEqual(await targets({ of: alpha, words: ["COUNT"] }), pairs([tests, alpha]), "with words, the base ones read of that story whose titles hold them, whatever the case");
  assert.deepEqual(await targets({ of: beta, words: ["count"] }), pairs([tests, beta]));
  assert.deepEqual(await targets({ of: alpha, words: ["timing"] }), pairs([timing, alpha]), "words narrow the story's own measures");
  assert.deepEqual(await targets({ of: beta }), pairs([reach, beta], [depth, beta]));
  assert.deepEqual(await targets({ of: capability }), pairs([depth, beta]), "--of a capability: the measures whose records link it");
  assert.deepEqual(await targets({ of: tests }), pairs([tests, alpha], [tests, beta]), "--of a base measure: one per story it has readings of");
  assert.deepEqual(await targets({ of: queue }), pairs([queue, alpha]), "--of a measure id: that measure");
  assert.deepEqual(await targets({ words: ["queue"] }), pairs([queue, alpha], [depth, beta]), "words alone: every title holding the word, case aside");
  assert.deepEqual(await targets({ words: ["merge", "QUEUE"] }), pairs([queue, alpha]), "every word, not any");
  assert.deepEqual(await targets({ words: ["test"] }), pairs([tests, alpha], [tests, beta]));

  const unknown = await refusal(context, { of: "Nothing of this name" });
  assert.equal(unknown.misuse, true, "an --of naming nothing known is a misuse");
  assert.match(unknown.message, /Nothing of this name/);

  const text = await say(context, {});
  assert.match(text, /Merge queue time \(Alpha tools,/);
  assert.match(text, /Test count \(Alpha tools,/);
  assert.match(text, /Test count \(Beta kit,/);
  assert.doesNotMatch(text, /Alpha timing|Beta reach|Queue depth/);
});

test("4.7 · storytree measure with no measure marked factory health says none is marked and how to mark one, and its JSON holds no summary", async (t) => {
  const { alpha, seed } = await world(t);
  const context = seed([{ id: idOf(), fields: record("Alpha timing", alpha) }]);
  const text = await say(context, {});
  assert.match(text, /no measure is marked factory health/i);
  assert.match(text, /library edit <measure> --factoryHealth true/);
  assert.deepEqual((await ask(context, {})).summaries, []);
});

test("4.7 · storytree measure reads at most 20 measures in a call, a base measure counted once per story it has readings of, and refuses more naming their count and a hint to narrow", async (t) => {
  const { library, db, project, seed } = await world(t);
  const wide = idOf();
  const stories: string[] = [];
  for (let n = 0; n < 21; n += 1) stories.push((await library.addStory({ title: `Wide story ${n}` })).id);
  const context = seed([{ id: wide, fields: record("Wide read", stories[0]!, { base: true }) }]);
  await seam.writeReadings(db, stories.slice(0, 20).flatMap((story) => readings(project, story, wide, [1, 2, 3])));
  assert.equal((await ask(context, { words: ["wide"] })).summaries.length, 20, "twenty is read");

  await seam.writeReadings(db, readings(project, stories[20]!, wide, [1, 2, 3]));
  const refused = await refusal(context, { words: ["wide"] });
  assert.match(refused.message, /\b21\b/, "the count");
  assert.match(refused.message, /narrow/i, "the hint");
  assert.equal((await ask(context, { of: stories[3]!, words: ["wide"] })).summaries.length, 1, "narrowed to one story it reads");
});

test("4.8 · storytree measure's default answer holds no reading series in text or JSON, reads the 30 committed days ending at --to unless --days says, and refuses --days above 90 or below 1", async (t) => {
  const { db, project, alpha, seed } = await world(t);
  const queue = idOf();
  const context = seed([{ id: queue, fields: record("Merge queue time", alpha) }]);
  await seam.writeReadings(db, [
    ...readings(project, alpha, queue, [1], { firstDay: 1 }).map((row) => ({ ...row, committed: "2026-10-20T12:00:00.000Z", commit: "old".padEnd(40, "0") })),
    ...readings(project, alpha, queue, [2, 3, 4], { firstDay: 24 }),
    { ...readings(project, alpha, queue, [99])[0]!, committed: "2026-12-01T00:30:00.000Z", commit: "late".padEnd(40, "0") },
    { ...readings(project, alpha, queue, [98])[0]!, committed: "2026-11-30T23:30:00.000Z", commit: "edge".padEnd(40, "0") },
  ]);

  const month = await ask(context, { of: queue });
  assert.deepEqual(month.window, { from: "2026-11-01", to: TO });
  assert.equal(month.summaries[0]!.held, 4, "the three of the month and the one at the end of the last day, not the one before or after");
  assert.equal(Object.hasOwn(month.summaries[0]!, "readings"), false, "no reading series in the JSON");
  assert.doesNotMatch(JSON.stringify(month), /"commit"|"spread"/);

  const week = await ask(context, { of: queue, days: 7 });
  assert.deepEqual(week.window, { from: "2026-11-24", to: TO }, "the 7 committed days ending at --to");
  assert.equal(week.summaries[0]!.held, 4);
  const short = await ask(context, { of: queue, days: 6 });
  assert.deepEqual(short.window, { from: "2026-11-25", to: TO });
  assert.equal(short.summaries[0]!.held, 3, "a reading on the first day outside the window is not held");
  assert.deepEqual((await ask(context, { of: queue, days: 90 })).window, { from: "2026-09-02", to: TO });
  assert.equal((await ask(context, { of: queue, days: 90 })).summaries[0]!.held, 5, "the 90-day window holds the October reading too");

  for (const days of [91, 0]) assert.equal((await refusal(context, { of: queue, days })).misuse, true, `--days ${days} is a misuse`);

  const text = await say(context, { of: queue, days: 7 });
  assert.match(text, /2026-11-24 to 2026-11-30/, "one head line names the window");
  assert.doesNotMatch(text, /2026-11-2[5-8]|[0-9a-f]{40}/, "none of the other readings' dates or commits");
  assert.match(text, /--raw/, "a closing line says where the readings are");

  const today = new Date().toISOString().slice(0, 10);
  const untilNow = JSON.parse((await doorVerb().act({ json: true, of: queue }, context, WORDS)).text) as Answer;
  assert.deepEqual(untilNow.window, { from: new Date(Date.parse(`${today}T00:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10), to: today }, "the 30 days ending today unless given");
});

test("4.9 · storytree measure --raw lists each measure's readings newest first, 30 unless --limit says, with how many more the window holds and the window, refuses --limit above 200 or below 1 or without --raw, and bounds its JSON the same", async (t) => {
  const { db, project, alpha, seed } = await world(t);
  const queue = idOf();
  const context = seed([{ id: queue, fields: record("Merge queue time", alpha) }]);
  const values = Array.from({ length: 35 }, (_, n) => n + 1);
  await seam.writeReadings(db, readings(project, alpha, queue, values, { firstDay: 1, runs: 2, spread: 0.5 }));
  const wide = { of: queue, days: 90, to: "2026-12-31" };

  const raw = (await ask(context, { ...wide, raw: true })).summaries[0]!;
  assert.deepEqual(raw.readings?.map(({ value }) => value), values.slice(5).reverse(), "30, newest first");
  assert.deepEqual(raw.readings?.[0], { commit: raw.readings?.[0]?.commit, committed: at(35), value: 35, runs: 2, spread: 0.5 });
  assert.equal(raw.more, 5);
  assert.equal(raw.held, 35, "the readings held are the window's, not the page's");
  assert.equal(raw.stats.median, 18);

  const few = (await ask(context, { ...wide, raw: true, limit: 10 })).summaries[0]!;
  assert.deepEqual(few.readings?.map(({ value }) => value), values.slice(25).reverse());
  assert.equal(few.more, 25);
  assert.equal((await ask(context, { ...wide, raw: true, limit: 200 })).summaries[0]!.more, 0);
  assert.equal((await ask(context, { ...wide, raw: true, limit: 200 })).summaries[0]!.readings?.length, 35);

  for (const limit of [201, 0]) assert.equal((await refusal(context, { ...wide, raw: true, limit })).misuse, true, `--limit ${limit} is a misuse`);
  assert.equal((await refusal(context, { ...wide, limit: 10 })).misuse, true, "--limit without --raw is a misuse");

  const text = await say(context, { ...wide, raw: true });
  assert.match(text, /\b5 more\b/);
  const newest = text.split("\n").find((one) => one.trimStart().startsWith("2026-12-05"))!;
  assert.match(newest, /\b35\b/, "a listed reading's value");
  assert.match(newest, /\b2 runs\b/, "its runs");
  assert.match(newest, /spread 0\.5/, "and its spread");
  assert.match(text, /2026-10-03 to 2026-12-31/, "the window");
  assert.ok(text.indexOf("2026-12-05") >= 0 && text.indexOf("2026-12-05") < text.indexOf("2026-11-06"), "newest first");
  assert.doesNotMatch(text, /2026-11-05/, "the readings past the limit are not listed");
  assert.doesNotMatch(await say(context, { ...wide }), /2026-11-1\d/, "without --raw, no readings listed");
});

test("4.6, 4.9 · storytree measure prints a reading's optional detail beside its latest value in default text and JSON, retains details in --raw JSON and text, and adds no detail field when absent", async (t) => {
  type WithDetail = { readonly detail?: string };
  const { db, project, alpha, seed } = await world(t);
  const looseness = idOf();
  const timing = idOf();
  const context = seed([
    { id: looseness, fields: record("Type looseness", alpha, { unit: "per 1,000 lines" }) },
    { id: timing, fields: record("Alpha timing", alpha, { unit: "ms" }) },
  ]);
  const detailed = readings(project, alpha, looseness, [4, 4.25, 4.5], { unit: "per 1,000 lines" }).map((row, index) => ({
    ...row,
    ...(index === 0 ? { detail: "4 raw" } : index === 2 ? { detail: "6 raw" } : {}),
  }));
  await seam.writeReadings(db, [...detailed, ...readings(project, alpha, timing, [810, 795.5, 802.25], { unit: "ms", runs: 5, spread: 0.2 })]);

  const summary = (await ask(context, { of: looseness })).summaries[0]!;
  const latest = summary.stats.latest as (NonNullable<Summary["stats"]["latest"]> & WithDetail) | undefined;
  assert.deepEqual([latest?.value, latest?.detail], [4.5, "6 raw"], "the default JSON latest reading carries its detail");
  assert.match(await say(context, { of: looseness }), /latest 4\.5 on 2026-11-04 \(6 raw\)/, "the default text prints the detail beside latest");
  const plain = (await ask(context, { of: timing })).summaries[0]!;
  assert.equal(Object.hasOwn(plain.stats.latest!, "detail"), false, "a latest reading without detail gains no field");

  const raw = (await ask(context, { of: looseness, raw: true })).summaries[0]!;
  const rawReadings = raw.readings as readonly (NonNullable<Summary["readings"]>[number] & WithDetail)[] | undefined;
  assert.deepEqual(rawReadings?.map(({ value, detail }) => [value, detail]), [[4.5, "6 raw"], [4.25, undefined], [4, "4 raw"]], "raw JSON retains each reading's detail, newest first");
  const rawText = await say(context, { of: looseness, raw: true });
  assert.match(rawText, /2026-11-04\s+4\.5 \(6 raw\)/, "raw text prints the latest reading's detail");
  assert.match(rawText, /2026-11-02\s+4 \(4 raw\)/, "raw text prints an earlier reading's own detail");
});

test("4.10 · A measure summary reads the record's current version on one machine: an earlier version's readings are named with their count and never counted, each machine is summarised apart, and a reading in another unit is named a mismatch, never converted or counted", async (t) => {
  const { db, project, alpha, seed } = await world(t);
  const queue = idOf();
  const context = seed([{ id: queue, fields: record("Merge queue time", alpha, { version: 2 }) }]);
  await seam.writeReadings(db, [
    ...readings(project, alpha, queue, [9999, 9999, 9999], { version: 1 }),
    ...readings(project, alpha, queue, [10, 20, 30, 40, 50, 60], { version: 2 }),
    ...readings(project, alpha, queue, [1000, 2000], { version: 2, machine: "laptop" }),
    ...readings(project, alpha, queue, [5, 5], { version: 2, unit: "ms", firstDay: 20 }),
  ]);

  const answer = await ask(context, { of: queue, stat: "median,min,max" });
  assert.deepEqual(answer.summaries.map(({ machine }) => machine).sort(), ["laptop", "mint"], "one summary per machine, never pooled");
  const mint = answer.summaries.find(({ machine }) => machine === "mint")!;
  const laptop = answer.summaries.find(({ machine }) => machine === "laptop")!;
  assert.deepEqual([mint.version, mint.held, mint.stats], [2, 6, { median: 35, min: 10, max: 60 }], "only the current version's readings in the record's unit");
  assert.deepEqual(mint.earlier, [{ version: 1, readings: 3 }]);
  assert.deepEqual(mint.mismatches, [{ unit: "ms", readings: 2 }]);
  assert.deepEqual([laptop.held, laptop.stats, laptop.earlier, laptop.mismatches], [2, { median: 1500, min: 1000, max: 2000 }, [], []]);

  const text = await say(context, { of: queue });
  assert.match(text, /on mint/);
  assert.match(text, /on laptop/);
  const earlier = text.split("\n").filter((line) => /earlier/i.test(line));
  assert.equal(earlier.length, 1, "named once, for the machine that has them");
  assert.match(earlier[0]!, /version 1/);
  assert.match(earlier[0]!, /\b3\b/);
  const mismatched = text.split("\n").filter((line) => /mismatch/i.test(line));
  assert.equal(mismatched.length, 1);
  assert.match(mismatched[0]!, /\bms\b/);
  assert.match(mismatched[0]!, /\b2\b/);
});

test("4.11 · A measure with no readings in the window says so with the date of its last reading of the current version on that machine, or that it has none, shows no statistic or trend, and is never read as zero", async (t) => {
  const { db, project, alpha, seed } = await world(t);
  const [quiet, never, base] = [idOf(), idOf(), idOf()] as const;
  const context = seed([
    { id: quiet, fields: record("Merge queue time", alpha, { version: 2 }) },
    { id: never, fields: record("Alpha timing", alpha) },
    { id: base, fields: record("Test count", alpha, { base: true, unit: "tests" }) },
  ]);
  await seam.writeReadings(db, [
    ...readings(project, alpha, quiet, [7], { version: 2 }).map((row) => ({ ...row, committed: "2026-10-15T12:00:00.000Z", commit: "a".repeat(40) })),
    ...readings(project, alpha, quiet, [7], { version: 1 }).map((row) => ({ ...row, committed: "2026-10-20T12:00:00.000Z", commit: "b".repeat(40) })),
    ...readings(project, alpha, quiet, [7], { version: 2 }).map((row) => ({ ...row, committed: "2026-12-05T12:00:00.000Z", commit: "c".repeat(40) })),
  ]);

  const [last] = (await ask(context, { of: quiet })).summaries;
  assert.deepEqual([last!.held, last!.stats, last!.trend, last!.last?.slice(0, 10), last!.version], [0, {}, undefined, "2026-10-15", 2], "no statistic, no trend, and the last reading of version 2 before the window");
  const [none] = (await ask(context, { of: never })).summaries;
  assert.deepEqual([none!.held, none!.stats, none!.trend, none!.last], [0, {}, undefined, undefined]);
  const [bare, ...rest] = (await ask(context, { of: base })).summaries;
  assert.deepEqual([rest.length, bare!.story, bare!.held, bare!.stats], [0, alpha, 0, {}], "a base measure with no readings is one summary, of its record's story");

  const text = await say(context, { of: quiet });
  assert.match(text, /no readings in the window, the last on 2026-10-15/);
  assert.match(await say(context, { of: never }), /no readings yet/);
  for (const id of [quiet, never, base]) assert.doesNotMatch(await say(context, { of: id }), /latest|median|interquartile|trend:/i, "never read as zero");
});
