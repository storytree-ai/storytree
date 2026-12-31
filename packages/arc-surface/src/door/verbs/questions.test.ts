import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test, type TestContext } from "node:test";

import { connect, type Library } from "@storytree/library";
import { commandInput } from "@storytree/library/command-input";
import { VerbRefusal, type DoorWords, type Verb, type VerbInputs } from "@storytree/library/verbs";
import { openActivityLog } from "@storytree/session-management/activity";
import { arcSessions } from "@storytree/session-management/arc-sessions";
import { workRecords } from "@storytree/work-records";

import { stubSessions } from "./testing/sessions.js";
import { ARC_FAMILIES, type ArcVerbContext } from "./index.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
const ASK = { title: "Which mailer?", stakes: "Sign-up waits", statement: "Mailgun or SES?", context: "Both free", options: "1. Mailgun 2. SES", recommendation: "Mailgun" };

async function opened(t: TestContext): Promise<{ library: Library; context: ArcVerbContext; run: (name: string, input: Record<string, unknown>) => Promise<string> }> {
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
  const family = ARC_FAMILIES.find((one) => one.name === "question")!;
  const context: ArcVerbContext = { library, sessions: stubSessions(), project, session: "person:test", folder: "/work", writer: { actor: "person:test" } };
  const run = async (name: string, input: Record<string, unknown>): Promise<string> => {
    const verb = family.verbs.find((one) => "name" in one.command && one.command.name === name) as Verb<VerbInputs, ArcVerbContext>;
    return (await verb.act(input as never, context, WORDS)).text;
  };
  return { library, context, run };
}

