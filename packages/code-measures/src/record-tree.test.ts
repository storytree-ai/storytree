import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test, type TestContext } from "node:test";
import { mounted, type Verb, type VerbContext, type VerbInputs } from "@storytree/library/verbs";
import { connect, useStoryKinds, type Library } from "@storytree/library";
import { workRecords } from "@storytree/work-records";

import * as codeMeasures from "./index.js";
import { measureKinds, measuresOf } from "./kind.js";
import { CODE_MEASURES_FAMILIES } from "./verbs.js";
import { declareSamplers, measure, project, repository, seam, WORDS } from "./testing/record-fixtures.js";

useStoryKinds(measureKinds);

test("3.7 · storytree code-measures record --machine mint also records, for every story, each paired base measure read by a tree read from the story's scorecard on its plan tree at origin/main, none where it gives none, on the base set's once-a-head, once-a-day gate; with HEAD away from origin/main it records the plain base readings, no tree reading, and says the tree readings were not read and why", async (t) => {
  const family = CODE_MEASURES_FAMILIES.find((one) => one.name === "code-measures");
  const record = family?.verbs.find((one) => mounted(one.command) && one.command.name === "record") as Verb<VerbInputs, VerbContext> | undefined;
  assert.ok(record !== undefined, "the code-measures family has a record verb");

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
  const beta = await library.addStory({ title: "Beta kit" });
  const lines = await library.writeKnowledge("measure", measure("Source lines", alpha.id, "mint", true) as never);
  const unplaced = await library.writeKnowledge("measure", { ...measure("Unplaced files", alpha.id, "mint", true), unit: "files" } as never);
  const shapeless = await library.writeKnowledge("measure", { ...measure("Shape nothing", alpha.id, "mint", true), unit: "files" } as never);

  const repo = repository(t);
  repo.write("packages/beta-kit/src/c.ts", "export const c2 = 3;\n");
  repo.write("packages/beta-kit/src/d.ts", "export const d = 4;\n");
  declareSamplers(repo, alpha.id, `tree-${randomBytes(4).toString("hex")}.mjs`, `__treeAsked_${randomBytes(4).toString("hex")}`, [
    { measure: lines.id, member: "read(story) { return story.size?.sourceLines ?? null; }" },
    { measure: unplaced.id, member: 'tree(card) { return card.readings.unplaced.filter((file) => file.endsWith(".ts")).length; }' },
    { measure: shapeless.id, member: "tree(card) { return null; }" },
  ]);
  const first = repo.commitAsOrigin("2026-11-10T12:00:00Z");

  const context: VerbContext = { folder: repo.folder, project: library.name, session: "s", library, server: storytree };
  const db = await seam.measureReadingsPool(storytree);
  const series = (story: string, id: string) => seam.measureSeries(db, { project: library.name, story, measure: id, version: 1 });
  const kept = (rows: readonly Record<string, unknown>[]) => rows.map(({ story, measure: id, version, value, unit, commit, committed, machine, runs }) => ({ story, measure: id, version, value, unit, commit, committed, machine, runs }));
  const placedAt = (value: number, story: string) => ({ story, measure: unplaced.id, version: 1, value, unit: "files", commit: first, committed: "2026-11-10T12:00:00.000Z", machine: "mint", runs: 1 });
  const recorded = async () => (await Promise.all([alpha.id, beta.id].flatMap((story) => [lines.id, unplaced.id, shapeless.id].map((id) => series(story, id))))).flat().length;

  const answer = await record.act({ machine: "mint" }, context, WORDS);
  assert.deepEqual(kept(await series(alpha.id, unplaced.id)), [placedAt(1, alpha.id)], `Alpha's one source file sits in no node of its plan tree, read at origin/main: ${answer.text}`);
  assert.deepEqual(kept(await series(beta.id, unplaced.id)), [placedAt(3, beta.id)], "a tree measure is read for every story, from that story's own tree");
  assert.deepEqual([...await series(alpha.id, shapeless.id), ...await series(beta.id, shapeless.id)], [], "no row where the scorecard gives no value");
  assert.deepEqual((await series(alpha.id, lines.id)).map(({ commit }) => commit), [first], "the plain base reading is recorded beside them");
  assert.equal(await recorded(), 4, "Unplaced files and Source lines for each story");

  const same = await record.act({ machine: "mint" }, context, WORDS);
  assert.match(same.text, /already recorded/i, same.text);
  assert.equal(await recorded(), 4, "nothing written again at the same head");

  repo.write("packages/alpha-tools/src/z.ts", "export const z = 26;\n");
  const second = repo.commitAsOrigin("2026-11-11T12:00:00Z");
  const soon = await record.act({ machine: "mint" }, context, WORDS);
  assert.match(soon.text, /\bday\b/i, soon.text);
  assert.equal(await recorded(), 4, "nothing written at a new head within the day");

  repo.git("checkout", "-q", "--detach", first);
  await db.query("UPDATE measure_recordings SET recorded_at = recorded_at - interval '25 hours' WHERE project = $1 AND machine = 'mint'", [library.name]);
  const away = await record.act({ machine: "mint" }, context, WORDS);
  assert.deepEqual((await series(alpha.id, lines.id)).map(({ commit }) => commit), [first, second], `the plain base readings are still recorded at origin/main: ${away.text}`);
  assert.deepEqual(kept(await series(alpha.id, unplaced.id)), [placedAt(1, alpha.id)], "no tree reading with HEAD away from origin/main");
  assert.deepEqual(kept(await series(beta.id, unplaced.id)), [placedAt(3, beta.id)]);
  const unread = away.text.split("\n").find((line) => /\btree\b/i.test(line));
  assert.ok(unread !== undefined, `the answer has a line on the tree readings: ${away.text}`);
  assert.match(unread, /\bnot read\b/i, `it says they were not read: ${away.text}`);
  assert.ok(unread.includes(first.slice(0, 7)) && unread.includes(second.slice(0, 7)) && /origin\/main/.test(unread), `and why: HEAD at ${first.slice(0, 7)} is not origin/main ${second.slice(0, 7)}: ${away.text}`);
});

