import assert from "node:assert/strict";
import { test } from "node:test";

import { withStorytree, untyped } from "../../testing/library-api.js";
import { later } from "../../map/health/testing/health-record.js";
import { uniqueProjectName } from "../../testing/pg.js";
import { LIBRARY_SCHEMA } from "../../project/index.js";
import { MemoryTransactions, SchemaRecords, type SchemaRecord } from "../../records/index.js";
import { WorkInFlight } from "../index.js";
import { checkMessageLinks } from "./message-links.js";
import { refuseUnlessRuleAnswers } from "./rule-retirements.js";

const ENGINES = { title: "Voice engines compared", description: "Three speech engines tried on the box", researched: "2026-11-05", findings: "One is fast enough" };
const TWIN_BUILD = {
  title: "Twin build",
  description: "Does the Map help agents?",
  arms: [{ name: "on", description: "Map reads on" }, { name: "off", description: "Map reads off" }],
  hypotheses: ["Lanes with Map reads spend fewer tokens"],
  measures: ["Tokens per landed increment"],
  criteria: { helps: "Fewer tokens", noHelp: "Within 5%", inconclusive: "An arm stops early" },
  budget: "The owner's subscription",
  stopRules: ["Stop at 14 days"],
  frozen: "2026-11-05T03:00:00.000Z",
};

async function reportOf(lib: { unheardFyis(): Promise<SchemaRecord<"fyi">[]> }, about: string): Promise<SchemaRecord<"fyi">> {
  const [report, ...rest] = (await lib.unheardFyis()).filter(({ fields }) => fields.about === about);
  assert.ok(report !== undefined && rest.length === 0, `one automatic FYI about ${about}`);
  return report;
}

test("12.23 recordFyi keeps what the owner should know with its title, what happened, when, what it is about and who noticed it; unheardFyis lists those he has not heard, oldest first; markFyisHeard marks them heard, so they are listed no more but stay in history, and refuses an id that is no FYI with nothing written (ADR-1607 D10)", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const later = await lib.recordFyi({ title: "The exemptions list changed", what: "Two paths were added to the secret check's exemptions", about: "PR #31", by: "session:lane", at: "2026-10-27T09:00:00.000Z" }, { actor: "session:lane" });
    const earlier = await lib.recordFyi({ title: "A routine was paused", what: "The nightly sweep was switched off", about: "process_000000000001", by: "routine:sweep", at: "2026-10-26T09:00:00.000Z" });
    assert.deepEqual(later.fields, { title: "The exemptions list changed", what: "Two paths were added to the secret check's exemptions", about: "PR #31", by: "session:lane", at: "2026-10-27T09:00:00.000Z" });
    assert.equal((await lib.history({ id: later.id })).at(-1)!.actor, "session:lane");
    assert.deepEqual((await lib.unheardFyis()).map(({ id }) => id), [earlier.id, later.id], "oldest first");

    await assert.rejects(lib.markFyisHeard([earlier.id, "fyi_000000000000"]), /fyi_000000000000/);
    assert.deepEqual((await lib.unheardFyis()).map(({ id }) => id), [earlier.id, later.id], "a refused mark writes nothing");

    assert.deepEqual(await lib.markFyisHeard([earlier.id], { actor: "person:owner" }), [earlier.id]);
    assert.equal((await lib.history({ id: earlier.id })).at(-1)!.actor, "person:owner");
    assert.deepEqual((await lib.unheardFyis()).map(({ id }) => id), [later.id]);
    const heard = await lib.get(earlier.id);
    assert.match((heard!.fields as { heardAt?: string }).heardAt ?? "", /^\d{4}-\d{2}-\d{2}T/, "a heard FYI stays, with when it was heard");
    assert.deepEqual(await lib.markFyisHeard([earlier.id]), [], "one already heard is left as it was");

    await assert.rejects(lib.recordFyi(untyped({ title: "", what: "x", about: "y", by: "z" })), (error: Error) => error.name === "SchemaError");
    const now = await lib.recordFyi({ title: "No time given", what: "It is stamped now", about: "packages/library", by: "watcher" });
    assert.match(now.fields.at, /^\d{4}-\d{2}-\d{2}T/);

    await lib.markFyisHeard([later.id, now.id]);
    const tied = await Promise.all(["One", "Two", "Three"].map((title) => lib.recordFyi({ title, what: "At the same moment", about: "PR #32", by: "watcher", at: "2026-10-28T09:00:00.000Z" })));
    assert.deepEqual((await lib.unheardFyis()).map(({ id }) => id), tied.map(({ id }) => id).sort(), "FYIs of the same moment are listed by id");
  });
});

