import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test, type TestContext } from "node:test";
import { mounted, type Verb, type VerbContext, type VerbInputs } from "@storytree/library/verbs";
import { connect, useStoryKinds, type Library } from "@storytree/library";

import * as codeMeasures from "./index.js";
import { measureKinds, measuresOf } from "./kind.js";
import { CODE_MEASURES_FAMILIES } from "./verbs.js";
import { declareSamplers, measure, project, refusal, repository, sampler, seam, WORDS, type ReadingsDb } from "./testing/record-fixtures.js";

useStoryKinds(measureKinds);

interface StoryMutation {
  readonly planted: number;
  readonly caught: number;
  readonly judged: number;
  readonly ms: number;
}

interface MutationPart {
  readonly name: string;
  storyMutation?(root: string, packages: readonly string[], options: { cap: number; budgetMs: number }): Promise<StoryMutation>;
}

interface SampledSeam {
  recordSampled?(input: {
    folder: string;
    project: string;
    machine: string;
    stories: readonly { id: string; title: string }[];
    records: readonly { id: string; fields: Readonly<Record<string, unknown>> }[];
    readers: Awaited<ReturnType<typeof codeMeasures.measureReadersOf>>;
    db: ReadingsDb;
    parts: readonly MutationPart[];
    load?: () => { load: number; cpus: number };
  }): Promise<string>;
}

function mutationSampler(id: string): { measure: string; member: string } {
  return {
    measure: id,
    member: [
      "async sample({ folder, commit, story, parts }) {",
      `    asked.push({ measure: ${JSON.stringify(id)}, folder, commit, story, parts: parts.map((part) => part.name) });`,
      '    const part = parts.find((one) => typeof one.storyMutation === "function");',
      '    const found = await part.storyMutation(folder, story.packages.map((dir) => "packages/" + dir), { cap: 100, budgetMs: 60000 });',
      "    return found.judged === 0 ? undefined : { value: found.caught / found.judged, runs: found.judged, spread: null };",
      "  }",
    ].join("\n"),
  };
}

const STAND_IN: MutationPart = {
  name: "stand-in",
  async storyMutation(_root, packages) {
    return packages.includes("packages/alpha-tools") ? { planted: 100, caught: 30, judged: 40, ms: 61_000 } : { planted: 3, caught: 0, judged: 0, ms: 900_000 };
  },
};

test("3.5 · recordMeasures's daily run leaves out a base measure whose reader only samples, asking it nothing, and still records every base measure read plainly", async (t) => {
  const { storytree, library } = await project(t);
  const alpha = await library.addStory({ title: "Alpha tools" });
  const beta = await library.addStory({ title: "Beta kit" });
  const lines = await library.writeKnowledge("measure", measure("Source lines", alpha.id, "mint", true) as never);
  const score = await library.writeKnowledge("measure", { ...measure("Mutation score", alpha.id, "mint", true), unit: "share", better: "higher" } as never);

  const repo = repository(t);
  const asked = `__dailyAsked_${randomBytes(4).toString("hex")}`;
  declareSamplers(repo, alpha.id, `daily-${randomBytes(4).toString("hex")}.mjs`, asked, [
    { measure: lines.id, member: "read(story) { return story.size?.sourceLines ?? null; }" },
    mutationSampler(score.id),
  ]);
  const head = repo.commitAsOrigin("2026-11-10T12:00:00Z");

  const db = await codeMeasures.measureReadingsPool(storytree);
  const records = (await measuresOf(library)).map(({ id, fields }) => ({ id, fields }));
  const readers = await codeMeasures.measureReadersOf(repo.folder);
  const answer = await codeMeasures.recordMeasures({
    folder: repo.folder, project: library.name, machine: "mint", stories: [{ id: alpha.id, title: "Alpha tools" }, { id: beta.id, title: "Beta kit" }], records, readers, db,
    plan: async () => ({ arcs: [], stories: [] }),
    load: () => ({ load: 0.5, cpus: 4 }),
  });

  const series = (story: string, id: string) => seam.measureSeries(db, { project: library.name, story, measure: id, version: 1 });
  assert.deepEqual((await series(alpha.id, lines.id)).map(({ value, commit }) => [value, commit]), [[4, head]], `the plainly read base measure is recorded: ${answer}`);
  assert.deepEqual((await series(beta.id, lines.id)).map(({ value, commit }) => [value, commit]), [[2, head]]);
  assert.deepEqual([...(await series(alpha.id, score.id)), ...(await series(beta.id, score.id))], [], "no row for the sampled base measure");
  assert.deepEqual((globalThis as Record<string, unknown>)[asked] ?? [], [], "its sample is not asked by the daily run");
});

