import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";

import { connect } from "@storytree/library";
import { VerbRefusal, type DoorWords, type Verb, type VerbFamilies, type VerbInputs } from "@storytree/library/verbs";
import { workRecords } from "@storytree/work-records";

import { stubSessions } from "./testing/sessions.js";
import { ARC_FAMILIES, type ArcVerbContext } from "./index.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

function verbOf(family: VerbFamilies<ArcVerbContext>, name: string): Verb<VerbInputs, ArcVerbContext> {
  return family.verbs.find((one) => "name" in one.command && one.command.name === name)!;
}

test("3.11 · the arc surface declares the `arc` family, with `arc increment` within it, and the `question` family, that the command line lists 2nd and 3rd: a question raised holding an increment on its arc holds it, an empty --held-on clears the hold, and retiring a record that is no question names library retire", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const project = `t-${randomBytes(4).toString("hex")}`;
  const library = await storytree.openProject(project);
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });

  const [arc, question] = ["arc", "question"].map((name) => ARC_FAMILIES.find((family) => family.name === name)!);
  assert.deepEqual([arc!.order, question!.order], [2, 3]);
  const increment = arc!.families!.find((family) => family.name === "increment")!;
  const context: ArcVerbContext = { library, sessions: stubSessions(), project, session: "person:test", folder: "/work", writer: { actor: "person:test" } };

  const plan = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const work = await workRecords(library).addIncrement({ arc: plan.id, title: "Mail", objective: "Send", body: "…" });
  const raised = await verbOf(question!, "new").act({ arc: plan.id, title: "Which mailer?", stakes: "Sign-up waits", statement: "Mailgun or SES?", context: "Both free", options: "Mailgun or SES", hold: [work.id] }, context, WORDS);
  const [asked] = await workRecords(library).questions(plan.id);
  assert.equal(raised.text, `Raised question ${asked!.id} on ${plan.id}, holding ${work.id}.`);
  assert.deepEqual((await workRecords(library).holds()).heldOn[work.id], [asked!.id]);

  await verbOf(increment, "edit").act({ increment: work.id, "held-on": "" }, context, WORDS);
  assert.equal(((await library.get(work.id))?.fields as { heldOn?: string[] }).heldOn, undefined, "an empty --held-on clears the hold");

  await assert.rejects(verbOf(question!, "retire").act({ question: work.id, reason: "wrong" }, context, WORDS), (error: unknown) =>
    error instanceof VerbRefusal && error.message === `${work.id} is a increment, not a question` && error.next[0]?.command === `library retire ${work.id} --reason <why>`);
});

test("3.17 · `arc increment edit --escape-of <pr|increment> --escape-commit <sha> --escape-story <story>` records the escape an increment fixes, a pull request with its merge commit, `--escape-of none` clears it, and one flag without the others it needs is refused with nothing written", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const project = `t-${randomBytes(4).toString("hex")}`;
  const library = await storytree.openProject(project);
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const increment = ARC_FAMILIES.find((family) => family.name === "arc")!.families!.find((family) => family.name === "increment")!;
  const context: ArcVerbContext = { library, sessions: stubSessions(), project, session: "person:test", folder: "/work", writer: { actor: "person:test" } };
  const plan = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const story = await library.addStory({ title: "Visitor can sign up" });
  const fix = await workRecords(library).addIncrement({ arc: plan.id, title: "Fix sign-up", objective: "Mend it", body: "…" });
  const escapeOf = async () => ((await library.get(fix.id))?.fields as { escape?: unknown }).escape;

  await verbOf(increment, "edit").act({ increment: fix.id, "escape-of": "#1234", "escape-commit": "9807a1e", "escape-story": story.id }, context, WORDS);
  assert.deepEqual(await escapeOf(), { causedBy: "#1234", commit: "9807a1e", story: story.id });

  for (const given of [{ "escape-of": "#99" }, { "escape-story": story.id }, { "escape-commit": "9807a1e" }, { "escape-of": "none", "escape-commit": "9807a1e" }]) {
    await assert.rejects(verbOf(increment, "edit").act({ increment: fix.id, ...given }, context, WORDS), (error: unknown) => error instanceof VerbRefusal && error.misuse);
  }
  await assert.rejects(verbOf(increment, "edit").act({ increment: fix.id, "escape-of": "#99", "escape-story": story.id }, context, WORDS));
  assert.deepEqual(await escapeOf(), { causedBy: "#1234", commit: "9807a1e", story: story.id }, "nothing written");

  await verbOf(increment, "edit").act({ increment: fix.id, "escape-of": "none" }, context, WORDS);
  assert.equal(await escapeOf(), undefined);
});