test("12.24 · recordFyi about a research or frozen experiment record rewrites that record's unheard FYI in place when its replaces names that FYI; naming none of them, it is added beside it and the older FYI is left unedited; once that FYI was heard, or about anything else, it is added", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const idsAbout = async (about: string) => (await lib.unheardFyis()).filter(({ fields }) => fields.about === about).map(({ id }) => id).sort();
    const research = await lib.writeKnowledge("research", ENGINES);
    const experiment = await lib.writeKnowledge("experiment", TWIN_BUILD);
    const otherResearch = await lib.writeKnowledge("research", { ...ENGINES, title: "Mailers compared" });
    const otherReport = await reportOf(lib, otherResearch.id);
    const unrelated = await lib.recordFyi({ title: "A pull request opened", what: "It is open", about: "PR #3", by: "watcher", at: "2026-11-06T08:00:00.000Z" });
    const onRecord = (about: string, title: string, replaces?: string[]) => ({ title, what: "It happened", about, by: "session:lane", at: "2026-11-06T09:00:00.000Z", ...(replaces === undefined ? {} : { replaces }) });

    for (const record of [research, experiment]) {
      const report = await reportOf(lib, record.id);
      const written = await lib.history({ id: report.id });

      const unnamed = await lib.recordFyi(onRecord(record.id, "On another matter"));
      const misnamed = await lib.recordFyi(onRecord(record.id, "After the pull request", [unrelated.id]));
      assert.deepEqual(await idsAbout(record.id), [report.id, unnamed.id, misnamed.id].sort(), "naming none of them, each is added beside the report");
      assert.deepEqual(await lib.history({ id: report.id }), written, "the report is left unedited");

      const standIn = onRecord(record.id, "The report, by hand", [report.id]);
      assert.equal((await lib.recordFyi(standIn)).id, report.id, "naming the report rewrites it in place");
      const { replaces, ...rewritten } = (await lib.get(report.id))!.fields as { replaces?: string[] };
      const { replaces: _named, ...given } = standIn;
      assert.deepEqual(rewritten, given);
      assert.deepEqual(replaces ?? [], [], "it does not name itself");
      assert.deepEqual(await idsAbout(record.id), [report.id, unnamed.id, misnamed.id].sort(), "no FYI is added");

      const kept = await lib.history({ id: report.id });
      assert.equal((await lib.recordFyi(onRecord(record.id, "That other matter, again", [unnamed.id]))).id, unnamed.id, "the one named is the one rewritten");
      assert.deepEqual(await lib.history({ id: report.id }), kept);
    }

    const beforeAcross = await idsAbout(research.id);
    const otherWritten = await lib.history({ id: otherReport.id });
    const across = await lib.recordFyi(onRecord(research.id, "Beside the mailers", [otherReport.id]));
    assert.deepEqual(await idsAbout(research.id), [...beforeAcross, across.id].sort(), "another record's report is not this record's");
    assert.deepEqual(await lib.history({ id: otherReport.id }), otherWritten);

    const heardResearch = await lib.writeKnowledge("research", { ...ENGINES, title: "Speech engines again" });
    const heard = await reportOf(lib, heardResearch.id);
    await lib.markFyisHeard([heard.id]);
    const heardHistory = await lib.history({ id: heard.id });
    const afterHeard = await lib.recordFyi(onRecord(heardResearch.id, "A second look is in", [heard.id]));
    assert.deepEqual(await idsAbout(heardResearch.id), [afterHeard.id], "after the report was heard, it is added beside it");
    assert.deepEqual(await lib.history({ id: heard.id }), heardHistory);

    const first = await lib.recordFyi(onRecord("PR #4", "A pull request opened"));
    const opened = await lib.history({ id: first.id });
    const second = await lib.recordFyi(onRecord("PR #4", "It went red", [first.id]));
    assert.notEqual(second.id, first.id, "an FYI about anything else is added");
    assert.deepEqual(await lib.history({ id: first.id }), opened);
  });
});

test("12.24 · recordFyi does not rewrite a report that another live message already replaced: the FYI naming it is added, so unheardFyis lists it, and the report is left unedited", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const arc = await lib.createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
    const research = await lib.writeKnowledge("research", ENGINES);
    const experiment = await lib.writeKnowledge("experiment", TWIN_BUILD);
    const report = await reportOf(lib, research.id);
    const frozenPlan = await reportOf(lib, experiment.id);
    await lib.recordFyi({ title: "The engines moved on", what: "It happened", about: "PR #5", by: "watcher", at: "2026-12-01T09:00:00.000Z", reason: "broken", replaces: [report.id] });
    await lib.raiseQuestion(untyped({ arc: arc.id, ...ASKED, replaces: [frozenPlan.id] }));

    for (const replaced of [report, frozenPlan]) {
      const written = await lib.history({ id: replaced.id });
      const next = await lib.recordFyi({ title: "A later word", what: "It happened", about: replaced.fields.about, by: "session:lane", at: "2026-12-01T10:00:00.000Z", replaces: [replaced.id] });
      assert.notEqual(next.id, replaced.id, "it is added, not written over the replaced report");
      assert.ok((await lib.unheardFyis()).some(({ id }) => id === next.id), "and it stays listed");
      assert.deepEqual(await lib.history({ id: replaced.id }), written);
    }
  });
});

test("12.49 · recordFyi refuses, writing nothing, an FYI about a research or experiment record whose replaces names that record's unheard FYI while its arc is another arc than the one that FYI is on, naming that FYI and its arc; on the same arc it is rewritten in place", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const arcA = await lib.createArc({ title: "Alpha", intent: "An intent", endState: "An end state" });
    const arcB = await lib.createArc({ title: "Beta", intent: "An intent", endState: "An end state" });
    const research = await lib.writeKnowledge("research", ENGINES);
    const experiment = await lib.writeKnowledge("experiment", TWIN_BUILD);
    const report = await reportOf(lib, research.id);
    const frozenPlan = await reportOf(lib, experiment.id);
    await lib.placeFyis([report.id, frozenPlan.id], arcA.id);
    await lib.addIncrement({ arc: arcB.id, title: "Reads the research", objective: "Test it", body: "Red then green", links: [research.id] });
    const onRecord = (about: string, replaces: string, extra: Record<string, unknown> = {}) => lib.recordFyi(untyped({ title: "For another arc", what: "It happened", about, by: "session:lane", at: "2026-12-01T09:00:00.000Z", replaces: [replaces], ...extra }));
    const refused = (fyi: string) => (error: unknown) => error instanceof RangeError && error.message.includes(fyi) && error.message.includes(arcA.id);

    const history = await lib.history();
    await assert.rejects(onRecord(research.id, report.id), refused(report.id), "its about places it on beta");
    await assert.rejects(onRecord(experiment.id, frozenPlan.id, { arc: arcB.id }), refused(frozenPlan.id), "its --arc places it on beta");
    assert.deepEqual(await lib.history(), history, "a refusal writes nothing");

    assert.equal((await onRecord(experiment.id, frozenPlan.id, { arc: arcA.id })).id, frozenPlan.id);
  });
});