async function sampledFixture(t: TestContext) {
  const { storytree, library } = await project(t);
  const alpha = await library.addStory({ title: "Alpha tools" });
  const beta = await library.addStory({ title: "Beta kit" });
  const lines = await library.writeKnowledge("measure", measure("Source lines", alpha.id, "mint", true) as never);
  const score = await library.writeKnowledge("measure", { ...measure("Mutation score", alpha.id, "mint", true), unit: "share", better: "higher" } as never);
  const laptop = await library.writeKnowledge("measure", { ...measure("Laptop score", alpha.id, "laptop", true), unit: "share", better: "higher" } as never);
  const dedicated = await library.writeKnowledge("measure", { ...measure("Own score", alpha.id, "mint", false), unit: "share", better: "higher" } as never);

  const repo = repository(t);
  const asked = `__sampledAsked_${randomBytes(4).toString("hex")}`;
  declareSamplers(repo, alpha.id, `sampled-${randomBytes(4).toString("hex")}.mjs`, asked, [
    { measure: lines.id, member: "read(story) { return story.size?.sourceLines ?? null; }" },
    mutationSampler(score.id),
    mutationSampler(laptop.id),
    mutationSampler(dedicated.id),
  ]);
  const first = repo.commitAsOrigin("2026-11-10T12:00:00Z");

  const recordSampled = (codeMeasures as unknown as SampledSeam).recordSampled;
  const db = await codeMeasures.measureReadingsPool(storytree);
  const records = (await measuresOf(library)).map(({ id, fields }) => ({ id, fields }));
  const readers = await codeMeasures.measureReadersOf(repo.folder);
  const stories = [{ id: alpha.id, title: "Alpha tools" }, { id: beta.id, title: "Beta kit" }, { id: "story_c3c3c3c3c3c3", title: "Gamma bare" }];
  const state = { load: { load: 0.5, cpus: 4 } };
  const sample = (parts: readonly MutationPart[]) => recordSampled!({ folder: repo.folder, project: library.name, machine: "mint", stories, records, readers, db, parts, load: () => state.load });
  const sampled = () => ((globalThis as Record<string, unknown>)[asked] as { measure: string; folder: string; commit: string; story: { id: string; title: string; packages: readonly string[] }; parts: string[] }[] | undefined) ?? [];
  const series = (story: string, id: string) => seam.measureSeries(db, { project: library.name, story, measure: id, version: 1 });
  const kept = (rows: readonly Record<string, unknown>[]) => rows.map(({ story, measure: id, version, value, unit, commit, committed, machine, runs, spread }) => ({ story, measure: id, version, value, unit, commit, committed, machine, runs, spread }));
  const scoreAt = (commit: string, committed: string) => ({ story: alpha.id, measure: score.id, version: 1, value: 0.75, unit: "share", commit, committed, machine: "mint", runs: 40, spread: null });
  const all = async () => (await Promise.all([alpha.id, beta.id].flatMap((story) => [lines.id, score.id, laptop.id, dedicated.id].map((id) => series(story, id))))).flat();
  return { storytree, library, alpha, beta, score, dedicated, repo, first, db, records, state, sample, sampled, series, kept, scoreAt, all, recordSampled };
}

