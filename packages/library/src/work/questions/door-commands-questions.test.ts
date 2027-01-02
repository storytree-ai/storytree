import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";

import { connect } from "../../index.js";
import { withCloudAccount } from "../../testing/cloud-account.js";
import { testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { mounted, VerbRefusal, type DoorWords } from "../../door/commands/verbs.js";
import { LIBRARY_FAMILIES, type LibraryVerbContext } from "../../door/commands/index.js";
import { assertEditRefusedAsUnwritable, assertRetireRefusedAsUnwritable } from "../../door/commands/testing/unwritable.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

test("17.29 · library edit <question> --unbuilt records on a settled question the capabilities the owner's answer leaves unbuilt, as a comma-separated list; its wording stays refused", async (t) => {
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
  const edit = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "edit")!;
  const context: LibraryVerbContext = { library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const story = await library.addStory({ title: "Sign up" });
  const social = await library.addCapability({ story: story.id, title: "Social sign-in" });
  const session = await library.addCapability({ story: story.id, title: "Session" });
  const question = await library.raiseQuestion({ arc: arc.id, title: "Build sign-in?", stakes: "Sign-in", statement: "Build it now?", context: "It is retired", options: "A. Build it. B. Leave it unbuilt." });
  await library.settleQuestion(question.id, { answer: "Just leave it as unbuilt" });

  await edit.act({ "<id>": question.id, "<fields>": { unbuilt: `${social.id},${session.id}` } }, context, WORDS);
  assert.deepEqual(((await library.get(question.id))?.fields as { unbuilt?: string[] } | undefined)?.unbuilt, [social.id, session.id]);
  await assert.rejects(edit.act({ "<id>": question.id, "<fields>": { title: "Build it later?" } }, context, WORDS), VerbRefusal, "its wording stays as answered");
});

test("17.45 · library new research given --arc <arc> writes its research-report FYI on that arc, and given --increment <increment> on that increment's arc, so the report reads in that arc's messages; given only --project, its FYI names no arc", async (t) => {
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
  const create = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "new")!;
  const context: LibraryVerbContext = { library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
  const arc = await library.createArc({ title: "Cookie banner", intent: "Ask before tracking", endState: "Visitors choose" });
  const other = await library.createArc({ title: "Newsletter", intent: "Send mail", endState: "Readers subscribe" });
  const increment = await library.addIncrement({ arc: other.id, title: "Read the rules", objective: "Know the law", body: "Read, then write it up" });
  const reportArcOf = async (title: string, given: Record<string, string>): Promise<string | undefined> => {
    const fields = { title, description: `${title} compared`, researched: "2026-11-26", findings: "Opt-in before any cookie is set", ...given };
    const written = await create.act({ "<kind>": "research", "<fields>": fields }, context, WORDS);
    const id = new RegExp("Wrote research (research_[0-9a-f]{12})\\.").exec(written.text)![1]!;
    const fyis = (await library.list("fyi")).filter((one) => (one.fields as { about?: string }).about === id);
    assert.equal(fyis.length, 1, "one research-report FYI is about the written research");
    return (fyis[0]!.fields as { arc?: string }).arc;
  };

  assert.equal(await reportArcOf("Given arc", { arc: arc.id }), arc.id, "--arc puts the FYI on that arc");
  assert.equal(await reportArcOf("Given increment", { increment: increment.id }), other.id, "--increment puts the FYI on that increment's arc");
  assert.equal(await reportArcOf("Given neither", {}), undefined, "with no arc or increment the FYI names no arc");
});

test("17.47 · library edit given an FYI's id is refused, whether it changes a field, removes one or names none, the FYI unchanged, saying library edit does not edit FYIs and naming for that id fyi place, fyi heard, fyi unheard and fyi new --replaces, never that no such live FYI exists", async (t) => {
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
  const edit = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "edit")!;
  const context: LibraryVerbContext = { library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
  const arc = await library.createArc({ title: "Cookie banner", intent: "Ask before tracking", endState: "Visitors choose" });
  const { id } = await library.recordFyi({ title: "The banner shipped", what: "Visitors are asked before any cookie is set", about: "PR 41", by: "session:lane", arc: arc.id });
  const written = await library.get(id);
  const history = await library.history({ id });

  const asked = [
    { name: "a field to change", fields: { what: "Visitors are asked twice" }, remove: undefined },
    { name: "a field to remove", fields: {}, remove: ["arc"] },
    { name: "no field", fields: {}, remove: undefined },
  ];
  for (const { name, fields, remove } of asked) {
    const refusal: unknown = await edit.act({ "<id>": id, "<fields>": fields, remove } as never, context, WORDS).then(
      (answer) => assert.fail(`${name}: not refused: ${answer.text}`),
      (error: unknown) => error,
    );
    assert.ok(refusal instanceof VerbRefusal, `${name}: ${String(refusal)}`);
    const said = refusal.message;
    assert.match(said, /library edit does not edit FYIs/i, `${name}: ${said}`);
    for (const verb of [`fyi place ${id}`, `fyi heard ${id}`, `fyi unheard ${id}`]) assert.ok(said.includes(verb), `${name}: names \`${verb}\`: ${said}`);
    assert.match(said, new RegExp(`fyi new [^\\n]*--replaces ${id}`), `${name}: ${said}`);
    assert.doesNotMatch(said, /no live|no record|no such|not found|does not exist/i, `${name}: ${said}`);
    assert.deepEqual(await library.get(id), written, `${name}: the FYI is unchanged`);
    assert.deepEqual(await library.history({ id }), history, `${name}: nothing was written`);
  }
});

test("17.89 · library edit of a live question, by an account whose kinds the owner has narrowed to leave it out, is refused saying that account may not write that kind and where it can be done, the record and its history unchanged", async () => {
  await withCloudAccount(async ({ ownerPlan, ownerSql, cloudPlan }) => {
    const arc = await ownerPlan.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
    const question = await ownerPlan.raiseQuestion({ arc: arc.id, title: "Which mailer?", stakes: "Sign-up needs one.", statement: "Which?", context: "Two options.", options: "Mailgun or Postmark." });
    await ownerSql("CREATE OR REPLACE FUNCTION cloud_session_kinds() RETURNS text[] LANGUAGE sql IMMUTABLE AS $kinds$ SELECT ARRAY['definition']::text[] $kinds$");

    await assertEditRefusedAsUnwritable(ownerPlan, cloudPlan, question.id, "question", { stakes: "Delivery needs one." });
  });
});

test("17.91 · library retire of a live question, by an account whose kinds the owner has narrowed to leave it out, is refused saying that account may not write that kind and where it can be done, the record and its history unchanged", async () => {
  await withCloudAccount(async ({ ownerPlan, ownerSql, cloudPlan }) => {
    const arc = await ownerPlan.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
    const question = await ownerPlan.raiseQuestion({ arc: arc.id, title: "Which mailer?", stakes: "Sign-up needs one.", statement: "Which?", context: "Two options.", options: "Mailgun or Postmark." });
    await ownerSql("CREATE OR REPLACE FUNCTION cloud_session_kinds() RETURNS text[] LANGUAGE sql IMMUTABLE AS $kinds$ SELECT ARRAY['definition']::text[] $kinds$");

    await assertRetireRefusedAsUnwritable(ownerPlan, cloudPlan, question.id, "question");
  });
});