test("12.44 · recordFyi about an experiment record that rewrites its unheard FYI in place, naming it in replaces, keeps the reason that FYI had when given no reason, and is not refused for replacing it though it still is for another that reaches the owner; the reason none takes it away", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const experiment = await lib.writeKnowledge("experiment", TWIN_BUILD);
    const { id } = await reportOf(lib, experiment.id);
    const rewrite = (title: string, extra: Record<string, unknown> = {}) => lib.recordFyi(untyped({ title, what: "It happened", about: experiment.id, by: "watcher", at: "2026-12-01T09:00:00.000Z", replaces: [id], ...extra }));
    const reasonOf = async () => ((await lib.get(id))!.fields as { reason?: string }).reason;

    assert.equal((await rewrite("The arms cannot start", { reason: "broken" })).id, id, "rewritten in place");
    assert.equal((await rewrite("The arms still cannot start")).id, id, "rewritten in place");
    assert.equal(await reasonOf(), "broken", "no reason given: the one it had stays");

    assert.equal((await rewrite("The arms have started", { reason: "none" })).id, id, "rewritten in place");
    assert.equal(await reasonOf(), undefined, "none takes the reason away");
    assert.deepEqual((await lib.offeredFyis()).map((fyi) => fyi.id), []);

    await rewrite("The arms broke again", { reason: "broken" });
    assert.equal(await reasonOf(), "broken");

    const other = await lib.recordFyi({ title: "The builds are stuck", what: "It happened", about: "PR #9", by: "watcher", at: "2026-12-01T09:00:00.000Z", reason: "stuck" });
    const history = await lib.history();
    await assert.rejects(rewrite("The arms and the builds", { replaces: [id, other.id] }), (error: unknown) => error instanceof RangeError && error.message.includes(other.id) && !error.message.includes(id));
    assert.deepEqual(await lib.history(), history, "a refusal writes nothing");
  });
});

test("12.25 · recordFyi places an FYI on an arc from what it is about: an arc, that arc; an increment or question, its arc; a research record, the arc of the earliest increment linking it; a contract or capability, the arc of the most recently updated increment listing that capability or linking that contract; anything else is left with no arc", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const placed = async (about: string, at: string, replaces?: string[]) => {
      const made = await lib.recordFyi({ title: `About ${about}`, what: "It happened", about, by: "session:lane", at, ...(replaces === undefined ? {} : { replaces }) });
      return (await lib.list("fyi")).find((one) => one.id === made.id)!.fields;
    };
    const story = await lib.addStory({ title: "Visitor can sign up" });
    const form = await lib.addCapability({ title: "Email form", story: story.id });
    const checks = await lib.addCapability({ title: "Checks", story: story.id });
    const contract = await lib.addContract({ title: "2.1 · Rejects a bad email", capability: form.id });
    const checkContract = await lib.addContract({ title: "3.1 · Checks the domain", capability: checks.id });
    const arcA = await lib.createArc({ title: "Alpha", intent: "An intent", endState: "An end state" });
    const arcB = await lib.createArc({ title: "Beta", intent: "An intent", endState: "An end state" });
    const arcC = await lib.createArc({ title: "Gamma", intent: "An intent", endState: "An end state" });
    const research = await lib.writeKnowledge("research", { title: "Voice engines compared", description: "Three speech engines tried on the box", researched: "2026-11-05", findings: "One is fast enough" });
    const unlinkedResearch = await lib.writeKnowledge("research", { title: "Unlinked", description: "No increment links it", researched: "2026-11-05", findings: "None" });
    const question = await lib.raiseQuestion({ arc: arcC.id, title: "Which?", stakes: "Blocks it", statement: "Which one?", context: "Two", options: "A or B" });

    assert.equal((await placed(form.id, "2026-12-01T09:00:00.000Z")).arc, undefined, "nothing lists the capability yet");

    const inA = await lib.addIncrement({ arc: arcA.id, title: "Work in alpha", objective: "Test it", body: "Red then green", capabilities: [form.id], links: [research.id] });
    await later();
    const inB = await lib.addIncrement({ arc: arcB.id, title: "Work in beta", objective: "Test it", body: "Red then green", links: [contract.id, research.id] });
    await later();
    await lib.addIncrement({ arc: arcC.id, title: "Work in gamma", objective: "Test it", body: "Red then green", capabilities: [checks.id] });

    assert.equal((await placed(arcB.id, "2026-12-01T09:01:00.000Z")).arc, arcB.id, "about an arc");
    assert.equal((await placed(inA.id, "2026-12-01T09:02:00.000Z")).arc, arcA.id, "about an increment");
    assert.equal((await placed(question.id, "2026-12-01T09:03:00.000Z")).arc, arcC.id, "about a question");
    const report = await reportOf(lib, research.id);
    assert.equal((await placed(research.id, "2026-12-01T09:04:00.000Z", [report.id])).arc, arcA.id, "about research, the earliest increment linking it, also when it replaces the automatic FYI");
    assert.equal((await placed(research.id, "2026-12-01T09:04:30.000Z")).arc, arcA.id, "about research with nothing to replace, the earliest increment linking it");
    assert.equal((await placed(contract.id, "2026-12-01T09:05:00.000Z")).arc, arcB.id, "about a contract an increment links, the newest one");
    assert.equal((await placed(form.id, "2026-12-01T09:06:00.000Z")).arc, arcA.id, "about a capability, the increment listing it, not beta's that only links its contract");
    assert.equal((await placed(checkContract.id, "2026-12-01T09:07:00.000Z")).arc, arcC.id, "about a contract whose capability an increment lists");
    assert.equal((await placed(checks.id, "2026-12-01T09:08:00.000Z")).arc, arcC.id, "about a capability an increment lists");

    await later();
    await lib.editIncrement(inA.id, { title: "Work in alpha, again" });
    assert.equal((await placed(contract.id, "2026-12-01T09:09:00.000Z")).arc, arcA.id, "the most recently updated increment wins: alpha now lists the contract's capability");

    for (const about of ["packages/library", "PR #12", "decision_000000000000", "contract_000000000000", unlinkedResearch.id, "increment_000000000000"]) {
      const fields = await placed(about, "2026-12-01T09:10:00.000Z");
      assert.ok(!("arc" in fields), `${about} is left unplaced`);
    }

  });
});

const ASKED = { title: "Which mailer?", stakes: "Sign-up waits", statement: "Mailgun or SES?", context: "Both free", options: "1. Mailgun 2. SES" };