test("3.5 · recordSampled records, through the readings writer, each story's value of every base measure on the machine read only by a sample, at origin/main when HEAD is origin/main: once a head and once a week by its own readings, nothing while the load is at or over the CPU count, naming it when no part offers storyMutation; the mutation verb answers with it and is refused without --machine or the server", async (t) => {
  const { storytree, library, alpha, beta, score, dedicated, repo, first, db, records, state, sample, sampled, series, kept, scoreAt, all, recordSampled } = await sampledFixture(t);
  assert.equal(typeof recordSampled, "function", "code measures exports recordSampled");

  const partless = await sample([{ name: "plain" }]);
  assert.match(partless, /storyMutation/, `no part offering storyMutation is named: ${partless}`);
  assert.deepEqual(await all(), [], "nothing recorded without a part");
  assert.deepEqual(sampled(), [], "no sample asked without a part");

  state.load = { load: 6.5, cpus: 4 };
  const busy = await sample([STAND_IN]);
  assert.match(busy, /busy/i, `a busy machine says so: ${busy}`);
  assert.ok(busy.includes("6.5"), `it names the load: ${busy}`);
  state.load = { load: 4, cpus: 4 };
  assert.match(await sample([STAND_IN]), /busy/i, "a load equal to the CPU count is busy");
  assert.deepEqual(await all(), [], "nothing recorded while busy");
  assert.deepEqual(sampled(), []);
  state.load = { load: 0.5, cpus: 4 };

  repo.write("packages/alpha-tools/src/a.ts", "export const ahead = 1;\n");
  repo.git("add", "-A");
  repo.git("-c", "user.name=Measures test", "-c", "user.email=measures@example.test", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "ahead of origin/main");
  const ahead = await sample([STAND_IN]);
  assert.match(ahead, /origin\/main/, `a HEAD that is not origin/main records nothing, saying so: ${ahead}`);
  assert.deepEqual(await all(), []);
  assert.deepEqual(sampled(), []);
  repo.git("reset", "-q", "--hard", first);

  const recorded = await sample([STAND_IN]);
  assert.match(recorded, /\b1 reading\b/, `it says how many readings it recorded: ${recorded}`);
  assert.deepEqual(kept(await series(alpha.id, score.id)), [scoreAt(first, "2026-11-10T12:00:00.000Z")], "Alpha's score: caught over judged, the breaks judged as runs, no spread, at origin/main");
  assert.equal((await all()).length, 1, "no row for Beta, whose sample answered none, for another machine's measure, for a dedicated measure, or for a base measure read plainly");
  assert.deepEqual(
    sampled().map(({ measure: id, folder, commit, story, parts }) => ({ id, folder, commit, story, parts })),
    [
      { id: score.id, folder: repo.folder, commit: first, story: { id: alpha.id, title: "Alpha tools", packages: ["alpha-tools"], folders: ["packages/alpha-tools"] }, parts: ["stand-in"] },
      { id: score.id, folder: repo.folder, commit: first, story: { id: beta.id, title: "Beta kit", packages: ["beta-kit"], folders: ["packages/beta-kit"] }, parts: ["stand-in"] },
    ],
    "the sample is asked once for each story whose packages are in the checkout, with the parts given, in the stories' order",
  );

  await db.query("UPDATE measure_readings SET read_at = read_at - interval '8 days' WHERE project = $1", [library.name]);
  const same = await sample([STAND_IN]);
  assert.match(same, /already/i, `a head already read records nothing, however long ago: ${same}`);
  assert.equal(sampled().length, 2, "no sample asked again at the same head");
  await db.query("UPDATE measure_readings SET read_at = read_at + interval '8 days' WHERE project = $1", [library.name]);

  repo.write("packages/alpha-tools/src/a.ts", "export const second = 2;\n");
  const second = repo.commitAsOrigin("2026-11-12T12:00:00Z");
  const soon = await sample([STAND_IN]);
  assert.match(soon, /\bweek\b|\b7 days\b/i, `a new head within a week of the last reading says why it records nothing: ${soon}`);
  await db.query("UPDATE measure_readings SET read_at = read_at - interval '6 days' WHERE project = $1", [library.name]);
  assert.match(await sample([STAND_IN]), /\bweek\b|\b7 days\b/i, "six days later is still within the week");
  assert.equal(sampled().length, 2, "nothing sampled within the week");
  await db.query("UPDATE measure_readings SET read_at = read_at - interval '25 hours' WHERE project = $1", [library.name]);
  await sample([STAND_IN]);
  assert.deepEqual(kept(await series(alpha.id, score.id)), [scoreAt(first, "2026-11-10T12:00:00.000Z"), scoreAt(second, "2026-11-12T12:00:00.000Z")], "a week after its last reading, the new head is recorded beside the first");

  const family = CODE_MEASURES_FAMILIES.find((one) => one.name === "code-measures");
  const mutation = family?.verbs.find((one) => mounted(one.command) && one.command.name === "mutation") as Verb<VerbInputs, VerbContext> | undefined;
  assert.ok(mutation !== undefined, "the code-measures family has a mutation verb");
  const unserved = { folder: repo.folder, project: library.name, session: "s", library, projectRecords: async () => [STAND_IN] } as VerbContext;
  const context = { ...unserved, server: storytree } as VerbContext;
  const before = await all();
  const misuse = await refusal(mutation.act({ machine: undefined }, context, WORDS));
  assert.equal(misuse.misuse, true, "without --machine it is misuse");
  await refusal(mutation.act({ machine: "mint" }, unserved, WORDS));
  const again = await mutation.act({ machine: "mint" }, context, WORDS);
  assert.match(again.text, /already/i, `the verb answers with recordSampled's text, here the head already read: ${again.text}`);
  assert.deepEqual(await all(), before, "the verb's refusals and its answer at a head already read record nothing");
});