test("3.44 · `arc increment edit --remedies none`, or an empty --remedies, clears an increment's remedies, and `--remedies <record>` adds to those it had", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const project = `t-${randomBytes(4).toString("hex")}`;
  const library = await storytree.openProject(project);
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const increment = ARC_FAMILIES.find((family) => family.name === "arc")!.families!.find((family) => family.name === "increment")!;
  const context: ArcVerbContext = { library, sessions: stubSessions(), project, session: "person:test", folder: "/work", writer: { actor: "person:test" } };
  const remedy = (title: string) => library.writeKnowledge("principle", { title, description: "Delay", statement: "Retry on timeout", why: "Mail times out", howToApply: "Retry twice" });
  const first = await remedy("Slow mail");
  const later = await remedy("Slow mail again");
  const plan = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const fix = await workRecords(library).addIncrement({ arc: plan.id, title: "Retry mail", objective: "Retry", body: "…", remedies: [first.id] });
  const remedies = async () => ((await library.get(fix.id))?.fields as { remedies?: string[] }).remedies ?? [];

  await verbOf(increment, "edit").act({ increment: fix.id, remedies: later.id }, context, WORDS);
  assert.deepEqual(await remedies(), [first.id, later.id], "--remedies adds, keeping the one it had");

  await verbOf(increment, "edit").act({ increment: fix.id, remedies: "none" }, context, WORDS);
  assert.deepEqual(await remedies(), [], "--remedies none clears them");

  await verbOf(increment, "edit").act({ increment: fix.id, remedies: first.id }, context, WORDS);
  assert.deepEqual(await remedies(), [first.id]);
  await verbOf(increment, "edit").act({ increment: fix.id, remedies: "" }, context, WORDS);
  assert.deepEqual(await remedies(), [], "an empty --remedies clears them");
});

test("3.45 · `arc new` and `arc edit`, `arc increment new` and `arc increment edit` declare --rules as optional text, as --body is, and record it, `--rules none` clears it, an edit naming other fields keeps it, and `arc show` prints `Rules: <text>` right after the End state line only while the arc has rules", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const project = `t-${randomBytes(4).toString("hex")}`;
  const library = await storytree.openProject(project);
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const arcs = ARC_FAMILIES.find((family) => family.name === "arc")!;
  const increment = arcs.families!.find((family) => family.name === "increment")!;
  const context: ArcVerbContext = { library, sessions: stubSessions(), project, session: "person:test", folder: "/work", writer: { actor: "person:test" } };
  const rulesOf = async (id: string) => (await library.get(id))?.fields as { rules?: string; title?: string; body?: string };
  const shown = async (id: string) => (await verbOf(arcs, "show").act({ arc: id }, context, WORDS)).text.split("\n");

  for (const [family, name] of [[arcs, "new"], [arcs, "edit"], [increment, "new"], [increment, "edit"]] as const) {
    const declared = verbOf(family, name).inputs.rules as { kind?: string; optional?: true; word?: number; many?: true } | undefined;
    assert.deepEqual([declared?.kind, declared?.optional, declared?.word, declared?.many], ["text", true, undefined, undefined], `${name} declares --rules as optional text, read from @file like --body`);
  }

  const created = await verbOf(arcs, "new").act({ title: "Rebuild", intent: "Rebuild sign-up cold", "end-state": "Sign-up works again", rules: "Cold rebuild: read nothing of 0.2's code." }, context, WORDS);
  const arc = /^Created arc (\S+)\.$/.exec(created.text)![1]!;
  assert.equal((await rulesOf(arc)).rules, "Cold rebuild: read nothing of 0.2's code.");
  const lines = await shown(arc);
  const endAt = lines.indexOf("End state: Sign-up works again");
  assert.notEqual(endAt, -1, lines.join("\n"));
  assert.equal(lines[endAt + 1], "Rules: Cold rebuild: read nothing of 0.2's code.", lines.join("\n"));

  await verbOf(arcs, "edit").act({ arc, rules: "Cold rebuild, and no new dependencies." }, context, WORDS);
  assert.equal((await rulesOf(arc)).rules, "Cold rebuild, and no new dependencies.");
  await verbOf(arcs, "edit").act({ arc, title: "Rebuild sign-up" }, context, WORDS);
  assert.deepEqual([(await rulesOf(arc)).title, (await rulesOf(arc)).rules], ["Rebuild sign-up", "Cold rebuild, and no new dependencies."], "an edit naming other fields keeps the rules");
  assert.equal((await shown(arc))[endAt + 1], "Rules: Cold rebuild, and no new dependencies.");

  await verbOf(arcs, "edit").act({ arc, rules: "none" }, context, WORDS);
  assert.equal("rules" in (await rulesOf(arc)), false, "--rules none clears the arc's rules");
  const bare = await shown(arc);
  assert.deepEqual(bare.filter((line) => line.startsWith("Rules")), [], bare.join("\n"));

  const parked = await verbOf(increment, "new").act({ arc, title: "Mailer", objective: "Send mail", body: "The steps.", rules: "Mail goes through the outbox only." }, context, WORDS);
  const work = /^Queued increment (\S+) on /.exec(parked.text)![1]!;
  assert.equal((await rulesOf(work)).rules, "Mail goes through the outbox only.");

  await verbOf(increment, "edit").act({ increment: work, rules: "Mail goes through the outbox, retried twice." }, context, WORDS);
  assert.deepEqual([(await rulesOf(work)).rules, (await rulesOf(work)).body], ["Mail goes through the outbox, retried twice.", "The steps."]);
  await verbOf(increment, "edit").act({ increment: work, objective: "Send every mail" }, context, WORDS);
  assert.equal((await rulesOf(work)).rules, "Mail goes through the outbox, retried twice.", "an edit naming other fields keeps the rules");

  await verbOf(increment, "edit").act({ increment: work, rules: "none" }, context, WORDS);
  assert.equal("rules" in (await rulesOf(work)), false, "--rules none clears the increment's rules");
});