test("3.7 · recordMeasures given no library records no tree reading, still records the plain base readings, and says the tree readings were not read for want of a library to read each story's plan tree from", async (t) => {
  const { storytree, library } = await project(t);
  const alpha = await library.addStory({ title: "Alpha tools" });
  const beta = await library.addStory({ title: "Beta kit" });
  const lines = await library.writeKnowledge("measure", measure("Source lines", alpha.id, "mint", true) as never);
  const unplaced = await library.writeKnowledge("measure", { ...measure("Unplaced files", alpha.id, "mint", true), unit: "files" } as never);

  const repo = repository(t);
  declareSamplers(repo, alpha.id, `unplanned-${randomBytes(4).toString("hex")}.mjs`, `__unplannedAsked_${randomBytes(4).toString("hex")}`, [
    { measure: lines.id, member: "read(story) { return story.size?.sourceLines ?? null; }" },
    { measure: unplaced.id, member: "tree(card) { return card.readings.unplaced.length; }" },
  ]);
  const head = repo.commitAsOrigin("2026-11-10T12:00:00Z");

  const db = await codeMeasures.measureReadingsPool(storytree);
  const answer = await codeMeasures.recordMeasures({
    folder: repo.folder, project: library.name, machine: "mint", stories: [{ id: alpha.id, title: "Alpha tools" }, { id: beta.id, title: "Beta kit" }],
    records: (await measuresOf(library)).map(({ id, fields }) => ({ id, fields })), readers: await codeMeasures.measureReadersOf(repo.folder), db,
    plan: async () => ({ arcs: [], stories: [] }),
    load: () => ({ load: 0.5, cpus: 4 }),
  });

  const series = (story: string, id: string) => seam.measureSeries(db, { project: library.name, story, measure: id, version: 1 });
  assert.deepEqual((await series(alpha.id, lines.id)).map(({ value, commit }) => [value, commit]), [[4, head]], `the plain base reading is recorded: ${answer}`);
  assert.deepEqual((await series(beta.id, lines.id)).map(({ value, commit }) => [value, commit]), [[2, head]]);
  assert.deepEqual([...(await series(alpha.id, unplaced.id)), ...(await series(beta.id, unplaced.id))], [], "no tree reading without a library");
  const unread = answer.split("\n").find((line) => /\btree\b/i.test(line));
  assert.ok(unread !== undefined, `the answer has a line on the tree readings: ${answer}`);
  assert.match(unread, /\bnot read\b/i, `it says they were not read: ${answer}`);
  assert.match(unread, /\bno library\b/i, `and why: no library to read the plan tree from: ${answer}`);
});