test("3.22 · the question family declares predict, prediction, score and prep, each storing or reading through the library and printing it; question show and list carry no would-be answer, list flags the prep mark, and a refused step prints its reason", async (t) => {
  const { library, context, run } = await opened(t);
  const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const question = await workRecords(library).raiseQuestion({ arc: arc.id, ...ASK });
  const reads = async (): Promise<string[]> => [await run("show", { question: question.id }), await run("list", { arc: undefined })];
  const unsealed = await reads();

  const predicted = await run("predict", { question: question.id, pick: "2", confidence: "high", why: "SES is the cheaper by far" });
  assert.match(predicted, new RegExp(`Recorded a would-be answer for ${question.id}: option 2, high confidence`));
  assert.deepEqual(await reads(), unsealed, "question show and list read the same with a would-be answer as without (12.14)");
  const shown = await run("prediction", { question: question.id });
  assert.match(shown, /option 2, high confidence: SES is the cheaper by far/);
  await assert.rejects(run("predict", { question: question.id, pick: "second", confidence: "high", why: "x" }), (error: unknown) => error instanceof VerbRefusal && /option's number, retire or defer/.test(error.message));

  assert.match(await run("prep", { question: question.id, stance: "differs", reason: "SES is cheaper" }), new RegExp(`Prepped ${question.id}: differs from the raiser`));
  assert.match(await run("list", { arc: undefined }), new RegExp(`${question.id} .*\\(prepped: differs\\)`));
  await workRecords(library).editQuestion(question.id, { options: "1. Mailgun 2. SES 3. Postmark" });
  assert.match(await run("list", { arc: undefined }), new RegExp(`${question.id} .*\\(unprepared: edited since its prep\\)`));

  await assert.rejects(run("score", { question: question.id, prediction: "match", recommendation: "different", by: undefined }), (error: unknown) => error instanceof VerbRefusal && /open/.test(error.message), "an open question's score is refused with its reason");
  await workRecords(library).settleQuestion(question.id, { answer: "SES" });
  await assert.rejects(run("predict", { question: question.id, pick: "1", confidence: "low", why: "x" }), (error: unknown) => error instanceof VerbRefusal && /settled/.test(error.message));
  assert.match(await run("score", { question: question.id, prediction: "match", recommendation: "different", by: undefined }), new RegExp(`Scored ${question.id} by person:test: would-be answer match, raiser's recommendation different`));

  const unpredicted = await workRecords(library).raiseQuestion({ arc: arc.id, ...ASK });
  await assert.rejects(run("prep", { question: unpredicted.id, stance: "differs", reason: undefined }), (error: unknown) => error instanceof VerbRefusal && /--reason/.test(error.message));
  await workRecords(library).settleQuestion(unpredicted.id, { answer: "Mailgun" });
  assert.equal(await run("score", { question: unpredicted.id, prediction: undefined, recommendation: "match", by: "lane" }), `Scored ${unpredicted.id} by lane: raiser's recommendation match.`);
  const unwritten = await workRecords(library).raiseQuestion({ arc: arc.id, ...ASK });
  await workRecords(library).settleQuestion(unwritten.id, { answer: "Mailgun" });
  const scoreVerb = ARC_FAMILIES.find((one) => one.name === "question")!.verbs.find((one) => "name" in one.command && one.command.name === "score") as Verb<VerbInputs, ArcVerbContext>;
  const { writer: _writer, ...noWriter } = context;
  assert.match((await scoreVerb.act({ question: unwritten.id, recommendation: "match" } as never, noWriter as ArcVerbContext, WORDS)).text, new RegExp(`^Scored ${unwritten.id} by person:test:`));
  assert.equal(((await library.get(unwritten.id))?.fields as { score?: { by: string } } | undefined)?.score?.by, "person:test");

  const ghost = "question_000000000000";
  for (const [name, input] of [
    ["prediction", {}],
    ["predict", { pick: "1", confidence: "high", why: "x" }],
    ["score", { recommendation: "match" }],
    ["prep", { stance: "agrees" }],
  ] as const) {
    await assert.rejects(run(name, { question: ghost, ...input }), (error: unknown) => error instanceof VerbRefusal && error.message === `no question "${ghost}" in project "${context.project}"`, `${name} names the missing question`);
  }
});

test("3.23 · question deviation counts, per confidence band, the would-be answers settled in its window by their score beside the raiser's recommendation on the same questions, and the questions settled unscored; a window with no scored question says so", async (t) => {
  const { library, run } = await opened(t);
  assert.equal(await run("deviation", { days: undefined }), "No question settled in the last 14 days has been scored.");

  const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const settle = async (prediction: { confidence: "high" | "medium" | "low" } | undefined, score: { prediction?: "match" | "different"; recommendation: "match" | "different" } | undefined): Promise<void> => {
    const question = await workRecords(library).raiseQuestion({ arc: arc.id, ...ASK });
    if (prediction !== undefined) await workRecords(library).predictQuestion(question.id, { pick: 1, confidence: prediction.confidence, why: "Simplest" });
    await workRecords(library).settleQuestion(question.id, { answer: "Mailgun" });
    if (score !== undefined) await workRecords(library).scoreQuestion(question.id, { ...score, by: "lane" });
  };
  await settle({ confidence: "medium" }, undefined);
  assert.equal(await run("deviation", { days: undefined }), "No question settled in the last 14 days has been scored. 1 settled unscored.");
  await settle({ confidence: "high" }, { prediction: "match", recommendation: "different" });
  await settle({ confidence: "high" }, { prediction: "match", recommendation: "match" });
  await settle({ confidence: "low" }, { prediction: "different", recommendation: "match" });
  await settle(undefined, { recommendation: "match" });

  const report = await run("deviation", { days: undefined });
  assert.match(report, /^Questions settled in the last 14 days: 5, 1 of them unscored\.$/m);
  assert.match(report, /^ {2}high \(2\): would-be answer 2 match, 0 match with changes, 0 different, 0 rejected; raiser's recommendation 1 match, 0 match with changes, 1 different, 0 rejected$/m);
  assert.match(report, /^ {2}low \(1\): would-be answer 0 match, 0 match with changes, 1 different, 0 rejected; raiser's recommendation 1 match, 0 match with changes, 0 different, 0 rejected$/m);
  assert.match(report, /^ {2}no would-be answer \(1\): raiser's recommendation 1 match, 0 match with changes, 0 different, 0 rejected$/m);
  assert.doesNotMatch(report, /medium/, "a band with no scored question is left out");
  assert.match(await run("deviation", { days: "1" }), /^Questions settled in the last 1 day: 5/m);
  await assert.rejects(run("deviation", { days: "soon" }), VerbRefusal);
});

test("3.32 · question new links the ids given with --links, comma-separated, as well as the records its words name; question show names each linked record by title on an Evidence line after Holding, or as no longer live once retired, and question list counts them right after the title", async (t) => {
  const { library, run } = await opened(t);
  const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const research = await library.recordDecision({ status: "accepted", title: "Mailgun's API is the simplest", text: "Measured." });
  const named = await library.recordDecision({ status: "accepted", title: "One mail service", text: "One." });
  const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "Email form", objective: "Build it", body: "Steps." });

  const raised = await run("new", { ...ASK, arc: arc.id, context: `As ${named.id} says`, links: research.id, hold: [increment.id] });
  const id = /Raised question (question_[0-9a-f]{12})/.exec(raised)?.[1] ?? "";
  assert.deepEqual(((await library.get(id))?.fields as { links?: string[] } | undefined)?.links, [research.id, named.id]);

  const shown = await run("show", { question: id });
  assert.match(shown, new RegExp(`Holding: ${increment.id}\\n\\nEvidence: Mailgun's API is the simplest \\[${research.id}\\], One mail service \\[${named.id}\\]$`));
  await workRecords(library).predictQuestion(id, { pick: 1, confidence: "high", why: "Simplest" });
  await workRecords(library).prepQuestion(id, { stance: "agrees" });
  assert.match(await run("list", { arc: undefined }), new RegExp(`${id}  \\[${arc.id}\\]  Which mailer\\?  \\(2 linked\\)  \\(prepped: agrees\\)`));
  const plain = await workRecords(library).raiseQuestion({ arc: arc.id, ...ASK });
  assert.doesNotMatch(await run("show", { question: plain.id }), /Evidence/, "a question citing nothing shows no Evidence line");
  assert.match(await run("list", { arc: undefined }), new RegExp(`${plain.id}  \\[${arc.id}\\]  Which mailer\\?$`, "m"));
  await assert.rejects(run("new", { ...ASK, arc: arc.id, links: arc.id, hold: [] }), /arc/, "a link to an arc is refused");
  await library.retire(named.id, "overtaken");
  assert.match(await run("show", { question: id }), new RegExp(`, ${named.id} \\(no longer live\\)$`), "a link whose record was retired says so");
});

test("3.33 · question link-named links each named question's, or with --all every question's, live records its words name that it does not link yet, open or settled, and says how many it added", async (t) => {
  const { library, run } = await opened(t);
  const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const question = await workRecords(library).raiseQuestion({ arc: arc.id, ...ASK });
  const other = await workRecords(library).raiseQuestion({ arc: arc.id, ...ASK });
  const research = await library.recordDecision({ status: "accepted", title: "Mailgun's API is the simplest", text: "Measured." });
  await workRecords(library).editQuestion(question.id, { context: `See ${research.id}` });
  await workRecords(library).settleQuestion(question.id, { answer: "Mailgun" });
  await workRecords(library).editQuestion(other.id, { context: `Asked after ${question.id}` });

  assert.equal(await run("link-named", { questions: [question.id], all: false }), `Linked 1 record ${question.id} names.`);
  assert.deepEqual(((await library.get(question.id))?.fields as { links?: string[] } | undefined)?.links, [research.id]);
  assert.equal(await run("link-named", { questions: [], all: true }), `Linked 1 record across 2 questions.`);
  assert.deepEqual(((await library.get(other.id))?.fields as { links?: string[] } | undefined)?.links, [question.id]);
  assert.equal(await run("link-named", { questions: [], all: true }), `Linked 0 records across 2 questions.`);
  await assert.rejects(run("link-named", { questions: ["question_000000000000"], all: false }), (error: unknown) => error instanceof VerbRefusal && /no question/.test(error.message));
  await assert.rejects(run("link-named", { questions: [], all: false }), VerbRefusal, "name a question or --all");
});

test("3.47 · question list --ready lists only the open questions whose prep mark is current, then says how many more wait for their assistant prep and names each unheard \"Question prep failed\" FYI about one of them by its id, never a waiting question's id or title", async (t) => {
  const { library, run } = await opened(t);
  const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const ask = (title: string) => workRecords(library).raiseQuestion({ arc: arc.id, ...ASK, title });
  const raised = await ask("Freshly raised sender");
  const edited = await ask("Reworded host");
  const prepped = await ask("Prepped mailer");
  const failed = await ask("Failed region");
  for (const question of [edited, prepped]) {
    await workRecords(library).predictQuestion(question.id, { pick: 1, confidence: "high", why: "Simplest" });
    await workRecords(library).prepQuestion(question.id, { stance: "agrees" });
  }
  await workRecords(library).editQuestion(edited.id, { context: "Both free, and SES is already set up" });
  const fyi = (title: string, about: string) => workRecords(library).recordFyi({ title, what: "prep: the engine died", about, by: "question prep launcher" });
  const failure = await fyi("Question prep failed", failed.id);
  const heard = await fyi("Question prep failed", raised.id);
  await workRecords(library).markFyisHeard([heard.id]);
  await fyi("Question prep failed", arc.id);
  await fyi("Question prep failed", prepped.id);
  await fyi("A routine was paused", edited.id);

  const ready = await run("list", { arc: undefined, ready: true });
  const lines = ready.split("\n");
  assert.equal(lines[0], "1 open across arcs:");
  assert.match(lines[1]!, new RegExp(`^  - ${prepped.id}  \\[${arc.id}\\]  Prepped mailer  \\(prepped: agrees\\)$`));
  assert.match(lines.slice(2).join("\n"), /3 more wait for their assistant prep/);
  assert.match(lines.slice(2).join("\n"), new RegExp(failure.id));
  for (const unlisted of [heard.id, ...[raised, edited, failed].flatMap((question) => [question.id, question.fields.title])]) {
    assert.ok(!ready.includes(unlisted), `${unlisted} stays out of the ready list`);
  }
  assert.equal(ready.match(/fyi_[0-9a-f]{12}/g)?.length, 1, "only the one unheard failure about a waiting question is named: not a heard one, one about another record or one of another title");

  const everything = await run("list", { arc: undefined });
  for (const question of [raised, edited, prepped, failed]) assert.ok(everything.includes(question.id), "without --ready the list holds every open question");
});

test("3.48 · question present refuses an open question whose prep mark is not current, none or edited since, saying it waits for its assistant prep and setting no presenting mark; a prepped one is presented, and --done still clears", async (t) => {
  const { library, context } = await opened(t);
  const log = await openActivityLog(process.env.STORYTREE_TEST_PG_URL!);
  t.after(() => log.close());
  await log.append(context.project, { session: "claude-test", harness: "claude-code", source: "hook", kind: "session-started" });
  const sessions = arcSessions(log);
  const presenting = async (question: string): Promise<string | undefined> => {
    const record = (await library.get(question))!;
    return (await sessions.presenters(context, [record as Parameters<typeof sessions.presenters>[1][number]])).get(question)?.session;
  };
  const present = ARC_FAMILIES.find((one) => one.name === "question")!.verbs.find((one) => "name" in one.command && one.command.name === "present") as Verb<VerbInputs, ArcVerbContext>;
  const act = async (question: string, done = false): Promise<string> => (await present.act({ question, done } as never, { ...context, session: "claude-test", sessions }, WORDS)).text;

  const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const unprepped = await workRecords(library).raiseQuestion({ arc: arc.id, ...ASK });
  const edited = await workRecords(library).raiseQuestion({ arc: arc.id, ...ASK });
  const prepped = await workRecords(library).raiseQuestion({ arc: arc.id, ...ASK });
  for (const question of [edited, prepped]) {
    await workRecords(library).predictQuestion(question.id, { pick: 1, confidence: "high", why: "Simplest" });
    await workRecords(library).prepQuestion(question.id, { stance: "agrees" });
  }
  await workRecords(library).editQuestion(edited.id, { context: "Both free, and SES is already set up" });

  for (const waiting of [unprepped, edited]) {
    await assert.rejects(act(waiting.id), (error: unknown) => error instanceof VerbRefusal && error.message.includes(waiting.id) && /waits for its assistant prep/.test(error.message));
    assert.equal(await presenting(waiting.id), undefined, "no presenting mark is set");
    assert.equal(((await library.get(waiting.id))?.fields as { presenting?: unknown } | undefined)?.presenting, undefined, "no presenting field is written");
  }

  assert.match(await act(prepped.id), new RegExp(`^${prepped.id} is being put to the owner by this session`));
  assert.equal(await presenting(prepped.id), "claude-test");
  await workRecords(library).editQuestion(prepped.id, { context: "Both free, and SES is already set up" });
  assert.match(await act(prepped.id, true), new RegExp(`^${prepped.id} is no longer being put to the owner by this session`), "--done clears a mark whatever the prep state");
  assert.equal(await presenting(prepped.id), undefined);
});

test("3.50 · question list asks sessions for presenters when no open question has a presenting field and prints the existing flag with the lease holder's label and session id", async (t) => {
  const { library, context } = await opened(t);
  const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const question = await workRecords(library).raiseQuestion({ arc: arc.id, ...ASK });
  assert.equal(question.fields.presenting, undefined, "the open question has no legacy presenting field");

  const asked: string[][] = [];
  const sessions = stubSessions({
    async presenters(_context, questions) {
      asked.push(questions.map((one) => one.id));
      return new Map([[question.id, { session: "lane-7", label: "Claude Code" }]]);
    },
  });
  const list = ARC_FAMILIES.find((one) => one.name === "question")!.verbs.find((one) => "name" in one.command && one.command.name === "list") as Verb<VerbInputs, ArcVerbContext>;
  const listed = (await list.act({ arc: undefined } as never, { ...context, sessions }, WORDS)).text;

  assert.deepEqual(asked, [[question.id]], "the presenters read happens with the open questions despite the absent field");
  assert.ok(listed.split("\n").includes(`  - ${question.id}  [${arc.id}]  Which mailer?  (being put to the owner by Claude Code session lane-7)`), listed);
});

test("3.58 · question list leaves out an open question a later question, open or settled, replaces, from the list with or without --arc, and leaves the replaced question's record open", async (t) => {
  const { library, run } = await opened(t);
  const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const replaced = await workRecords(library).raiseQuestion({ arc: arc.id, ...ASK, title: "Which mailer first?" });
  const kept = await workRecords(library).raiseQuestion({ arc: arc.id, ...ASK, title: "Which sender?" });
  const later = await run("new", { ...ASK, title: "Which mailer now?", arc: arc.id, replaces: replaced.id, hold: [] });
  const laterId = /Raised question (question_[0-9a-f]{12})/.exec(later)?.[1] ?? "";

  for (const input of [{ arc: arc.id }, { arc: undefined }]) {
    const listed = await run("list", input);
    assert.ok(listed.includes(laterId), `the later question stays listed: ${listed}`);
    assert.ok(listed.includes(kept.id), `an unreplaced question stays listed: ${listed}`);
    assert.ok(!listed.includes(replaced.id), `the replaced question leaves the list: ${listed}`);
  }
  assert.equal((await workRecords(library).listQuestions()).find(({ id }) => id === replaced.id)?.fields.lifecycle, "open", "the replaced question's record is not edited");

  await workRecords(library).settleQuestion(laterId, { answer: "Mailgun" });
  const settledReplacer = await run("list", { arc: arc.id });
  assert.ok(!settledReplacer.includes(replaced.id), `a settled later question still hides the one it replaced: ${settledReplacer}`);
});

test("3.42 · question list and show and arc list and show read the factory's library or a project it builds when --project names one, from either folder, the answer under that project's name; a project outside the circle is refused (ADR-1348 D2)", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const [factoryName, productName, outsideName] = [0, 1, 2].map(() => `t-${randomBytes(4).toString("hex")}`) as [string, string, string];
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
  await storytree.openProject(outsideName);
  const siteArc = await workRecords(product).createArc({ title: "Ricky's site goes live", intent: "Ship it", endState: "It is live" });
  const siteQuestion = await workRecords(product).raiseQuestion({ arc: siteArc.id, ...ASK });
  const toolArc = await workRecords(factory).createArc({ title: "The factory's tooling", intent: "Tools", endState: "Tooled" });
  const contextOf = (library: Library): ArcVerbContext => ({ library, sessions: stubSessions(), project: library.name, session: "person:test", folder: "/work" });
  const run = async (family: string, name: string, input: Record<string, unknown>, context: ArcVerbContext): Promise<string> => {
    const verb = ARC_FAMILIES.find((one) => one.name === family)!.verbs.find((one) => "name" in one.command && one.command.name === name) as Verb<VerbInputs, ArcVerbContext>;
    return (await verb.act(input as never, context, WORDS)).text;
  };
  const fromFactory = contextOf(factory);
  const fromProduct = contextOf(await storytree.openProject(productName));

  const listed = await run("question", "list", { arc: undefined, project: productName }, fromFactory);
  assert.match(listed, new RegExp(`^project ${productName}:\\n1 open across arcs:\\n  - ${siteQuestion.id}`));
  assert.match(await run("question", "show", { question: siteQuestion.id, project: productName }, fromFactory), new RegExp(`^project ${productName}:\\nWhich mailer\\?`));
  assert.match(await run("arc", "list", { project: productName }, fromFactory), new RegExp(`^project ${productName}:[\\s\\S]*${siteArc.id}`));
  assert.match(await run("arc", "show", { arc: siteArc.id, project: productName }, fromFactory), new RegExp(`^project ${productName}:\\nRicky's site goes live`));
  assert.doesNotMatch(await run("question", "list", { arc: undefined }, fromFactory), new RegExp(siteQuestion.id), "named nowhere, it reads the folder's own");

  const arcs = await run("arc", "list", { project: factoryName }, fromProduct);
  assert.ok(arcs.startsWith(`project ${factoryName}:`) && arcs.includes(toolArc.id) && !arcs.includes(siteArc.id));
  await assert.rejects(run("arc", "list", { project: outsideName }, fromProduct), (error: unknown) => error instanceof VerbRefusal && error.message.includes(outsideName));
});

test("3.43 · question list and arc waits with --project all read every library of the factory's circle, the folder's own first, each under its project's name; question settle --project settles a question in that project's library (ADR-1348 D2)", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const [factoryName, productName] = [0, 1].map(() => `t-${randomBytes(4).toString("hex")}`) as [string, string];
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
  const siteArc = await workRecords(product).createArc({ title: "Ricky's site goes live", intent: "Ship it", endState: "It is live" });
  const siteQuestion = await workRecords(product).raiseQuestion({ arc: siteArc.id, ...ASK });
  const domain = await workRecords(product).addIncrement({ arc: siteArc.id, title: "Domain", objective: "Domain", body: "…" });
  await workRecords(product).addWaitFor(domain.id, { releaser: "owner", note: "Buy the domain", why: "the site needs it" });
  const toolArc = await workRecords(factory).createArc({ title: "The factory's tooling", intent: "Tools", endState: "Tooled" });
  const toolQuestion = await workRecords(factory).raiseQuestion({ arc: toolArc.id, ...ASK, title: "Which runner?" });
  const context: ArcVerbContext = { library: factory, sessions: stubSessions(), project: factoryName, session: "person:test", folder: "/work", writer: { actor: "person:test" } };
  const run = async (family: string, name: string, input: Record<string, unknown>): Promise<string> => {
    const verb = ARC_FAMILIES.find((one) => one.name === family)!.verbs.find((one) => "name" in one.command && one.command.name === name) as Verb<VerbInputs, ArcVerbContext>;
    return (await verb.act(input as never, context, WORDS)).text;
  };

  for (const [family, name] of [["question", "list"], ["arc", "waits"]] as const) {
    const verb = ARC_FAMILIES.find((one) => one.name === family)!.verbs.find((one) => "name" in one.command && one.command.name === name)!;
    assert.match((verb.command as { usage?: string }).usage ?? "", /\[--project <project\|all>\]$/, `${family} ${name}`);
  }
  const questions = await run("question", "list", { arc: undefined, project: ["all"] });
  const sections = questions.split("\n\n");
  const own = sections[0]!;
  const theirs = sections.find((section) => section.startsWith(`project ${productName}:\n`));
  assert.ok(own.startsWith(`project ${factoryName}:\n`) && own.includes(toolQuestion.id) && !own.includes(siteQuestion.id), questions);
  assert.ok(theirs !== undefined && theirs.includes(siteQuestion.id), questions);
  const waits = await run("arc", "waits", { audit: false, project: ["all"] });
  assert.match(waits, new RegExp(`^project ${factoryName}:\\nNo waits[\\s\\S]*\\n\\nproject ${productName}:\\n1 wait for you[\\s\\S]*you +Buy the domain \\(why: the site needs it\\) — ${domain.id}`));
  assert.doesNotMatch(await run("question", "list", { arc: undefined }), new RegExp(siteQuestion.id), "named nowhere, it reads the folder's own");

  assert.match(await run("question", "settle", { question: siteQuestion.id, answer: "Mailgun", project: productName }), new RegExp(`^project ${productName}:\\nSettled question ${siteQuestion.id}`));
  assert.equal(((await product.get(siteQuestion.id))?.fields as { lifecycle?: string } | undefined)?.lifecycle, "settled");
  assert.equal(((await factory.get(toolQuestion.id))?.fields as { lifecycle?: string } | undefined)?.lifecycle, "open");
});

