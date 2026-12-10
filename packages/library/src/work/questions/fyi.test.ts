import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test, type TestContext } from "node:test";

import { LIBRARY_FAMILIES, type LibraryVerbContext } from "../../door/commands/index.js";
import { later } from "../../map/health/testing/health-record.js";
import { connect } from "../../index.js";
import { testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { mounted, VerbRefusal, type DoorWords, type Verb, type VerbInputs } from "../../verbs/verb.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

test("12.20 · The library declares the fyi family: fyi new records an FYI, by the caller unless --by names another, fyi list lists the unheard ones oldest first, offering no fyi heard as a next step (friction_6b3c03ad52db), and fyi heard marks them heard so the list no longer shows them; none is a tool (ADR-1184 D3)", async (t) => {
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
  const family = LIBRARY_FAMILIES.find((one) => one.name === "fyi");
  assert.ok(family, "the fyi family is declared");
  assert.ok(family.verbs.every((one) => !mounted(one.tool)), "no verb is a tool");
  const verbOf = (name: string): Verb<VerbInputs, LibraryVerbContext> => family.verbs.find((one) => mounted(one.command) && one.command.name === name)!;
  const context: LibraryVerbContext = {
    library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" },
    claims: async () => [],
    testedNumbers: async () => ({ tested: [], untested: [] }),
  };

  assert.equal((await verbOf("list").act({}, context, WORDS)).text, "No FYIs waiting to be heard.");
  const made = await verbOf("new").act({ title: "The exemptions list changed", what: "Two paths were added", about: "PR #31", at: "2026-10-27T09:00:00.000Z", by: undefined }, context, WORDS);
  const id = /fyi_[0-9a-f]{12}/.exec(made.text)?.[0];
  assert.ok(id, made.text);
  assert.equal(((await library.get(id))?.fields as { by?: string } | undefined)?.by, "session:lane", "written by the caller");
  await verbOf("new").act({ title: "A routine was paused", what: "The nightly sweep is off", about: "process_000000000001", at: "2026-10-26T09:00:00.000Z", by: "routine:sweep" }, context, WORDS);

  const answer = await verbOf("list").act({}, context, WORDS);
  const listed = answer.text;
  assert.ok(!(answer.next ?? []).some((step) => step.command?.startsWith("fyi heard")), JSON.stringify(answer.next));
  assert.ok(listed.indexOf("A routine was paused") < listed.indexOf("The exemptions list changed"), listed);
  assert.match(listed, /PR #31/);

  const heard = await verbOf("heard").act({ ids: [id] }, context, WORDS);
  assert.match(heard.text, new RegExp(`Marked heard: ${id}`));
  const after = (await verbOf("list").act({}, context, WORDS)).text;
  assert.doesNotMatch(after, /The exemptions list changed/);
  assert.match(after, /A routine was paused/);
  await assert.rejects(verbOf("heard").act({ ids: ["fyi_000000000000"] }, context, WORDS), VerbRefusal);
});

test("12.21 · fyi list and fyi read say a red FYI's \"Being done\" as its routing reads now: each open increment that lists its capability or links its contract, with its state (ready, waiting, running or held), or nothing routed when there is none", async (t) => {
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
  const family = LIBRARY_FAMILIES.find((one) => one.name === "fyi")!;
  const verbOf = (name: string): Verb<VerbInputs, LibraryVerbContext> => family.verbs.find((one) => mounted(one.command) && one.command.name === name)!;
  const context: LibraryVerbContext = {
    library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" },
    claims: async () => [],
    testedNumbers: async () => ({ tested: [], untested: [] }),
  };
  const story = await library.addStory({ title: "Visitor can sign up" });
  const capability = await library.addCapability({ title: "Email form", story: story.id });
  const contract = await library.addContract({ title: "2.1 · Rejects a bad email", capability: capability.id });
  await library.recordVerified(contract.id, "passing");
  await library.recordVerified(contract.id, "failing", { note: "1 of 3 cases fail" });
  const red = (await library.list("fyi")).find(({ fields }) => fields.about === contract.id && fields.title.startsWith("Red: "))!;
  assert.ok(red, "the red FYI was written");
  assert.ok(verbOf("read"), "fyi read is declared");
  const read = async () => (await verbOf("read").act({ id: red.id }, context, WORDS)).text;
  const listed = async () => (await verbOf("list").act({}, context, WORDS)).text;
  const nothing = "Being done: nothing routed, as no open increment lists its capability or links it.";

  assert.ok((await read()).includes(nothing));
  assert.ok((await listed()).includes(nothing));
  const whole = await read();
  for (const part of [red.fields.title, red.fields.about, red.fields.by, "VERDICT"]) assert.ok(whole.includes(part), `${part} in ${whole}`);

  const arc = await library.createArc({ title: "Launch v1", intent: "An intent", endState: "An end state", stories: [story.id] });
  const first = await library.addIncrement({ arc: arc.id, title: "Fix the email form", objective: "Test it", body: "Red then green" });
  await library.editIncrement(first.id, { capabilities: [capability.id] });
  const routedTo = (...parts: string[]) => `Being done: routed to ${parts.join(", ")}.`;
  for (const text of [await read(), await listed()]) {
    assert.ok(text.includes(routedTo(`${first.id} (Fix the email form, ready)`)), text);
    assert.ok(!text.includes("nothing routed"), text);
  }

  await library.advanceIncrement(first.id, "active");
  await later();
  const second = await library.addIncrement({ arc: arc.id, title: "Check the sign-in copy", objective: "Test it", body: "Red then green" });
  await library.editIncrement(second.id, { links: [contract.id] });
  await library.addWaitFor(second.id, { releaser: "owner", note: "sign in to the store", why: "the build is published" });
  await later();
  const question = await library.raiseQuestion({ arc: arc.id, title: "Copy?", stakes: "Blocks the form", statement: "Which words?", context: "None yet", options: "Short or long" });
  await later();
  const third = await library.addIncrement({ arc: arc.id, title: "Word the sign-in error", objective: "Test it", body: "Red then green", links: [contract.id], heldOn: [question.id] });
  for (const text of [await read(), await listed()]) {
    assert.ok(text.includes(routedTo(`${first.id} (Fix the email form, running)`, `${second.id} (Check the sign-in copy, held)`, `${third.id} (Word the sign-in error, held)`)), text);
  }

  await library.closeIncrement(first.id, { disposition: "landed", pr: "1" });
  await library.closeIncrement(second.id, { disposition: "withdrawn", note: "Not needed" });
  await library.closeIncrement(third.id, { disposition: "withdrawn", note: "Not needed" });
  for (const text of [await read(), await listed()]) assert.ok(text.includes(nothing), text);
  await assert.rejects(verbOf("read").act({ id: contract.id }, context, WORDS), VerbRefusal);
});

async function fyiVerbs(t: TestContext) {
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
  const family = LIBRARY_FAMILIES.find((one) => one.name === "fyi")!;
  const verbOf = (name: string): Verb<VerbInputs, LibraryVerbContext> => family.verbs.find((one) => mounted(one.command) && one.command.name === name)!;
  const context: LibraryVerbContext = {
    library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" },
    claims: async () => [],
    testedNumbers: async () => ({ tested: [], untested: [] }),
  };
  const act = async (name: string, inputs: Parameters<Verb<VerbInputs, LibraryVerbContext>["act"]>[0]) => {
    const verb = verbOf(name);
    assert.ok(verb, `fyi ${name} is declared`);
    return (await verb.act(inputs, context, WORDS)).text;
  };
  const arcOf = async (id: string) => ((await library.get(id))!.fields as { arc?: string }).arc;
  return { library, act, arcOf };
}

test("12.25 · fyi new says the arc it placed the FYI on, naming its id, or that it is unplaced", async (t) => {
  const { library, act } = await fyiVerbs(t);
  const arc = await library.createArc({ title: "Alpha", intent: "An intent", endState: "An end state" });
  const placed = await act("new", { title: "About the arc", what: "It happened", about: arc.id, at: undefined, by: undefined });
  assert.ok(placed.includes(arc.id) && !/unplaced/i.test(placed), placed);
  const unplaced = await act("new", { title: "About a path", what: "It happened", about: "packages/library", at: undefined, by: undefined });
  assert.match(unplaced, /unplaced/i);
  assert.ok(!unplaced.includes(arc.id), unplaced);
});

test("12.26 · fyi unplaced lists, newest first, the FYIs placed on no arc, heard or not, each with its time, id, title and what it is about, and says so when there are none", async (t) => {
  const { library, act } = await fyiVerbs(t);
  const unplacedFyis = () => (library as unknown as { unplacedFyis(): Promise<{ id: string }[]> }).unplacedFyis();
  assert.match(await act("unplaced", {}), /\b(no|none)\b/i, "nothing recorded yet");

  const arc = await library.createArc({ title: "Alpha", intent: "An intent", endState: "An end state" });
  const older = await library.recordFyi({ title: "A path changed", what: "It moved", about: "packages/library", by: "watcher", at: "2026-12-01T09:00:00.000Z" });
  const newer = await library.recordFyi({ title: "A pull request opened", what: "It is open", about: "PR #12", by: "watcher", at: "2026-12-02T10:30:00.000Z" });
  const heard = await library.recordFyi({ title: "An old note", what: "Heard already", about: "PR #1", by: "watcher", at: "2026-11-30T08:15:00.000Z" });
  await library.markFyisHeard([heard.id]);
  const onArc = await library.recordFyi({ title: "About the arc", what: "Placed", about: arc.id, by: "watcher", at: "2026-12-03T09:00:00.000Z" });

  assert.deepEqual((await unplacedFyis()).map(({ id }) => id), [newer.id, older.id, heard.id], "newest first, heard ones too, placed ones left out");
  const text = await act("unplaced", {});
  assert.ok(text.indexOf(newer.id) >= 0 && text.indexOf(newer.id) < text.indexOf(older.id) && text.indexOf(older.id) < text.indexOf(heard.id), text);
  assert.ok(!text.includes(onArc.id), text);
  for (const [fyi, time, about] of [[newer, "2026-12-02 10:30", "PR #12"], [older, "2026-12-01 09:00", "packages/library"], [heard, "2026-11-30 08:15", "PR #1"]] as const) {
    for (const part of [time, fyi.fields.title, about]) assert.ok(text.includes(part), `${part} in ${text}`);
  }
});

test("12.27 · fyi list --increment lists the FYIs about the capabilities that increment lists or their contracts, wherever each is placed, newest first, each with the arc it sits on or that it is unplaced; it writes nothing and places no FYI a second time", async (t) => {
  const { library, act, arcOf } = await fyiVerbs(t);
  const touching = (increment: string) => (library as unknown as { fyisTouching(increment: string): Promise<{ id: string }[]> }).fyisTouching(increment);
  const story = await library.addStory({ title: "Visitor can sign up" });
  const form = await library.addCapability({ title: "Email form", story: story.id });
  const other = await library.addCapability({ title: "Other", story: story.id });
  const contract = await library.addContract({ title: "2.1 · Rejects a bad email", capability: form.id });
  const otherContract = await library.addContract({ title: "3.1 · Other thing", capability: other.id });
  const arcA = await library.createArc({ title: "Alpha", intent: "An intent", endState: "An end state" });
  const arcB = await library.createArc({ title: "Beta", intent: "An intent", endState: "An end state" });
  const record = async (about: string, at: string) => (await library.recordFyi({ title: `About ${about}`, what: "It happened", about, by: "watcher", at })).id;

  const early = await record(form.id, "2026-12-01T09:00:00.000Z");
  const increment = await library.addIncrement({ arc: arcA.id, title: "Work in alpha", objective: "Test it", body: "Red then green", capabilities: [form.id] });
  await library.addIncrement({ arc: arcB.id, title: "Work in beta", objective: "Test it", body: "Red then green", links: [contract.id] });
  const onContract = await record(contract.id, "2026-12-02T09:00:00.000Z");
  const onCapability = await record(form.id, "2026-12-03T09:00:00.000Z");
  await record(other.id, "2026-12-04T09:00:00.000Z");
  await record(otherContract.id, "2026-12-04T10:00:00.000Z");
  await record("packages/library", "2026-12-04T11:00:00.000Z");
  await record(increment.id, "2026-12-04T12:00:00.000Z");

  assert.equal(await arcOf(early), undefined);
  assert.equal(await arcOf(onContract), arcB.id);
  assert.equal(await arcOf(onCapability), arcA.id);

  const history = await library.history();
  assert.deepEqual((await touching(increment.id)).map(({ id }) => id), [onCapability, onContract, early], "newest first, wherever placed");
  const text = await act("list", { increment: increment.id });
  const at = [onCapability, onContract, early].map((id) => text.indexOf(id));
  assert.ok(at[0]! >= 0 && at[0]! < at[1]! && at[1]! < at[2]!, text);
  const entry = (index: number) => text.slice(at[index], at[index + 1] ?? text.length);
  assert.ok(entry(0).includes(arcA.id), entry(0));
  assert.ok(entry(1).includes(arcB.id), entry(1));
  assert.ok(/unplaced/i.test(entry(2)) && !entry(2).includes(arcA.id) && !entry(2).includes(arcB.id), entry(2));
  for (const left of [other.id, otherContract.id, "packages/library"]) assert.ok(!text.includes(`About ${left}`), text);

  assert.deepEqual(await library.history(), history, "the lookup writes nothing");
  assert.equal(await arcOf(early), undefined, "the unplaced FYI is not placed by the lookup");
});