const SIBLING_LOOPS = "measure_95b08bc74a9e";
const shapeArcOf = (story: string) => `arc_${createHash("sha256").update(`shape\n${story}`).digest("hex").slice(0, 12)}`;

const LOOP_FILES = {
  "x.ts": "export const x = 1;\n",
  "y.ts": 'import { x } from "./x.js";\nexport const y = () => x;\n',
  "p.ts": "export const p = 1;\n",
  "q.ts": 'import { p } from "./p.js";\nexport const q = () => p;\n',
  "alpha.test.ts": 'import { test } from "node:test";\nimport { a } from "./a.js";\nimport { x } from "./x.js";\ntest("1.1 · alpha", () => void [a, x]);\n',
  "gamma.test.ts": 'import { test } from "node:test";\nimport { y } from "./y.js";\ntest("2.1 · gamma", () => void y);\n',
  "delta.test.ts": 'import { test } from "node:test";\nimport { p } from "./p.js";\ntest("3.1 · delta", () => void p);\n',
  "epsilon.test.ts": 'import { test } from "node:test";\nimport { q } from "./q.js";\ntest("4.1 · epsilon", () => void q);\n',
};
const X_LOOPED = 'import { y } from "./y.js";\nexport const x = 1;\nexport const xy = () => y;\n';
const P_LOOPED = 'import { q } from "./q.js";\nexport const p = 1;\nexport const pq = () => q;\n';

type RecordLibrary = NonNullable<Parameters<typeof codeMeasures.recordMeasures>[0]["library"]>;

async function loopFixture(t: TestContext, looped: boolean, version = 1) {
  const { storytree, library } = await project(t);
  const alpha = await library.addStory({ title: "Alpha tools" });
  const beta = await library.addStory({ title: "Beta kit" });
  const caps = {
    alpha: await library.addCapability({ story: alpha.id, title: "1 · Alpha" }),
    gamma: await library.addCapability({ story: alpha.id, title: "2 · Gamma" }),
    delta: await library.addCapability({ story: alpha.id, title: "3 · Delta" }),
    epsilon: await library.addCapability({ story: alpha.id, title: "4 · Epsilon" }),
  };
  const repo = repository(t);
  for (const [file, text] of Object.entries(LOOP_FILES)) repo.write(`packages/alpha-tools/src/${file}`, text);
  if (looped) repo.write("packages/alpha-tools/src/x.ts", X_LOOPED);
  repo.write("packages/beta-kit/src/b.ts", 'import { a } from "@ws/alpha-tools";\nexport const b = a;\nexport const c = 2;\n');
  declareSamplers(repo, alpha.id, `loops-${randomBytes(4).toString("hex")}.mjs`, `__loopsAsked_${randomBytes(4).toString("hex")}`, [
    { measure: SIBLING_LOOPS, member: "tree(card) { return card.readings.cycles.length; }" },
  ], version);
  repo.commitAsOrigin("2026-11-10T12:00:00Z");

  const db = await codeMeasures.measureReadingsPool(storytree);
  const records = [{ id: SIBLING_LOOPS, fields: { ...measure("Sibling loops", alpha.id, "mint", true), unit: "loops", version } }];
  const readers = await codeMeasures.measureReadersOf(repo.folder);
  const record = (given: RecordLibrary = library) => codeMeasures.recordMeasures({
    folder: repo.folder, project: library.name, machine: "mint", stories: [{ id: alpha.id, title: "Alpha tools" }, { id: beta.id, title: "Beta kit" }], records, readers, db, library: given,
    plan: async () => ({ arcs: [], stories: [] }),
    load: () => ({ load: 0.5, cpus: 4 }),
  });
  const nextDay = async (file: string, text: string, when: string) => {
    repo.write(`packages/alpha-tools/src/${file}`, text);
    repo.commitAsOrigin(when);
    await db.query("UPDATE measure_recordings SET recorded_at = recorded_at - interval '25 hours' WHERE project = $1 AND machine = 'mint'", [library.name]);
  };
  const loops = async () => (await seam.measureSeries(db, { project: library.name, story: alpha.id, measure: SIBLING_LOOPS, version })).map(({ value }) => value);
  const parked = async (story: string) => (await workRecords(library).arcView(shapeArcOf(story)))?.increments ?? [];
  return { library, alpha, beta, caps, repo, db, record, nextDay, loops, parked };
}

const parkLine = (answer: string) => answer.split("\n").find((line) => /\bqueue/i.test(line));