test("3.63 · question prediction and question deviation read the factory's library or a project it builds when --project names one, the answer under that project's name; a project outside the circle is refused", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const [factoryName, productName, outsideName] = [0, 1, 2].map(() => `t-${randomBytes(4).toString("hex")}`) as [string, string, string];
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
  await storytree.openProject(outsideName);
  const siteArc = await workRecords(product).createArc({ title: "Ricky's site goes live", intent: "Ship it", endState: "It is live" });
  const predicted = await workRecords(product).raiseQuestion({ arc: siteArc.id, ...ASK });
  await workRecords(product).predictQuestion(predicted.id, { pick: 2, confidence: "high", why: "SES is the cheaper by far" });
  const settled = await workRecords(product).raiseQuestion({ arc: siteArc.id, ...ASK });
  await workRecords(product).predictQuestion(settled.id, { pick: 1, confidence: "high", why: "Simplest" });
  await workRecords(product).settleQuestion(settled.id, { answer: "Mailgun" });
  await workRecords(product).scoreQuestion(settled.id, { prediction: "match", recommendation: "match", by: "lane" });
  const fromFactory: ArcVerbContext = { library: factory, sessions: stubSessions(), project: factoryName, session: "person:test", folder: "/work" };
  const run = async (name: string, input: Record<string, unknown>): Promise<string> => {
    const verb = ARC_FAMILIES.find((one) => one.name === "question")!.verbs.find((one) => "name" in one.command && one.command.name === name) as Verb<VerbInputs, ArcVerbContext>;
    return (await verb.act(input as never, fromFactory, WORDS)).text;
  };

  assert.match(await run("prediction", { question: predicted.id, project: productName }), new RegExp(`^project ${productName}:\\n${predicted.id}'s would-be answer, recorded \\S+: option 2, high confidence: SES is the cheaper by far$`));
  const report = await run("deviation", { days: undefined, project: productName });
  assert.match(report, new RegExp(`^project ${productName}:\\nQuestions settled in the last 14 days: 1, 0 of them unscored\\.\\n {2}high \\(1\\): would-be answer 1 match, `));
  assert.equal(await run("deviation", { days: undefined }), "No question settled in the last 14 days has been scored.", "named nowhere, it reads the folder's own");
  for (const name of ["prediction", "deviation"]) {
    await assert.rejects(run(name, { question: predicted.id, days: undefined, project: outsideName }), (error: unknown) => error instanceof VerbRefusal && error.message.includes(outsideName), `${name} refuses a project outside the circle`);
  }
});

