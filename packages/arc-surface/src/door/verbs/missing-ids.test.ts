import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { copyFileSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { connect } from "@storytree/library";
import { VerbRefusal, type DoorWords, type Verb, type VerbFamilies, type VerbInputs } from "@storytree/library/verbs";
import { removeTemp } from "@storytree/test-waits";
import { workRecords } from "@storytree/work-records";

import { stubSessions } from "./testing/sessions.js";
import { ARC_FAMILIES, type ArcVerbContext } from "./index.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

const [arcId, increment, question] = ["arc_000000000000", "increment_000000000000", "question_000000000000"];

const ASK = { title: "Which mailer?", stakes: "Sign-up waits", statement: "Mailgun or SES?", context: "Both free", options: "1. Mailgun 2. SES" };

function casesFor(arc: string, open: string) {
  const arcCases: [string, Record<string, unknown>][] = [
    ["show", {}],
    ["edit", { title: "Launch day" }],
    ["park", {}],
    ["unpark", {}],
    ["wait", { on: arc, reason: "First" }],
    ["unwait", { on: arc, reason: "No longer" }],
  ];
  const incrementCases: [string, string, Record<string, unknown>][] = [
    ["close", "close", { disposition: "withdrawn", note: "Overtaken" }],
    ["unstart", "unstart", {}],
    ["edit", "edit", { title: "Address form" }],
    ["correct-closure", "correct-closure", { disposition: "withdrawn", note: "Overtaken", reason: "It did not land" }],
    ["move", "move", { to: arc, reason: "Belongs there" }],
    ["drop-pending", "drop-pending", { record: "capability_000000000000", reason: "Overtaken" }],
    ["apply-pending", "apply-pending", { pr: "#151" }],
    ["wait for owner", "wait", { for: "owner", note: "Sign in", why: "Mail cannot send" }],
    ["wait on", "wait", { on: open, reason: "First" }],
    ["unwait for owner", "unwait", { for: "owner", reason: "Done" }],
    ["unwait on", "unwait", { on: open, reason: "No longer" }],
  ];
  const questionCases: [string, Record<string, unknown>][] = [
    ["settle", { answer: "Mailgun" }],
    ["retire", { reason: "Wrong" }],
    ["show", {}],
    ["present", {}],
    ["check", {}],
    ["renew", {}],
    ["move", { to: arc, reason: "Belongs there" }],
    ["predict", { pick: "1", confidence: "high", why: "Simplest" }],
    ["prediction", {}],
    ["score", { recommendation: "match" }],
    ["prep", { stance: "agrees" }],
    ["link-named", { questions: [question] }],
  ];
  return { arcCases, incrementCases, questionCases };
}

function verbAt(names: readonly string[], name: string): Verb<VerbInputs, ArcVerbContext> {
  let families: readonly VerbFamilies<ArcVerbContext>[] = ARC_FAMILIES;
  let verbs: VerbFamilies<ArcVerbContext>["verbs"] = [];
  for (const wanted of names) {
    const family = families.find((one) => one.name === wanted)!;
    [families, verbs] = [family.families ?? [], family.verbs];
  }
  return verbs.find((one) => "name" in one.command && one.command.name === name)!;
}

test("3.117 · An arc, increment or question command given an id its library does not hold is refused naming the project searched", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const project = `t-${randomBytes(4).toString("hex")}`;
  const library = await storytree.openProject(project);
  const folder = await mkdtemp(path.join(tmpdir(), "missing-ids-"));
  const PATH = process.env.PATH;
  t.after(async () => {
    process.env.PATH = PATH;
    try {
      await removeTemp(folder);
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const open = await workRecords(library).addIncrement({ arc: arc.id, title: "Email form", objective: "Build it", body: "Steps." });
  const context: ArcVerbContext = { library, sessions: stubSessions({ present: async (_context, asked) => ({ ok: false, refused: "unknown-question", question: asked }) }), project, session: "person:test", folder, writer: { actor: "person:test" } };

  const answerTo = (names: readonly string[], name: string, input: Record<string, unknown>, there: ArcVerbContext = context) =>
    verbAt(names, name).act(input as never, there, WORDS).then(
      (answer) => `answered: ${answer.text}`,
      (error: unknown) => (error instanceof VerbRefusal ? error.message : `failed: ${String(error)}`),
    );

  const { arcCases, incrementCases, questionCases } = casesFor(arc.id, open.id);
  const said: Record<string, string> = {};
  const expected: Record<string, string> = {};
  for (const [name, input] of arcCases) {
    said[`arc ${name}`] = await answerTo(["arc"], name, { arc: arcId, ...input });
    expected[`arc ${name}`] = `no arc "${arcId}" in project "${project}"`;
  }
  for (const [label, name, input] of incrementCases) {
    said[`arc increment ${label}`] = await answerTo(["arc", "increment"], name, { increment, ...input });
    expected[`arc increment ${label}`] = `no increment "${increment}" in project "${project}"`;
  }
  for (const [name, input] of questionCases) {
    said[`question ${name}`] = await answerTo(["question"], name, { question, ...input }, name === "present" ? { ...context, session: "lane" } : context);
    expected[`question ${name}`] = `no question "${question}" in project "${project}"`;
  }

  const other = await workRecords(library).createArc({ title: "Relaunch", intent: "Ship it again", endState: "It is back" });
  const elsewhere = await workRecords(library).addIncrement({ arc: other.id, title: "Sign-up page", objective: "Build it", body: "Steps." });
  const holds: [string, string[], string][] = [
    ["a missing increment", [increment], `no increment "${increment}" in project "${project}"`],
    ["a real increment and then a missing one", [open.id, increment], `no increment "${increment}" in project "${project}"`],
    ["an increment of another arc", [elsewhere.id], `${elsewhere.id} is not an increment on ${arc.id}: hold it afterwards with \`storytree arc increment edit ${elsewhere.id} --held-on <question>\``],
  ];
  for (const [label, hold, meant] of holds) {
    said[`question new holding ${label}`] = await answerTo(["question"], "new", { ...ASK, arc: arc.id, hold });
    expected[`question new holding ${label}`] = meant;
  }

  const gh = path.join(folder, process.platform === "win32" ? "gh.exe" : "gh");
  if (process.platform === "win32") copyFileSync(process.execPath, gh);
  else symlinkSync(process.execPath, gh);
  writeFileSync(path.join(folder, "pr"), "process.stdout.write(JSON.stringify({ number: Number(process.argv[3]), state: 'MERGED', mergedAt: '2026-10-31T12:00:00Z', isCrossRepository: false }));\n");
  process.env.PATH = [folder, PATH ?? ""].join(path.delimiter);
  const story = await library.addStory({ title: "Visitor can sign up" });
  const form = await library.addCapability({ title: "Form", story: story.id });
  await workRecords(library).advanceIncrement(open.id, "active");
  await workRecords(library).pendChange(open.id, { record: form.id, fields: { description: "Where they type it" } });
  const goneAsItApplied = { ...library, applyPending: async () => null };
  said["arc increment apply-pending of one gone as it applied"] = await answerTo(["arc", "increment"], "apply-pending", { increment: open.id, pr: "#151" }, { ...context, library: goneAsItApplied });
  expected["arc increment apply-pending of one gone as it applied"] = `no increment "${open.id}" in project "${project}"`;

  assert.deepEqual(said, expected);
  assert.deepEqual(await workRecords(library).listQuestions(), [], "no question was raised");
});