test("3.46 · `arc increment new` and `arc increment edit` declare --leaves-out as optional text; `arc increment new --leaves-out a,b` records the default rules the increment leaves out, in that order, `arc increment edit --leaves-out c` replaces them, an edit naming other fields keeps them, and `--leaves-out none` leaves the increment with no leavesOut field", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const project = `t-${randomBytes(4).toString("hex")}`;
  const library = await storytree.openProject(project);
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const increment = ARC_FAMILIES.find((family) => family.name === "arc")!.families!.find((family) => family.name === "increment")!;
  const context: ArcVerbContext = { library, sessions: stubSessions(), project, session: "person:test", folder: "/work", writer: { actor: "person:test" } };
  const principle = async (title: string) => (await library.writeKnowledge("principle", { title, description: `${title}, in one line.`, statement: "S.", why: "W.", howToApply: "H." })).id;
  const slowGrowth = await principle("Slow growth");
  const minimumToRed = await principle("Minimum test to red");
  const plainLanguage = await principle("Plain language first");
  await library.writeKnowledge("agent", { title: "builder", description: "The builder.", oneLine: "The builder.", role: "R.", outcome: "O.", context: [plainLanguage], tools: "T.", workflow: "W.", rules: [slowGrowth, minimumToRed, plainLanguage] });
  const plan = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const fieldsOf = async (id: string) => (await library.get(id))?.fields as { leavesOut?: string[]; objective?: string };
  for (const name of ["new", "edit"]) {
    const declared = verbOf(increment, name).inputs["leaves-out"] as { kind?: string; optional?: true } | undefined;
    assert.deepEqual([declared?.kind, declared?.optional], ["text", true], `arc increment ${name} declares --leaves-out`);
  }

  const parked = await verbOf(increment, "new").act({ arc: plan.id, title: "Mailer", objective: "Send mail", body: "The steps.", "leaves-out": `${minimumToRed},${slowGrowth}` }, context, WORDS);
  const work = /^Queued increment (\S+) on /.exec(parked.text)![1]!;
  assert.deepEqual((await fieldsOf(work)).leavesOut, [minimumToRed, slowGrowth]);

  await verbOf(increment, "edit").act({ increment: work, "leaves-out": plainLanguage }, context, WORDS);
  assert.deepEqual((await fieldsOf(work)).leavesOut, [plainLanguage], "--leaves-out replaces the list");
  await verbOf(increment, "edit").act({ increment: work, objective: "Send every mail" }, context, WORDS);
  assert.deepEqual([(await fieldsOf(work)).objective, (await fieldsOf(work)).leavesOut], ["Send every mail", [plainLanguage]], "an edit naming other fields keeps the list");

  await verbOf(increment, "edit").act({ increment: work, "leaves-out": "none" }, context, WORDS);
  const cleared = await fieldsOf(work);
  assert.equal("leavesOut" in cleared, false, JSON.stringify(cleared));
});