test("12.28 · recordFyi and raiseQuestion take replaces (earlier messages: FYIs, questions, voice or feedback notes) and answers (one of his notes: a voice or feedback note) and keep them on the record; an id that is no message's, an answers id that is no note's, or an FYI or question that does not exist in the project is refused and nothing is written", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const arc = await lib.createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
    const earlier = await lib.recordFyi({ title: "A pull request opened", what: "It is open", about: "PR #31", by: "watcher", at: "2026-12-01T09:00:00.000Z" });
    const asked = await lib.raiseQuestion({ arc: arc.id, ...ASKED });
    const voice = "voice.note_0123456789ab";
    const feedback = "feedback_ba9876543210";

    const replacing = await lib.recordFyi(untyped({ title: "It merged", what: "It is merged", about: "PR #31", by: "watcher", at: "2026-12-01T10:00:00.000Z", replaces: [earlier.id, asked.id, voice, feedback], answers: feedback }));
    assert.deepEqual((await lib.get(replacing.id))!.fields, { title: "It merged", what: "It is merged", about: "PR #31", by: "watcher", at: "2026-12-01T10:00:00.000Z", replaces: [earlier.id, asked.id, voice, feedback], answers: feedback });
    const reply = await lib.raiseQuestion(untyped({ arc: arc.id, ...ASKED, replaces: [earlier.id, asked.id, voice], answers: voice }));
    const fields = (await lib.get(reply.id))!.fields as { replaces?: string[]; answers?: string };
    assert.deepEqual([fields.replaces, fields.answers], [[earlier.id, asked.id, voice], voice]);

    const [fyis, questions] = [(await lib.list("fyi")).length, (await lib.list("question")).length];
    const refusals: [string, Record<string, unknown>][] = [
      ["nonsense", { replaces: ["nonsense"] }],
      ["fyi_000000000000", { replaces: [earlier.id, "fyi_000000000000"] }],
      ["question_000000000000", { replaces: ["question_000000000000"] }],
      ["voice.note_zzzzzzzzzzzz", { replaces: ["voice.note_zzzzzzzzzzzz"] }],
      [arc.id, { replaces: [arc.id] }],
      ["nonsense", { answers: "nonsense" }],
      [earlier.id, { answers: earlier.id }],
      [asked.id, { answers: asked.id }],
    ];
    for (const [bad, links] of refusals) {
      const refusedWith = (error: unknown) => error instanceof Error && error.message.includes(bad);
      await assert.rejects(lib.recordFyi(untyped({ title: "Refused", what: "No", about: "PR #31", by: "watcher", ...links })), refusedWith, `recordFyi refuses ${bad}`);
      await assert.rejects(lib.raiseQuestion(untyped({ arc: arc.id, ...ASKED, ...links })), refusedWith, `raiseQuestion refuses ${bad}`);
    }
    assert.deepEqual([(await lib.list("fyi")).length, (await lib.list("question")).length], [fyis, questions], "a refusal writes nothing");
  });
});

test("12.30 · Marking an FYI heard also marks heard the unheard FYIs it folds (older, reaching the owner as it does (12.43), about the same record or answering the same note) and no other; an FYI another replaces is left unedited", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const arc = await lib.createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
    const fyi = (about: string, at: string) => lib.recordFyi({ title: `About ${about} at ${at}`, what: "It happened", about, by: "watcher", at: `2026-12-01T${at}:00.000Z`, reason: "broken" });
    const heardEarlier = await fyi("PR #1", "08:00");
    await lib.markFyisHeard([heardEarlier.id]);
    const heardAtBefore = ((await lib.get(heardEarlier.id))!.fields as { heardAt?: string }).heardAt;
    const [oldest, replaced, middle, unrelated, newest] = [await fyi("PR #1", "09:00"), await fyi("PR #1", "09:30"), await fyi("PR #1", "10:00"), await fyi("PR #2", "10:30"), await fyi("PR #1", "11:00")];
    await lib.raiseQuestion(untyped({ arc: arc.id, ...ASKED, replaces: [replaced.id] }));
    const replacedHistory = (await lib.history({ id: replaced.id })).length;
    const heardAt = async (id: string) => ((await lib.get(id))!.fields as { heardAt?: string }).heardAt;

    assert.deepEqual((await lib.markFyisHeard([middle.id])).sort(), [middle.id, oldest.id].sort(), "the named one and the older unheard FYI about the same record");
    assert.notEqual(await heardAt(middle.id), undefined);
    assert.notEqual(await heardAt(oldest.id), undefined);
    for (const left of [replaced.id, unrelated.id, newest.id]) assert.equal(await heardAt(left), undefined, `${left} stays unheard`);
    assert.equal(await heardAt(heardEarlier.id), heardAtBefore, "an FYI already heard is not marked again");
    assert.equal((await lib.history({ id: replaced.id })).length, replacedHistory, "a replaced FYI is never edited");

    assert.deepEqual((await lib.markFyisHeard([newest.id])).sort(), [newest.id].sort(), "the replaced and the heard FYIs are not folded; only the newest is left to mark");
    assert.equal(await heardAt(replaced.id), undefined);
    assert.equal(await heardAt(unrelated.id), undefined, "an FYI about another record stays unheard");
  });
});

