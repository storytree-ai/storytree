import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";

import { connect, useStoryKinds } from "../../index.js";
import { connect as connectProject } from "../../project/index.js";
import { testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { fileSlip, slip } from "../../testing/slip-kind.js";
import { mounted, type DoorWords, type Verb, type VerbInputs } from "./verbs.js";
import { LIBRARY_FAMILIES, NOTE_TOOLS, type LibraryVerbContext, type NoteToolContext } from "./index.js";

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

test("17.22 · library new edge and library new contract --edge, run by a session holding no increment on a branch, write an edge and its contract, library edit corrects an edge's description, library read of a capability gives its dependsOn as the plan's tree does, and library move-to-edges moves stored same-story dependsOn ids onto edges", async (t) => {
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
  const verbOf = (name: string) => verbs.find((one) => mounted(one.command) && one.command.name === name)!;
  const context: LibraryVerbContext = {
    library, project, session: "person:owner", folder: tmpdir(), writer: { actor: "person:owner" },
    claims: async () => [],
    testedNumbers: async () => ({ tested: [], untested: [] }),
  };
  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const link = await library.addCapability({ story: story.id, title: "Link" });

  const made = await verbOf("new").act({ "<kind>": "edge", "<fields>": { from: link.id, to: form.id, description: "Reads the form" } }, context, WORDS);
  const edge = /edge (edge_[0-9a-f]{12})/.exec(made.text)?.[1];
  assert.ok(edge !== undefined, made.text);
  const contract = await verbOf("new").act({ "<kind>": "contract", "<fields>": { edge, title: "The link reads the form's address" } }, context, WORDS);
  assert.match(contract.text, /Wrote contract contract_/);
  await verbOf("edit").act({ "<id>": edge, "<fields>": { description: "Reads the form's address" }, live: false }, context, WORDS);
  const tree = await library.projectTree();
  assert.deepEqual(tree.stories[0]!.edges?.map(({ id, description, contracts }) => ({ id, description, contracts: contracts.map(({ title }) => title) })), [
    { id: edge, description: "Reads the form's address", contracts: ["2.1 · The link reads the form's address"] },
  ]);

  const read = await verbOf("read").act({ ids: [link.id], linked: false, field: "dependsOn", out: undefined }, context, WORDS);
  assert.deepEqual(JSON.parse(read.text), [form.id], "a capability's dependsOn reads its edge");

  const mail = await library.addCapability({ story: story.id, title: "Mail" });
  const lower = await connectProject({ url: testServerUrl() });
  try {
    await (await lower.openProject(project)).records.edit(mail.id, { dependsOn: [form.id] });
  } finally {
    await lower.close();
  }
  const moved = await verbOf("move-to-edges").act({}, context, WORDS);
  assert.match(moved.text, /Moved 1 link onto edges, from 1 capability/);
  assert.deepEqual(await library.dependsOn(mail.id), [form.id]);
  assert.match((await verbOf("move-to-edges").act({}, context, WORDS)).text, /nothing to move/);
});

test("17.27 · library edit --edge moving a contract onto a link that leaves its part with no live contracts of its own names that part and says to plan its own behaviour contract or leave it bare knowingly; a move that leaves it contracts says nothing of it", async (t) => {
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
  const context: LibraryVerbContext = {
    library, project, session: "person:owner", folder: tmpdir(), writer: { actor: "person:owner" },
    claims: async () => [],
    testedNumbers: async () => ({ tested: [], untested: [] }),
  };
  const story = await library.addStory({ title: "Context service" });
  const identity = await library.addCapability({ story: story.id, title: "Caller identity" });
  const api = await library.addCapability({ story: story.id, title: "HTTP API" });
  const edge = await library.addEdge({ from: api.id, to: identity.id });
  const unknown = await library.addContract({ capability: identity.id, title: "Unknown user gets no content" });
  const known = await library.addContract({ capability: identity.id, title: "Known user gets their content" });

  const kept = await edit.act({ "<id>": unknown.id, "<fields>": { edge: edge.id }, live: false }, context, WORDS);
  assert.equal(kept.text, `Edited contract ${unknown.id}: edge.`, "a part left a contract of its own is said nothing of");
  const bare = await edit.act({ "<id>": known.id, "<fields>": { edge: edge.id }, live: false }, context, WORDS);
  assert.equal(bare.text, `Edited contract ${known.id}: edge. "1 · Caller identity" (${identity.id}) now has no contracts of its own: plan its own behaviour contract (library new contract --capability ${identity.id} --title <title>), or leave it bare knowingly.`);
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
    await records.edit(increment.id, { pending: (await pending()).filter(({ record }) => record !== edge.id) as never });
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

async function justifiedWorld(t: { after(fn: () => Promise<void>): void }) {
  const storytree = await connect({ url: testServerUrl() });
  const lower = await connectProject({ url: testServerUrl() });
  const project = uniqueProjectName();
  t.after(async () => {
    await lower.close();
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const library = await storytree.openProject(project);
  const { records } = await lower.openProject(project);
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const verbOf = (name: string): Verb<VerbInputs, LibraryVerbContext> => family.verbs.find((one) => mounted(one.command) && one.command.name === name)!;
  const toolOf = (name: string): Verb<VerbInputs, NoteToolContext> => NOTE_TOOLS.find((one) => mounted(one.tool) && one.tool.name === name)!;
  const base = { library, project, session: "curator", folder: process.cwd(), writer: { actor: "session:curator" }, claims: async () => [] };
  const context: LibraryVerbContext = { ...base, testedNumbers: async () => ({ tested: [], untested: [] }) };
  const tools: NoteToolContext = { ...base, notesRead: async () => [], recordReads: async () => {}, presenterOf: async () => undefined };
  return { library, records, verbOf, toolOf, context, tools };
}

test("17.34 · library read of a decision lists each link to a decision with its field, its target and its justification on one line, an old-shape one said to have none; library links shows each linking decision's justification beside it; library edit --justifications writes one, and an edit adding a decision link without one is refused naming it", async (t) => {
  const { library, records, verbOf, context } = await justifiedWorld(t);
  const story = await library.addStory({ title: "Mail" });
  const queue = await library.recordDecision({ status: "accepted", title: "Mail by queue", text: "Queue it." });
  const hand = await library.recordDecision({ status: "accepted", title: "Mail by hand", text: "By hand." });
  const log = await library.recordDecision({ status: "accepted", title: "Mail is logged", text: "Log it." });
  const linking = await records.create("decision", {
    status: "accepted", title: "Retries are twice", text: "Retry twice.",
    links: [queue.id, log.id, story.id], supersedes: [hand.id],
    justifications: { [queue.id]: "Follow it for where a retry waits.", [hand.id]: "Retries replace sending by hand." },
  } as never);

  const read = (await verbOf("read").act({ ids: [linking.id], linked: false, field: undefined }, context, WORDS)).text;
  const lines = read.split("\n");
  const block = lines.slice(lines.indexOf("decision links:"));
  assert.ok(lines.includes("decision links:"), `a decision links block:\n${read}`);
  for (const line of [`  links ${queue.id}  Follow it for where a retry waits.`, `  links ${log.id}  (old shape: no justification)`, `  supersedes ${hand.id}  Retries replace sending by hand.`]) {
    assert.ok(block.includes(line), `library read shows ${JSON.stringify(line)}:\n${read}`);
  }
  assert.ok(!block.some((line) => line.includes(story.id) && /^  links /.test(line)), "a link to a story is not a decision link");

  const linked = (await verbOf("links").act({ artifact: queue.id }, context, WORDS)).text;
  const line = linked.split("\n").find((one) => one.includes(linking.id));
  assert.ok(line?.includes("Follow it for where a retry waits."), `library links shows the justification beside the linking decision:\n${linked}`);

  const editing = await library.recordDecision({ status: "accepted", title: "Bounces are dropped", text: "Drop them." });
  const { cursor } = await library.changesSince(0);
  await assert.rejects(verbOf("edit").act({ "<id>": editing.id, "<fields>": { links: queue.id } }, context, WORDS), (error: Error) => error.message.includes("justification") && error.message.includes(queue.id));
  assert.deepEqual((await library.changesSince(cursor)).changes, [], "nothing was written");
  await verbOf("edit").act({ "<id>": editing.id, "<fields>": { links: queue.id, justifications: JSON.stringify({ [queue.id]: "Follow it for where a bounce would wait." }) } }, context, WORDS);
  const edited = (await library.get(editing.id))?.fields as { links?: string[]; justifications?: Record<string, string> };
  assert.deepEqual([edited.links, edited.justifications], [[queue.id], { [queue.id]: "Follow it for where a bounce would wait." }]);
});

test("17.35 · The open tool shows each decision a decision links to with its justification on the same line, and in its data; write_note writes a decision's justifications, and refuses a decision linking a decision without one, naming it", async (t) => {
  const { library, toolOf, tools } = await justifiedWorld(t);
  const queue = await library.recordDecision({ status: "accepted", title: "Mail by queue", text: "Queue it." });
  const term = await library.defineTerm({ term: "Retry", meaning: "Sending again." });
  const note = { kind: "decision", fields: {}, title: "Retries are twice", text: "Retry twice.", term: undefined, meaning: undefined, front_cover_of: undefined, whole_project: true };

  const { cursor } = await library.changesSince(0);
  await assert.rejects(toolOf("write_note").act({ ...note, links: [queue.id] }, tools, WORDS), (error: Error) => error.message.includes("justification") && error.message.includes(queue.id));
  assert.deepEqual((await library.changesSince(cursor)).changes, [], "nothing was written");
  const written = await toolOf("write_note").act({ ...note, links: [queue.id, term.id], justifications: { [queue.id]: "Follow it for where a retry waits." } }, tools, WORDS);
  const id = (written.data as { id: string }).id;
  assert.deepEqual(((await library.get(id))?.fields as { justifications?: unknown }).justifications, { [queue.id]: "Follow it for where a retry waits." });

  const opened = await toolOf("open").act({ id }, tools, WORDS);
  const lines = opened.text.split("\n");
  const queueLine = lines.slice(lines.indexOf("It links to:")).find((line) => line.includes(queue.id));
  assert.ok(queueLine?.endsWith(" — Follow it for where a retry waits."), `the justification beside its target:\n${opened.text}`);
  const linksTo = (opened.data as { linksTo: { id: string; justification?: string }[] }).linksTo;
  assert.deepEqual(linksTo.map(({ id: target, justification }) => [target, justification]), [[queue.id, "Follow it for where a retry waits."], [term.id, undefined]]);
});

test("17.46 · library links of a story or capability lists the decisions on its shelf (its front covers) under a \"Shelf:\" label beside the records linking to it, and still prints the shelf when nothing links to it; a record with no shelf prints no Shelf label", async (t) => {
  t.after(useStoryKinds([slip]));
  const { library, verbOf, context } = await justifiedWorld(t);
  const story = await library.addStory({ title: "Mail" });
  const capability = await library.addCapability({ story: story.id, title: "Send" });
  const storyCover = await library.recordDecision({ status: "accepted", title: "Mail leaves by queue", text: "Queue it.", frontCoverOf: story.id });
  const capabilityCover = await library.recordDecision({ status: "accepted", title: "Send through Mailgun", text: "Simplest API.", frontCoverOf: capability.id });
  const bare = await library.recordDecision({ status: "accepted", title: "Mail is logged", text: "Log it." });
  const note = await fileSlip(library, "Mail sent inline", { state: "done", settledBy: story.id });
  const links = async (id: string) => (await verbOf("links").act({ artifact: id }, context, WORDS)).text.split("\n");

  const storyLines = await links(story.id);
  const coverLine = `  ${storyCover.id}  [decision]  Mail leaves by queue`;
  const noteLine = storyLines.find((line) => line.startsWith(`  ${note.id}  [slip]  `));
  assert.ok(storyLines.includes("Shelf:"), `a Shelf: label:\n${storyLines.join("\n")}`);
  assert.deepEqual(storyLines.slice(storyLines.indexOf("Shelf:") + 1).filter((line) => line.includes(storyCover.id)), [coverLine], "the front cover on the shelf, in the linking lines' form");
  assert.ok(storyLines.indexOf(coverLine) > storyLines.indexOf("Shelf:"), "the decision is after the label");
  assert.ok(storyLines.includes("1 artifact links to " + story.id + ":"), `the linking block:\n${storyLines.join("\n")}`);
  assert.ok(noteLine !== undefined && storyLines.indexOf(noteLine) > storyLines.indexOf("1 artifact links to " + story.id + ":"), `the note under the linking block:\n${storyLines.join("\n")}`);

  assert.deepEqual(await links(capability.id), ["Shelf:", `  ${capabilityCover.id}  [decision]  Send through Mailgun`, `No artifact links to ${capability.id}.`]);
  assert.deepEqual(await links(bare.id), [`No artifact links to ${bare.id}.`]);
});