test("3.56 · question new takes --replaces a,b and --answers <note> and the raised question carries them; a bad id is refused and nothing is raised", async (t) => {
  const { library, run } = await opened(t);
  const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const earlier = await workRecords(library).raiseQuestion({ arc: arc.id, ...ASK });
  const fyi = await workRecords(library).recordFyi({ title: "A pull request opened", what: "It is open", about: "PR #31", by: "watcher" });
  const note = "voice.note_0123456789ab";

  const raised = await run("new", { ...ASK, arc: arc.id, replaces: `${earlier.id},${fyi.id}`, answers: note, hold: [] });
  const id = /Raised question (question_[0-9a-f]{12})/.exec(raised)?.[1] ?? "";
  const fields = (await library.get(id))?.fields as { replaces?: string[]; answers?: string } | undefined;
  assert.deepEqual([fields?.replaces, fields?.answers], [[earlier.id, fyi.id], note]);

  const count = (await workRecords(library).listQuestions()).length;
  for (const [bad, input] of [
    ["question_000000000000", { replaces: "question_000000000000" }],
    ["nonsense", { replaces: `${earlier.id},nonsense` }],
    [earlier.id, { answers: earlier.id }],
    ["nonsense", { answers: "nonsense" }],
  ] as const) {
    await assert.rejects(run("new", { ...ASK, arc: arc.id, hold: [], ...input }), (error: unknown) => error instanceof VerbRefusal && error.message.includes(bad), `refuses ${bad}`);
  }
  assert.equal((await workRecords(library).listQuestions()).length, count, "nothing was raised");
});

