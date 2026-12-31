import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test, type TestContext } from "node:test";

import { connect, type Library } from "@storytree/library";
import { VerbRefusal, type DoorWords, type Verb, type VerbFamilies, type VerbInputs } from "@storytree/library/verbs";
import { workRecords } from "@storytree/work-records";

import { stubSessions } from "./testing/sessions.js";
import { ARC_FAMILIES, type ArcVerbContext } from "./index.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
const ASK = { title: "Which mailer?", stakes: "Sign-up waits", statement: "Mailgun or SES?", context: "Both free", options: "1. Mailgun 2. SES", recommendation: "Mailgun" };
const UNSAFE = "99999999999999999999";

function verbOf(family: VerbFamilies<ArcVerbContext>, name: string): Verb<VerbInputs, ArcVerbContext> {
  return family.verbs.find((one) => "name" in one.command && one.command.name === name)!;
}

async function opened(t: TestContext): Promise<{ library: Library; context: ArcVerbContext; arc: VerbFamilies<ArcVerbContext>; increment: VerbFamilies<ArcVerbContext>; question: VerbFamilies<ArcVerbContext> }> {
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
  const arc = ARC_FAMILIES.find((family) => family.name === "arc")!;
  const increment = arc.families!.find((family) => family.name === "increment")!;
  const question = ARC_FAMILIES.find((family) => family.name === "question")!;
  const context: ArcVerbContext = { library, sessions: stubSessions(), project, session: "person:test", folder: "/work", writer: { actor: "person:test" } };
  return { library, context, arc, increment, question };
}

async function refusalOf(run: Promise<unknown>): Promise<VerbRefusal | string> {
  try {
    await run;
    return "accepted";
  } catch (error) {
    return error instanceof VerbRefusal ? error : `threw ${String(error)}`;
  }
}

test("3.59 · question new --links and --replaces refuse an id holding whitespace as arc new --stories does, with nothing raised", async (t) => {
  const { library, context, arc, question } = await opened(t);
  const plan = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const earlier = await workRecords(library).raiseQuestion({ arc: plan.id, ...ASK });
  const count = (await workRecords(library).listQuestions()).length;

  const reference = await refusalOf(verbOf(arc, "new").act({ title: "Next", intent: "More", "end-state": "Done", stories: "story_x,a b" }, context, WORDS));
  assert.ok(reference instanceof VerbRefusal && reference.misuse && /whitespace inside an id/.test(reference.message), `arc new --stories: ${String(reference)}`);

  const outcomes: Record<string, string> = {};
  for (const flag of ["links", "replaces"]) {
    const outcome = await refusalOf(verbOf(question, "new").act({ ...ASK, arc: plan.id, hold: [], [flag]: `${earlier.id},a b` }, context, WORDS));
    outcomes[flag] = outcome instanceof VerbRefusal ? `${outcome.misuse ? "misuse" : "refused"}: ${/whitespace inside an id/.test(outcome.message) ? "whitespace" : outcome.message}` : outcome;
  }
  assert.deepEqual(outcomes, { links: "misuse: whitespace", replaces: "misuse: whitespace" });
  assert.equal((await workRecords(library).listQuestions()).length, count, "nothing was raised");
});

test("3.60 · --merged, --pr, --pick and --days refuse 99999999999999999999 as a number too large to hold exactly, before any library write or gh call", async (t) => {
  const { library, context, increment, question } = await opened(t);
  const plan = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const waiting = await workRecords(library).addIncrement({ arc: plan.id, title: "Mail", objective: "Send", body: "…" });
  await workRecords(library).addWaitFor(waiting.id, { releaser: "event", note: "DNS propagates", checkBack: "2099-01-01" });
  const asked = await workRecords(library).raiseQuestion({ arc: plan.id, ...ASK });
  const story = await library.addStory({ title: "Visitor can sign up" });
  const form = await library.addCapability({ title: "Email form", story: story.id });
  const pending = await workRecords(library).addIncrement({ arc: plan.id, title: "Rename", objective: "Rename it", body: "…" });
  await workRecords(library).advanceIncrement(pending.id, "active");
  await workRecords(library).pendChange(pending.id, { record: form.id, fields: { title: "Sign-up form" } });
  const held = JSON.stringify((await library.get(pending.id))?.fields);
  const before = JSON.stringify((await library.get(waiting.id))?.fields);

  const misused = (outcome: VerbRefusal | string): string =>
    outcome instanceof VerbRefusal ? (outcome.misuse && outcome.message.includes(UNSAFE) && !/GitHub/.test(outcome.message) ? "refused" : `wrong refusal: ${outcome.message}`) : outcome;
  const said = (outcome: VerbRefusal | string): string => (outcome instanceof VerbRefusal ? (outcome.message.includes(UNSAFE) ? "refused" : `wrong refusal: ${outcome.message}`) : outcome);

  const outcomes = {
    merged: misused(await refusalOf(verbOf(increment, "unwait").act({ increment: waiting.id, for: "event", merged: UNSAFE }, context, WORDS))),
    pr: misused(await refusalOf(verbOf(increment, "apply-pending").act({ increment: pending.id, pr: UNSAFE }, context, WORDS))),
    pick: said(await refusalOf(verbOf(question, "predict").act({ question: asked.id, pick: UNSAFE, confidence: "high", why: "x" }, context, WORDS))),
    days: said(await refusalOf(verbOf(question, "deviation").act({ days: UNSAFE }, context, WORDS))),
  };
  assert.deepEqual(outcomes, { merged: "refused", pr: "refused", pick: "refused", days: "refused" });
  assert.equal(JSON.stringify((await library.get(waiting.id))?.fields), before, "the wait stands");
  assert.equal(JSON.stringify((await library.get(pending.id))?.fields), held, "its pending change was not applied");
  assert.equal(((await library.get(form.id))?.fields as { title?: string }).title, (form.fields as { title?: string }).title);
  assert.equal(await workRecords(library).questionPrediction(asked.id), null, "no would-be answer was recorded");
});