test("3.49 · `arc increment new --pool never` queues the increment with pool never stored in the same write, and any other --pool value is refused as misuse with nothing queued, and `arc increment edit --pool` and `arc increment add --pool` are refused as misuse with nothing written", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const project = `t-${randomBytes(4).toString("hex")}`;
  const library = await storytree.openProject(project);
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const increment = ARC_FAMILIES.find((family) => family.name === "arc")!.families!.find((family) => family.name === "increment")!;
  const context: ArcVerbContext = { library, sessions: stubSessions(), project, session: "person:test", folder: "/work", writer: { actor: "person:test" } };
  const plan = await workRecords(library).createArc({ title: "Drills", intent: "Plant", endState: "Caught" });
  const parkedIds = async () => (await workRecords(library).workSurvey(new Date(), {})).increments.map((one) => one.id);

  await assert.rejects(verbOf(increment, "new").act({ arc: plan.id, title: "Scratch", objective: "Plant", body: "The steps.", pool: "sometimes" }, context, WORDS),
    (error: unknown) => error instanceof VerbRefusal && error.misuse);
  assert.deepEqual(await parkedIds(), [], "nothing parked");

  const parked = await verbOf(increment, "new").act({ arc: plan.id, title: "Scratch", objective: "Plant", body: "The steps.", pool: "never" }, context, WORDS);
  const scratch = /^Queued increment (\S+) on /.exec(parked.text)![1]!;
  assert.equal(((await library.get(scratch))?.fields as { pool?: string }).pool, "never");
  const ordinary = await verbOf(increment, "new").act({ arc: plan.id, title: "Ordinary", objective: "Do", body: "The steps." }, context, WORDS);
  assert.equal("pool" in ((await library.get(/^Queued increment (\S+) on /.exec(ordinary.text)![1]!))?.fields as object), false, "an increment parked without --pool carries none");

  const ordinaryId = /^Queued increment (\S+) on /.exec(ordinary.text)![1]!;
  const poolOf = async (id: string) => ((await library.get(id))?.fields as { pool?: string }).pool;
  const misuse = (error: unknown) => error instanceof VerbRefusal && error.misuse && /never changed after/.test(error.message);
  await assert.rejects(verbOf(increment, "edit").act({ increment: ordinaryId, pool: "never", title: "Renamed" }, context, WORDS), misuse);
  assert.deepEqual([await poolOf(ordinaryId), ((await library.get(ordinaryId))?.fields as { title: string }).title], [undefined, "Ordinary"], "a refused edit writes nothing");
  await assert.rejects(verbOf(increment, "edit").act({ increment: scratch, pool: "never" }, context, WORDS), misuse);

  const logged = async () => (await workRecords(library).arcView(plan.id))!.increments.length;
  const before = await logged();
  await assert.rejects(verbOf(increment, "add").act({ arc: plan.id, title: "Landed", objective: "Done", body: "The steps.", pool: "never", disposition: "landed" }, context, WORDS), misuse);
  assert.equal(await logged(), before, "a refused add records nothing");
});

test("3.57 · `arc increment edit --append-body <text|@file>` adds the text after the increment's stored body, keeping it word for word; empty text is refused with nothing written, and --body still replaces", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const project = `t-${randomBytes(4).toString("hex")}`;
  const library = await storytree.openProject(project);
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const increment = ARC_FAMILIES.find((family) => family.name === "arc")!.families!.find((family) => family.name === "increment")!;
  const context: ArcVerbContext = { library, sessions: stubSessions(), project, session: "person:test", folder: "/work", writer: { actor: "person:test" } };
  const plan = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const body = "Red first.\n\n- one\n- two\n\nThen green, `kept` as typed.";
  const added = "Residue:\n\n1. the first  point\n2. the second";
  const work = await workRecords(library).addIncrement({ arc: plan.id, title: "Mail", objective: "Send", body });
  const bodyOf = async () => ((await library.get(work.id))?.fields as { body?: string }).body;

  await verbOf(increment, "edit").act({ increment: work.id, "append-body": added }, context, WORDS);
  assert.equal(await bodyOf(), `${body}\n\n${added}`);

  for (const empty of ["", "  \n "]) {
    await assert.rejects(verbOf(increment, "edit").act({ increment: work.id, "append-body": empty }, context, WORDS), VerbRefusal);
  }
  assert.equal(await bodyOf(), `${body}\n\n${added}`, "nothing written");

  await verbOf(increment, "edit").act({ increment: work.id, body: "Replaced whole." }, context, WORDS);
  assert.equal(await bodyOf(), "Replaced whole.", "--body still replaces");
});