test("3.61 · question show lists, for an open question, the unheard FYIs read with it (12.34) under FYIs with it, not yet heard (n), each in fyi list's line form; a question with none, or a settled one, has no such section", async (t) => {
  const { library, run } = await opened(t);
  const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const open = await workRecords(library).raiseQuestion({ arc: arc.id, ...ASK });
  const bare = await workRecords(library).raiseQuestion({ arc: arc.id, ...ASK, title: "Which region?" });
  const fyi = (title: string, about: string, at: string) => workRecords(library).recordFyi({ title, what: `${title} happened\nand a second line`, about, by: "session:s", at });
  const heard = await fyi("Already heard", open.id, "2026-12-01T08:00:00.000Z");
  await workRecords(library).markFyisHeard([heard.id]);
  const second = await fyi("Written second", open.id, "2026-12-01T10:30:00.000Z");
  const first = await fyi("Written first", open.id, "2026-12-01T09:15:00.000Z");
  await fyi("About something else", "PR #7", "2026-12-01T09:00:00.000Z");
  const line = (made: { id: string; fields: { at: string; title: string } }) =>
    `  ${made.fields.at.slice(0, 16).replace("T", " ")}  ${made.id}  ${made.fields.title}\n      ${made.fields.title} happened (about ${open.id}, by session:s)`;

  const shown = await run("show", { question: open.id });
  assert.ok(shown.includes(`FYIs with it, not yet heard (2):\n${line(first)}\n${line(second)}`), shown);
  assert.ok(!shown.includes(heard.id), "a heard FYI is not listed");
  assert.doesNotMatch(await run("show", { question: bare.id }), /FYIs with it/, "a question with none shows no section");
  await workRecords(library).settleQuestion(open.id, { answer: "Mailgun" });
  assert.doesNotMatch(await run("show", { question: open.id }), /FYIs with it/, "a settled question shows no section");
});