test("12.30 · Marking an FYI heard marks no FYI about a research record beside it, sharing its record or its answered note, and marking one about a research record marks only it, while the other FYIs answering that note are still marked together", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const researched = async (title: string) => (await lib.writeKnowledge("research", { ...ENGINES, title })).id;
    const [engines, mailers, hosts] = [await researched("Voice engines compared"), await researched("Mailers compared"), await researched("Hosts compared")];
    const report = await reportOf(lib, engines);
    const fyi = (about: string, at: string, extra: Record<string, unknown> = {}) => lib.recordFyi(untyped({ title: `About ${about} at ${at}`, what: "It happened", about, by: "watcher", at, ...extra }));
    const before = await fyi(engines, "2000-01-01T08:00:00.000Z");
    const after = await fyi(engines, "2099-01-01T09:00:00.000Z");
    const heardAt = async (id: string) => ((await lib.get(id))!.fields as { heardAt?: string }).heardAt;

    assert.deepEqual(await lib.markFyisHeard([report.id]), [report.id], "the report folds no older FYI about its research");
    assert.equal(await heardAt(before.id), undefined);
    await lib.markFyisUnheard([report.id]);
    assert.deepEqual(await lib.markFyisHeard([after.id]), [after.id], "a newer FYI about the research folds neither");
    for (const left of [report.id, before.id]) assert.equal(await heardAt(left), undefined, `${left} stays unheard`);

    const answering = (about: string, at: string, answers: string) => fyi(about, `2026-12-01T${at}:00.000Z`, { answers });
    const olderBuild = await answering("PR #1", "08:00", "voice.note_aaaaaaaaaaaa");
    const between = await answering(mailers, "09:00", "voice.note_aaaaaaaaaaaa");
    const newerBuild = await answering("PR #2", "10:00", "voice.note_aaaaaaaaaaaa");
    assert.deepEqual((await lib.markFyisHeard([newerBuild.id])).sort(), [newerBuild.id, olderBuild.id].sort(), "the older build folds, the one about research does not");
    assert.equal(await heardAt(between.id), undefined);

    const build = await answering("PR #3", "08:00", "voice.note_bbbbbbbbbbbb");
    const newest = await answering(hosts, "09:00", "voice.note_bbbbbbbbbbbb");
    assert.deepEqual(await lib.markFyisHeard([newest.id]), [newest.id], "one about research folds none answering its note");
    assert.equal(await heardAt(build.id), undefined);
  });
});

test("12.31 · markFyisUnheard clears the heard time of the FYIs it names and no other, so unheardFyis offers them again; an FYI not heard is left unedited, and an id naming no FYI refuses with nothing cleared", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const fyi = (about: string, at: string) => lib.recordFyi({ title: `About ${about} at ${at}`, what: "It happened", about, by: "watcher", at: `2026-12-01T${at}:00.000Z`, reason: "broken" });
    const [older, newer, other, third, never] = [await fyi("PR #1", "08:00"), await fyi("PR #1", "09:00"), await fyi("PR #2", "10:00"), await fyi("PR #3", "11:00"), await fyi("PR #4", "12:00")];
    assert.deepEqual((await lib.markFyisHeard([newer.id, other.id, third.id])).sort(), [older.id, newer.id, other.id, third.id].sort(), "the newer FYI's heard mark folded the older one");
    const heardAt = async (id: string) => ((await lib.get(id))!.fields as { heardAt?: string }).heardAt;
    const heardAtOlder = await heardAt(older.id);
    assert.notEqual(heardAtOlder, undefined);

    await assert.rejects(lib.markFyisUnheard([newer.id, "fyi_000000000000"]), /fyi_000000000000/);
    assert.notEqual(await heardAt(newer.id), undefined, "a refused call clears none");

    const neverHistory = (await lib.history({ id: never.id })).length;
    assert.deepEqual(await lib.markFyisUnheard([never.id]), [], "one that was never heard is left as it was");
    assert.equal((await lib.history({ id: never.id })).length, neverHistory, "and is not edited");

    assert.deepEqual((await lib.markFyisUnheard([newer.id, other.id], { actor: "person:owner" })).sort(), [newer.id, other.id].sort());
    assert.equal(await heardAt(newer.id), undefined);
    assert.equal(await heardAt(other.id), undefined);
    assert.equal((await lib.history({ id: newer.id })).at(-1)!.actor, "person:owner");
    assert.equal(await heardAt(older.id), heardAtOlder, "the FYI the heard mark folded is not cleared");
    assert.notEqual(await heardAt(third.id), undefined, "an FYI not named stays heard");
    assert.deepEqual((await lib.unheardFyis()).map(({ id }) => id), [newer.id, other.id, never.id], "the cleared FYIs are offered again, oldest first");

    const history = await lib.history();
    assert.deepEqual(await lib.markFyisUnheard([newer.id, other.id]), [], "a repeated call changes nothing");
    assert.deepEqual(await lib.history(), history);
  });
});

test("12.32 · placeFyis puts each FYI it names on the arc, so arcMessages lists it and unplacedFyis no longer does; one already on that arc is left unedited, and an id naming no FYI, an arc naming no arc or an FYI already on another arc refuses with none placed", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const fyi = (about: string, at: string) => lib.recordFyi({ title: `About ${about}`, what: "It happened", about, by: "watcher", at: `2026-12-01T${at}:00.000Z` });
    const arc = await lib.createArc({ title: "Alpha", intent: "An intent", endState: "An end state" });
    const other = await lib.createArc({ title: "Beta", intent: "An intent", endState: "An end state" });
    const [one, two, three] = [await fyi("PR #1", "08:00"), await fyi("PR #2", "09:00"), await fyi("PR #3", "10:00")];
    const onOther = await lib.recordFyi({ title: "About the other arc", what: "It happened", about: other.id, by: "watcher", at: "2026-12-01T11:00:00.000Z" });
    const arcOf = async (id: string) => ((await lib.get(id))!.fields as { arc?: string }).arc;
    const messages = async (id: string) => (await lib.arcMessages(id)).map(({ record }) => record.id);
    assert.deepEqual((await lib.unplacedFyis()).map(({ id }) => id).sort(), [one.id, two.id, three.id].sort());

    const history = await lib.history();
    await assert.rejects(lib.placeFyis([one.id, "fyi_000000000000"], arc.id), /fyi_000000000000/);
    await assert.rejects(lib.placeFyis([one.id], "arc_000000000000"), /arc_000000000000/);
    await assert.rejects(lib.placeFyis([one.id], one.id), new RegExp(one.id));
    await assert.rejects(lib.placeFyis([one.id, onOther.id], arc.id), new RegExp(onOther.id));
    assert.deepEqual(await lib.history(), history, "a refusal places none");

    assert.deepEqual((await lib.placeFyis([one.id, two.id], arc.id, { actor: "person:owner" })).sort(), [one.id, two.id].sort());
    assert.equal(await arcOf(one.id), arc.id);
    assert.equal(await arcOf(two.id), arc.id);
    assert.equal((await lib.history({ id: one.id })).at(-1)!.actor, "person:owner");
    assert.equal(await arcOf(three.id), undefined, "an FYI not named stays unplaced");
    assert.equal(await arcOf(onOther.id), other.id, "an FYI on another arc stays there");
    assert.ok((await messages(arc.id)).includes(one.id) && (await messages(arc.id)).includes(two.id), "the arc's messages show them");
    assert.ok(!(await messages(arc.id)).includes(three.id));
    assert.deepEqual((await lib.unplacedFyis()).map(({ id }) => id), [three.id], "they leave fyi unplaced");

    const placed = await lib.history();
    assert.deepEqual(await lib.placeFyis([one.id, two.id], arc.id), [], "ones already on that arc are left as they are");
    assert.deepEqual(await lib.history(), placed);

    const item = await lib.addIncrement({ arc: other.id, title: "Work", objective: "Test it", body: "Red then green" });
    await lib.closeIncrement(item.id, { pr: "#1", disposition: "landed" });
    assert.deepEqual(await lib.placeFyis([three.id], other.id), [three.id], "a closed arc takes it");
    assert.equal(await arcOf(three.id), other.id);
  });
});

