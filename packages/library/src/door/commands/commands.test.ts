import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { connect, useStoryKinds, type Library } from "../../index.js";
import { withCloudAccount } from "../../testing/cloud-account.js";
import { testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { slip, slipFields } from "../../testing/slip-kind.js";
import { mounted, VerbRefusal, type DoorWords, type Verb, type VerbInputs } from "./verbs.js";
import { LIBRARY_FAMILIES, type LibraryVerbContext } from "./index.js";
import { assertEditRefusedAsUnwritable, assertRetireRefusedAsUnwritable } from "./testing/unwritable.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

test("17.1 · The library declares the library family first among storytree's families, its fifteen verbs as commands, then capability 27's three, and none as a tool; a verb reads a phrase from @file in the caller's folder and refile rewrites an artifact as another kind under its id (holding a planned record's edit on the caller's increment is 10.29's)", async (t) => {
  t.after(useStoryKinds([slip]));
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-library-verbs-"));
  t.after(async () => {
    await removeTemp(folder);
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const library = await storytree.openProject(project);

  const family = LIBRARY_FAMILIES.find((one) => one.name === "library");
  assert.equal(family!.order, 1);
  const names = family!.verbs.map((one) => mounted(one.command) ? one.command.name : undefined);
  assert.deepEqual(names.slice(0, 15), ["search", "phrase", "exact", "links", "related", "new", "read", "edit", "move", "refile", "retire", "list", "history", "revert", "undo"], "its own fifteen first, capability 27's after them");
  assert.ok(family!.verbs.every((one) => !mounted(one.tool)), "no verb is a tool");
  const verbOf = (name: string): Verb<VerbInputs, LibraryVerbContext> => family!.verbs[names.indexOf(name)]!;

  const contextOf = (session: string): LibraryVerbContext => ({
    library, project, session, folder, writer: { actor: `session:${session}` },
    claims: async () => [],
    testedNumbers: async () => ({ tested: [], untested: [] }),
  });

  const phrase = "  Exact phrase  ";
  const held = await library.defineTerm({ term: "Held", meaning: phrase });
  await library.defineTerm({ term: "Trimmed", meaning: phrase.trim() });
  writeFileSync(path.join(folder, "phrase.txt"), `﻿${phrase}`);
  const page = await verbOf("phrase").act({ phrase: ["@phrase.txt"], kind: [], field: ["meaning"], limit: undefined, after: undefined }, contextOf("lane"), WORDS);
  assert.deepEqual(JSON.parse(page.text).records.map((record: { id: string }) => record.id), [held.id], "the file's phrase, its spaces kept, is the one searched for");

  const refiled = await verbOf("refile").act({ "<id>": held.id, "<kind>": "research", "<fields>": { title: "Analytics", description: "Services compared", researched: "2026-10-02", findings: "Plausible counts pages without cookies" } }, contextOf("person:owner"), WORDS);
  assert.equal(refiled.text, `Refiled ${held.id} as research.`);
  assert.deepEqual(await library.get(held.id).then((record) => [record?.type, (record?.fields as { findings?: string } | undefined)?.findings]), ["research", "Plausible counts pages without cookies"], "it reads as research under the same id");
  await assert.rejects(
    verbOf("refile").act({ "<id>": held.id, "<kind>": "slip", "<fields>": { ...slipFields("Seed refused"), state: "open" } }, contextOf("person:owner"), WORDS),
    (error: unknown) => error instanceof VerbRefusal && error.message.includes('"slip"'),
    "a kind whose note declares it captured is not refiled into, though its fields are whole",
  );
  assert.equal((await library.get(held.id))?.type, "research", "it stays what it was");
});

test("17.3 · library edit project-anchor --what … --audience … writes the project's anchor, making it on its first write and refusing any other field with nothing written, and library read reads it back; a story takes no audience (ADR-1085 D1, ADR-1096)", async (t) => {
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
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const verbOf = (name: string): Verb<VerbInputs, LibraryVerbContext> => family.verbs.find((one) => mounted(one.command) && one.command.name === name)!;
  const context: LibraryVerbContext = { library, project, session: "person:owner", folder: tmpdir(), writer: { actor: "person:owner" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
  const edit = (id: string, fields: Record<string, string>) => verbOf("edit").act({ "<id>": id, "<fields>": fields }, context, WORDS);

  await assert.rejects(edit("project-anchor", { what: "a shop builder", title: "Shop" }), VerbRefusal);
  assert.deepEqual(await library.history({ id: "project-anchor" }), [], "nothing was written");
  await edit("project-anchor", { what: "a shop builder" });
  await edit("project-anchor", { audience: "small shops" });
  assert.deepEqual(await library.anchor(), { what: "a shop builder", audience: "small shops" });
  const read = await verbOf("read").act({ ids: ["project-anchor"], linked: false, field: undefined } as never, context, WORDS);
  assert.match(read.text, /what: a shop builder/);
  assert.match(read.text, /audience: small shops/);

  const stories = await library.list("story");
  await assert.rejects(verbOf("new").act({ "<kind>": "story", "<fields>": { title: "Owner sees orders", audience: "shop owners" } } as never, context, WORDS));
  assert.deepEqual(await library.list("story"), stories, "no story was written");
});

test("17.5 · library edit pr-cutover --at … --repository … writes the repository cut-over, the old repository by default the name's -history and none when it was deleted; it is refused without both, or with another field, with nothing written (increment_7f7599b35fe4)", async (t) => {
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
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const verbOf = (name: string): Verb<VerbInputs, LibraryVerbContext> => family.verbs.find((one) => mounted(one.command) && one.command.name === name)!;
  const context: LibraryVerbContext = { library, project, session: "person:owner", folder: tmpdir(), writer: { actor: "person:owner" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
  const edit = (fields: Record<string, string>) => verbOf("edit").act({ "<id>": "pr-cutover", "<fields>": fields }, context, WORDS);

  await assert.rejects(edit({ at: "2026-11-02T09:00:00Z" }), VerbRefusal, "no repository");
  await assert.rejects(edit({ at: "2026-11-02T09:00:00Z", repository: "storytree-ai/storytree", title: "Flip" }), VerbRefusal, "no such field");
  assert.deepEqual(await library.history({ id: "pr-cutover" }), [], "nothing was written");
  const made = await edit({ at: "2026-11-02T09:00:00Z", repository: "storytree-ai/storytree" });
  assert.match(made.text, /before 2026-11-02T09:00:00Z are storytree-ai\/storytree-history's; later ones are storytree-ai\/storytree's/);
  assert.deepEqual(await library.prCutover(), { at: "2026-11-02T09:00:00Z", repository: "storytree-ai/storytree", before: "storytree-ai/storytree-history" });
  await edit({ before: "none" });
  assert.deepEqual(await library.prCutover(), { at: "2026-11-02T09:00:00Z", repository: "storytree-ai/storytree", before: null }, "a deleted old repository");
});

test("17.12 · library edit --remove <field> removes an optional field, keeping the record and its other fields; a field the kind requires, one also given a value, or one on a story, capability or contract is refused with nothing written, a capability's parent with --parent none named as the way to clear it", async (t) => {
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
  const fieldsOf = async (id: string) => (await library.get(id))?.fields as Record<string, unknown> | undefined;

  const routine = { description: "A routine", statement: "S", trigger: "When due", steps: "1. Do it", surfaces: "The box", failureModes: "None" };
  const check = await library.writeKnowledge("process", { ...routine, title: "Check the backups", schedule: "every day", timeZone: "UTC" });
  const removed = await edit.act({ "<id>": check.id, "<fields>": { trigger: "When the owner asks" }, remove: ["schedule", "timeZone"] }, context, WORDS);
  assert.equal(removed.text, `Edited process ${check.id}: trigger, removed schedule, timeZone.`);
  const after = await fieldsOf(check.id);
  assert.deepEqual([after?.schedule, after?.timeZone, after?.trigger, after?.title], [undefined, undefined, "When the owner asks", "Check the backups"], "its schedule is gone and the rest kept");
  assert.ok(!Object.hasOwn(after ?? {}, "schedule"), "the field is removed, not blanked");

  const refused = async (input: { fields?: Record<string, string>; remove: string[]; id?: string }, said: RegExp) => {
    const id = input.id ?? check.id;
    const before = (await library.history({ id })).length;
    await assert.rejects(edit.act({ "<id>": id, "<fields>": input.fields ?? {}, remove: input.remove }, context, WORDS), (error: unknown) => error instanceof Error && said.test(error.message));
    assert.equal((await library.history({ id })).length, before, "nothing is written");
  };
  await refused({ remove: ["title"] }, /title/);
  await refused({ fields: { trigger: "Daily" }, remove: ["trigger"] }, /--trigger.*--remove trigger|both/);
  const story = await library.addStory({ title: "Sign up", description: "Visitors sign up" });
  await refused({ id: story.id, remove: ["description"] }, /story/);
  const form = await library.addCapability({ story: story.id, title: "Form" });
  await refused({ id: form.id, remove: ["parent"] }, /--parent none/);
});

test("17.19 · library new decision refuses an accepted decision with no authority, with nothing written, naming adr new; with an authority it writes it (friction_b2b343a7a75e)", async (t) => {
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
  const decision = { title: "Ship nightly", text: "We ship every night.", status: "accepted", decided: "2026-11-04", wholeProject: "true" };

  await assert.rejects(create.act({ "<kind>": "decision", "<fields>": decision } as never, context, WORDS), (error: unknown) => error instanceof VerbRefusal && /authority/.test(error.message) && /adr new/.test(error.message));
  assert.deepEqual(await library.list("decision"), [], "no decision was written");

  const authority = JSON.stringify({ basis: "agent-derived", scribedBy: "lane", at: "2026-11-04T12:00:00.000Z" });
  const written = await create.act({ "<kind>": "decision", "<fields>": { ...decision, authority } } as never, context, WORDS);
  const [stored] = await library.list("decision");
  assert.match(written.text, new RegExp(`Wrote decision ${stored!.id}`));
  assert.equal((stored!.fields as { authority?: { basis: string } }).authority?.basis, "agent-derived", "its authority is stored");
});

test("6.45 · `library new decision` filed on two shelves answers, shelf by shelf in the order given, with that part and each part one link from it, their descriptions and contract titles quoted, and says to correct them with library edit", async (t) => {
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
  const story = await library.addStory({ title: "Context service" });
  const part = (title: string, description: string) => library.addCapability({ story: story.id, title, description });
  const api = await part("5 · HTTP API", "Serves packets.");
  const packets = await part("4 · Packet compilation", "Compiles packets.");
  const disk = await part("2 · Disk", "Writes pages.");
  const store = await part("3 · Store", "Stores records.");
  await library.addEdge({ from: api.id, to: packets.id });
  await library.addEdge({ from: store.id, to: disk.id });
  await library.addContract({ capability: api.id, title: "5.1 · A packet is served" });
  await library.addContract({ capability: packets.id, title: "4.1 · A packet is compiled once" });
  const authority = JSON.stringify({ basis: "agent-derived", scribedBy: "lane", at: "2026-11-04T12:00:00.000Z" });

  const written = await create.act({ "<kind>": "decision", "<fields>": { title: "No cache", text: "Compile each packet fresh.", status: "accepted", authority, frontCoverOf: `${disk.id},${api.id}` } } as never, context, WORDS);
  const [stored] = await library.list("decision");
  const correct = "If this decision overtook any of these descriptions or contracts, correct it with `storytree library edit`.";
  assert.equal(written.text, [
    `Wrote decision ${stored!.id}.`,
    `It is filed on "2 · Disk" (${disk.id}): Writes pages. It has no contracts.`,
    "One link from it on the map:",
    `- "3 · Store" (${store.id}), which depends on it: Stores records. It has no contracts.`,
    correct,
    `It is filed on "5 · HTTP API" (${api.id}): Serves packets. It has contracts "5.1 · A packet is served".`,
    "One link from it on the map:",
    `- "4 · Packet compilation" (${packets.id}), which it depends on: Compiles packets. It has contracts "4.1 · A packet is compiled once".`,
    correct,
  ].join("\n"));
});

test("17.37 · library new, library edit and library refile store a one-line field without one final line break (\\n or \\r\\n), as a file given with @file ends: title or term, or any field whose kind's schema refuses the value with that break and takes it without (a process's skill); a free-text field such as text keeps it, byte for byte", async (t) => {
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
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const verbOf = (name: string): Verb<VerbInputs, LibraryVerbContext> => family.verbs.find((one) => mounted(one.command) && one.command.name === name)!;
  const context: LibraryVerbContext = { library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
  const fieldsOf = async (id: string) => (await library.get(id))?.fields as { title?: string; term?: string; text?: string };
  const authority = JSON.stringify({ basis: "agent-derived", scribedBy: "lane", at: "2026-11-04T12:00:00.000Z" });

  await verbOf("new").act({ "<kind>": "decision", "<fields>": { title: "Ship nightly\n", text: "We ship every night.\n", status: "accepted", decided: "2026-11-04", wholeProject: "true", authority } } as never, context, WORDS);
  const [decision] = await library.list("decision");
  assert.deepEqual([decision!.fields.title, (decision!.fields as { text?: string }).text], ["Ship nightly", "We ship every night.\n"], "new drops the title's final \\n and keeps the text's");

  await verbOf("edit").act({ "<id>": decision!.id, "<fields>": { title: "Ship weekly\r\n", text: "We ship every week.\r\n" } }, context, WORDS);
  assert.deepEqual(await fieldsOf(decision!.id).then(({ title, text }) => [title, text]), ["Ship weekly", "We ship every week.\r\n"], "edit drops the title's final \\r\\n and keeps the text's");

  await verbOf("edit").act({ "<id>": decision!.id, "<fields>": { title: "Ship daily\n\n" } }, context, WORDS);
  assert.equal((await fieldsOf(decision!.id)).title, "Ship daily\n", "only one final line break is dropped");

  await verbOf("new").act({ "<kind>": "definition", "<fields>": { term: "Postcode\r\n", meaning: "Where the post goes." } } as never, context, WORDS);
  const [definition] = await library.list("definition");
  assert.equal((definition!.fields as { term?: string }).term, "Postcode", "new drops the term's final \\r\\n");
  await verbOf("edit").act({ "<id>": definition!.id, "<fields>": { term: "Zip code\n" } }, context, WORDS);
  assert.equal((await fieldsOf(definition!.id)).term, "Zip code", "edit drops the term's final \\n");

  const processFields = { title: "Grill the owner", description: "Ask until it is clear", statement: "Ask one question at a time.\n", trigger: "A plan is vague", steps: "1. Ask", surfaces: "the chat", failureModes: "Asking five at once" };
  const processOf = async (id: string) => (await library.get(id))?.fields as { skill?: string; statement?: string };
  const written = await verbOf("new").act({ "<kind>": "process", "<fields>": { ...processFields, skill: "grill-me\n" } } as never, context, WORDS);
  const [process] = await library.list("process");
  assert.ok(process, written.text);
  assert.deepEqual(await processOf(process.id).then(({ skill, statement }) => [skill, statement]), ["grill-me", "Ask one question at a time.\n"], "new drops the skill's final \\n and keeps the statement's");
  const edited = await verbOf("edit").act({ "<id>": process.id, "<fields>": { skill: "ask-first\r\n" } }, context, WORDS);
  assert.deepEqual(await processOf(process.id).then(({ skill, statement }) => [skill, statement]), ["ask-first", "Ask one question at a time.\n"], `edit drops the skill's final \\r\\n: ${edited.text}`);

  const term = await library.defineTerm({ term: "Seed", meaning: "Where it starts." });
  const refiled = await verbOf("refile").act({ "<id>": term.id, "<kind>": "process", "<fields>": { ...processFields, skill: "refiled-skill\n" } } as never, context, WORDS);
  assert.deepEqual(await library.get(term.id).then((record) => [record?.type, (record?.fields as { skill?: string; statement?: string }).skill, (record?.fields as { statement?: string }).statement]), ["process", "refiled-skill", "Ask one question at a time.\n"], `refile drops the skill's final \\n and keeps the statement's: ${refiled.text}`);
});

test("17.38 · Given another live session claims a capability, when library new contract, library edit or library retire writes a contract on it, then the command is refused naming the holder's session and the capability, and nothing is written", async (t) => {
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
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const verbOf = (name: string): Verb<VerbInputs, LibraryVerbContext> => family.verbs.find((one) => mounted(one.command) && one.command.name === name)!;
  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const kept = await library.addContract({ capability: form.id, title: "3.1 · Accepts a valid address" });
  const claims = [{ session: "form-lane", capability: form.id, since: "2026-11-24T14:00:00.000Z", holder: "live" as const }];
  const contextOf = (session: string): LibraryVerbContext => ({
    library, project, session, folder: tmpdir(), writer: { actor: `session:${session}` },
    claims: async () => claims,
    testedNumbers: async () => ({ tested: [], untested: [] }),
  });
  const namesHolder = (error: unknown): boolean => error instanceof VerbRefusal && error.message.includes("form-lane") && error.message.includes(form.id);
  const contracts = async (): Promise<string[]> => (await library.list("contract")).map(({ id }) => id);
  const keptHistory = await library.history({ id: kept.id });

  await assert.rejects(verbOf("new").act({ "<kind>": "contract", "<fields>": { capability: form.id, title: "Rejects a blank address" } }, contextOf("other-lane"), WORDS), namesHolder, "a second session's new contract on the claimed capability is refused, naming the holder and the capability");
  assert.deepEqual(await contracts(), [kept.id], "no contract was written");
  await assert.rejects(verbOf("edit").act({ "<id>": kept.id, "<fields>": { title: "3.1 · Accepts any address" } }, contextOf("other-lane"), WORDS), namesHolder, "its edit is refused");
  await assert.rejects(verbOf("retire").act({ id: kept.id, reason: "overtaken" }, contextOf("other-lane"), WORDS), namesHolder, "its retirement is refused");
  assert.deepEqual(await library.history({ id: kept.id }), keptHistory, "the contract was neither edited nor retired");

  const own = await verbOf("new").act({ "<kind>": "contract", "<fields>": { capability: form.id, title: "Rejects a blank address" } }, contextOf("form-lane"), WORDS);
  const made = /contract_[0-9a-f]{12}/.exec(own.text)?.[0];
  assert.deepEqual((await contracts()).sort(), [kept.id, made].sort(), "the holder's own new contract is written");
});

test("17.89 · library edit of a live record whose kind the session's account may not write is refused with the record unchanged, saying that account may not write that kind and that a session on the library's host or the owner's own computer can", async () => {
  await withCloudAccount(async ({ ownerPlan, cloudPlan }) => {
    const owned = { actor: "session:owner" };
    const routine = await ownerPlan.writeKnowledge("process", { title: "Grill the owner", description: "Ask until it is clear", statement: "Ask one question at a time.", trigger: "A plan is vague", steps: "1. Ask", surfaces: "the chat", failureModes: "Asking five at once" }, owned);
    const role = await ownerPlan.writeKnowledge("agent", { title: "builder", description: "Builds.", oneLine: "Builds.", role: "Build.", outcome: "Built.", context: [routine.id], tools: "All", workflow: "Build it." }, owned);
    const edit = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "edit")!;
    const context: LibraryVerbContext = { library: cloudPlan, project: cloudPlan.name, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };

    for (const { id, type, fields } of [
      { id: routine.id, type: "process", fields: { trigger: "When the owner asks" } },
      { id: role.id, type: "agent", fields: { workflow: "Build it twice." } },
    ]) {
      const written = await ownerPlan.get(id);
      const history = await ownerPlan.history({ id });
      const read = String(history.at(-1)!.seq);

      const refusal: unknown = await edit.act({ "<id>": id, "<fields>": fields, read } as never, context, WORDS).then(
        (answer) => assert.fail(`${type}: not refused: ${answer.text}`),
        (error: unknown) => error,
      );

      assert.ok(refusal instanceof VerbRefusal, `${type}: ${String(refusal)}`);
      const said = refusal.message;
      assert.doesNotMatch(said, /no live|no record|no such|not found|does not exist/i, `${type}: ${said}`);
      assert.match(said, /\baccount\b/i, `${type}: ${said}`);
      assert.match(said, /\b(may not|cannot|can't) write\b/i, `${type}: ${said}`);
      assert.match(said, new RegExp(`\\b${type}\\b`), `${type}: ${said}`);
      assert.match(said, /library's host\b/i, `${type}: ${said}`);
      assert.match(said, /owner's (own )?computer\b/i, `${type}: ${said}`);
      assert.deepEqual(await ownerPlan.get(id), written, `${type}: the record is unchanged`);
      assert.deepEqual(await ownerPlan.history({ id }), history, `${type}: nothing was written`);
    }
  });
});

test("17.89 · library edit project-anchor by an account that may not write the anchor's kind is refused saying so and where it can be done, the anchor and its history unchanged", async () => {
  await withCloudAccount(async ({ ownerPlan, cloudPlan }) => {
    await ownerPlan.setAnchor({ what: "A shop builder", audience: "Small shops" }, { actor: "session:owner" });

    await assertEditRefusedAsUnwritable(ownerPlan, cloudPlan, "project-anchor", "anchor", { what: "A blog builder" });
  });
});

test("17.89 · library edit pr-cutover by an account that may not write the cut-over's kind is refused saying so and where it can be done, the cut-over and its history unchanged", async () => {
  await withCloudAccount(async ({ ownerPlan, cloudPlan }) => {
    await ownerPlan.setPrCutover({ at: "2026-10-01T00:00:00.000Z", repository: "acme/shop" }, { actor: "session:owner" });

    await assertEditRefusedAsUnwritable(ownerPlan, cloudPlan, "pr-cutover", "prCutover", { repository: "acme/store" });
  });
});

test("17.89 · library edit of a live capability, by an account whose kinds the owner has narrowed to leave it out, is refused saying that account may not write that kind and where it can be done, the record and its history unchanged", async () => {
  await withCloudAccount(async ({ ownerPlan, ownerSql, cloudPlan }) => {
    const story = await ownerPlan.addStory({ title: "Checkout", description: "Paying for an order." });
    const capability = await ownerPlan.addCapability({ title: "1 · Card payment", story: story.id });
    await ownerSql("CREATE OR REPLACE FUNCTION cloud_session_kinds() RETURNS text[] LANGUAGE sql IMMUTABLE AS $kinds$ SELECT ARRAY['definition']::text[] $kinds$");

    await assertEditRefusedAsUnwritable(ownerPlan, cloudPlan, capability.id, "capability", { title: "1 · Pay by card" });
  });
});

test("17.90 · library edit of a record retired after the edit read it is refused as no live record of that kind in the project", async () => {
  await withCloudAccount(async ({ ownerPlan, cloudPlan }) => {
    const processFields = { description: "Ask until it is clear", statement: "Ask one question at a time.", trigger: "A plan is vague", steps: "1. Ask", surfaces: "the chat", failureModes: "Asking five at once" };
    const barred = await ownerPlan.writeKnowledge("process", { ...processFields, title: "Grill the owner" });
    const reachable = await ownerPlan.defineTerm({ term: "Postcode", meaning: "Where the post goes." });
    const story = await ownerPlan.addStory({ title: "Checkout", description: "Paying for an order." });
    const planned = await ownerPlan.addCapability({ title: "1 · Card payment", story: story.id });
    const edit = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "edit")!;

    for (const { account, editor, id, type, write, fields } of [
      { account: "owner", editor: ownerPlan, id: reachable.id, type: "definition", write: "editNote", fields: { meaning: "Where the parcel goes." } },
      { account: "cloud", editor: cloudPlan, id: barred.id, type: "process", write: "editNote", fields: { trigger: "When the owner asks" } },
      { account: "cloud", editor: cloudPlan, id: planned.id, type: "capability", write: "editCapability", fields: { title: "1 · Pay by card" } },
    ] as const) {
      const retiredFirst: Library = {
        ...editor,
        [write]: async (...given: [string, never, never]) => {
          await ownerPlan.retire(id, "Overtaken");
          return (editor[write] as (...args: [string, never, never]) => Promise<unknown>)(...given);
        },
      };
      const context: LibraryVerbContext = { library: retiredFirst, project: editor.name, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
      const which = `${type} edited by the ${account}'s account`;

      const refusal: unknown = await edit.act({ "<id>": id, "<fields>": fields } as never, context, WORDS).then(
        (answer) => assert.fail(`${which}: not refused: ${answer.text}`),
        (error: unknown) => error,
      );

      assert.ok(refusal instanceof VerbRefusal, `${which}: ${String(refusal)}`);
      assert.match(refusal.message, new RegExp(`no live ${type}\\b.*in project "${editor.name}"`), `${which}: ${refusal.message}`);
      assert.doesNotMatch(refusal.message, /account/i, `${which}: ${refusal.message}`);
      assert.equal((await ownerPlan.history({ id })).at(-1)?.action, "retired", `${which}: it was retired during the edit, and nothing was written after`);
    }
  });
});

test("17.91 · library retire of a live process, agent role, anchor and cut-over by an account that may not write their kinds is refused saying that account may not write that kind and where it can be done, each record and its history unchanged, while that account's retire of a definition answers Retired", async () => {
  await withCloudAccount(async ({ ownerPlan, cloudPlan }) => {
    const owned = { actor: "session:owner" };
    const routine = await ownerPlan.writeKnowledge("process", { title: "Grill the owner", description: "Ask until it is clear", statement: "Ask one question at a time.", trigger: "A plan is vague", steps: "1. Ask", surfaces: "the chat", failureModes: "Asking five at once" }, owned);
    const role = await ownerPlan.writeKnowledge("agent", { title: "builder", description: "Builds.", oneLine: "Builds.", role: "Build.", outcome: "Built.", context: [routine.id], tools: "All", workflow: "Build it." }, owned);
    const reachable = await ownerPlan.defineTerm({ term: "Postcode", meaning: "Where the post goes." });
    await ownerPlan.setAnchor({ what: "A shop builder", audience: "Small shops" }, owned);
    await ownerPlan.setPrCutover({ at: "2026-10-01T00:00:00.000Z", repository: "acme/shop" }, owned);
    const retire = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "retire")!;
    const context: LibraryVerbContext = { library: cloudPlan, project: cloudPlan.name, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
    const retired = await retire.act({ id: reachable.id, reason: "Overtaken" } as never, context, WORDS);
    assert.equal(retired.text, `Retired ${reachable.id}.`);
    assert.equal(await ownerPlan.get(reachable.id), null, "the account does retire a record of a kind it may write");

    await assertRetireRefusedAsUnwritable(ownerPlan, cloudPlan, routine.id, "process");
    await assertRetireRefusedAsUnwritable(ownerPlan, cloudPlan, role.id, "agent");
    await assertRetireRefusedAsUnwritable(ownerPlan, cloudPlan, "project-anchor", "anchor");
    await assertRetireRefusedAsUnwritable(ownerPlan, cloudPlan, "pr-cutover", "prCutover");
  });
});

test("17.91 · library retire of a live capability, by an account whose kinds the owner has narrowed to leave it out, is refused saying that account may not write that kind and where it can be done, the record and its history unchanged", async () => {
  await withCloudAccount(async ({ ownerPlan, ownerSql, cloudPlan }) => {
    const story = await ownerPlan.addStory({ title: "Checkout", description: "Paying for an order." });
    const capability = await ownerPlan.addCapability({ title: "1 · Card payment", story: story.id });
    await ownerSql("CREATE OR REPLACE FUNCTION cloud_session_kinds() RETURNS text[] LANGUAGE sql IMMUTABLE AS $kinds$ SELECT ARRAY['definition']::text[] $kinds$");

    await assertRetireRefusedAsUnwritable(ownerPlan, cloudPlan, capability.id, "capability");
  });
});

test("17.91 · library retire of a live process and agent role that the project only inherits from its factory, by an account that may not write their kinds, is refused saying that account may not write that kind and where it can be done, each record still read by the project and neither project's record nor history changed", async () => {
  await withCloudAccount(async ({ ownerPlan, cloudPlan, factoryPlan }) => {
    const owned = { actor: "session:owner" };
    const routine = await factoryPlan!.writeKnowledge("process", { title: "Grill the owner", description: "Ask until it is clear", statement: "Ask one question at a time.", trigger: "A plan is vague", steps: "1. Ask", surfaces: "the chat", failureModes: "Asking five at once" }, owned);
    const role = await factoryPlan!.writeKnowledge("agent", { title: "builder", description: "Builds.", oneLine: "Builds.", role: "Build.", outcome: "Built.", context: [routine.id], tools: "All", workflow: "Build it." }, owned);

    for (const { id, kind } of [{ id: routine.id, kind: "process" }, { id: role.id, kind: "agent" }]) {
      const written = await factoryPlan!.get(id);
      const history = await factoryPlan!.history({ id });
      assert.deepEqual(await cloudPlan.get(id), written, `${kind}: the account reads it from the factory`);
      assert.deepEqual(await ownerPlan.history({ id }), [], `${kind}: the project only inherits it`);

      await assertRetireRefusedAsUnwritable(ownerPlan, cloudPlan, id, kind);

      assert.deepEqual(await ownerPlan.get(id), written, `${kind}: the project still reads the factory's record`);
      assert.deepEqual(await factoryPlan!.get(id), written, `${kind}: the factory's record is unchanged`);
      assert.deepEqual(await factoryPlan!.history({ id }), history, `${kind}: nothing was written in the factory`);
    }
  }, { factory: true });
});

async function assertRefileRefused(owner: Library, cloud: Library, id: string, from: string, to: string, fields: Record<string, string>): Promise<void> {
  const refile = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "refile")!;
  const context: LibraryVerbContext = { library: cloud, project: cloud.name, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
  const label = `${from} to ${to}`;
  const written = await owner.get(id);
  const history = await owner.history({ id });
  assert.equal(written?.type, from, `${label}: the record is live before the refile`);

  const refusal: unknown = await refile.act({ "<id>": id, "<kind>": to, "<fields>": fields } as never, context, WORDS).then(
    (answer) => assert.fail(`${label}: not refused: ${answer.text}`),
    (error: unknown) => error,
  );

  assert.ok(refusal instanceof VerbRefusal, `${label}: ${String(refusal)}`);
  const said = refusal.message.replaceAll(id, "");
  assert.doesNotMatch(said, /no live|no record|no such|not found|does not exist/i, `${label}: ${said}`);
  assert.match(said, /\baccount\b/i, `${label}: ${said}`);
  assert.match(said, /\b(may not|cannot|can't)\b/i, `${label}: ${said}`);
  assert.match(said, new RegExp(`\\bfrom (the kind |kind |a |an )?${from}\\b`), `${label}: ${said}`);
  assert.match(said, new RegExp(`\\b(to|as|into) (the kind |kind |a |an )?${to}\\b`), `${label}: ${said}`);
  assert.match(said, /library's host\b/i, `${label}: ${said}`);
  assert.match(said, /owner's (own )?computer\b/i, `${label}: ${said}`);
  assert.deepEqual(await owner.get(id), written, `${label}: the record is unchanged`);
  assert.deepEqual(await owner.history({ id }), history, `${label}: nothing was written`);
}

test("17.92 · library refile from a kind the session's account may not write, or into one, is refused naming the kinds it is refiled from and to, saying that account may not and where it can be done, each record and its history unchanged", async () => {
  await withCloudAccount(async ({ ownerPlan, cloudPlan }) => {
    const owned = { actor: "session:owner" };
    const processFields = { description: "Ask until it is clear", statement: "Ask one question at a time.", trigger: "A plan is vague", steps: "1. Ask", surfaces: "the chat", failureModes: "Asking five at once" };
    const routine = await ownerPlan.writeKnowledge("process", { ...processFields, title: "Grill the owner" }, owned);
    const term = await ownerPlan.defineTerm({ term: "Postcode", meaning: "Where the post goes." });

    await assertRefileRefused(ownerPlan, cloudPlan, routine.id, "process", "principle", { title: "Ask one at a time", description: "One question each turn", statement: "Ask one question at a time.", why: "Answers stay clear", howToApply: "Wait for the answer" });
    await assertRefileRefused(ownerPlan, cloudPlan, term.id, "definition", "process", { ...processFields, title: "Check the postcode" });
  });
});

test("17.92 · library refile between two kinds the session's account may write is refused naming the kinds it is refiled from and to, saying that account may not and where it can be done, the record and its history unchanged, while that account's refile of it as its own kind answers Refiled", async () => {
  await withCloudAccount(async ({ ownerPlan, cloudPlan }) => {
    const term = await ownerPlan.defineTerm({ term: "Postcode", meaning: "Where the post goes." });
    const fields = { title: "Post by postcode", description: "One address form", statement: "Ask for the postcode.", why: "Less typing", howToApply: "Look it up" };
    const principle = await ownerPlan.writeKnowledge("principle", { ...fields, title: "Keep it short" });
    const refile = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "refile")!;
    const context: LibraryVerbContext = { library: cloudPlan, project: cloudPlan.name, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
    const rewritten = await refile.act({ "<id>": principle.id, "<kind>": "principle", "<fields>": { ...fields, title: "Keep it shorter" } } as never, context, WORDS);
    assert.equal(rewritten.text, `Refiled ${principle.id} as principle.`);
    assert.equal(((await ownerPlan.get(principle.id))?.fields as { title?: string } | undefined)?.title, "Keep it shorter");

    await assertRefileRefused(ownerPlan, cloudPlan, term.id, "definition", "principle", fields);
  });
});

test("17.57 · library retire of a project's own record that shares a factory record's title, after which its id reads as the factory's record under another id, answers Retired with its own id and records the reason and writer", async (t) => {
  const storytree = await connect({ url: testServerUrl() });
  const [factoryName, productName] = [uniqueProjectName(), uniqueProjectName()];
  t.after(async () => {
    try {
      await storytree.dropProject(productName);
      await storytree.dropProject(factoryName);
    } finally {
      await storytree.close();
    }
  });
  const factory = await storytree.openProject(factoryName);
  await factory.markFactory();
  const unlinked = await storytree.openProject(productName);
  await unlinked.recordFactory(factoryName);
  await unlinked.close();
  const product = await storytree.openProject(productName);
  const fields = { title: "Keep it short", description: "Short wins.", statement: "Short.", why: "Reading.", howToApply: "Cut." };
  const theirs = await factory.writeKnowledge("principle", fields);
  const own = await product.writeKnowledge("principle", fields);
  assert.notEqual(own.id, theirs.id);
  const retire = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "retire")!;
  const context: LibraryVerbContext = { library: product, project: product.name, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };

  const done = await retire.act({ id: own.id, reason: "The factory's says it" } as never, context, WORDS);

  assert.equal(done.text, `Retired ${own.id}.`);
  assert.equal((await product.get(own.id))?.id, theirs.id, "the retired id now reads as the factory's record");
  const last = (await product.history({ id: own.id })).at(-1);
  assert.deepEqual([last?.action, last?.reason, last?.actor], ["retired", "The factory's says it", "session:lane"]);
});

test("17.94 · library retire of an id under which no live record reads in the project, one never written or one already retired, is refused as no live record of that id, never answered Retired, and nothing is written", async (t) => {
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
  const retire = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "retire")!;
  const context: LibraryVerbContext = { library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
  const answerTo = (id: string) => retire.act({ id, reason: "Overtaken" } as never, context, WORDS).then(
    (answer) => ["answered", answer.text],
    (error: unknown) => [error instanceof VerbRefusal ? "refused" : "failed", (error as Error).message],
  );
  const gone = await library.defineTerm({ term: "Gone", meaning: "Retired once" });
  assert.deepEqual(await answerTo(gone.id), ["answered", `Retired ${gone.id}.`], "a live record is retired");
  const never = "definition_000000000000";
  const history = await library.history();

  assert.deepEqual(
    { neverWritten: await answerTo(never), alreadyRetired: await answerTo(gone.id) },
    {
      neverWritten: ["refused", `no live record "${never}" in project "${project}"`],
      alreadyRetired: ["refused", `no live record "${gone.id}" in project "${project}"`],
    },
  );
  assert.deepEqual(await library.history(), history, "nothing was written");
});

test("31.34 · library edit --frontCoverOf given one id stores a one-id list and given a comma list stores each id in order; a decision's shelves move with the edit", async (t) => {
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
  const edit = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "edit")! as Verb<VerbInputs, LibraryVerbContext>;
  const context: LibraryVerbContext = { library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const link = await library.addCapability({ story: story.id, title: "Confirmation link" });
  const decision = await library.recordDecision({ title: "One mailer", text: "Mailgun.", status: "accepted", frontCoverOf: story.id });
  const shelves = async () => ((await library.get(decision.id))?.fields as { frontCoverOf?: unknown }).frontCoverOf;

  await edit.act({ "<id>": decision.id, "<fields>": { frontCoverOf: form.id } }, context, WORDS);
  assert.deepEqual(await shelves(), [form.id], "one id stored as a one-id list");
  await edit.act({ "<id>": decision.id, "<fields>": { frontCoverOf: `${link.id},${form.id}` } }, context, WORDS);
  assert.deepEqual(await shelves(), [link.id, form.id], "a comma list stored in the order given");
  assert.deepEqual((await library.frontCovers(link.id)).map(({ id }) => id), [decision.id]);
  assert.deepEqual((await library.frontCovers(form.id)).map(({ id }) => id), [decision.id]);
});

test("17.48 · library edit moving a contract to another capability says the number it takes, past the numbers its tests carry, and that its tests' titles take it", async (t) => {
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
  const edit = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "edit")! as Verb<VerbInputs, LibraryVerbContext>;
  const story = await library.addStory({ title: "Context service" });
  const retrieval = await library.addCapability({ title: "1 · Retrieval", story: story.id });
  const api = await library.addCapability({ title: "2 · Context API", story: story.id });
  const notes = await library.addCapability({ title: "Notes", story: story.id });
  await library.editCapability(notes.id, { title: "Notes" });
  const planned = async (capability: string, title: string) => (await library.addContract({ title, capability })).id;
  const ranks = await planned(api.id, "Ranks by recency");
  await planned(api.id, "Cites its sources");
  const logs = await planned(notes.id, "Logs each read");
  await planned(notes.id, "Counts each read");
  const context: LibraryVerbContext = {
    library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" },
    claims: async () => [],
    testedNumbers: async (capability) => ({ tested: capability === retrieval.id ? ["1.3"] : [], untested: [] }),
  };
  const move = async (id: string) => (await edit.act({ "<id>": id, "<fields>": { capability: retrieval.id } }, context, WORDS)).text;
  const titleOf = async (id: string) => ((await library.get(id))?.fields as { title: string }).title;

  const live = await move(ranks);
  assert.equal(await titleOf(ranks), "1.4 · Ranks by recency", "past the number a test carries");
  assert.match(live, /Renumbered 2\.1 to 1\.4: rename its tests' titles to 1\.4/, live);
  const liveUnnumbered = await move(logs);
  assert.equal(await titleOf(logs), "1.5 · Logs each read");
  assert.match(liveUnnumbered, /takes (number )?1\.5\b.*tests' titles/, liveUnnumbered);
  assert.doesNotMatch(liveUnnumbered, /Its number|Renumbered/, "it had no number to change from");
});

test("17.97 · A library command naming an id its library does not hold is refused naming the project searched", async (t) => {
  const storytree = await connect({ url: testServerUrl() });
  const [project, productName] = [uniqueProjectName(), uniqueProjectName()];
  t.after(async () => {
    try {
      await storytree.dropProject(productName);
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const library = await storytree.openProject(project);
  await library.markFactory();
  await (await storytree.openProject(productName)).recordFactory(project);
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const context: LibraryVerbContext = { library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
  const answerTo = (name: string, input: Record<string, unknown>) => family.verbs.find((one) => mounted(one.command) && one.command.name === name)!.act(input as never, context, WORDS).then(
    (answer) => `answered: ${answer.text}`,
    (error: unknown) => (error instanceof VerbRefusal ? error.message : `failed: ${String(error)}`),
  );
  const [never, other] = ["definition_000000000000", "definition_111111111111"];
  const read = (ids: string[], named?: string) => answerTo("read", { ids, linked: false, bare: false, field: undefined, out: undefined, project: named });
  const gone = [await library.defineTerm({ term: "Parcel", meaning: "What is sent." }), await library.defineTerm({ term: "Postcode", meaning: "Where it goes." })].map(({ id }) => id);
  const linking = await library.defineTerm({ term: "Delivery", meaning: "Sending a parcel.", links: gone });
  for (const id of gone) await library.retire(id, "Overtaken");
  const readLinked = await answerTo("read", { ids: [linking.id], linked: true, bare: false, field: undefined, out: undefined, project: undefined });

  assert.deepEqual(
    {
      related: await answerTo("related", { artifact: never, unlinked: false, kind: undefined, limit: undefined }),
      read: await read([never, other]),
      readNumber: await read(["9999"]),
      readElsewhere: await read([never], productName),
      linkedButNotThere: readLinked.split("\n").at(-1),
      readNumberElsewhere: await read(["9999"], productName),
      edit: await answerTo("edit", { "<id>": never, "<fields>": { meaning: "Where it goes." } }),
      refile: await answerTo("refile", { "<id>": never, "<kind>": "research", "<fields>": { title: "Analytics", description: "Services compared", researched: "2026-10-02", findings: "Plausible counts pages without cookies" } }),
      retire: await answerTo("retire", { id: never, reason: "Overtaken" }),
    },
    {
      related: `no artifact "${never}" in project "${project}"`,
      read: `no record "${never}" in project "${project}"\nno record "${other}" in project "${project}"`,
      readNumber: `no decision numbered 9999 in project "${project}"`,
      readElsewhere: `no record "${never}" in project "${productName}"`,
      linkedButNotThere: `Linked but not in project "${project}": ${gone.join(", ")}`,
      readNumberElsewhere: `no decision numbered 9999 in project "${productName}"`,
      edit: `no record "${never}" in project "${project}"`,
      refile: `no live artifact "${never}" in project "${project}"`,
      retire: `no live record "${never}" in project "${project}"`,
    },
  );
});