test("3.8 · recordMeasures parks exactly one open increment on the story's shape arc, the arc linking the story, when its sibling-loop reading rises from its last one on the machine: none at the first reading, its body naming the story, the old and new counts, the loop's members and the edge the inversions reading names; a second run the same day parks none, and a later rise adds its reading to that open increment rather than park a second", async (t) => {
  const { library, alpha, beta, caps, repo, record, nextDay, loops, parked } = await loopFixture(t, false);

  const first = await record();
  assert.deepEqual(await loops(), [0], `the first reading records no loop: ${first}`);
  assert.deepEqual(await parked(alpha.id), [], "a first reading has no earlier one to rise from, so nothing is parked");
  const none = parkLine(first);
  assert.ok(none !== undefined, `the answer says whether an increment was parked: ${first}`);
  assert.doesNotMatch(none, /increment_[0-9a-f]{12}/, `and names none: ${first}`);
  assert.ok(none.startsWith("Queued no increment:"), `and says none was queued: ${first}`);

  await nextDay("x.ts", X_LOOPED, "2026-11-11T12:00:00Z");
  const rose = await record();
  assert.deepEqual(await loops(), [0, 1], `the next day's reading counts the loop Alpha and Gamma now make: ${rose}`);
  const [one, ...more] = await parked(alpha.id);
  assert.ok(one !== undefined && more.length === 0, `exactly one increment is parked on Alpha tools' shape arc: ${rose}`);
  assert.notEqual(one.fields.status, "closed", "it is left open for a session to take");
  assert.deepEqual((await workRecords(library).arcView(shapeArcOf(alpha.id)))?.arc.fields.stories, [alpha.id], "the shape arc links the story");
  assert.deepEqual(await parked(beta.id), [], "Beta kit's reading did not rise, so nothing is parked for it");
  const body = one.fields.body;
  assert.ok(body.includes("Alpha tools"), `the body names the story: ${body}`);
  assert.ok(body.startsWith("Queued by the daily measure recording: Alpha tools's sibling-loop reading rose"), `the body opens by saying it was queued: ${body}`);
  assert.ok(one.fields.noneNeeded?.endsWith("when it is queued."), `the none-needed reason says when it is queued: ${one.fields.noneNeeded}`);
  assert.match(body, /\b0\b[^\n]*\b1\b/, `the old count, then the new one: ${body}`);
  assert.ok(body.includes(caps.alpha.fields.title) && body.includes(caps.gamma.fields.title), `the loop's members: ${body}`);
  assert.match(body, /1 · Alpha[^\n→]*→[^\n]*2 · Gamma/, `the inverted edge runs from Alpha, imported also by Beta kit, to Gamma: ${body}`);
  assert.doesNotMatch(body, /2 · Gamma[^\n→]*→[^\n]*1 · Alpha/, `never the other way: ${body}`);
  assert.match(body, /Inverted edge, under the top level: 1 · Alpha → 2 · Gamma\W+the plan records no dependency in this direction\W*$/m, `the edge says the plan records no dependency that way, and nothing of an ordinary edge back: ${body}`);
  assert.ok(rose.split("\n").some((line) => line.startsWith("Queued for rising sibling loops: queued " + one.id)), `the answer names the increment queued: ${rose}`);

  repo.write("packages/alpha-tools/src/a.ts", "export function a(x: number): number {\n  return x;\n}\n");
  repo.commitAsOrigin("2026-11-11T13:00:00Z");
  const again = await record();
  assert.match(again, /\bday\b/i, `a new head the same day reaches the once-a-day check: ${again}`);
  assert.deepEqual((await parked(alpha.id)).map(({ id }) => id), [one.id], `a second run the same day parks no second increment: ${again}`);

  await nextDay("p.ts", P_LOOPED, "2026-11-12T12:00:00Z");
  const higher = await record();
  assert.deepEqual(await loops(), [0, 1, 2], `Delta and Epsilon make a second loop: ${higher}`);
  const after = await parked(alpha.id);
  assert.deepEqual(after.map(({ id }) => id), [one.id], `with one open on the arc, a later rise parks no second increment: ${higher}`);
  const grown = after[0]!.fields.body;
  assert.ok(grown.startsWith(body), `the open increment keeps what it said: ${grown}`);
  const added = grown.slice(body.length);
  assert.match(added, /\b1\b[^\n]*\b2\b/, `and gains the new reading, from 1 to 2: ${grown}`);
  assert.ok(added.includes(caps.delta.fields.title) && added.includes(caps.epsilon.fields.title), `naming the new loop's members: ${grown}`);
});