test("12.30 · Marking an FYI heard also marks heard the older unheard FYIs answering the same note, about other records, and no FYI answering another note, none, or answering the same note but newer", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const note = "voice.note_aaaaaaaaaaaa";
    const fyi = (about: string, at: string, answers?: string) => lib.recordFyi(untyped({ title: `About ${about}`, what: "It happened", about, by: "watcher", at: `2026-12-01T${at}:00.000Z`, ...(answers === undefined ? {} : { answers }) }));
    const [oldest, newest, newer, other, plain] = [await fyi("PR #1", "08:00", note), await fyi("PR #2", "09:00", note), await fyi("PR #3", "11:00", note), await fyi("PR #4", "09:30", "voice.note_bbbbbbbbbbbb"), await fyi("PR #5", "10:00")];
    const heardAt = async (id: string) => ((await lib.get(id))!.fields as { heardAt?: string }).heardAt;

    assert.deepEqual((await lib.markFyisHeard([newest.id])).sort(), [newest.id, oldest.id].sort(), "the named one and the older unheard FYI answering the same note");
    for (const left of [newer.id, other.id, plain.id]) assert.equal(await heardAt(left), undefined, `${left} stays unheard`);
  });
});

test("12.34 · An unheard FYI ties to a live question whose id is its about, whose links name its about, or that holds the increment it is about; while a tied question is open, fyisWith(question) lists it and offeredFyis leaves it out", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const arc = await lib.createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
    const cited = await lib.addIncrement({ arc: arc.id, title: "Cited work", objective: "Test it", body: "Red then green" });
    const question = await lib.raiseQuestion(untyped({ arc: arc.id, ...ASKED, links: [cited.id] }));
    const elsewhere = await lib.raiseQuestion({ arc: arc.id, ...ASKED });
    const holder = await lib.addIncrement({ arc: arc.id, title: "Held work", objective: "Test it", body: "Red then green", heldOn: [question.id] });
    const fyi = (about: string, at: string, extra: Record<string, unknown> = {}) => lib.recordFyi(untyped({ title: `About ${about} at ${at}`, what: "It happened", about, by: "watcher", at: `2026-12-01T${at}:00.000Z`, reason: "broken", ...extra }));
    const heard = await fyi(question.id, "04:00");
    await lib.markFyisHeard([heard.id]);
    const [onElsewhere, untied, replaced, byLink, byId, byHeld] = [
      await fyi(elsewhere.id, "05:00"),
      await fyi("PR #1", "06:00"),
      await fyi(question.id, "07:00"),
      await fyi(cited.id, "09:00"),
      await fyi(question.id, "10:00"),
      await fyi(holder.id, "11:00"),
    ];
    const replacer = await fyi("PR #2", "13:00", { replaces: [replaced.id] });
    const ids = (fyis: readonly { id: string }[]) => fyis.map(({ id }) => id);

    assert.deepEqual(ids(await lib.fyisWith(question.id)), [byLink.id, byId.id, byHeld.id], "tied by link, by id and by the increment it holds, oldest first; not a heard, replaced, untied or other question's FYI");
    assert.deepEqual(ids(await lib.fyisWith(elsewhere.id)), [onElsewhere.id]);
    assert.deepEqual(ids(await lib.offeredFyis()), [untied.id, replacer.id], "an FYI read with an open question, a heard one and a replaced one are left out");
    assert.deepEqual(ids(await lib.unheardFyis()), [onElsewhere.id, untied.id, byLink.id, byId.id, byHeld.id, replacer.id], "unheardFyis stays the raw list");
    for (const notOpen of [arc.id, "PR #1", "question_000000000000", cited.id]) assert.deepEqual(await lib.fyisWith(notOpen), [], `${notOpen} is no open question`);
    await lib.settleQuestion(question.id, { answer: "A" });
    assert.deepEqual(await lib.fyisWith(question.id), [], "a settled question has none read with it");
  });
});

