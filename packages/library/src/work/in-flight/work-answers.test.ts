import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test, type TestContext } from "node:test";

import { connect, useStoryKinds, type Library } from "../../index.js";
import { LIBRARY_FAMILIES, type LibraryVerbContext } from "../../door/commands/index.js";
import { connect as connectProject } from "../../project/index.js";
import { testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { fileSlip, slip } from "../../testing/slip-kind.js";
import { mounted, type DoorWords, type Verb, type VerbInputs } from "../../verbs/verb.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

async function world(t: TestContext): Promise<{ library: Library; run: (name: string, inputs: Record<string, unknown>) => Promise<string> }> {
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const library = await storytree.openProject(project);
  const context: LibraryVerbContext = { library, project, session: "person:owner", folder: tmpdir(), writer: { actor: "person:owner" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const verbOf = (name: string): Verb<VerbInputs, LibraryVerbContext> => family.verbs.find((one) => mounted(one.command) && one.command.name === name)!;
  return { library, run: async (name, inputs) => (await verbOf(name).act(inputs as never, context, WORDS)).text };
}

const TOPIC = "Mapped colour";

async function seedStateful(library: Library) {
  const work = { objective: "Do it", body: "Red then green" };
  const day = async (id: string): Promise<string> => (await library.get(id))!.updatedAt.slice(0, 10);
  const made = async (id: string): Promise<string> => (await library.get(id))!.createdAt.slice(0, 10);
  const openArc = await library.createArc({ title: `${TOPIC} rollout`, intent: "Roll it out", endState: "Rolled out" });
  const openIncrement = await library.addIncrement({ arc: openArc.id, title: `${TOPIC} first step`, ...work });
  const parkedArc = await library.createArc({ title: `${TOPIC} paused`, intent: "Pause it", endState: "Paused" });
  const paused = await library.addIncrement({ arc: parkedArc.id, title: "Paused sweep", ...work });
  await library.closeIncrement(paused.id, { pr: "#5", disposition: "landed" });
  await library.parkArc(parkedArc.id);
  const liveFyi = await library.recordFyi({ title: `${TOPIC} decided`, what: "It is decided", about: "PR #3", by: "watcher", at: "2026-12-03T09:00:00.000Z" });
  const research = await library.writeKnowledge("research", { title: `${TOPIC} survey`, description: "Which colours were tried", researched: "2026-11-05", findings: "Grey won." });
  const researchFyi = (await library.unheardFyis()).find(({ fields }) => fields.about === research.id)!;
  const replacedFyi = await library.recordFyi({ title: `${TOPIC} changed`, what: "It changed", about: "PR #1", by: "watcher", at: "2026-12-01T09:00:00.000Z" });
  const replacingFyi = await library.recordFyi({ title: "Palette shifted again", what: "It shifted", about: "PR #2", by: "watcher", at: "2026-12-02T09:00:00.000Z", replaces: [replacedFyi.id] } as never);
  const askedFyi = await library.recordFyi({ title: `${TOPIC} asked`, what: "It was asked", about: "PR #4", by: "watcher", at: "2026-12-04T09:00:00.000Z" });
  const asking = await library.raiseQuestion({ arc: openArc.id, title: "Which palette?", stakes: "The map needs one.", statement: "Which?", context: "Two options.", options: "Grey or brown.", replaces: [askedFyi.id] } as never);
  const closedArc = await library.createArc({ title: `${TOPIC} retired`, intent: "Retire it", endState: "Retired" });
  const retiring = await library.addIncrement({ arc: closedArc.id, title: "Palette sweep", ...work });
  const retired = await library.closeIncrement(retiring.id, { pr: "#6", disposition: "landed" });
  const landedStep = await library.addIncrement({ arc: openArc.id, title: `${TOPIC} landed step`, ...work });
  const landed = await library.closeIncrement(landedStep.id, { pr: "#7", disposition: "landed" });
  const withdrawnStep = await library.addIncrement({ arc: openArc.id, title: `${TOPIC} withdrawn step`, ...work });
  const withdrawn = await library.closeIncrement(withdrawnStep.id, { note: "Not needed after all", disposition: "withdrawn" });
  return {
    openArc, openIncrement, parkedArc, liveFyi, research, researchFyi, replacedFyi, askedFyi, closedArc, landedStep, withdrawnStep, day, made,
    replacedOn: await made(replacingFyi.id), askedOn: await made(asking.id),
    retiredOn: retired!.fields.outcome!.date, landedOn: landed!.fields.outcome!.date, withdrawnOn: withdrawn!.fields.outcome!.date,
  };
}

test("27.6 · library find gives current state: other records, then decisions superseded in part (clause-scoped, or a `narrows` not yet moved), each most recently changed first; superseded decisions, records of a kind that keeps history, closed arcs and increments, FYIs a newer message replaces and research records come back, last and most recently changed first, only with --history", async (t) => {
  t.after(useStoryKinds([slip]));
  const { library, run } = await world(t);
  const current = await library.defineTerm({ term: "Mapped colour", meaning: "Green, red or yellow once explored." });
  const replaced = await library.recordDecision({ status: "accepted", title: "Mapped colour is grey", text: "D1. Grey." });
  await library.recordDecision({ status: "accepted", title: "Grey for parked", text: "D1. Grey is parked's.", supersedes: [replaced.id], justifications: { [replaced.id]: "It replaces the earlier rule." } });
  const narrowed = await library.recordDecision({ status: "accepted", title: "Mapped colour is brown", text: "D1. Brown. D2. Brown everywhere." });
  await library.recordDecision({ status: "accepted", title: "Explored islands take their health", text: "D1. Explored is not brown.", supersedesClauses: [{ decision: narrowed.id, clauses: ["D2"] }], justifications: { [narrowed.id]: "It replaces the earlier rule's D2." } });
  const ochre = await library.recordDecision({ status: "accepted", title: "Mapped colour is ochre", text: "D1. Ochre." });
  const lower = await connectProject({ url: testServerUrl() });
  try {
    await (await lower.openProject(library.name)).records.create("decision", { status: "accepted", title: "Coasts take sand", text: "D1. Coasts are sand.", narrows: [ochre.id] });
  } finally {
    await lower.close();
  }
  const earlier = await fileSlip(library, "Mapped colour redirect");
  const later = await fileSlip(library, "Mapped colour confusion");
  const state = await seedStateful(library);
  await library.editNote(narrowed.id, { text: "D1. Brown, for the unexplored part. D2. Brown everywhere." });

  const ids = async (history: boolean): Promise<string[]> =>
    (await run("find", { words: ["mapped", "colour"], history })).split("\n").map((line) => /^\s+(\w+_[0-9a-f]{12})\s/.exec(line)?.[1]).filter((id) => id !== undefined);
  const live = new Set([current.id, state.liveFyi.id, state.researchFyi.id, state.openArc.id, state.openIncrement.id, state.parkedArc.id]);
  const byDefault = await ids(false);
  assert.deepEqual(new Set(byDefault.slice(0, 6)), live, "an open arc, a parked arc, an open increment and FYIs nobody replaces, the research report's own included, stay in the default");
  assert.deepEqual(byDefault.slice(6), [narrowed.id, ochre.id], "current state only: no record of a history kind, superseded decision, closed arc or increment, replaced FYI or research record");
  const order = await ids(true);
  assert.deepEqual(new Set(order.slice(0, 6)), live, "current first");
  assert.deepEqual(order.slice(6, 8), [narrowed.id, ochre.id], "then the decisions superseded in part, most recently changed first, though one was edited last");
  assert.deepEqual(
    order.slice(8),
    [state.withdrawnStep.id, state.landedStep.id, state.closedArc.id, state.askedFyi.id, state.replacedFyi.id, state.research.id, later.id, earlier.id, replaced.id],
    "history last, most recently changed first",
  );
});

test("27.1 · library count tallies increments by their status and questions by their lifecycle, and open increments by arc", async (t) => {
  const { library, run } = await world(t);
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const work = { objective: "Do it", body: "Red then green" };
  await library.addIncrement({ arc: arc.id, title: "One", ...work });
  await library.addIncrement({ arc: arc.id, title: "Two", ...work });
  const done = await library.addIncrement({ arc: arc.id, title: "Three", ...work });
  await library.closeIncrement(done.id, { pr: "#1", disposition: "landed" });
  await library.raiseQuestion({ arc: arc.id, title: "Which mailer?", stakes: "Sign-up needs one.", statement: "Which?", context: "Two options.", options: "Mailgun or Postmark." });

  const counted = await run("count", {});
  assert.match(counted, /^[ \t]+increment\s+3: proposal 2, closed 1$/m);
  assert.match(counted, /^[ \t]+question\s+1: open 1$/m);
  assert.match(counted, new RegExp(`2 open\\s+${arc.id}\\s+Launch`), "open increments by arc, with its title");
});

test("27.3 · library find lists an arc and an increment by their titles, a long one cut, and follows each arc, increment and FYI hit with its state and date", async (t) => {
  const { library, run } = await world(t);
  const arc = await library.createArc({ title: "Voice reaches storytree", intent: "Talk to it", endState: "It answers" });
  const long = `Voice ${"very ".repeat(40)}long title`;
  await library.addIncrement({ arc: arc.id, title: long, objective: "Do it", body: "Red then green" });

  assert.match(await run("find", { words: ["STORYTREE", "voice"] }), new RegExp(`${arc.id}\\s+\\[arc\\]\\s+Voice reaches storytree`), "case-insensitive, every word");
  const cut = (await run("find", { words: ["very", "long"] })).split("\n").find((line) => line.includes("increment_"))!;
  assert.ok(cut.length < 160 && /…  \(.+\)$/.test(cut), `a long title is cut, then marked: ${cut}`);

  const state = await seedStateful(library);
  const marked = (await run("find", { words: ["mapped", "colour"], history: true })).split("\n");
  const hit = (record: { readonly id: string; readonly type: string }, title: string, mark: string): void => {
    assert.ok(marked.includes(`  ${record.id}  [${record.type}]  ${title}  (${mark})`), `${record.id} is marked (${mark}): ${marked.join("\n")}`);
  };
  hit(state.openArc, "Mapped colour rollout", `active ${await state.day(state.openArc.id)}`);
  hit(state.parkedArc, "Mapped colour paused", `parked ${await state.day(state.parkedArc.id)}`);
  hit(state.openIncrement, "Mapped colour first step", `proposal ${await state.day(state.openIncrement.id)}`);
  hit(state.closedArc, "Mapped colour retired", `closed ${state.retiredOn}`);
  hit(state.landedStep, "Mapped colour landed step", `closed landed ${state.landedOn}`);
  hit(state.withdrawnStep, "Mapped colour withdrawn step", `closed withdrawn ${state.withdrawnOn}`);
  hit(state.replacedFyi, "Mapped colour changed", `replaced ${state.replacedOn}`);
  hit(state.askedFyi, "Mapped colour asked", `replaced ${state.askedOn}`);
  hit(state.liveFyi, "Mapped colour decided", await state.day(state.liveFyi.id));
  hit(state.researchFyi, "Research report: Mapped colour survey", await state.day(state.researchFyi.id));
  hit(state.research, "Mapped colour survey", await state.made(state.research.id));
});