test("3.8 · recordMeasures ends the parked increment's inverted edge with the plan recording that direction as a dependency and the edge back coming only from a file of re-exports, naming it", async (t) => {
  const { library, alpha, caps, repo, record, nextDay, parked } = await loopFixture(t, false);
  await library.editCapability(caps.alpha.id, { dependsOn: [caps.gamma.id] });
  repo.write("packages/alpha-tools/src/y.ts", "export const y = () => 1;\n");
  repo.write("packages/alpha-tools/src/barrel.ts", 'export { x } from "./x.js";\n');
  repo.write("packages/alpha-tools/src/gamma.test.ts", 'import { test } from "node:test";\nimport { x } from "./barrel.js";\nimport { y } from "./y.js";\ntest("2.1 · gamma", () => void [x, y]);\n');
  repo.commitAsOrigin("2026-11-10T12:30:00Z");

  await record();
  await nextDay("x.ts", X_LOOPED, "2026-11-11T12:00:00Z");
  const rose = await record();
  const [one] = await parked(alpha.id);
  assert.ok(one !== undefined, `one increment is parked: ${rose}`);
  const body = one.fields.body;
  assert.match(body, /Inverted edge, under the top level: 1 · Alpha → 2 · Gamma\W+the plan records this direction as a dependency\W+the edge back comes only from files of re-exports: packages\/alpha-tools\/src\/barrel\.ts\W*$/m, body);
});

test("3.8 · recordMeasures parks nothing for a story whose sibling loop stood at its first reading, on later runs while the count stays", async (t) => {
  const { alpha, beta, record, nextDay, loops, parked } = await loopFixture(t, true);

  const first = await record();
  assert.deepEqual(await loops(), [1], `the loop is there at the first reading: ${first}`);
  await nextDay("a.ts", "export function a(x: number): number {\n  return x;\n}\n", "2026-11-11T12:00:00Z");
  const stood = await record();
  assert.deepEqual(await loops(), [1, 1], `the next day's reading counts the same loop: ${stood}`);
  assert.deepEqual([...(await parked(alpha.id)), ...(await parked(beta.id))], [], `no rise, so nothing is parked: ${stood}`);
  const none = parkLine(stood);
  assert.ok(none !== undefined, `the answer says whether an increment was parked: ${stood}`);
  assert.doesNotMatch(none, /increment_[0-9a-f]{12}/, `and names none: ${stood}`);
});

test("3.8 · recordMeasures parks the sibling-loop increment carrying a queue-time capability prediction, a non-blank none-needed reason or a capabilities list, which storytree's own project refuses an open increment without", async (t) => {
  const { library, record, nextDay } = await loopFixture(t, false);
  const parks: Parameters<RecordLibrary["addIncrement"]>[0][] = [];
  const watching: RecordLibrary = { ...library, addIncrement: (increment, options) => (parks.push(increment), workRecords(library).addIncrement(increment, options)) };
  await record(watching);
  await nextDay("x.ts", X_LOOPED, "2026-11-11T12:00:00Z");
  const rose = await record(watching);
  assert.equal(parks.length, 1, `one increment is parked: ${rose}`);
  const { noneNeeded, capabilities } = parks[0]!;
  assert.ok((noneNeeded ?? "").trim() !== "" || (capabilities ?? []).length > 0, `the parked increment names a prediction: ${JSON.stringify(parks[0])}`);
});