test("12.36 · An unheard FYI tied to no open question (12.34) counts as heard, unmarked, once a tied question settled at or after it was written: offeredFyis leaves it out; tied only to questions settled before it was written, or retired or replaced, it is offered on its own", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const arc = await lib.createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
    const ask = (extra: Record<string, unknown> = {}) => lib.raiseQuestion(untyped({ arc: arc.id, ...ASKED, ...extra }));
    const fyi = (about: string, at: string) => lib.recordFyi({ title: `About ${about}`, what: "It happened", about, by: "watcher", at, reason: "broken" });
    const settle = async (id: string) => (await lib.settleQuestion(id, { answer: "A" }))!.fields.settledAt!;
    const ids = (fyis: readonly { id: string }[]) => fyis.map(({ id }) => id);
    const offered = async () => ids(await lib.offeredFyis());

    const answered = await ask();
    const heardBySettle = await fyi(answered.id, "2019-01-01T00:00:00.000Z");
    assert.deepEqual(await offered(), [], "read with the question while it is open");
    await settle(answered.id);
    assert.deepEqual(await offered(), [], "settled at or after it was written: counts as heard");
    assert.equal(((await lib.get(heardBySettle.id))!.fields as { heardAt?: string }).heardAt, undefined, "heard is derived, never written");
    assert.deepEqual(ids(await lib.unheardFyis()), [heardBySettle.id], "unheardFyis stays the raw list");

    const exact = await ask();
    await fyi(exact.id, await settle(exact.id));
    assert.deepEqual(await offered(), [], "an FYI written at the very moment a tied question settled counts as heard");

    const news = await ask();
    const newsSettled = await settle(news.id);
    const withNews = await fyi(news.id, new Date(Date.parse(newsSettled) + 1).toISOString());
    assert.deepEqual(await offered(), [withNews.id], "news after his answer is offered on its own");

    const retiring = await ask();
    const ofRetired = await fyi(retiring.id, "2021-01-01T00:00:00.000Z");
    assert.deepEqual(await offered(), [withNews.id], "read with the question until it is retired");
    await lib.retireQuestion(retiring.id, "no longer asked");
    const replacedQuestion = await ask();
    const ofReplaced = await fyi(replacedQuestion.id, "2022-01-01T00:00:00.000Z");
    await ask({ replaces: [replacedQuestion.id] });
    const settledThenReplaced = await ask();
    const ofSettledThenReplaced = await fyi(settledThenReplaced.id, "2020-01-01T00:00:00.000Z");
    await settle(settledThenReplaced.id);
    await ask({ replaces: [settledThenReplaced.id] });
    assert.deepEqual(await offered(), [ofSettledThenReplaced.id, ofRetired.id, ofReplaced.id, withNews.id], "tied only to a retired or replaced question, it is offered, oldest first");

    const earlier = await ask();
    await settle(earlier.id);
    await later();
    const both = await fyi(earlier.id, new Date().toISOString());
    const open = await ask({ links: [earlier.id] });
    assert.deepEqual(ids(await lib.fyisWith(open.id)), [both.id], "tied to a settled-before question and an open one: read with the open one");
    assert.ok(!(await offered()).includes(both.id));
    await later();
    await settle(open.id);
    assert.ok(!(await offered()).includes(both.id), "once the open one settles, it counts as heard");
    assert.deepEqual(await lib.fyisWith(open.id), []);
  });
});

test("12.30 · Marking an FYI heard marks no FYI that does not reach the owner, and marking one that does not reach him marks only it", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const fyi = (about: string, at: string, answers?: string) => lib.recordFyi(untyped({ title: `About ${about} at ${at}`, what: "It happened", about, by: "watcher", at: `2026-12-01T${at}:00.000Z`, ...(answers === undefined ? {} : { answers }) }));
    const heldBelowReply = await fyi("PR #1", "08:00");
    const reply = await fyi("PR #1", "09:00", "voice.note_aaaaaaaaaaaa");
    const [heldOlder, heldNewer] = [await fyi("PR #2", "08:00"), await fyi("PR #2", "09:00")];
    const heardAt = async (id: string) => ((await lib.get(id))!.fields as { heardAt?: string }).heardAt;

    assert.deepEqual(await lib.markFyisHeard([reply.id]), [reply.id], "the reply folds no FYI he was never told");
    assert.equal(await heardAt(heldBelowReply.id), undefined);
    assert.deepEqual(await lib.markFyisHeard([heldNewer.id]), [heldNewer.id], "a held-back FYI folds none");
    assert.equal(await heardAt(heldOlder.id), undefined);
  });
});

test("12.43 · offeredFyis gives only the unheard FYIs that reach the owner: one answering one of his notes, one titled \"What your answer found: …\", one about a research record, and one whose writer named stuck, broken, costing or asked; every other stays unheard on its arc", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const arc = await lib.createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
    const research = await lib.writeKnowledge("research", { title: "Voice engines compared", description: "Three speech engines tried on the box", researched: "2026-11-05", findings: "One is fast enough" });
    const experiment = await lib.writeKnowledge("experiment", {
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
    const automatic = async (about: string) => {
      const [made, ...rest] = (await lib.unheardFyis()).filter(({ fields }) => fields.about === about);
      assert.ok(made !== undefined && rest.length === 0, `one automatic FYI about ${about}`);
      return made;
    };
    const report = await automatic(research.id);
    const frozenPlan = await automatic(experiment.id);
    const fyi = (title: string, about: string, extra: Record<string, unknown> = {}) => lib.recordFyi(untyped({ title, what: "It happened", about, by: "watcher", at: "2026-12-01T09:00:00.000Z", ...extra }));
    const plain = await fyi("A build started", "PR #1", { arc: arc.id });
    const nearly = await fyi("Noted: What your answer found: nothing", "PR #2", { arc: arc.id });
    const reply = await fyi("The mailer is set up", "PR #3", { answers: "voice.note_aaaaaaaaaaaa" });
    const found = await fyi("What your answer found: the mailer works", "PR #4");
    const offered = async () => (await lib.offeredFyis()).map(({ id }) => id).sort();

    assert.deepEqual(await offered(), [report.id, reply.id, found.id].sort(), "with no reason: the report, the reply and what his answer found");

    const reasoned: string[] = [];
    for (const [at, reason] of ["stuck", "broken", "costing", "asked"].entries()) reasoned.push((await fyi(`A ${reason} one`, `PR #${at + 5}`, { reason })).id);
    assert.deepEqual(await offered(), [report.id, reply.id, found.id, ...reasoned].sort(), "each of the four reasons reaches him");

    const unheard = await lib.unheardFyis();
    const messages = (await lib.arcMessages(arc.id)).map(({ record }) => record.id);
    for (const held of [plain.id, nearly.id, frozenPlan.id]) {
      const kept = unheard.find(({ id }) => id === held);
      assert.ok(kept, `${held} stays unheard`);
      assert.equal(kept.fields.heardAt, undefined);
    }
    for (const held of [plain.id, nearly.id]) assert.ok(messages.includes(held), `${held} is on its arc's messages`);
  });
});