test("3.61 · question list --ready's prep-failed line ends (storytree question show <question> names them), not pointing at fyi list", async (t) => {
  const { library, run } = await opened(t);
  const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const failed = await workRecords(library).raiseQuestion({ arc: arc.id, ...ASK });
  const failure = await workRecords(library).recordFyi({ title: "Question prep failed", what: "prep: the engine died", about: failed.id, by: "question prep launcher" });

  const ready = await run("list", { arc: undefined, ready: true });
  assert.ok(ready.split("\n").includes(`Prep failed, unheard: ${failure.id} (storytree question show <question> names them).`), ready);
});

async function typed(context: ArcVerbContext, name: string, words: readonly string[], flags: Readonly<Record<string, string>> = {}): Promise<string> {
  const verb = ARC_FAMILIES.find((one) => one.name === "question")!.verbs.find((one) => "name" in one.command && one.command.name === name) as Verb<VerbInputs, ArcVerbContext> | undefined;
  assert.ok(verb !== undefined, `the question family declares ${name}`);
  const input = commandInput(verb, {
    word: (index) => words[index],
    flag: (flag) => flags[flag],
    flags: (flag) => (flags[flag] === undefined ? [] : [flags[flag]]),
    has: (flag) => flags[flag] !== undefined,
    names: () => Object.keys(flags),
  });
  return (await verb.act(input, context, WORDS)).text;
}