test("3.8 · recordMeasures racing another run, whose shape arc and open increment appear between its look at the arc and its own make, parks no second increment, keeps the arc the other run made, adds its reading to that increment and still records its readings", async (t) => {
  const { library, alpha, record, nextDay, loops, parked } = await loopFixture(t, false);
  await record();
  await nextDay("x.ts", X_LOOPED, "2026-11-11T12:00:00Z");

  let other: string | undefined;
  const racing: RecordLibrary = {
    projectTree: library.projectTree.bind(library),
    createArc: workRecords(library).createArc,
    addIncrement: workRecords(library).addIncrement,
    editIncrement: workRecords(library).editIncrement,
    async arcView(id, at) {
      const seen = await workRecords(library).arcView(id, at);
      if (seen === null && other === undefined) {
        await workRecords(library).createArc({ title: "Alpha tools' shape, made by the other run", intent: "The run racing this one made it first.", endState: "Its increments are closed.", stories: [alpha.id] }, { id, onlyIfNew: true });
        other = (await workRecords(library).addIncrement({ arc: id, title: "The other run's increment", objective: "Judge the loop.", body: "Parked by the other run." })).id;
      }
      return seen;
    },
  };
  const raced = await record(racing);
  assert.deepEqual(await loops(), [0, 1], `the racing run still records its reading: ${raced}`);
  const all = await parked(alpha.id);
  assert.deepEqual(all.map(({ id }) => id), [other], `the other run's increment is the only one on the arc: ${raced}`);
  assert.equal((await workRecords(library).arcView(shapeArcOf(alpha.id)))?.arc.fields.title, "Alpha tools' shape, made by the other run", "the arc the other run made is kept as it made it");
  const body = all[0]!.fields.body;
  assert.ok(body.startsWith("Parked by the other run.") && body.includes("1 · Alpha") && body.includes("2 · Gamma"), `the racing run's reading is added to the open increment: ${body}`);
});

test("3.9 · a later sibling-loop reading added to a story's open shape increment keeps text another library instance adds to its body at the same moment", async (t) => {
  const { library, alpha, record, nextDay, parked } = await loopFixture(t, false);
  await record();
  await nextDay("x.ts", X_LOOPED, "2026-11-11T12:00:00Z");
  await record();
  const [open] = await parked(alpha.id);
  assert.ok(open !== undefined, "the first rise parks an increment");
  await nextDay("p.ts", P_LOOPED, "2026-11-12T12:00:00Z");

  const elsewhere = await connect({ url: process.env.STORYTREE_TEST_PG_URL! });
  try {
    const other = await elsewhere.openProject(library.name);
    let added = false;
    const meanwhile: RecordLibrary = {
      projectTree: library.projectTree.bind(library),
      createArc: workRecords(library).createArc,
      addIncrement: workRecords(library).addIncrement,
      arcView: workRecords(library).arcView,
      editIncrement: async (...given) => {
        if (!added) {
          added = true;
          await workRecords(other).editIncrement(open.id, { appendBody: "Checked by hand." });
        }
        return workRecords(library).editIncrement(...given);
      },
    };

    const answer = await record(meanwhile);

    const [after] = await parked(alpha.id);
    const kept = `${open.fields.body}\n\nChecked by hand.`;
    assert.ok(after!.fields.body.startsWith(kept), `the text added meanwhile is kept: ${after!.fields.body}\n${answer}`);
    assert.match(after!.fields.body.slice(kept.length), /^\n- Alpha tools at origin\/main [0-9a-f]+: sibling loops rose from 1 to 2\.\n  Loop under /, "and the reading follows it on the next line");
  } finally {
    await elsewhere.close();
  }
});

test("3.8 · recordMeasures takes a story's last sibling-loop reading at the measure's own version only: an earlier, lower reading at another version is not it, so the first reading at the new version parks nothing", async (t) => {
  const { library, alpha, db, record, loops, parked } = await loopFixture(t, true, 2);
  await codeMeasures.writeReadings(db, [{
    project: library.name, story: alpha.id, measure: SIBLING_LOOPS, version: 1, value: 0, unit: "loops",
    commit: "0123456789abcdef0123456789abcdef01234567", committed: "2026-11-09T12:00:00.000Z", machine: "mint", runs: 1, spread: null, readAt: "2026-11-09T12:30:00.000Z",
  }]);

  const first = await record();
  assert.deepEqual(await loops(), [1], `the first reading at version 2 counts the loop: ${first}`);
  assert.deepEqual(await parked(alpha.id), [], `a reading at version 1 is not the last one at version 2, so nothing is parked: ${first}`);
  const none = parkLine(first);
  assert.ok(none !== undefined, `the answer says whether an increment was parked: ${first}`);
  assert.doesNotMatch(none, /increment_[0-9a-f]{12}/, `and names none: ${first}`);
});

function takeAlphaSourceOut(repo: ReturnType<typeof repository>, when: string): string {
  repo.git("rm", "-q", "--", ...["a", "x", "y", "p", "q"].map((name) => `packages/alpha-tools/src/${name}.ts`));
  repo.git("clean", "-q", "-f", "-X", "--", "packages/alpha-tools/src");
  return repo.commitAsOrigin(when);
}

const putAlphaSourceBack = (repo: ReturnType<typeof repository>) => repo.git("checkout", "-q", "HEAD~1", "--", "packages/alpha-tools/src");