test("12.47 · recordFyi refuses an FYI that would not reach the owner and states no reason when its replaces names an unheard one that reaches him, naming that one and writing nothing; given the reason none it is written and the older one leaves offeredFyis", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const research = await lib.writeKnowledge("research", { title: "Voice engines compared", description: "Three speech engines tried on the box", researched: "2026-11-05", findings: "One is fast enough" });
    const fyi = (title: string, about: string, extra: Record<string, unknown> = {}) => lib.recordFyi(untyped({ title, what: "It happened", about, by: "watcher", at: "2026-12-01T09:00:00.000Z", ...extra }));
    const reply = await fyi("The mailer is set up", "PR #1", { answers: "voice.note_aaaaaaaaaaaa" });
    const held = await fyi("A build started", "PR #2");
    const offered = async () => (await lib.offeredFyis()).map(({ id }) => id);
    const naming = (id: string) => (error: unknown) => error instanceof Error && error.message.includes(id);

    let history = await lib.history();
    await assert.rejects(fyi("It moved on", "PR #9", { replaces: [held.id, reply.id] }), naming(reply.id), "it would hide the reply");
    assert.deepEqual(await lib.history(), history, "a refusal writes nothing");

    const broken = await fyi("Cloud builds are blocked", "PR #3", { reason: "broken" });
    history = await lib.history();
    await assert.rejects(fyi("It moved on", "PR #3", { replaces: [broken.id] }), naming(broken.id));
    assert.deepEqual(await lib.history(), history, "a refusal writes nothing");

    const over = await fyi("Cloud builds run again", "PR #3", { reason: "none", replaces: [broken.id] });
    assert.ok(!("reason" in (await lib.get(over.id))!.fields), "none is never stored");
    assert.ok(!(await offered()).includes(broken.id), "the trouble is over, so the older one leaves the list");
    assert.ok(!(await offered()).includes(over.id));

    const still = await fyi("Cloud builds are blocked again", "PR #4", { reason: "broken" });
    const costing = await fyi("And it costs a build an hour", "PR #4", { reason: "costing", replaces: [still.id] });
    const answer = await fyi("It is mended", "PR #4", { answers: "voice.note_bbbbbbbbbbbb", replaces: [costing.id] });
    assert.ok((await offered()).includes(answer.id), "one that reaches him needs no reason to replace");
    await fyi("What the engines did", research.id, { replaces: [answer.id] });

    await fyi("The build finished", "PR #2", { replaces: [held.id] });
    await lib.markFyisHeard([reply.id]);
    await fyi("The mailer moved", "PR #1", { replaces: [reply.id] });
  });
});

test("12.47 · recordFyi does not refuse an FYI with no reason whose replaces names an older one that reaches the owner but that a question or a later FYI already replaced; one still waiting beside it is refused by name", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const arc = await lib.createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
    const fyi = (title: string, about: string, extra: Record<string, unknown> = {}) => lib.recordFyi(untyped({ title, what: "It happened", about, by: "watcher", at: "2026-12-01T09:00:00.000Z", ...extra }));

    const asked = await fyi("Cloud builds are blocked", "PR #1", { reason: "broken" });
    await lib.raiseQuestion(untyped({ arc: arc.id, ...ASKED, replaces: [asked.id] }));
    const mended = await fyi("The mailer is down", "PR #2", { reason: "broken" });
    await fyi("The mailer is back", "PR #2", { reason: "none", replaces: [mended.id] });

    const later = await fyi("It moved on", "PR #1", { replaces: [asked.id, mended.id] });
    assert.deepEqual(((await lib.get(later.id))!.fields as { replaces?: string[] }).replaces, [asked.id, mended.id]);

    const waiting = await fyi("The form is down", "PR #3", { reason: "broken" });
    await assert.rejects(fyi("It moved on again", "PR #3", { replaces: [asked.id, waiting.id] }), (error: unknown) => error instanceof Error && error.message.includes(waiting.id) && !error.message.includes(asked.id));
  });
});

test("12.51 · an FYI or question replacing an FYI or question that does not exist, and a retirement by the prep naming a question or citing a decision that is not live, are refused naming the project whose library was searched, writing nothing, and no project where there is no name", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const arc = await lib.createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
    const open = await lib.raiseQuestion({ arc: arc.id, ...ASKED });
    const { cursor } = await lib.changesSince(0);

    for (const missing of ["fyi_000000000000", "question_000000000000"]) {
      const refusal = { name: "RangeError", message: `"${missing}" is no FYI or question in project "${name}"; nothing was written` };
      await assert.rejects(lib.recordFyi(untyped({ title: "Refused", what: "No", about: "PR #31", by: "watcher", replaces: [missing] })), refusal, "recordFyi");
      await assert.rejects(lib.raiseQuestion(untyped({ arc: arc.id, ...ASKED, replaces: [missing] })), refusal, "raiseQuestion");
    }
    const why = "The standing rule already answers it";
    await assert.rejects(lib.retireQuestionByRule(open.id, { rule: "decision_000000000000", why }), { name: "RangeError", message: `rule "decision_000000000000" is not a live decision in project "${name}"` });
    await assert.rejects(lib.retireQuestionByRule("question_000000000000", { rule: "decision_000000000000", why }), { name: "RangeError", message: `"question_000000000000" is not an open question: no question of that id is live in project "${name}"` });
    assert.deepEqual((await lib.changesSince(cursor)).changes, []);
  });

  await assert.rejects(checkMessageLinks({ get: async () => null }, { replaces: ["fyi_000000000000"] }), { name: "RangeError", message: '"fyi_000000000000" is no FYI or question in this project; nothing was written' });
  const unnamed = new SchemaRecords(new MemoryTransactions(), LIBRARY_SCHEMA);
  const open = await new WorkInFlight(unnamed).raiseQuestion({ arc: (await new WorkInFlight(unnamed).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" })).id, ...ASKED });
  await assert.rejects(refuseUnlessRuleAnswers(unnamed, open.id, { rule: "decision_000000000000", why: "w" }), { name: "RangeError", message: 'rule "decision_000000000000" is not a live decision' });
  await assert.rejects(refuseUnlessRuleAnswers(unnamed, "question_000000000000", { rule: "decision_000000000000", why: "w" }), { name: "RangeError", message: '"question_000000000000" is not an open question: no question of that id is live here' });
});