test("3.5 · recordSampled counts a plugin's story present when factory/plugins/<plugin>/ is in the checkout, whatever packages/ holds, and hands its sample that folder", async (t) => {
  const { storytree, library } = await project(t);
  const alpha = await library.addStory({ title: "Alpha tools" });
  const score = await library.writeKnowledge("measure", { ...measure("Mutation score", alpha.id, "mint", true), unit: "share", better: "higher" } as never);

  const repo = repository(t);
  const asked = `__pluginAsked_${randomBytes(4).toString("hex")}`;
  declareSamplers(repo, alpha.id, `plugin-${randomBytes(4).toString("hex")}.mjs`, asked, [
    { measure: score.id, member: "async sample({ story }) { asked.push(story); return { value: 0.5, runs: 4, spread: null }; }" },
  ]);
  repo.write("factory/plugins/megaphone/src/a.ts", "export const loud = 1;\n");
  repo.commitAsOrigin("2026-11-10T12:00:00Z");

  const hailer = { id: "story_d4d4d4d4d4d4", title: "Loud hailer", plugin: "megaphone" };
  const absent = { id: "story_f6f6f6f6f6f6", title: "Quiet time", plugin: "beta-kit" };
  const db = await codeMeasures.measureReadingsPool(storytree);
  const answer = await codeMeasures.recordSampled({
    folder: repo.folder, project: library.name, machine: "mint", stories: [hailer, absent], db, parts: [STAND_IN],
    records: (await measuresOf(library)).map(({ id, fields }) => ({ id, fields })), readers: await codeMeasures.measureReadersOf(repo.folder),
    load: () => ({ load: 0.5, cpus: 4 }),
  });

  assert.deepEqual((globalThis as Record<string, unknown>)[asked] ?? [], [{ id: hailer.id, title: hailer.title, packages: ["megaphone"], folders: ["factory/plugins/megaphone"] }], answer);
  assert.deepEqual((await seam.measureSeries(db, { project: library.name, story: hailer.id, measure: score.id, version: 1 })).map(({ value }) => value), [0.5], answer);
  assert.deepEqual(await seam.measureSeries(db, { project: library.name, story: absent.id, measure: score.id, version: 1 }), [], answer);
});