const storedNoLoops = (project: string, story: string, commit: string): Parameters<typeof codeMeasures.writeReadings>[1][number] => ({
  project, story, measure: SIBLING_LOOPS, version: 1, value: 0, unit: "loops",
  commit, committed: "2026-11-09T12:00:00.000Z", machine: "mint", runs: 1, spread: null, readAt: "2026-11-09T12:30:00.000Z",
});

test("3.7 · recordMeasures records no tree reading for a planned story with no source file in the checkout, its package absent or holding only a test file, while a story whose files are all placed and one whose files are all unplaced each get one", async (t) => {
  const { library, alpha, beta, repo, db, record } = await loopFixture(t, false);
  const absent = await library.addStory({ title: "Delta dock" });
  const testsOnly = await library.addStory({ title: "Gamma gear" });
  await library.addCapability({ story: absent.id, title: "1 · Dock" });
  await library.addCapability({ story: testsOnly.id, title: "1 · Gear" });
  repo.write("packages/gamma-gear/package.json", '{ "name": "@ws/gamma-gear" }\n');
  repo.write("packages/gamma-gear/src/gear.test.ts", 'import { test } from "node:test";\ntest("1.1 · gear", () => void 0);\n');
  repo.git("clean", "-q", "-f", "-X", "--", "packages/alpha-tools/src");
  repo.commitAsOrigin("2026-11-10T13:00:00Z");

  const answer = await record();

  const readingsOf = async (story: string) => (await seam.measureSeries(db, { project: library.name, story, measure: SIBLING_LOOPS, version: 1 })).map(({ value }) => value);
  assert.deepEqual(
    { placed: await readingsOf(alpha.id), unplaced: await readingsOf(beta.id), absent: await readingsOf(absent.id), testsOnly: await readingsOf(testsOnly.id) },
    { placed: [0], unplaced: [0], absent: [], testsOnly: [] },
    answer,
  );
});

test("3.8 · recordMeasures queues nothing for code that arrives with a standing loop when the story's last sibling-loop reading is a 0 stored at a commit where its package held no source file", async (t) => {
  const { library, alpha, repo, db, record, loops, parked } = await loopFixture(t, true);
  const without = takeAlphaSourceOut(repo, "2026-11-10T13:00:00Z");
  await codeMeasures.writeReadings(db, [storedNoLoops(library.name, alpha.id, without)]);
  putAlphaSourceBack(repo);
  repo.commitAsOrigin("2026-11-10T14:00:00Z");

  const arrived = await record();

  assert.deepEqual(await parked(alpha.id), [], `the loop came in with the code, so nothing is parked: ${arrived}`);
  assert.ok(parkLine(arrived)?.startsWith("Queued no increment:"), `and the answer says none was queued: ${arrived}`);
  assert.deepEqual(await loops(), [0, 1], `the reading over the code is still recorded: ${arrived}`);
});

test("3.8 · recordMeasures queues nothing for code that arrives with a standing loop after a run that found no source file for the story, as no reading stands before it", async (t) => {
  const { alpha, repo, record, nextDay, loops, parked } = await loopFixture(t, false);
  takeAlphaSourceOut(repo, "2026-11-10T13:00:00Z");
  await record();
  putAlphaSourceBack(repo);
  await nextDay("x.ts", X_LOOPED, "2026-11-11T12:00:00Z");

  const arrived = await record();

  assert.deepEqual(await parked(alpha.id), [], `the story's first reading over code has none before it, so nothing is parked: ${arrived}`);
  assert.deepEqual(await loops(), [1], `and it is the only reading of the story: ${arrived}`);
});

test("3.8 · recordMeasures still queues a rise from a 0 stored at a commit git cannot read", async (t) => {
  const { library, alpha, db, record, loops, parked } = await loopFixture(t, true);
  await codeMeasures.writeReadings(db, [storedNoLoops(library.name, alpha.id, "0123456789abcdef0123456789abcdef01234567")]);

  const rose = await record();

  assert.deepEqual(await loops(), [0, 1], `the reading is recorded: ${rose}`);
  const [one, ...more] = await parked(alpha.id);
  assert.ok(one !== undefined && more.length === 0, `one increment is parked, the commit unread keeping the comparison: ${rose}`);
  assert.match(one.fields.body, /\b0\b[^\n]*\b1\b/, `from 0 to 1: ${one.fields.body}`);
});
