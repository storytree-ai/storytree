import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test, type TestContext } from "node:test";

import { LIBRARY_FAMILIES, type LibraryVerbContext } from "../../door/commands/index.js";
import { later } from "../../map/health/testing/health-record.js";
import { untyped } from "../../testing/library-api.js";
import { idList } from "../../knowledge/decisions/adr.js";
import { connect, type Library } from "../../index.js";
import { testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { commandInput } from "../../verbs/command-input.js";
import { keepVoiceNotesIn } from "../../testing/voice-notes.js";
import { mounted, VerbRefusal, type DoorWords, type Verb, type VerbInputs } from "../../verbs/verb.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
const ASKED_QUESTION = { title: "Which mailer?", stakes: "Sign-up waits", statement: "Mailgun or SES?", context: "Both free", options: "1. Mailgun 2. SES" };

test("12.20 · The library declares the fyi family: fyi new records an FYI, by the caller unless --by names another, fyi list lists the unheard ones oldest first, offering no fyi heard as a next step (friction_6b3c03ad52db), and fyi heard marks them heard so the list no longer shows them; none is a tool (ADR-1607 D10)", async (t) => {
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
  const made = await verbOf("new").act({ title: "The exemptions list changed", what: "Two paths were added", about: "PR #31", at: "2026-10-27T09:00:00.000Z", by: undefined, reason: "costing" }, context, WORDS);
  const id = /fyi_[0-9a-f]{12}/.exec(made.text)?.[0];
  assert.ok(id, made.text);
  assert.equal(((await library.get(id))?.fields as { by?: string } | undefined)?.by, "session:lane", "written by the caller");
  await verbOf("new").act({ title: "A routine was paused", what: "The nightly sweep is off", about: "process_000000000001", at: "2026-10-26T09:00:00.000Z", by: "routine:sweep", reason: "broken" }, context, WORDS);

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

test("12.21 · fyi list and fyi read say a red FYI's \"Being done\" as its routing reads now: each open increment that lists its capability or links its contract, with its state (ready, waiting, running or held), or, when there is none, that the session manager triages it on its next run", async (t) => {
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
  const nothing = "Being done: no open increment covers it, so the session manager triages it on its next run.";

  for (const text of [await read(), await listed()]) {
    assert.ok(text.includes(nothing), text);
    assert.ok(!text.includes("nothing routed"), text);
  }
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
  const arcOf = async (id: string) => (await library.list("fyi")).find((one) => one.id === id)!.fields.arc;
  const cli = async (name: string, words: readonly string[] = [], flags: Readonly<Record<string, string | true>> = {}): Promise<string> => {
    const verb = verbOf(name);
    assert.ok(verb, `fyi ${name} is declared`);
    const texts = (flag: string) => (typeof flags[flag] === "string" ? [flags[flag]] : []);
    const input = commandInput(verb, { word: (index) => words[index], flag: (flag) => texts(flag)[0], flags: texts, has: (flag) => flag in flags, names: () => Object.keys(flags) });
    return (await verb.act(input, context, WORDS)).text;
  };
  return { library, project, act, cli, verbOf, arcOf };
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
  assert.match(await act("unplaced", {}), /\b(no|none)\b/i, "nothing recorded yet");

  const arc = await library.createArc({ title: "Alpha", intent: "An intent", endState: "An end state" });
  const older = await library.recordFyi({ title: "A path changed", what: "It moved", about: "packages/library", by: "watcher", at: "2026-12-01T09:00:00.000Z" });
  const newer = await library.recordFyi({ title: "A pull request opened", what: "It is open", about: "PR #12", by: "watcher", at: "2026-12-02T10:30:00.000Z" });
  const heard = await library.recordFyi({ title: "An old note", what: "Heard already", about: "PR #1", by: "watcher", at: "2026-11-30T08:15:00.000Z" });
  await library.markFyisHeard([heard.id]);
  const onArc = await library.recordFyi({ title: "About the arc", what: "Placed", about: arc.id, by: "watcher", at: "2026-12-03T09:00:00.000Z" });

  assert.deepEqual((await library.unplacedFyis()).map(({ id }) => id), [newer.id, older.id, heard.id], "newest first, heard ones too, placed ones left out");
  const text = await act("unplaced", {});
  assert.ok(text.indexOf(newer.id) >= 0 && text.indexOf(newer.id) < text.indexOf(older.id) && text.indexOf(older.id) < text.indexOf(heard.id), text);
  assert.ok(!text.includes(onArc.id), text);
  for (const [fyi, time, about] of [[newer, "2026-12-02 10:30", "PR #12"], [older, "2026-12-01 09:00", "packages/library"], [heard, "2026-11-30 08:15", "PR #1"]] as const) {
    for (const part of [time, fyi.fields.title, about]) assert.ok(text.includes(part), `${part} in ${text}`);
  }
});

test("12.27 · fyi list --increment lists the FYIs about the capabilities that increment lists or their contracts, wherever each is placed, newest first, each with the arc it sits on or that it is unplaced; it writes nothing and places no FYI a second time", async (t) => {
  const { library, act, arcOf } = await fyiVerbs(t);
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
  assert.deepEqual((await library.fyisTouching(increment.id)).map(({ id }) => id), [onCapability, onContract, early], "newest first, wherever placed");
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

test("12.29 · fyi list leaves out an unheard FYI that a later FYI or question replaces, never editing it, and folds the unheard FYIs that reach the owner (12.43) about the same record or answering the same note into the newest, listed once at its time with the ids it folds and the note it answers; fyi read names what an FYI replaces and answers and what replaced it", async (t) => {
  const { library, project, act } = await fyiVerbs(t);
  const arc = await library.createArc({ title: "Launch", intent: "An intent", endState: "An end state" });
  const noteC = "voice.note_cccccccccccc";
  const noteD = "voice.note_dddddddddddd";
  await keepVoiceNotesIn(project, { [noteC]: "question", [noteD]: "question" });
  const make = (title: string, about: string, at: string, extra: Record<string, unknown> = {}) =>
    library.recordFyi(untyped({ title, what: `${title} happened`, about, by: "session:s", at: `2026-12-01T${at}:00.000Z`, ...("answers" in extra ? {} : { reason: "broken" }), ...extra }));
  const line = (fyi: { id: string; fields: { at: string; title: string; what: string; about: string } }, ending = ", reason broken") =>
    `  ${fyi.fields.at.slice(0, 16).replace("T", " ")}  ${fyi.id}  ${fyi.fields.title}\n      ${fyi.fields.what} (about ${fyi.fields.about}, by session:s${ending})`;

  const alreadyHeard = await make("Old alarm", "PR #7", "08:50");
  await library.markFyisHeard([alreadyHeard.id]);
  const first = await make("Alarm raised", "PR #7", "09:00");
  const noise = await make("Alarm noise", "PR #7", "09:20");
  const second = await make("Alarm repeated", "PR #7", "09:30");
  const newest = await make("Alarm cleared", "PR #7", "10:00", { answers: noteD });
  const started = await make("Build started", "PR #9", "09:10");
  const queued = await make("Check queued", "PR #11", "08:00");
  const asked = await make("Review asked", "PR #8", "09:45", { answers: noteC });
  const merged = await make("Merged", "PR #10", "11:00");
  const said = await act("new", { title: "Check passed", what: "Check passed happened", about: "PR #12", at: "2026-12-01T08:30:00.000Z", by: "session:s", replaces: `${queued.id},${noise.id}`, answers: undefined, reason: "broken" });
  const passedId = /fyi_[0-9a-f]{12}/.exec(said)?.[0];
  assert.ok(passedId, said);
  const passed = (await library.get(passedId))!;
  assert.deepEqual((passed.fields as { replaces?: string[] }).replaces, [queued.id, noise.id], "fyi new --replaces keeps the ids on the record");
  const question = await library.raiseQuestion(untyped({ arc: arc.id, ...ASKED_QUESTION, replaces: [started.id] }));
  const history = await library.history();

  assert.equal(
    await act("list", {}),
    [
      "FYIs waiting to be heard, oldest first (4):",
      line(passed as never),
      line(asked, `, answers ${noteC}`),
      line(newest, `, folds ${first.id}, ${second.id}, answers ${noteD}`),
      line(merged),
    ].join("\n"),
  );
  assert.deepEqual(await library.history(), history, "the list writes nothing");

  const bodyOf = (fyi: { fields: { at: string; title: string; what: string; about: string } }) => `${fyi.fields.title}\nat ${fyi.fields.at}, about ${fyi.fields.about}, by session:s\n\n${fyi.fields.what}`;
  assert.equal(await act("read", { id: merged.id }), `${bodyOf(merged)}\n\nReason: broken`, "an FYI with no links reads its reason alone");
  assert.equal(await act("read", { id: started.id }), `${bodyOf(started)}\n\nReason: broken\nReplaced by: ${question.id}`, "replaced by a question");
  assert.equal(await act("read", { id: queued.id }), `${bodyOf(queued)}\n\nReason: broken\nReplaced by: ${passed.id}`, "replaced by an FYI");
  assert.equal(await act("read", { id: passed.id }), `${bodyOf(passed as never)}\n\nReason: broken\nReplaces: ${queued.id}, ${noise.id}`);
  assert.equal(await act("read", { id: newest.id }), `${bodyOf(newest)}\n\nAnswers: ${noteD}`);

  const before = (await library.list("fyi")).length;
  await assert.rejects(act("new", { title: "Refused", what: "No", about: "PR #13", at: undefined, by: undefined, replaces: "fyi_000000000000", answers: undefined }), (error: unknown) => error instanceof VerbRefusal && error.message.includes("fyi_000000000000"));
  await assert.rejects(act("new", { title: "Refused", what: "No", about: "PR #13", at: undefined, by: undefined, replaces: undefined, answers: asked.id }), (error: unknown) => error instanceof VerbRefusal && error.message.includes(asked.id));
  assert.equal((await library.list("fyi")).length, before, "a refused fyi new writes nothing");
});

test("12.29 · fyi list folds unheard FYIs about different records that answer the same note into the newest of them, listed once at its time with the ids it folds, and leaves one answering another note or none as it was", async (t) => {
  const { library, project, act } = await fyiVerbs(t);
  const note = "voice.note_aaaaaaaaaaaa";
  await keepVoiceNotesIn(project, { [note]: "question", "voice.note_bbbbbbbbbbbb": "question" });
  const make = (about: string, at: string, answers?: string) =>
    library.recordFyi(untyped({ title: `About ${about}`, what: `${about} happened`, about, by: "session:s", at: `2026-12-01T${at}:00.000Z`, ...(answers === undefined ? {} : { answers }) }));
  const line = (fyi: { id: string; fields: { at: string; title: string; what: string; about: string } }, ending: string) =>
    `  ${fyi.fields.at.slice(0, 16).replace("T", " ")}  ${fyi.id}  ${fyi.fields.title}\n      ${fyi.fields.what} (about ${fyi.fields.about}, by session:s${ending})`;
  const oldest = await make("PR #1", "08:00", note);
  const unrelated = await library.recordFyi({ title: "About PR #3", what: "PR #3 happened", about: "PR #3", by: "session:s", at: "2026-12-01T08:30:00.000Z", reason: "broken" });
  const other = await make("PR #4", "08:45", "voice.note_bbbbbbbbbbbb");
  const newest = await make("PR #2", "09:00", note);
  await make("PR #2", "10:00");

  assert.equal(
    await act("list", {}),
    ["FYIs waiting to be heard, oldest first (3):", line(unrelated, ", reason broken"), line(other, ", answers voice.note_bbbbbbbbbbbb"), line(newest, `, folds ${oldest.id}, answers ${note}`)].join("\n"),
  );
});

test("12.29 · fyi list lists an unheard research report and each newer FYI about the same research record on its own, naming none as folded, while two about an experiment record still fold; a later message whose replaces names the report takes it off the list", async (t) => {
  const { library, act } = await fyiVerbs(t);
  const research = await library.writeKnowledge("research", RESEARCH);
  const experiment = await library.writeKnowledge("experiment", {
    title: "Twin build",
    description: "Does the Map help agents?",
    arms: [{ name: "on", description: "Map reads on" }, { name: "off", description: "Map reads off" }],
    hypotheses: ["Lanes with Map reads spend fewer tokens"],
    measures: ["Tokens per landed increment"],
    criteria: { helps: "Fewer tokens", noHelp: "Within 5%", inconclusive: "An arm stops early" },
    budget: "The owner's subscription",
    stopRules: ["Stop at 14 days"],
    frozen: "2026-11-05T03:00:00.000Z",
  });
  const [report] = (await library.unheardFyis()).filter(({ fields }) => fields.about === research.id);
  assert.ok(report, "the research report's FYI is waiting");
  const make = (title: string, about: string, at: string, extra: Record<string, unknown> = {}) =>
    library.recordFyi(untyped({ title, what: `${title} happened`, about, by: "session:s", at: `2099-01-01T${at}:00.000Z`, ...extra }));
  const onBeta = await make("It bears on beta", research.id, "09:00");
  const onMailer = await make("It bears on the mailer", research.id, "10:00");
  const armStopped = await make("An arm stopped", experiment.id, "10:30", { reason: "broken" });
  const armRestarted = await make("The arm runs again", experiment.id, "11:00", { reason: "broken" });
  const line = (fyi: { id: string; fields: { at: string; title: string; what: string; about: string; by: string } }, ending = "") =>
    `  ${fyi.fields.at.slice(0, 16).replace("T", " ")}  ${fyi.id}  ${fyi.fields.title}\n      ${fyi.fields.what} (about ${fyi.fields.about}, by ${fyi.fields.by}${ending})`;
  const armLine = line(armRestarted, `, reason broken, folds ${armStopped.id}`);

  assert.equal(await act("list", {}), ["FYIs waiting to be heard, oldest first (4):", line(report), line(onBeta), line(onMailer), armLine].join("\n"));

  const movedOn = await make("The engines moved on", "PR #5", "12:00", { reason: "broken", replaces: [report.id] });
  assert.equal(await act("list", {}), ["FYIs waiting to be heard, oldest first (4):", line(onBeta), line(onMailer), armLine, line(movedOn, ", reason broken")].join("\n"));
});

test("12.29 · fyi list lists each FYI about a research record on its own when what it shares is an answered note, and the other FYIs answering that note still fold into the newest of them, with research ones older than them, between them and newer", async (t) => {
  const { library, project, act } = await fyiVerbs(t);
  await keepVoiceNotesIn(project, { [NOTE_A]: "question" });
  const researched = async (title: string) => (await library.writeKnowledge("research", { ...RESEARCH, title })).id;
  const [engines, mailers, hosts] = [await researched("Voice engines compared"), await researched("Mailers compared"), await researched("Hosts compared")];
  await library.markFyisHeard((await library.unheardFyis()).map(({ id }) => id));
  const make = (title: string, about: string, at: string) =>
    library.recordFyi(untyped({ title, what: `${title} happened`, about, by: "session:s", at: `2026-12-01T${at}:00.000Z`, answers: NOTE_A }));
  const enginesFyi = await make("The engines were compared", engines, "08:00");
  const first = await make("The first build ran", "PR #1", "09:00");
  const mailersFyi = await make("The mailers were compared", mailers, "10:00");
  const second = await make("The second build ran", "PR #2", "11:00");
  const hostsFyi = await make("The hosts were compared", hosts, "12:00");
  const line = (fyi: { id: string; fields: { at: string; title: string; what: string; about: string } }, ending = "") =>
    `  ${fyi.fields.at.slice(0, 16).replace("T", " ")}  ${fyi.id}  ${fyi.fields.title}\n      ${fyi.fields.what} (about ${fyi.fields.about}, by session:s${ending}, answers ${NOTE_A})`;

  assert.equal(
    await act("list", {}),
    ["FYIs waiting to be heard, oldest first (4):", line(enginesFyi), line(mailersFyi), line(second, `, folds ${first.id}`), line(hostsFyi)].join("\n"),
  );
});

async function researchFyiReplacingItself(t: TestContext) {
  const harness = await fyiVerbs(t);
  const { library } = harness;
  const arc = await library.createArc({ title: "Launch", intent: "An intent", endState: "An end state" });
  const research = await library.writeKnowledge("research", { title: "Voice engines compared", description: "Three speech engines tried on the box", researched: "2026-11-05", findings: "One is fast enough" });
  await library.addIncrement({ arc: arc.id, title: "Choose an engine", objective: "Test it", body: "Red then green", links: [research.id] });
  const automatic = (await library.unheardFyis()).filter(({ fields }) => fields.about === research.id);
  assert.equal(automatic.length, 1, "the research record raised one automatic FYI");
  const other = await library.recordFyi({ title: "Engine benchmark", what: "Benchmarked", about: "PR #40", by: "session:s", at: "2026-12-01T08:00:00.000Z" });
  return { ...harness, arc, research, automatic: automatic[0]!, other };
}

test("12.29 · fyi list still lists an FYI about a research record whose replaces names the automatic FYI it replaced in place", async (t) => {
  const { library, act, research, automatic } = await researchFyiReplacingItself(t);
  const written = await library.recordFyi({ title: "hand written", what: "Read the findings first", about: research.id, by: "session:s", at: "2026-12-01T09:00:00.000Z", replaces: [automatic.id] } as never);
  assert.equal(written.id, automatic.id, "the automatic FYI was replaced in place");
  assert.deepEqual((await library.unheardFyis()).filter(({ fields }) => fields.about === research.id).map(({ id }) => id), [automatic.id], "unheardFyis lists the newest research update");
  const listed = await act("list", {});
  assert.ok(listed.includes(`${automatic.id}  hand written`), listed);
});

test("12.29 · an FYI that replaced the automatic FYI about a research record in place does not name itself in its replaces, and keeps the other ids it names", async (t) => {
  const { library, research, automatic, other } = await researchFyiReplacingItself(t);
  await library.recordFyi({ title: "hand written", what: "Read the findings first", about: research.id, by: "session:s", at: "2026-12-01T09:00:00.000Z", replaces: [automatic.id, other.id] } as never);
  const stored = (await library.get(automatic.id))!;
  assert.deepEqual((stored.fields as { replaces?: string[] }).replaces, [other.id]);
});

test("12.29 · an FYI about a research record rewritten in place again keeps replacing what it replaced before, whether the new FYI names only it or another message too: unheardFyis does not list those again, and its replaces keeps their ids and not its own", async (t) => {
  const { library, research, automatic, other } = await researchFyiReplacingItself(t);
  const rewrite = (replaces: readonly string[]) => library.recordFyi({ title: "hand written", what: "Read the findings first", about: research.id, by: "session:s", at: "2026-12-01T09:00:00.000Z", replaces } as never);
  const replacedBy = async () => [...(((await library.get(automatic.id))!.fields as { replaces?: string[] }).replaces ?? [])].sort();
  const listedOf = async (ids: readonly string[]) => (await library.unheardFyis()).map(({ id }) => id).filter((id) => ids.includes(id));

  await rewrite([automatic.id, other.id]);
  assert.equal((await rewrite([automatic.id])).id, automatic.id, "rewritten in place again");
  assert.deepEqual(await listedOf([automatic.id, other.id]), [automatic.id], "the replaced one is not listed again");
  assert.deepEqual(await replacedBy(), [other.id]);

  const later = await library.recordFyi({ title: "Engine benchmark, again", what: "Benchmarked", about: "PR #41", by: "session:s", at: "2026-12-01T08:30:00.000Z" });
  assert.equal((await rewrite([automatic.id, later.id])).id, automatic.id);
  assert.deepEqual(await listedOf([automatic.id, other.id, later.id]), [automatic.id]);
  assert.deepEqual(await replacedBy(), [other.id, later.id].sort());
});

test("12.31 · fyi unheard clears the named FYIs' heard time so fyi list offers them again, leaves an FYI not heard unedited, and refuses an id naming no FYI, clearing none; the FYIs a heard mark folded stay heard", async (t) => {
  const { library, act } = await fyiVerbs(t);
  const make = (title: string, about: string, at: string) => library.recordFyi({ title, what: `${title} happened`, about, by: "watcher", at: `2026-12-01T${at}:00.000Z`, reason: "broken" });
  const folded = await make("Alarm raised", "PR #7", "09:00");
  const newest = await make("Alarm cleared", "PR #7", "10:00");
  const single = await make("Merged", "PR #8", "11:00");
  const never = await make("Review asked", "PR #9", "12:00");
  await act("heard", { ids: [newest.id, single.id] });
  const before = await act("list", {});
  assert.ok(!before.includes(newest.id) && !before.includes(single.id) && before.includes(never.id), before);

  const said = await act("unheard", { ids: [newest.id, single.id] });
  assert.ok(said.includes(newest.id) && said.includes(single.id), said);
  const listed = await act("list", {});
  assert.ok(listed.includes(`${newest.id}  Alarm cleared`) && listed.includes(`${single.id}  Merged`) && listed.includes(never.id), listed);
  assert.ok(!listed.includes(folded.id), "the FYI the heard mark folded stays heard");
  assert.ok(listed.indexOf(newest.id) < listed.indexOf(single.id) && listed.indexOf(single.id) < listed.indexOf(never.id), listed);

  const history = await library.history();
  await act("unheard", { ids: [never.id] });
  assert.deepEqual(await library.history(), history, "an FYI not heard is left unedited");

  await act("heard", { ids: [single.id] });
  const afterHeard = await library.history();
  await assert.rejects(act("unheard", { ids: [single.id, "fyi_000000000000"] }), VerbRefusal);
  assert.deepEqual(await library.history(), afterHeard, "a refusal clears none");
  assert.ok(!(await act("list", {})).includes(single.id), "the named FYI is still heard");
});

test("12.31 · fyi unheard is declared a write, so a door hands it the session as writer, and takes any number of FYI ids", () => {
  const unheard = LIBRARY_FAMILIES.find((one) => one.name === "fyi")!.verbs.find((one) => mounted(one.command) && one.command.name === "unheard");
  assert.ok(unheard, "fyi unheard is declared");
  assert.equal(unheard.writes, true, "a door runs it as a write, handing it the session as writer");
  assert.deepEqual([unheard.inputs.ids?.kind, (unheard.inputs.ids as { many?: boolean } | undefined)?.many], ["text", true], "the ids input takes many words");
});

test("12.32 · fyi place puts the named FYIs on the arc, so the arc's messages show them and fyi unplaced no longer lists them; one already on that arc is left as it is, and an id naming no FYI, an --arc naming no arc or an FYI on another arc is refused, placing none", async (t) => {
  const { library, act, arcOf } = await fyiVerbs(t);
  const arc = await library.createArc({ title: "Alpha", intent: "An intent", endState: "An end state" });
  const other = await library.createArc({ title: "Beta", intent: "An intent", endState: "An end state" });
  const make = (about: string, at: string) => library.recordFyi({ title: `About ${about}`, what: "It happened", about, by: "watcher", at: `2026-12-01T${at}:00.000Z` });
  const [one, two, left] = [await make("PR #1", "08:00"), await make("PR #2", "09:00"), await make("PR #3", "10:00")];
  const onOther = await make(other.id, "11:00");

  const history = await library.history();
  await assert.rejects(act("place", { ids: [one.id, "fyi_000000000000"], arc: arc.id }), VerbRefusal);
  await assert.rejects(act("place", { ids: [one.id], arc: "arc_000000000000" }), VerbRefusal);
  await assert.rejects(act("place", { ids: [one.id, onOther.id], arc: arc.id }), VerbRefusal);
  assert.deepEqual(await library.history(), history, "a refusal places none");

  const said = await act("place", { ids: [one.id, two.id], arc: arc.id });
  assert.ok(said.includes(one.id) && said.includes(two.id) && said.includes(arc.id), said);
  assert.equal(await arcOf(one.id), arc.id);
  assert.equal(await arcOf(two.id), arc.id);
  const messages = (await library.arcMessages(arc.id)).map(({ record }) => record.id);
  assert.ok(messages.includes(one.id) && messages.includes(two.id) && !messages.includes(left.id), messages.join(", "));
  const unplaced = await act("unplaced", {});
  assert.ok(!unplaced.includes(one.id) && !unplaced.includes(two.id) && unplaced.includes(left.id), unplaced);

  const placed = await library.history();
  await act("place", { ids: [one.id], arc: arc.id });
  assert.deepEqual(await library.history(), placed, "one already on that arc is left as it is");
});

test("12.32 · fyi place is declared a write, so a door hands it the session as writer, and takes any number of FYI ids", () => {
  const place = LIBRARY_FAMILIES.find((one) => one.name === "fyi")!.verbs.find((one) => mounted(one.command) && one.command.name === "place");
  assert.ok(place, "fyi place is declared");
  assert.equal(place.writes, true, "a door runs it as a write, handing it the session as writer");
  assert.deepEqual([place.inputs.ids?.kind, (place.inputs.ids as { many?: boolean } | undefined)?.many], ["text", true], "the ids input takes many words");
});

const RESEARCH = { title: "Voice engines compared", description: "Three speech engines tried on the box", researched: "2026-11-05", findings: "One is fast enough" };

test("12.37 · fyi new --arc puts the FYI on that arc when its about places it nowhere or there, so the arc's messages show it and fyi unplaced does not", async (t) => {
  const { library, act, arcOf } = await fyiVerbs(t);
  const arcA = await library.createArc({ title: "Alpha", intent: "An intent", endState: "An end state" });
  const arcB = await library.createArc({ title: "Beta", intent: "An intent", endState: "An end state" });
  const research = await library.writeKnowledge("research", RESEARCH);
  const onA = await library.addIncrement({ arc: arcA.id, title: "Work in alpha", objective: "Test it", body: "Red then green" });
  const make = async (about: string, arc: string, at: string, replaces?: string) => {
    const said = await act("new", { title: `About ${about}`, what: "It happened", about, at, by: undefined, replaces, answers: undefined, arc });
    const id = /fyi_[0-9a-f]{12}/.exec(said)?.[0];
    assert.ok(id, said);
    return { id, said };
  };

  const path = await make("packages/library", arcB.id, "2026-12-01T09:00:00.000Z");
  assert.equal(await arcOf(path.id), arcB.id, "a path places nowhere, so --arc places it");
  assert.ok(path.said.includes(arcB.id) && !/unplaced/i.test(path.said), path.said);
  const [report] = (await library.unheardFyis()).filter(({ fields }) => fields.about === research.id);
  assert.ok(report, "the research report's FYI is waiting, on no arc");
  const unlinked = await make(research.id, arcB.id, "2026-12-01T09:01:00.000Z", report.id);
  assert.equal(unlinked.id, report.id, "it replaced the report in place");
  assert.equal(await arcOf(unlinked.id), arcB.id, "a research record no increment links places nowhere, so --arc places it, also when it replaces the automatic FYI");
  const same = await make(onA.id, arcA.id, "2026-12-01T09:02:00.000Z");
  assert.equal(await arcOf(same.id), arcA.id, "an about placing it on the same arc is fine");

  const messagesB = (await library.arcMessages(arcB.id)).map(({ record }) => record.id);
  assert.ok(messagesB.includes(path.id) && messagesB.includes(unlinked.id) && !messagesB.includes(same.id), messagesB.join(", "));
  const unplaced = await act("unplaced", {});
  assert.ok(!unplaced.includes(path.id) && !unplaced.includes(unlinked.id), unplaced);
});

test("12.37 · fyi new declares --arc as an optional input, so a call naming no arc is not refused as missing one", () => {
  const family = LIBRARY_FAMILIES.find((one) => one.name === "fyi")!;
  const create = family.verbs.find((one) => mounted(one.command) && one.command.name === "new")!;
  assert.equal(create.inputs.arc?.kind, "text");
  assert.equal((create.inputs.arc as { optional?: boolean }).optional, true);
});

test("12.37 · fyi new --arc refuses, writing nothing, an --arc naming no arc or an about placing the FYI on another arc, naming that arc, also before a research FYI is replaced", async (t) => {
  const { library, act } = await fyiVerbs(t);
  const arcA = await library.createArc({ title: "Alpha", intent: "An intent", endState: "An end state" });
  const arcB = await library.createArc({ title: "Beta", intent: "An intent", endState: "An end state" });
  const onA = await library.addIncrement({ arc: arcA.id, title: "Work in alpha", objective: "Test it", body: "Red then green" });
  const research = await library.writeKnowledge("research", RESEARCH);
  const automatic = (await library.unheardFyis()).filter(({ fields }) => fields.about === research.id);
  assert.equal(automatic.length, 1, "the research record's automatic FYI is waiting");
  await library.addIncrement({ arc: arcA.id, title: "Reads the research", objective: "Test it", body: "Red then green", links: [research.id] });
  const ask = (about: string, arc: string, replaces?: string) => act("new", { title: `About ${about}`, what: "It happened", about, at: "2026-12-01T09:00:00.000Z", by: undefined, replaces, answers: undefined, arc });

  const history = await library.history();
  await assert.rejects(ask(onA.id, arcB.id), (error: unknown) => error instanceof VerbRefusal && error.message.includes(arcA.id));
  await assert.rejects(ask("packages/library", "arc_000000000000"), VerbRefusal);
  await assert.rejects(ask("packages/library", onA.id), VerbRefusal);
  await assert.rejects(ask(research.id, arcB.id, automatic[0]!.id), (error: unknown) => error instanceof VerbRefusal && error.message.includes(arcA.id));
  await assert.rejects(ask(research.id, arcB.id), (error: unknown) => error instanceof VerbRefusal && error.message.includes(arcA.id));
  assert.deepEqual(await library.history(), history, "a refusal writes nothing");
  assert.deepEqual((await library.list("fyi")).find(({ id }) => id === automatic[0]!.id), automatic[0], "the research's unheard FYI is left unedited");
});

test("12.33 · fyi new --replaces refuses a comma-separated list holding whitespace inside an id, with the same PowerShell-quoting refusal adr's id lists give, and writes nothing", async (t) => {
  const { library, act } = await fyiVerbs(t);
  let expected: unknown;
  try {
    idList("fyi_aaaaaaaaaaaa fyi_bbbbbbbbbbbb", "replaces");
  } catch (error) {
    expected = error;
  }
  assert.ok(expected instanceof VerbRefusal, "the sibling splitter refuses the same list");
  const before = (await library.list("fyi")).length;
  await assert.rejects(
    act("new", { title: "Refused", what: "No", about: "PR #33", at: undefined, by: undefined, replaces: "fyi_aaaaaaaaaaaa fyi_bbbbbbbbbbbb", answers: undefined }),
    (error: unknown) => error instanceof VerbRefusal && error.message === (expected as VerbRefusal).message && error.misuse === (expected as VerbRefusal).misuse,
  );
  assert.equal((await library.list("fyi")).length, before, "no FYI was written");
});

test("12.35 · fyi list offers only the FYIs offeredFyis gives, so one read with an open question or heard with its settling is not listed on its own", async (t) => {
  const { library, act } = await fyiVerbs(t);
  const arc = await library.createArc({ title: "Launch", intent: "An intent", endState: "An end state" });
  const ask = () => library.raiseQuestion({ arc: arc.id, ...ASKED_QUESTION });
  const make = (title: string, about: string, at: string) => library.recordFyi({ title, what: `${title} happened`, about, by: "session:s", at, reason: "broken" });
  const open = await ask();
  const settledAfter = await ask();
  const settledBefore = await ask();
  await library.settleQuestion(settledBefore.id, { answer: "Mailgun" });
  await make("Read with the open question", open.id, "2020-01-01T00:00:00.000Z");
  await make("Heard with its settling", settledAfter.id, "2020-01-02T00:00:00.000Z");
  assert.equal(await act("list", {}), "No FYIs waiting to be heard.");

  await library.settleQuestion(settledAfter.id, { answer: "SES" });
  const news = await make("News after his answer", settledBefore.id, "2099-01-01T00:00:00.000Z");
  const plain = await make("A routine was paused", "process_000000000001", "2099-01-02T00:00:00.000Z");
  const listed = await act("list", {});
  assert.ok(listed.startsWith("FYIs waiting to be heard, oldest first (2):"), listed);
  assert.ok(listed.indexOf(news.id) > 0 && listed.indexOf(news.id) < listed.indexOf(plain.id), listed);
  assert.doesNotMatch(listed, /Read with the open question|Heard with its settling/);
});

test("12.35 · fyi new's --about says to name the question when the FYI is about one", () => {
  const family = LIBRARY_FAMILIES.find((one) => one.name === "fyi")!;
  const create = family.verbs.find((one) => mounted(one.command) && one.command.name === "new")!;
  assert.match((create.inputs.about as { describe: string }).describe, /question/);
});

function reaching(library: Library, reachAll: Library["reachAll"]): Library {
  return new Proxy(library, {
    get: (target, key) => {
      if (key === "reachAll") return reachAll;
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function reachingOnly(library: Library, projects: readonly string[]): Library {
  return reaching(library, async () => (await library.reachAll()).filter(({ project }) => projects.includes(project)));
}

test("12.38 · fyi list --project <project|all> lists the unheard FYIs of each named library (all: this folder's and every one it reaches), each section headed `project <name>:` and each in fyi list's own form; a library it cannot open is said under its name; with no --project it lists this folder's as before", async (t) => {
  const storytree = await connect({ url: testServerUrl() });
  const [factoryName, productName, outsideName] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
  t.after(async () => {
    try {
      for (const name of [productName, factoryName, outsideName]) await storytree.dropProject(name).catch(() => undefined);
    } finally {
      await storytree.close();
    }
  });
  const factory = await storytree.openProject(factoryName);
  await factory.markFactory();
  const product = await storytree.openProject(productName);
  await product.recordFactory(factoryName);
  const outside = await storytree.openProject(outsideName);
  await factory.recordFyi({ reason: "broken", title: "The runner was upgraded", what: "Node 24 now", about: "PR #40", at: "2026-12-01T09:00:00.000Z", by: "session:lane" });
  await product.recordFyi({ reason: "broken", title: "The domain was bought", what: "ricky.example is live", about: "PR #41", at: "2026-12-02T09:00:00.000Z", by: "session:lane" });
  const told = await product.recordFyi({ reason: "broken", title: "The logo changed", what: "A new mark", about: "PR #42", at: "2026-12-03T09:00:00.000Z", by: "session:lane" });
  await product.markFyisHeard([told.id]);
  await outside.recordFyi({ reason: "broken", title: "Somebody else's news", what: "Not ours", about: "PR #43", at: "2026-12-04T09:00:00.000Z", by: "session:lane" });
  const family = LIBRARY_FAMILIES.find((one) => one.name === "fyi")!;
  const list = family.verbs.find((one) => mounted(one.command) && one.command.name === "list")!;
  const contextOf = (library: typeof factory): LibraryVerbContext => ({
    library, project: library.name, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" },
    claims: async () => [],
    testedNumbers: async () => ({ tested: [], untested: [] }),
  });
  const run = async (library: typeof factory, project: string[] | undefined): Promise<string> => (await list.act({ increment: undefined, project } as never, contextOf(library), WORDS)).text;

  const factoryOwn = await run(factory, undefined);
  const productOwn = await run(product, undefined);
  assert.match(factoryOwn, /^FYIs waiting to be heard, oldest first \(1\):\n[^\n]*The runner was upgraded/, "with no --project it lists this folder's as before");
  assert.doesNotMatch(factoryOwn, /The domain was bought/);

  assert.equal(await run(factory, [productName]), `project ${productName}:\n${productOwn}`, "a named project's unheard FYIs, in fyi list's own form");
  assert.doesNotMatch(productOwn, /The logo changed/, "a heard FYI is not listed");

  const ofThisTest = reachingOnly(factory, [factoryName, productName, outsideName]);
  assert.equal(await run(ofThisTest, ["all"]), `project ${factoryName}:\n${factoryOwn}\n\nproject ${productName}:\n${productOwn}`, "this folder's first, then each reached library, none outside the circle");
  assert.doesNotMatch(await run(ofThisTest, ["all"]), /Somebody else's news/);

  const unreadable = reaching(factory, async () => [{ project: "elsewhere", unopened: "permission denied for table record" }]);
  const shut = contextOf(unreadable);
  const said = (await list.act({ increment: undefined, project: ["all"] } as never, shut, WORDS)).text;
  assert.match(said, /project elsewhere: not read: it could not be opened from this computer: permission denied for table record/);
  assert.match(said, new RegExp(`^project ${factoryName}:\\n`), "the folder's own is still read");
});

test("12.26 · fyi unplaced --project <project|all> lists the unplaced FYIs of each named library (all: this folder's and every one it reaches), each section headed `project <name>:` in fyi unplaced's own form, a library with none saying so and one it cannot open said under its name; with no --project it lists this folder's as before", async (t) => {
  const storytree = await connect({ url: testServerUrl() });
  const [factoryName, productName] = [uniqueProjectName(), uniqueProjectName()];
  t.after(async () => {
    try {
      for (const name of [productName, factoryName]) await storytree.dropProject(name).catch(() => undefined);
    } finally {
      await storytree.close();
    }
  });
  const factory = await storytree.openProject(factoryName);
  await factory.markFactory();
  const product = await storytree.openProject(productName);
  await product.recordFactory(factoryName);
  const older = await product.recordFyi({ title: "The domain was bought", what: "ricky.example is live", about: "PR #41", at: "2026-12-02T09:00:00.000Z", by: "session:lane" });
  const heard = await product.recordFyi({ title: "The logo changed", what: "A new mark", about: "PR #42", at: "2026-12-03T09:00:00.000Z", by: "session:lane" });
  await product.markFyisHeard([heard.id]);
  const arc = await product.createArc({ title: "Alpha", intent: "An intent", endState: "An end state" });
  await product.recordFyi({ title: "About the arc", what: "Placed", about: arc.id, at: "2026-12-04T09:00:00.000Z", by: "session:lane" });

  const unplaced = LIBRARY_FAMILIES.find((one) => one.name === "fyi")!.verbs.find((one) => mounted(one.command) && one.command.name === "unplaced")!;
  const run = async (library: typeof factory, ...projects: string[]): Promise<string> => {
    const input = commandInput(unplaced, {
      word: () => undefined,
      flag: (name) => (name === "project" ? projects[0] : undefined),
      flags: (name) => (name === "project" ? projects : []),
      has: (name) => name === "project" && projects.length > 0,
      names: () => (projects.length > 0 ? ["project"] : []),
    });
    const context: LibraryVerbContext = {
      library, project: library.name, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" },
      claims: async () => [],
      testedNumbers: async () => ({ tested: [], untested: [] }),
    };
    return (await unplaced.act(input, context, WORDS)).text;
  };
  const productOwn = [
    "Unplaced FYIs, newest first (2):",
    `  2026-12-03 09:00  ${heard.id}  The logo changed\n      A new mark (about PR #42, by session:lane)`,
    `  2026-12-02 09:00  ${older.id}  The domain was bought\n      ricky.example is live (about PR #41, by session:lane)`,
  ].join("\n");
  const factorySection = `project ${factoryName}:\nNo FYIs are unplaced.`;
  const productSection = `project ${productName}:\n${productOwn}`;

  assert.equal(await run(factory), "No FYIs are unplaced.", "with no --project it lists this folder's as before");
  assert.equal(await run(product), productOwn, "with no --project it lists this folder's as before");
  assert.equal(await run(factory, productName), productSection, "another project's unplaced FYIs, as the voice sweep's step asks");
  assert.equal(await run(factory, productName, factoryName), `${productSection}\n\n${factorySection}`, "each named library");
  assert.equal(await run(reachingOnly(factory, [factoryName, productName]), "all"), `${factorySection}\n\n${productSection}`, "this folder's and every one it reaches");

  const unreadable = reaching(factory, async () => [{ project: "elsewhere", unopened: "permission denied for table record" }]);
  assert.equal(await run(unreadable, "all"), `${factorySection}\n\nproject elsewhere: not read: it could not be opened from this computer: permission denied for table record`);
});

const NOTE_A = "voice.note_aaaaaaaaaaaa";
const NOTE_B = "voice.note_bbbbbbbbbbbb";
const idsIn = (text: string): string[] => text.match(/fyi_[0-9a-f]{12}/g) ?? [];

async function newFyi(cli: (name: string, words: readonly string[], flags: Readonly<Record<string, string>>) => Promise<string>, flags: Readonly<Record<string, string>>): Promise<string> {
  const said = await cli("new", [], { what: "What happened", by: "session:s", at: "2026-12-01T09:00:00.000Z", ...flags });
  const [id] = idsIn(said);
  assert.ok(id, said);
  return id;
}

test("12.43 · fyi list counts and reads a reply to a question note, a research report and a plain FYI with a reason, and neither a plain one with none nor one answering a note of another kind, which stay unheard on their arc and are listed by fyi list --held-back", async (t) => {
  const { library, project, cli } = await fyiVerbs(t);
  await keepVoiceNotesIn(project, { [NOTE_A]: "question", [NOTE_B]: "change" });
  const arc = await library.createArc({ title: "Launch", intent: "An intent", endState: "An end state" });
  const research = await library.writeKnowledge("research", RESEARCH);
  const [report] = (await library.unheardFyis()).filter(({ fields }) => fields.about === research.id);
  assert.ok(report, "the research report's FYI is waiting");
  const reply = await newFyi(cli, { title: "The mailer is set up", about: "PR #1", arc: arc.id, answers: NOTE_A });
  const plain = await newFyi(cli, { title: "A build started", about: "PR #2", arc: arc.id });
  const unasked = await newFyi(cli, { title: "The change is in", about: "PR #4", arc: arc.id, answers: NOTE_B, at: "2026-12-01T09:30:00.000Z" });

  const before = await cli("list");
  assert.ok(before.startsWith("FYIs waiting to be heard, oldest first (2):"), before);
  assert.deepEqual(idsIn(before).sort(), [report.id, reply].sort(), before);

  const broken = await newFyi(cli, { title: "Cloud builds are blocked", about: "PR #3", arc: arc.id, reason: "broken" });
  const listed = await cli("list");
  assert.ok(listed.startsWith("FYIs waiting to be heard, oldest first (3):"), listed);
  assert.deepEqual(idsIn(listed).sort(), [report.id, reply, broken].sort(), listed);
  for (const read of [report.fields.title, "The mailer is set up", "Cloud builds are blocked"]) assert.ok(listed.includes(read), `${read} in ${listed}`);
  assert.doesNotMatch(listed, /A build started/);

  assert.deepEqual(idsIn(await cli("list", [], { "held-back": true })), [plain, unasked]);
  const messages = (await library.arcMessages(arc.id)).map(({ record }) => record.id);
  for (const held of [plain, unasked]) {
    assert.ok(messages.includes(held), `${held} is on its arc's messages`);
    assert.equal(((await library.get(held))!.fields as { heardAt?: string }).heardAt, undefined, "and is not marked heard");
  }
});

test("12.44 · fyi new --reason stuck|broken|costing|asked keeps the reason on the FYI, and fyi reason <id> --reason names or changes it; fyi list and fyi read print it, any other word is refused with nothing written, and none or no --reason leaves the FYI with no reason", async (t) => {
  const { library, cli, verbOf } = await fyiVerbs(t);
  const fieldsOf = async (id: string) => (await library.get(id))!.fields as unknown as Record<string, unknown>;
  const made = await newFyi(cli, { title: "Cloud builds are blocked", about: "PR #1", reason: "broken" });
  assert.equal((await fieldsOf(made)).reason, "broken");
  const listedAs = (reason: string) => `FYIs waiting to be heard, oldest first (1):\n  2026-12-01 09:00  ${made}  Cloud builds are blocked\n      What happened (about PR #1, by session:s, reason ${reason})`;
  const body = "Cloud builds are blocked\nat 2026-12-01T09:00:00.000Z, about PR #1, by session:s\n\nWhat happened";
  assert.equal(await cli("list"), listedAs("broken"));
  assert.equal(await cli("read", [made]), `${body}\n\nReason: broken`);

  assert.equal(verbOf("reason")?.writes, true, "a door runs it as a write, handing it the session as writer");
  for (const reason of ["stuck", "costing", "asked"]) {
    await cli("reason", [made], { reason });
    assert.equal((await fieldsOf(made)).reason, reason);
    assert.equal(await cli("list"), listedAs(reason));
    assert.equal(await cli("read", [made]), `${body}\n\nReason: ${reason}`);
  }
  assert.equal((await library.history({ id: made })).at(-1)!.actor, "session:lane");

  await cli("reason", [made], { reason: "none" });
  assert.ok(!("reason" in (await fieldsOf(made))), "none takes the reason away");
  assert.equal(await cli("read", [made]), body);
  assert.equal(await cli("list"), "No FYIs waiting to be heard.");
  await cli("reason", [made], { reason: "stuck" });
  assert.equal((await fieldsOf(made)).reason, "stuck", "one with no reason can be given one");

  for (const flags of [{ reason: "none" }, {}] as Record<string, string>[]) {
    const bare = await newFyi(cli, { title: "A build started", about: "PR #2", ...flags });
    assert.ok(!("reason" in (await fieldsOf(bare))), JSON.stringify(flags));
  }

  const history = await library.history();
  const refused = (word: string) => (error: unknown) => error instanceof VerbRefusal && error.message.includes(word);
  await assert.rejects(newFyi(cli, { title: "Refused", about: "PR #3", reason: "urgent" }), refused("urgent"));
  await assert.rejects(cli("reason", [made], { reason: "urgent" }), refused("urgent"));
  await assert.rejects(cli("reason", ["fyi_000000000000"], { reason: "broken" }), refused("fyi_000000000000"));
  assert.deepEqual(await library.history(), history, "a refusal writes nothing");
});

test("12.44 · fyi list's line says the reason after who noticed it and before where it is placed, what it folds and the note it answers", async (t) => {
  const { library, cli } = await fyiVerbs(t);
  const story = await library.addStory({ title: "Visitor can sign up" });
  const capability = await library.addCapability({ title: "Email form", story: story.id });
  const arc = await library.createArc({ title: "Launch", intent: "An intent", endState: "An end state" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Work", objective: "Test it", body: "Red then green", capabilities: [capability.id] });

  const older = await newFyi(cli, { title: "The form is down", about: capability.id, reason: "broken", at: "2026-12-01T08:00:00.000Z" });
  const newer = await newFyi(cli, { title: "The form is still down", about: capability.id, reason: "costing", answers: NOTE_A });
  const folded = await cli("list");
  assert.ok(folded.includes(`What happened (about ${capability.id}, by session:s, reason costing, folds ${older}, answers ${NOTE_A})`), folded);

  const touching = await cli("list", [], { increment: increment.id });
  assert.ok(touching.includes(`${newer}  The form is still down\n      What happened (about ${capability.id}, by session:s, reason costing, on ${arc.id}, answers ${NOTE_A})`), touching);
});

test("12.45 · an FYI that does not reach the owner folds no FYI that does: fyi list still lists the older one, and marking either heard leaves the other unheard", async (t) => {
  const { library, project, cli } = await fyiVerbs(t);
  await keepVoiceNotesIn(project, { [NOTE_A]: "question", [NOTE_B]: "question" });
  const make = (title: string, about: string, at: string, extra: Record<string, unknown> = {}) =>
    library.recordFyi(untyped({ title, what: `${title} happened`, about, by: "session:s", at: `2026-12-01T${at}:00.000Z`, ...extra }));
  const reply = await make("The mailer is set up", "PR #7", "09:00", { answers: NOTE_A });
  const heldAbove = await make("A build started", "PR #7", "10:00");
  const heldBelow = await make("A check was queued", "PR #8", "09:30");
  const replyAbove = await make("The domain was bought", "PR #8", "10:30", { answers: NOTE_B });
  const heardAt = async (id: string) => ((await library.get(id))!.fields as { heardAt?: string }).heardAt;

  const listed = await cli("list");
  assert.deepEqual(idsIn(listed), [reply.id, replyAbove.id], listed);
  assert.doesNotMatch(listed, /folds/);
  await cli("heard", [heldAbove.id]);
  assert.equal(await heardAt(reply.id), undefined, "marking the held-back one leaves the older reply unheard");
  await cli("heard", [replyAbove.id]);
  assert.equal(await heardAt(heldBelow.id), undefined, "marking the reply leaves the older held-back one unheard");

  const broken = await make("Cloud builds are blocked", "PR #9", "11:00", { reason: "broken" });
  const after = await make("A retry was queued", "PR #9", "12:00");
  const again = await cli("list");
  assert.deepEqual(idsIn(again), [reply.id, broken.id], again);
  await cli("heard", [after.id]);
  assert.equal(await heardAt(broken.id), undefined);
});

test("12.46 · fyi list --held-back lists every unheard FYI the rule keeps from the owner, oldest first, one a later message replaced included and none folded; with --since, only those from that time on; a time it cannot read is refused", async (t) => {
  const { library, project, cli } = await fyiVerbs(t);
  const arc = await library.createArc({ title: "Launch", intent: "An intent", endState: "An end state" });
  const make = (title: string, about: string, at: string, extra: Record<string, unknown> = {}) =>
    library.recordFyi(untyped({ title, what: `${title} happened`, about, by: "session:s", at, ...extra }));
  const heldBack = (flags: Record<string, string> = {}) => cli("list", [], { "held-back": true, ...flags });
  assert.deepEqual(idsIn(await heldBack()), [], "nothing is held back yet");

  const late = await make("Plain late", "PR #1", "2026-12-02T09:00:00.000Z");
  const early = await make("Plain early", "PR #1", "2026-12-01T09:00:00.000Z");
  const replaced = await make("Plain replaced", "PR #1", "2026-12-01T10:00:00.000Z");
  await library.raiseQuestion(untyped({ arc: arc.id, ...ASKED_QUESTION, replaces: [replaced.id] }));
  await make("Cloud builds are blocked", "PR #1", "2026-12-01T09:30:00.000Z", { reason: "broken" });
  await keepVoiceNotesIn(project, { [NOTE_A]: "question", [NOTE_B]: "change" });
  await make("The mailer is set up", "PR #1", "2026-12-01T11:00:00.000Z", { answers: NOTE_A });
  const unasked = await make("The change is in", "PR #4", "2026-12-02T10:00:00.000Z", { answers: NOTE_B });
  const titled = await make("What your answer found: it works", "PR #2", "2026-12-02T11:00:00.000Z");
  await library.writeKnowledge("research", RESEARCH);
  const heard = await make("Already heard", "PR #3", "2026-12-01T13:00:00.000Z");
  await library.markFyisHeard([heard.id]);
  const history = await library.history();

  const all = await heldBack();
  assert.deepEqual(idsIn(all), [early.id, replaced.id, late.id, unasked.id, titled.id], all);
  assert.ok(all.includes(`${early.id}  Plain early\n      Plain early happened (about PR #1, by session:s)`), all);
  assert.doesNotMatch(all, /folds/);
  assert.deepEqual(idsIn(await heldBack({ since: "2026-12-01T10:00:00.000Z" })), [replaced.id, late.id, unasked.id, titled.id], "from that time on, that moment included");
  assert.deepEqual(idsIn(await heldBack({ since: "2026-12-01T11:00:00+01:00" })), [replaced.id, late.id, unasked.id, titled.id], "the same moment written in another zone");
  assert.deepEqual(idsIn(await heldBack({ since: "2026-12-02T11:00:00.001Z" })), []);
  await assert.rejects(heldBack({ since: "yesterday" }), (error: unknown) => error instanceof VerbRefusal && error.message.includes("yesterday"));
  assert.equal(await heldBack({ project }), `project ${project}:\n${all}`, "a named library's too");
  assert.deepEqual(await library.history(), history, "the list writes nothing");
});

test("12.46 · fyi list --since without --held-back is refused, saying --since goes with --held-back", async (t) => {
  const { cli } = await fyiVerbs(t);
  await assert.rejects(cli("list", [], { since: "2026-12-01T09:00:00.000Z" }), (error: unknown) => error instanceof VerbRefusal && error.message.includes("--since") && error.message.includes("--held-back"));
});

test("12.47 · fyi new refuses, naming the older FYI and writing nothing, an FYI with no reason whose --replaces names an unheard one that reaches the owner, and records it given --reason none", async (t) => {
  const { library, cli } = await fyiVerbs(t);
  const broken = await newFyi(cli, { title: "Cloud builds are blocked", about: "PR #1", reason: "broken" });
  const history = await library.history();
  await assert.rejects(newFyi(cli, { title: "It moved on", about: "PR #1", replaces: broken }), (error: unknown) => error instanceof VerbRefusal && error.message.includes(broken));
  assert.deepEqual(await library.history(), history, "a refusal writes nothing");

  await newFyi(cli, { title: "Cloud builds run again", about: "PR #1", replaces: broken, reason: "none" });
  assert.equal(await cli("list"), "No FYIs waiting to be heard.");
});

test("12.31 · fyi unheard names the reason asked on an FYI that would not reach the owner, so fyi list offers it, leaves the reason of one that reaches him as it was, and leaves one not heard unedited", async (t) => {
  const { library, project, cli } = await fyiVerbs(t);
  await keepVoiceNotesIn(project, { [NOTE_A]: "question" });
  const make = (title: string, about: string, extra: Record<string, unknown> = {}) =>
    library.recordFyi(untyped({ title, what: `${title} happened`, about, by: "session:s", at: "2026-12-01T09:00:00.000Z", ...extra }));
  const plain = await make("A build started", "PR #1");
  const never = await make("A check was queued", "PR #2");
  await cli("heard", [plain.id]);
  const neverHistory = await library.history({ id: never.id });
  await cli("unheard", [plain.id, never.id]);
  const listed = await cli("list");
  assert.ok(listed.includes(`${plain.id}  A build started\n      A build started happened (about PR #1, by session:s, reason asked)`), listed);
  assert.deepEqual(idsIn(listed), [plain.id], listed);
  assert.deepEqual(await library.history({ id: never.id }), neverHistory, "one not heard is left unedited");

  const broken = await make("Cloud builds are blocked", "PR #3", { reason: "broken" });
  const reply = await make("The mailer is set up", "PR #4", { answers: NOTE_A });
  await cli("heard", [broken.id, reply.id]);
  await cli("unheard", [broken.id, reply.id]);
  assert.equal(((await library.get(broken.id))!.fields as { reason?: string }).reason, "broken");
  assert.ok(!("reason" in (await library.get(reply.id))!.fields), "a reply reaches him already");
});

test("12.24 · fyi new about a research record, with --arc or without, with no --replaces adds a second FYI and leaves the record's unheard FYI unedited", async (t) => {
  const { library, cli } = await fyiVerbs(t);
  const arc = await library.createArc({ title: "Beta", intent: "An intent", endState: "An end state" });
  const research = await library.writeKnowledge("research", RESEARCH);
  const [report] = (await library.unheardFyis()).filter(({ fields }) => fields.about === research.id);
  assert.ok(report, "the research report's FYI is waiting");
  const written = await library.history({ id: report.id });

  const placed = await newFyi(cli, { title: "It bears on beta", about: research.id, arc: arc.id });
  const bare = await newFyi(cli, { title: "It bears on the mailer", about: research.id });

  const about = (await library.unheardFyis()).filter(({ fields }) => fields.about === research.id).map(({ id }) => id).sort();
  assert.deepEqual(about, [report.id, placed, bare].sort(), "each is added beside the report");
  assert.deepEqual(await library.history({ id: report.id }), written, "the report is left unedited");
});

test("12.50 · fyi new's reply says Replaced with the id of each message the new FYI replaces, an FYI rewritten in place included, and does not say Replaced when it replaces none", async (t) => {
  const { library, cli } = await fyiVerbs(t);
  const research = await library.writeKnowledge("research", RESEARCH);
  const [report] = (await library.unheardFyis()).filter(({ fields }) => fields.about === research.id);
  assert.ok(report, "the research report's FYI is waiting");
  const say = (title: string, about: string, flags: Readonly<Record<string, string>> = {}) => cli("new", [], { title, about, what: "What happened", by: "session:s", at: "2026-12-01T09:00:00.000Z", ...flags });
  const replacedIn = (said: string) => {
    assert.ok(said.includes("Replaced"), said);
    return said.slice(said.indexOf("Replaced"));
  };

  const one = await say("A build started", "PR #1");
  const two = await say("A check was queued", "PR #2");
  const beside = await say("It bears on the mailer", research.id);
  for (const said of [one, two, beside]) assert.doesNotMatch(said, /Replaced/);

  const older = [one, two].map((said) => idsIn(said)[0]!);
  const both = replacedIn(await say("Both are done", "PR #3", { replaces: older.join(",") }));
  for (const id of older) assert.ok(both.includes(id), `${id} in ${both}`);

  const inPlace = replacedIn(await say("Read the findings first", research.id, { replaces: report.id }));
  assert.ok(inPlace.includes(report.id), `${report.id} in ${inPlace}`);
});