const HIS = { basis: "owner-directed", ownerSaid: "Send it through Mailgun", scribedBy: "owner", at: "2026-12-01T09:00:00.000Z" } as const;
const theRule = (library: Library, title = "Send through Mailgun", number?: number) => library.recordDecision({ status: "accepted", title, text: `${title}.`, authority: HIS, ...(number === undefined ? {} : { number }) });

test("3.66 · question retire-by-rule <question> --rule <decision> --why <why> retires the question as the prep's and names the rule and the increments released; a question question retire retires is not recorded as the prep's", async (t) => {
  const { library, context } = await opened(t);
  const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const question = await workRecords(library).raiseQuestion({ arc: arc.id, ...ASK });
  const plain = await workRecords(library).raiseQuestion({ arc: arc.id, ...ASK, title: "Which sender?" });
  const rule = await theRule(library);
  const hold = async (title: string, on: string) => workRecords(library).addIncrement({ arc: arc.id, title, objective: "Build it", body: "Steps.", heldOn: [on] });
  const form = await hold("Email form", question.id);
  const receipt = await hold("Receipt email", question.id);
  const other = await hold("Sender name", plain.id);

  const answer = await typed(context, "retire-by-rule", [question.id], { rule: rule.id, why: "His rule names the mailer" });
  for (const named of [question.id, rule.id, form.id, receipt.id]) assert.ok(answer.includes(named), `the answer names ${named}: ${answer}`);
  assert.ok(!answer.includes(other.id), answer);
  assert.equal(await library.get(question.id), null);
  assert.deepEqual(await workRecords(library).heldOnQuestion(form.id), []);

  await typed(context, "retire", [plain.id], { reason: "His rule names the mailer" });
  assert.deepEqual(
    (await workRecords(library).questionsRetiredByRule()).map(({ id, rule: cited, why }) => ({ id, rule: cited, why })),
    [{ id: question.id, rule: rule.id, why: "His rule names the mailer" }],
  );
  const last = (await library.history({ id: question.id })).at(-1)!;
  assert.deepEqual([last.action, last.actor], ["retired", "person:test"]);
});

test("3.66 · question retire-by-rule refuses, writing nothing, while another live session is putting the question to the owner, and allows the caller's own presenting", async (t) => {
  const { library, context } = await opened(t);
  const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const question = await workRecords(library).raiseQuestion({ arc: arc.id, ...ASK });
  const rule = await theRule(library);
  const held = await workRecords(library).addIncrement({ arc: arc.id, title: "Email form", objective: "Build it", body: "Steps.", heldOn: [question.id] });
  const presentedBy = (session: string): ArcVerbContext => ({
    ...context,
    session: "claude-prep",
    sessions: stubSessions({
      async presenters(_context, questions) {
        return new Map(questions.filter(({ id }) => id === question.id).map(({ id }) => [id, { session, label: "Claude Code" }]));
      },
    }),
  });
  const given = { rule: rule.id, why: "His rule names the mailer" };

  const history = await library.history();
  await assert.rejects(
    typed(presentedBy("claude-lane-7"), "retire-by-rule", [question.id], given),
    (error: unknown) => error instanceof VerbRefusal && error.message.includes(question.id) && /being put to|putting/i.test(error.message),
  );
  assert.deepEqual(await library.history(), history, "nothing was written");
  assert.deepEqual(await workRecords(library).heldOnQuestion(held.id), [question.id]);

  const answer = await typed(presentedBy("claude-prep"), "retire-by-rule", [question.id], given);
  assert.ok(answer.includes(held.id), answer);
  assert.equal(await library.get(question.id), null);
});