test("3.6 · recordMeasures leaves a paired dedicated measure whose reader names recordedBy to that routine: never asks its sample, leaves it out of the no-sample list, names it as recorded by the routine its reader names, and its rows at the head or within the day never stop the machine's other dedicated measures being read; with only such measures it samples nothing and still names each", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const name = `t-${randomBytes(4).toString("hex")}`;
  t.after(async () => {
    try {
      await storytree.dropProject(name);
    } finally {
      await storytree.close();
    }
  });
  const library: Library = await storytree.openProject(name);
  const alpha = await library.addStory({ title: "Alpha tools" });
  const wall = await library.writeKnowledge("measure", { ...measure("Survey wall", alpha.id, "mint", false), unit: "ms" } as never);
  const untimed = await library.writeKnowledge("measure", measure("Survey untimed", alpha.id, "mint", false) as never);
  const lagA = await library.writeKnowledge("measure", { ...measure("Lag A", alpha.id, "mint", false), unit: "ms" } as never);
  const lagB = await library.writeKnowledge("measure", { ...measure("Lag B", alpha.id, "mint", false), unit: "ms" } as never);

  const repo = repository(t);
  const asked = `__routineAsked_${randomBytes(4).toString("hex")}`;
  declareSamplers(repo, alpha.id, `routine-${randomBytes(4).toString("hex")}.mjs`, asked, [
    sampler(wall.id, { value: 1234.5, runs: 5, spread: 0.25 }),
    { measure: untimed.id, member: "read(story) { return 1; }" },
    { measure: lagA.id, member: `recordedBy: "lag box", action: "close-panel", quantity: "response-p50", async sample() { asked.push({ measure: ${JSON.stringify(lagA.id)} }); return { value: 9, runs: 1, spread: 0 }; }` },
    { measure: lagB.id, member: `recordedBy: "frame lab", action: "idle", quantity: "longest-frame"` },
  ]);
  const first = repo.commitAsOrigin("2026-11-10T12:00:00Z");

  const db = await codeMeasures.measureReadingsPool(storytree);
  const records = (await measuresOf(library)).map(({ id, fields }) => ({ id, fields }));
  const readers = await codeMeasures.measureReadersOf(repo.folder);
  const record = (only: readonly string[] = records.map(({ id }) => id)) => codeMeasures.recordMeasures({
    folder: repo.folder, project: library.name, machine: "mint", stories: [{ id: alpha.id, title: "Alpha tools" }], records: records.filter(({ id }) => only.includes(id)), readers, db,
    plan: async () => ({ arcs: [], stories: [] }),
    load: () => ({ load: 0.5, cpus: 4 }),
  });
  const asks = () => (((globalThis as Record<string, unknown>)[asked] as { measure: string }[] | undefined) ?? []).map(({ measure: id }) => id);
  const series = (id: string) => seam.measureSeries(db, { project: library.name, story: alpha.id, measure: id, version: 1 });
  const commits = async (id: string) => (await series(id)).map(({ commit }) => commit);
  const lagANamed = `recorded by lag box, so not read here, for Lag A (${lagA.id})`;
  const lagBNamed = `recorded by frame lab, so not read here, for Lag B (${lagB.id})`;
  const routineRow = (commit: string, committed: string) => ({
    project: library.name, story: alpha.id, measure: lagA.id, version: 1, value: 42, unit: "ms", commit, committed, machine: "mint", runs: 1, spread: null, readAt: new Date().toISOString(),
  });

  const answer = await record();
  assert.ok(answer.includes(lagANamed), `the routine's measure is named as recorded by it: ${answer}`);
  assert.ok(answer.includes(lagBNamed), `each by the routine its own reader names: ${answer}`);
  assert.equal(/no sample, so nothing recorded, for (.*?)(?:;|\.(?:\n|$))/.exec(answer)?.[1], `Survey untimed (${untimed.id})`, `only the measure with neither sample nor routine is listed as having no sample: ${answer}`);
  assert.deepEqual(asks(), [wall.id], "the routine's measure's sample is never asked");
  assert.deepEqual(await commits(wall.id), [first]);
  assert.deepEqual([...(await series(lagA.id)), ...(await series(lagB.id))], [], "no row is recorded for a routine's measure");

  repo.write("packages/alpha-tools/src/a.ts", "export const second = 2;\n");
  const second = repo.commitAsOrigin("2026-11-12T12:00:00Z");
  await db.query("UPDATE measure_readings SET read_at = read_at - interval '25 hours' WHERE project = $1 AND measure = $2", [library.name, wall.id]);
  await codeMeasures.writeReadings(db, [routineRow(second, "2026-11-12T12:00:00.000Z")]);
  const atHead = await record();
  assert.deepEqual(await commits(wall.id), [first, second], `the routine's row at the head does not stop the other dedicated measure being read: ${atHead}`);

  repo.write("packages/alpha-tools/src/a.ts", "export const third = 3;\n");
  const third = repo.commitAsOrigin("2026-11-14T12:00:00Z");
  await db.query("UPDATE measure_readings SET read_at = read_at - interval '25 hours' WHERE project = $1 AND measure = $2", [library.name, wall.id]);
  const withinDay = await record();
  assert.deepEqual(await commits(wall.id), [first, second, third], `the routine's row within the day does not stop the other dedicated measure being read: ${withinDay}`);

  await codeMeasures.writeReadings(db, [routineRow(third, "2026-11-14T12:00:00.000Z")]);
  const onlyRoutines = await record([lagA.id, lagB.id]);
  assert.ok(onlyRoutines.includes(lagANamed) && onlyRoutines.includes(lagBNamed), `with every dedicated measure recorded by a routine, each is still named as recorded by it: ${onlyRoutines}`);
  assert.deepEqual(asks(), [wall.id, wall.id, wall.id], "and no sample is asked");
  assert.deepEqual(await commits(lagA.id), [second, third], "the routine's own rows are left as it wrote them");
});
