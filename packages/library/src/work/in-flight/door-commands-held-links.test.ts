import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";

import { connect } from "../../index.js";
import { connect as connectProject } from "../../project/index.js";
import { testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { mounted, type DoorWords, type Verb, type VerbInputs } from "../../door/commands/verbs.js";
import { LIBRARY_FAMILIES, type LibraryVerbContext } from "../../door/commands/index.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

test("4.62 · library new edge, run by a session holding an increment with a pending retire of an edge, takes that edge's reverse, which waits on the increment until the landing writes it, the retired edge left live meanwhile; the reverse of an edge with no retire pending is refused as a loop", async (t) => {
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

  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const link = await library.addCapability({ story: story.id, title: "Link" });
  const welcome = await library.addCapability({ story: story.id, title: "Welcome" });
  const old = await library.addEdge({ from: link.id, to: form.id });
  await library.addEdge({ from: welcome.id, to: form.id });
  const arc = await library.createArc({ title: "Reverse the link", intent: "The form reads the link", endState: "The form depends on the link" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Reverse it", objective: "Reverse the link", body: "Red then green" });
  await library.advanceIncrement(increment.id, "active");
  await library.pendChange(increment.id, { record: old.id, retire: "the form depends on the link instead" }, { actor: "session:lane" });
  const context: LibraryVerbContext = {
    library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" },
    claims: async () => [{ session: "lane", increment: increment.id, since: "2026-11-27T00:00:00.000Z", branch: "claude/reverse-link" }],
    testedNumbers: async () => ({ tested: [], untested: [] }),
  };

  const made = await create.act({ "<kind>": "edge", "<fields>": { from: form.id, to: link.id } }, context, WORDS);
  const reversed = /edge (edge_[0-9a-f]{12})/.exec(made.text)?.[1];
  assert.ok(reversed !== undefined, made.text);
  assert.equal(await library.get(reversed), null, "the reverse waits for the branch to merge");
  const pending = ((await library.get(increment.id))?.fields as { pending?: { record: string; after?: unknown }[] }).pending ?? [];
  assert.deepEqual(pending.map(({ record, after }) => [record, after]), [[old.id, undefined], [reversed, { from: form.id, to: link.id }]]);
  assert.deepEqual((await library.get(old.id))?.fields, { from: link.id, to: form.id }, "the retired edge is still live until the branch merges");
  await assert.rejects(
    create.act({ "<kind>": "edge", "<fields>": { from: form.id, to: welcome.id } }, context, WORDS),
    (error: unknown) => error instanceof Error && error.message.includes(`dependency loop between capabilities: ${form.id} → ${welcome.id} → ${form.id}`),
  );

  await library.applyPending(increment.id, "#41");
  assert.deepEqual((await library.get(reversed))?.fields, { from: form.id, to: link.id });
  assert.equal(await library.get(old.id), null, "the retired edge went with the landing");
});

async function heldWorld(t: { after(fn: () => Promise<void>): void }) {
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
  const verbs = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs;
  const verbOf = (name: string): Verb<VerbInputs, LibraryVerbContext> => verbs.find((one) => mounted(one.command) && one.command.name === name)!;
  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const link = await library.addCapability({ story: story.id, title: "Link" });
  const mail = await library.addCapability({ story: story.id, title: "Mail" });
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Reading link", objective: "Link them", body: "Red then green" });
  await library.advanceIncrement(increment.id, "active");
  const contextOf = (session: string, branch: string | undefined): LibraryVerbContext => ({
    library, project, session, folder: tmpdir(), writer: { actor: `session:${session}` },
    claims: async () => (branch === undefined ? [] : [{ session, increment: increment.id, since: "2026-11-27T00:00:00.000Z", branch }]),
    testedNumbers: async () => ({ tested: [], untested: [] }),
  });
  const pending = async () => ((await library.get(increment.id))?.fields as { pending?: { record: string; after?: unknown }[] }).pending ?? [];
  const added = async (context: LibraryVerbContext, kind: "edge" | "contract", fields: Record<string, string>) => {
    const made = await verbOf("new").act({ "<kind>": kind, "<fields>": fields }, context, WORDS);
    const id = new RegExp(`${kind}_[0-9a-f]{12}`).exec(made.text)?.[0];
    assert.ok(id !== undefined, made.text);
    return { id, text: made.text };
  };
  return { library, verbOf, project, story, form, link, mail, increment, contextOf, pending, added };
}

test("17.87 · library new edge, and library new contract on that link, run by a session holding an increment claimed on a branch, answer that they wait on the increment, and library read of the increment lists the link's from, to, description and contracts to any session; a link out of a capability the increment planned, or with no such increment, is written live", async (t) => {
  const { library, verbOf, story, form, link, mail, increment, contextOf, added } = await heldWorld(t);
  const held = contextOf("lane", "claude/reading-link");
  const live = await library.projectTree();

  const edge = await added(held, "edge", { from: link.id, to: form.id, description: "Reads the typed address" });
  const contract = await added(held, "contract", { edge: edge.id, title: "The link reads the checked address" });
  for (const { id, text } of [edge, contract]) {
    assert.match(text, /wait/i, text);
    assert.ok(text.includes(increment.id), text);
    assert.equal(await library.get(id), null, `${id} is not live: ${text}`);
  }
  assert.deepEqual(await library.projectTree(), live, "the live plan is as it was");

  const read = await verbOf("read").act({ ids: [increment.id], linked: false, field: undefined, out: undefined }, contextOf("other", undefined), WORDS);
  assert.match(read.text, new RegExp(`${link.id}[^]*${form.id}[^]*Reads the typed address[^]*2\\.1 · The link reads the checked address`), read.text);
  assert.doesNotMatch(read.text, /\(none\) ->/, "in plain form, not as raw before and after");

  const welcome = await library.addCapability({ story: story.id, title: "Welcome" });
  for (const [context, from, to] of [[held, welcome, form], [contextOf("main-line", "main"), mail, form], [contextOf("owner", undefined), link, mail]] as const) {
    const made = await added(context, "edge", { from: from.id, to: to.id });
    const proved = await added(context, "contract", { edge: made.id, title: "Reads it live" });
    assert.notEqual(await library.get(made.id), null, made.text);
    assert.notEqual(await library.get(proved.id), null, proved.text);
    assert.doesNotMatch(`${made.text}${proved.text}`, /wait/i);
  }
});

test("17.88 · library edit of a waiting link or contract by its id changes what waits on the increment, and library retire of one takes it off the increment", async (t) => {
  const { library, verbOf, form, link, mail, increment, contextOf, pending, added } = await heldWorld(t);
  const held = contextOf("lane", "claude/reading-link");
  const live = await library.projectTree();
  const reads = await added(held, "edge", { from: link.id, to: form.id, description: "Reads the typed address" });
  const checked = await added(held, "contract", { edge: reads.id, title: "Checks the address" });
  const other = await added(held, "contract", { edge: reads.id, title: "Reads nothing else" });
  const sends = await added(held, "edge", { from: mail.id, to: form.id });
  const waiting = async () => (await pending()).map(({ record }) => record);
  const afterOf = async (id: string) => (await pending()).find(({ record }) => record === id)?.after as { description?: string; title?: string } | undefined;
  assert.deepEqual(await waiting(), [reads.id, checked.id, other.id, sends.id]);

  const redescribed = await verbOf("edit").act({ "<id>": reads.id, "<fields>": { description: "Reads the checked address" }, live: false }, held, WORDS);
  assert.ok(redescribed.text.includes(increment.id), redescribed.text);
  assert.equal((await afterOf(reads.id))?.description, "Reads the checked address");
  const annotated = await verbOf("edit").act({ "<id>": checked.id, "<fields>": { description: "An unchecked one is refused" }, live: false }, held, WORDS);
  assert.ok(annotated.text.includes(increment.id), annotated.text);
  assert.equal((await afterOf(checked.id))?.description, "An unchecked one is refused");
  assert.deepEqual(await library.projectTree(), live, "the live plan is as it was");

  const dropped = await verbOf("retire").act({ id: other.id, reason: "said by the first" }, held, WORDS);
  assert.ok(dropped.text.includes(increment.id), dropped.text);
  assert.deepEqual(await waiting(), [reads.id, checked.id, sends.id]);
  await verbOf("retire").act({ id: reads.id, reason: "no longer read" }, held, WORDS);
  assert.deepEqual(await waiting(), [sends.id]);
  assert.deepEqual(await library.projectTree(), live, "the live plan is as it was");
});

test("17.87 · library read of an increment whose landing was cut off after creating its link still lists the contract waiting on that link, naming the link and the contract's title", async (t) => {
  const { library, verbOf, project, form, link, increment, contextOf, pending, added } = await heldWorld(t);
  const held = contextOf("lane", "claude/reading-link");
  const edge = await added(held, "edge", { from: link.id, to: form.id });
  const contract = await added(held, "contract", { edge: edge.id, title: "The link reads the checked address" });
  const lower = await connectProject({ url: testServerUrl() });
  try {
    const { records } = await lower.openProject(project);
    await records.create("edge", { from: link.id, to: form.id }, { id: edge.id });
    await records.edit(increment.id, { pending: (await pending()).filter(({ record }) => record !== edge.id) as never }, { read: { pending: await pending() } });
  } finally {
    await lower.close();
  }
  assert.deepEqual((await pending()).map(({ record }) => record), [contract.id]);
  assert.notEqual(await library.get(edge.id), null);

  const read = await verbOf("read").act({ ids: [increment.id], linked: false, field: undefined, out: undefined }, contextOf("other", undefined), WORDS);

  const listed = read.text.split("\n");
  const at = listed.indexOf("pending: 1 change, applied when its branch merges:");
  assert.notEqual(at, -1, read.text);
  assert.equal(listed[at + 1], `  ${contract.id}  [contract]  new, on ${edge.id}: 2.1 · The link reads the checked address`, read.text);
});