test("3.66 · question retire-by-rule prints the library's refusal of a rule that is not the owner's, or of a question that is not there, writing nothing", async (t) => {
  const { library, context } = await opened(t);
  const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const question = await workRecords(library).raiseQuestion({ arc: arc.id, ...ASK });
  const rule = await theRule(library);
  const agents = await library.recordDecision({ status: "accepted", title: "Retry twice", text: "Twice." });

  const history = await library.history();
  await assert.rejects(typed(context, "retire-by-rule", [question.id], { rule: agents.id, why: "It says so" }), (error: unknown) => error instanceof VerbRefusal && error.message.includes(agents.id) && /\bhis\b|owner/i.test(error.message));
  for (const ghost of ["question_000000000000", "nonsense"]) {
    await assert.rejects(typed(context, "retire-by-rule", [ghost], { rule: rule.id, why: "It says so" }), (error: unknown) => error instanceof VerbRefusal && error.message.includes(ghost), ghost);
  }
  assert.deepEqual(await library.history(), history, "nothing was written");
});

test("3.67 · question retired-by-rule [--project <project|all>] counts and lists the questions the prep retired in this project, a named one or every one, each with its id, title, arc, when, the rule and why, in one command", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const [factoryName, productName] = [0, 1].map(() => `t-${randomBytes(4).toString("hex")}`) as [string, string];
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
  const context: ArcVerbContext = { library: factory, sessions: stubSessions(), project: factoryName, session: "person:test", folder: "/work", writer: { actor: "person:test" } };

  assert.equal(await typed(context, "retired-by-rule", []), "0 questions retired by the prep.");
  const retiredIn = async (library: Library, title: string, why: string, ruleTitle: string, number: number) => {
    const arc = await workRecords(library).createArc({ title: `Arc of ${title}`, intent: "Ship it", endState: "It is live" });
    const question = await workRecords(library).raiseQuestion({ arc: arc.id, ...ASK, title });
    const rule = await theRule(library, ruleTitle, number);
    await workRecords(library).retireQuestionByRule(question.id, { rule: rule.id, why });
    const { at } = (await workRecords(library).questionsRetiredByRule()).find(({ id }) => id === question.id)!;
    const as = (named: string) => ({ id: question.id, entry: `  - ${question.id}  [${arc.id}]  ${title}\n      retired ${at} under ${named}: ${why}` });
    return { rule: rule.id, as };
  };
  const mailer = await retiredIn(factory, "Which mailer?", "His rule names the mailer", "Mail goes through Mailgun", 42);
  const sender = await retiredIn(factory, "Which sender?", "His rule names the sender", "One address sends", 43);
  const region = await retiredIn(product, "Which region?", "His rule names the region", "Data stays in Europe", 7);
  await factory.retire(sender.rule, "withdrawn");
  const inFactory = [mailer.as(`ADR-0042 Mail goes through Mailgun [${mailer.rule}]`), sender.as(sender.rule)];
  const inProduct = [region.as(`ADR-0007 Data stays in Europe [${region.rule}]`)];
  const plainArc = await workRecords(product).createArc({ title: "Plain", intent: "Ship it", endState: "It is live" });
  const plain = await workRecords(product).raiseQuestion({ arc: plainArc.id, ...ASK, title: "Which footer?" });
  await workRecords(product).retireQuestion(plain.id, "asked in error");

  const holds = (text: string, entries: typeof inFactory, absent: typeof inFactory): void => {
    for (const { entry } of entries) assert.ok(text.includes(entry), `lists ${entry}: ${text}`);
    for (const { id } of absent) assert.ok(!text.includes(id), `leaves out ${id}: ${text}`);
    assert.ok(!text.includes(plain.id), `a plain retirement is not listed: ${text}`);
  };
  const two = "2 questions retired by the prep:";
  const one = "1 question retired by the prep:";

  const own = await typed(context, "retired-by-rule", []);
  holds(own, inFactory, inProduct);
  assert.equal(own.split("\n")[0], two);

  const named = await typed(context, "retired-by-rule", [], { project: productName });
  assert.ok(named.startsWith(`project ${productName}:\n`), named);
  holds(named, inProduct, inFactory);
  assert.equal(named.split("\n")[1], one);

  const all = await typed(context, "retired-by-rule", [], { project: "all" });
  const sectionOf = (name: string): string => all.split(/^(?=project )/m).find((section) => section.startsWith(`project ${name}:\n`)) ?? "";
  holds(sectionOf(factoryName), inFactory, inProduct);
  holds(sectionOf(productName), inProduct, inFactory);
  assert.equal(sectionOf(factoryName).split("\n")[1], two);
  assert.equal(sectionOf(productName).split("\n")[1], one);

  const get = (async (id: string) => {
    const found = await factory.get(id);
    return found && { ...found, fields: { ...found.fields, number: undefined } };
  }) as Library["get"];
  holds(await typed({ ...context, library: { ...factory, get } }, "retired-by-rule", []), [mailer.as(`Mail goes through Mailgun [${mailer.rule}]`)], []);
  const usage = (ARC_FAMILIES.find((one) => one.name === "question")!.verbs.find((one) => "name" in one.command && one.command.name === "retired-by-rule")!.command as { usage?: string }).usage;
  assert.match(usage ?? "", /^question retired-by-rule \[--project <project\|all>\]$/);
});
