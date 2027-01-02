import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";

import { connect } from "../../index.js";
import { testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { mounted, VerbRefusal, type DoorWords, type Verb, type VerbInputs } from "../../door/commands/verbs.js";
import { LIBRARY_FAMILIES, type HeldClaim, type LibraryVerbContext } from "../../door/commands/index.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

test("17.1 · library revert of a planned record by a session holding an increment claimed on a branch is refused, leaving the live record; by a session whose increment is claimed on no branch it is made live", async (t) => {
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  const folder = tmpdir();
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const library = await storytree.openProject(project);

  const verbOf = (name: string): Verb<VerbInputs, LibraryVerbContext> => LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === name)!;

  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Address form", objective: "Rename it", body: "Red then green" });
  await library.advanceIncrement(increment.id, "active");
  const claims: HeldClaim[] = [{ session: "lane", increment: increment.id, since: "2026-10-15T00:00:00.000Z", branch: "claude/address-form" }, { session: "library-lane", increment: increment.id, since: "2026-10-15T00:00:00.000Z" }];
  const contextOf = (session: string): LibraryVerbContext => ({
    library, project, session, folder, writer: { actor: `session:${session}` },
    claims: async () => claims,
    testedNumbers: async () => ({ tested: [], untested: [] }),
  });

  await verbOf("edit").act({ "<id>": form.id, "<fields>": { description: "Typed here" } }, contextOf("person:owner"), WORDS);
  const formSeqs = (await library.history({ id: form.id })).map((entry) => entry.seq);
  await assert.rejects(
    verbOf("revert").act({ id: form.id, to: String(formSeqs[0]), read: String(formSeqs.at(-1)), reason: undefined }, contextOf("lane"), WORDS),
    (error: unknown) => error instanceof VerbRefusal && error.message.includes(increment.id),
    "a revert of a planned record cannot wait on the increment, so the session holding one is refused",
  );
  assert.equal(((await library.get(form.id))?.fields as { description?: string } | undefined)?.description, "Typed here", "the live record is left alone");
  await verbOf("revert").act({ id: form.id, to: String(formSeqs[0]), read: String(formSeqs.at(-1)), reason: undefined }, contextOf("library-lane"), WORDS);
  assert.equal(((await library.get(form.id))?.fields as { description?: string } | undefined)?.description, undefined, "an increment claimed on no branch has nothing to merge, so its session's revert is made live");
});

test("17.13 · library new capability, run by a session holding an increment, judges the story's capability numbers as that increment's pending changes would leave it: a number a pending move out of the story or a pending retirement frees is given, and one a pending move into the story brings is refused", async (t) => {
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

  const host = await library.addStory({ title: "Factory host" });
  const updates = await library.addStory({ title: "Factory updates" });
  const running = await library.addCapability({ story: host.id, title: "1 · Keeping the host running" });
  await library.addCapability({ story: host.id, title: "2 · Reading the logs" });
  const old = await library.addCapability({ story: host.id, title: "3 · Rotating the logs" });
  const current = await library.addCapability({ story: updates.id, title: "1 · Keeping the factory current" });
  const arc = await library.createArc({ title: "Split the host", intent: "Move running out", endState: "Each story holds its own" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Move running", objective: "Split it", body: "Red then green" });
  await library.advanceIncrement(increment.id, "active");
  const writer = { actor: "session:lane" };
  await library.pendChange(increment.id, { record: running.id, fields: { story: updates.id, title: "2 · Keeping the host running" } }, writer);
  await library.pendChange(increment.id, { record: old.id, retire: "folded into reading the logs" }, writer);
  await library.pendChange(increment.id, { record: current.id, fields: { story: host.id, title: "4 · Keeping the factory current" } }, writer);
  const contextOf = (session: string): LibraryVerbContext => ({
    library, project, session, folder: tmpdir(), writer: { actor: `session:${session}` },
    claims: async () => [{ session: "lane", increment: increment.id, since: "2026-10-31T00:00:00.000Z", branch: "claude/swap-forms" }],
    testedNumbers: async () => ({ tested: [], untested: [] }),
  });
  const titleOf = async (text: string) => ((await library.get(/capability_[0-9a-f]{12}/.exec(text)![0]))?.fields as { title: string }).title;

  const freed = await create.act({ "<kind>": "capability", "<fields>": { story: host.id, title: "1 · Heavy runs" } }, contextOf("lane"), WORDS);
  assert.equal(await titleOf(freed.text), "1 · Heavy runs", "the number the pending move frees is given");
  const retired = await create.act({ "<kind>": "capability", "<fields>": { story: host.id, title: "3 · Coverage" } }, contextOf("lane"), WORDS);
  assert.equal(await titleOf(retired.text), "3 · Coverage", "the number the pending retirement frees is given");
  await assert.rejects(
    create.act({ "<kind>": "capability", "<fields>": { story: host.id, title: "4 · The test ratio" } }, contextOf("lane"), WORDS),
    (error: unknown) => error instanceof Error && error.message.includes(`capability number 4 is taken: ${current.id}`) && error.message.includes("next free number is 5"),
    "the number a pending move brings into the story is taken",
  );
  const next = await create.act({ "<kind>": "capability", "<fields>": { story: host.id, title: "The test ratio" } }, contextOf("lane"), WORDS);
  assert.equal(await titleOf(next.text), "5 · The test ratio", "the next free number is past the one moving in");
  await assert.rejects(
    create.act({ "<kind>": "capability", "<fields>": { story: updates.id, title: "2 · Watching the factory" } }, contextOf("lane"), WORDS),
    (error: unknown) => error instanceof Error && error.message.includes(`capability number 2 is taken: ${running.id}`),
    "the number the pending move takes in the story it moves to is taken there",
  );
  assert.equal(((await library.get(running.id))?.fields as { story: string }).story, host.id, "the live plan is unchanged");
});

test("17.16 · library edit --live, run by a session holding an increment, edits a story, capability or contract live, writing no pending change on the increment, so the session corrects the live plan without letting its increment go (ADR-0966 D1's note)", async (t) => {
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
  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const mail = await library.addCapability({ story: story.id, title: "Mail" });
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Address form", objective: "Rename it", body: "Red then green" });
  await library.advanceIncrement(increment.id, "active");
  const context: LibraryVerbContext = {
    library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" },
    claims: async () => [{ session: "lane", increment: increment.id, since: "2026-11-03T00:00:00.000Z", branch: "claude/address-form" }],
    testedNumbers: async () => ({ tested: [], untested: [] }),
  };
  const pendingOf = async () => ((await library.get(increment.id))?.fields as { pending?: unknown[] }).pending ?? [];

  const live = await edit.act({ "<id>": form.id, "<fields>": { dependsOn: mail.id }, live: true }, context, WORDS);
  assert.doesNotMatch(live.text, /pending/, live.text);
  assert.deepEqual(await library.dependsOn(form.id), [mail.id], "the live capability is edited");
  assert.deepEqual(await pendingOf(), [], "nothing waits on the increment");

  await edit.act({ "<id>": form.id, "<fields>": { description: "Where they type it" }, live: false }, context, WORDS);
  assert.equal((await pendingOf()).length, 1, "without --live the edit still waits on the increment");
});

test("17.20 · library edit's answer for an edit held on the caller's increment says it applies when that increment lands, at its pull request's merge or, for one that lands with no storytree pull request (a factory increment), when it closes landed, never that it waits on a branch; it names the edit again with --live, which takes it off that increment's pending change, as the only way to apply it now, never arc increment drop-pending, and offers neither as a next step (friction_2c24f3dcea45, friction_67e6bcb7ee21, friction_f02365572601)", async (t) => {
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
  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Redo the form's plan", objective: "Redo it", body: "Library only" });
  await library.advanceIncrement(increment.id, "active");
  const context: LibraryVerbContext = {
    library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" },
    claims: async () => [{ session: "lane", increment: increment.id, since: "2026-11-03T00:00:00.000Z", branch: "claude/address-form" }],
    testedNumbers: async () => ({ tested: [], untested: [] }),
  };

  const held = await edit.act({ "<id>": form.id, "<fields>": { description: "Where they type it" }, live: false }, context, WORDS);
  assert.ok(held.text.includes("--live"), held.text);
  assert.doesNotMatch(held.text, /drop-pending/, held.text);
  assert.doesNotMatch(held.text, /until its branch merges/, held.text);
  assert.doesNotMatch(held.text, /will have no branch/, held.text);
  assert.match(held.text, /applies .*when .*closes landed/s, held.text);
  assert.match(held.text, /pull request/, held.text);
  const next = (held.next ?? []).map((step) => step.command ?? "");
  assert.ok(!next.some((command) => command.startsWith("arc increment drop-pending")), JSON.stringify(next));
  assert.ok(!next.some((command) => command.startsWith("library edit") && command.includes("--live")), JSON.stringify(next));
});

test("17.86 · library edit giving an existing decision its frontCoverOf, run by a session holding an increment claimed on a branch, answers that the edit is live now and does not wait on that increment, and names the shelves the decision had before; an edit of other fields, or a session holding no increment, gets neither", async (t) => {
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
  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const mail = await library.addCapability({ story: story.id, title: "Mail" });
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Address form", objective: "Redo it", body: "Red then green" });
  await library.advanceIncrement(increment.id, "active");
  const decision = await library.recordDecision({ title: "Mail by queue", text: "Mail is queued.", status: "accepted", frontCoverOf: [form.id, story.id] });
  const contextOf = (session: string): LibraryVerbContext => ({
    library, project: "the-folder-project", session, folder: tmpdir(), writer: { actor: `session:${session}` },
    claims: async () => [{ session: "lane", increment: increment.id, since: "2026-11-03T00:00:00.000Z", branch: "claude/address-form" }],
    testedNumbers: async () => ({ tested: [], untested: [] }),
  });

  const moved = await edit.act({ "<id>": decision.id, "<fields>": { frontCoverOf: mail.id } }, contextOf("lane"), WORDS);
  assert.match(moved.text, /live now/, moved.text);
  assert.match(moved.text, /does not wait/, moved.text);
  assert.ok(moved.text.includes(increment.id), moved.text);
  assert.ok(moved.text.includes(form.id), moved.text);
  assert.ok(moved.text.includes(story.id), moved.text);

  const retitled = await edit.act({ "<id>": decision.id, "<fields>": { title: "Mail later" } }, contextOf("lane"), WORDS);
  assert.doesNotMatch(retitled.text, /live now|does not wait/, retitled.text);
  assert.ok(!retitled.text.includes(increment.id), retitled.text);
  assert.ok(!retitled.text.includes(mail.id), retitled.text);

  const second = await library.recordDecision({ title: "Mail by hand", text: "Mail is sent by hand.", status: "accepted", frontCoverOf: [mail.id] });
  const unheld = await edit.act({ "<id>": second.id, "<fields>": { frontCoverOf: form.id } }, contextOf("other"), WORDS);
  assert.doesNotMatch(unheld.text, /live now|does not wait/, unheld.text);
  assert.ok(!unheld.text.includes(increment.id), unheld.text);
  assert.ok(!unheld.text.includes(mail.id), unheld.text);

  const undo = new RegExp(`library edit ${decision.id}[^\`\n]*`).exec(moved.text)?.[0] ?? "";
  assert.deepEqual(/--frontCoverOf ([a-z0-9_,]+)/.exec(undo)?.[1]?.split(",").sort(), [form.id, story.id].sort(), moved.text);
  assert.ok(undo.includes(`--project ${project}`), moved.text);

  const shelfless = await library.recordDecision({ title: "Mail in batches", text: "Mail is sent in batches.", status: "accepted" });
  const shelvesOf = async () => ((await library.get(shelfless.id))?.fields as { frontCoverOf?: string[] }).frontCoverOf ?? [];
  const filed = await edit.act({ "<id>": shelfless.id, "<fields>": { frontCoverOf: mail.id } }, contextOf("lane"), WORDS);
  const removal = new RegExp(`library edit ${shelfless.id}[^\`\n]*`).exec(filed.text)?.[0] ?? "";
  assert.ok(removal.includes("--remove frontCoverOf"), filed.text);
  assert.ok(removal.includes(`--project ${project}`), filed.text);
  assert.deepEqual(await shelvesOf(), [mail.id]);
  await edit.act({ "<id>": shelfless.id, "<fields>": {}, remove: ["frontCoverOf"] }, contextOf("lane"), WORDS);
  assert.deepEqual(await shelvesOf(), [], "the undo leaves it with no shelf, as before");
});

test("17.39 · library new research given --increment and principle given --arc are written with exactly their own fields, no increment or arc stored; library new increment given --arc stores its arc", async (t) => {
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
  const increment = await library.addIncrement({ arc: arc.id, title: "Read the rules", objective: "Know the law", body: "Read, then write it up" });
  const writtenId = (text: string, kind: string): string => new RegExp(`Wrote ${kind} (${kind}_[0-9a-f]{12})\\.`).exec(text)![1]!;

  const research = { title: "Consent rules", description: "What the law asks of a banner", researched: "2026-11-26", findings: "Opt-in before any cookie is set" };
  const note = await create.act({ "<kind>": "research", "<fields>": { ...research, increment: increment.id } }, context, WORDS);
  assert.deepEqual((await library.get(writtenId(note.text, "research")))?.fields, research, "the research note holds its own fields and no increment");

  const principle = { title: "Ask first", description: "Consent comes before tracking", statement: "No cookie before a yes", why: "The law and the visitor's trust", howToApply: "Load trackers only after consent" };
  const rule = await create.act({ "<kind>": "principle", "<fields>": { ...principle, arc: arc.id } }, context, WORDS);
  assert.deepEqual((await library.get(writtenId(rule.text, "principle")))?.fields, principle, "the principle holds its own fields and no arc");

  const parked = await create.act({ "<kind>": "increment", "<fields>": { arc: arc.id, title: "Draw the banner", objective: "Show it", body: "Red then green" } }, context, WORDS);
  assert.equal(((await library.get(writtenId(parked.text, "increment")))?.fields as { arc?: string } | undefined)?.arc, arc.id, "an increment keeps the arc it was given");
});

test("17.40 · library edit given --increment as the write's naming writes a frozen experiment's --outcome and an increment's --body, with no increment field stored on either", async (t) => {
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
  const increment = await library.addIncrement({ arc: arc.id, title: "Read the rules", objective: "Know the law", body: "Read, then write it up" });
  const plan = {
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
  const experiment = await library.writeKnowledge("experiment", plan);

  const outcome = "The on arm spent 12% fewer tokens";
  await edit.act({ "<id>": experiment.id, "<fields>": { outcome, increment: increment.id } }, context, WORDS);
  assert.deepEqual((await library.get(experiment.id))?.fields, { ...plan, outcome }, "the frozen experiment gained its outcome and holds no increment");

  const body = "Read, then write it up, then draw the banner";
  await edit.act({ "<id>": increment.id, "<fields>": { body, increment: increment.id } }, context, WORDS);
  const stored = (await library.get(increment.id))?.fields as Record<string, unknown>;
  assert.equal(stored.body, body, "the increment's body was written");
  assert.equal(Object.hasOwn(stored, "increment"), false, "the increment stores no increment field");
});

test("17.48 · library edit moving a contract to another capability, held on the caller's increment, names the number the change will apply and says its tests' titles take it, the live contracts left alone", async (t) => {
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
  const arc = await library.createArc({ title: "Launch", intent: "Ship it", endState: "It serves" });
  const story = await library.addStory({ title: "Context service" });
  const retrieval = await library.addCapability({ title: "1 · Retrieval", story: story.id });
  const api = await library.addCapability({ title: "2 · Context API", story: story.id });
  const notes = await library.addCapability({ title: "Notes", story: story.id });
  await library.editCapability(notes.id, { title: "Notes" });
  const planned = async (capability: string, title: string) => (await library.addContract({ title, capability })).id;
  const ranks = await planned(api.id, "Ranks by recency");
  const cites = await planned(api.id, "Cites its sources");
  const logs = await planned(notes.id, "Logs each read");
  const counts = await planned(notes.id, "Counts each read");
  const increment = await library.addIncrement({ arc: arc.id, title: "Ranking moves", objective: "Move them", body: "Red then green" });
  await library.advanceIncrement(increment.id, "active");
  const claims: HeldClaim[] = [];
  const context: LibraryVerbContext = {
    library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" },
    claims: async () => claims,
    testedNumbers: async (capability) => ({ tested: capability === retrieval.id ? ["1.3"] : [], untested: [] }),
  };
  const move = async (id: string) => (await edit.act({ "<id>": id, "<fields>": { capability: retrieval.id } }, context, WORDS)).text;
  const titleOf = async (id: string) => ((await library.get(id))?.fields as { title: string }).title;

  await move(ranks);
  await move(logs);

  claims.push({ session: "lane", increment: increment.id, since: "2026-12-23T00:00:00.000Z", branch: "claude/ranking-moves" });
  const held = await move(cites);
  assert.match(held, new RegExp(`pending on increment ${increment.id}`), held);
  assert.match(held, /Its number 2\.2 becomes 1\.6 when the change applies: rename its tests' titles to 1\.6/, held);
  const heldUnnumbered = await move(counts);
  assert.match(heldUnnumbered, new RegExp(`pending on increment ${increment.id}`), heldUnnumbered);
  assert.match(heldUnnumbered, /takes (number )?1\.7\b.*tests' titles/, heldUnnumbered);
  assert.doesNotMatch(heldUnnumbered, /Its number|Renumbered/);
  assert.deepEqual([await titleOf(cites), await titleOf(counts)], ["2.2 · Cites its sources", "Counts each read"], "the live contracts are left alone until the change applies");
});

test("17.84 · `library move <contract> [<contract> ...]` with one of --capability or --edge pends every move on the increment the session holds on a branch, in one write, and answers each contract's new number; with neither or both, with no such increment, or with any move refused, it is refused and nothing is written", async (t) => {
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
  const move = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "move") as Verb<VerbInputs, LibraryVerbContext> | undefined;
  assert.ok(move, "the library family declares move");
  assert.equal(move.writes, true, "a door runs it as a write, handing it the session as writer");

  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "1 · Form" });
  const link = await library.addCapability({ story: story.id, title: "2 · Link" });
  const notes = await library.addCapability({ story: story.id, title: "Notes" });
  await library.editCapability(notes.id, { title: "Notes" });
  const sends = await library.addEdge({ from: link.id, to: form.id });
  const planned = async (capability: string, title: string) => (await library.addContract({ title, capability })).id;
  const valid = await planned(form.id, "1.1 · Accepts a valid address");
  const bad = await planned(form.id, "1.2 · Rejects a bad address");
  const emails = await planned(link.id, "2.1 · Emails a link");
  const logs = await planned(notes.id, "Logs each send");
  const increment = await library.addIncrement({ arc: arc.id, title: "Reshape", objective: "Move them", body: "Red then green" });
  await library.advanceIncrement(increment.id, "active");

  const since = "2026-12-24T00:00:00.000Z";
  const claims: HeldClaim[] = [{ session: "lane", increment: increment.id, since, branch: "claude/reshape" }, { session: "library-lane", increment: increment.id, since }];
  const contextOf = (session: string): LibraryVerbContext => ({
    library, project, session, folder: tmpdir(), writer: { actor: `session:${session}` },
    claims: async () => claims,
    testedNumbers: async (capability) => ({ tested: capability === link.id ? ["2.2"] : [], untested: [] }),
  });
  const run = (contracts: readonly string[], to: { capability?: string; edge?: string }, session = "lane") =>
    move.act({ "<contract>": contracts, capability: to.capability, edge: to.edge }, contextOf(session), WORDS);
  const pendingOf = async () => ((await library.get(increment.id))?.fields as { pending?: { record: string; after: Record<string, unknown> }[] }).pending?.map(({ record, after }) => [record, after]) ?? [];
  const writtenBy = async (act: () => Promise<{ text: string }>) => {
    const before = await library.history();
    const { text } = await act();
    return { text, written: (await library.history()).slice(before.length).map(({ recordId, actor }) => [recordId, actor]) };
  };
  const saidOf = (text: string, id: string) => text.split("\n").find((line) => line.includes(id)) ?? assert.fail(`the answer names ${id}: ${text}`);

  const toCapability = await writtenBy(() => run([bad, valid], { capability: link.id }));
  assert.deepEqual(toCapability.written, [[increment.id, "session:lane"]], "one write, on the increment");
  assert.match(saidOf(toCapability.text, bad), /\b2\.3\b/, toCapability.text);
  assert.match(saidOf(toCapability.text, valid), /\b2\.4\b/, toCapability.text);

  const toEdge = await writtenBy(() => run([logs], { edge: sends.id }));
  assert.deepEqual(toEdge.written, [[increment.id, "session:lane"]]);
  assert.match(saidOf(toEdge.text, logs), /\b2\.5\b/, toEdge.text);
  assert.deepEqual(await pendingOf(), [
    [bad, { capability: link.id, title: "2.3 · Rejects a bad address" }],
    [valid, { capability: link.id, title: "2.4 · Accepts a valid address" }],
    [logs, { edge: sends.id, title: "2.5 · Logs each send" }],
  ]);

  const plannedHere = await planned(notes.id, "Counts each send");
  const unchanged = await library.history();
  const refused = async (act: () => Promise<unknown>, why: (error: unknown) => boolean, said: string) => {
    await assert.rejects(act(), why, said);
    assert.deepEqual(await library.history(), unchanged, `${said}: nothing is written`);
  };
  await refused(() => run([], { capability: form.id }), (error) => error instanceof VerbRefusal && error.message === "this needs the contract's id", "no contract named");
  await refused(() => run([emails], {}), (error) => error instanceof VerbRefusal, "neither --capability nor --edge");
  await refused(() => run([emails], { capability: form.id, edge: sends.id }), (error) => error instanceof VerbRefusal, "both --capability and --edge");
  await refused(() => run([emails], { capability: form.id }, "library-lane"), (error) => error instanceof VerbRefusal && error.message.includes("library edit"), "no increment held on a branch");
  await refused(() => run([emails, "contract_000000000000"], { capability: form.id }), (error) => error instanceof Error && error.message.includes("contract_000000000000"), "one move of a list refused");
  await refused(() => run([emails, plannedHere], { capability: form.id }), (error) => (error instanceof VerbRefusal || error instanceof Error) && error.message.includes(plannedHere), "a list holding a contract planned on the held increment");
  claims.push({ session: "form-lane", capability: form.id, since, holder: "live" });
  await refused(() => run([emails], { capability: form.id }), (error) => error instanceof VerbRefusal && error.message.includes("form-lane") && error.message.includes(form.id), "a move onto a capability another live session claims");
  await refused(() => run([valid], { capability: link.id }), (error) => error instanceof VerbRefusal && error.message.includes("form-lane") && error.message.includes(valid), "a move of a contract off a capability another live session claims");
  claims.push({ session: "gone-lane", increment: "increment_000000000000", since, branch: "claude/gone" });
  await refused(() => run([logs], { capability: notes.id }, "gone-lane"), (error) => error instanceof VerbRefusal && error.message.includes("library edit"), "a claim on an increment the library does not hold");

  const numbered = await writtenBy(() => run([emails], { edge: sends.id }));
  assert.equal(saidOf(numbered.text, emails), `  ${emails}  keeps its number`);
  assert.deepEqual((await pendingOf()).at(-1), [emails, { edge: sends.id }], "no title is pended");
});

async function planRecordsToEdit(t: { after: (fn: () => Promise<void>) => void }) {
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
  const editAs = (session: string, id: string, fields: Record<string, string>, read?: string) =>
    edit.act({ "<id>": id, "<fields>": fields, ...(read === undefined ? {} : { read }) } as never, { library, project, session, folder: tmpdir(), writer: { actor: `session:${session}` }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) }, WORDS);
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Address form", objective: "Rename it", body: "Red then green" });
  const records = [{ id: increment.id, field: "objective" }, { id: arc.id, field: "intent" }];
  const seqsOf = async (id: string) => (await library.history({ id })).map((entry) => entry.seq);
  const valueOf = async (id: string, field: string) => ((await library.get(id))!.fields as Record<string, unknown>)[field];
  return { editAs, records, seqsOf, valueOf };
}

test("17.96 · library edit of an increment or an arc given --read <seq> naming an older entry is refused, naming the newest entry and its writer and writing nothing, even when the newer change is the caller's own; given the newest entry's seq, or no --read, the edit is written", async (t) => {
  const { editAs, records, seqsOf, valueOf } = await planRecordsToEdit(t);
  for (const { id, field } of records) {
    await editAs("A", id, { [field]: "A first" });
    const older = (await seqsOf(id)).at(-1)!;
    await editAs("A", id, { [field]: "A second" });
    const before = await seqsOf(id);
    const newest = before.at(-1)!;

    for (const session of ["B", "A"]) {
      await assert.rejects(
        editAs(session, id, { [field]: "Over it unread" }, String(older)),
        (error: unknown) => error instanceof VerbRefusal && error.misuse !== true && new RegExp(`entry ${newest}\\b`).test(error.message) && error.message.includes("session:A"),
        `${id}: session ${session} read entry ${older}, the newest is ${newest}`,
      );
      assert.deepEqual(await seqsOf(id), before, `${id}: nothing is written`);
      assert.equal(await valueOf(id, field), "A second");
    }

    await editAs("B", id, { [field]: "B, having read A's" }, String(newest));
    assert.equal(await valueOf(id, field), "B, having read A's", `${id}: the newest entry's seq writes`);
    await editAs("A", id, { [field]: "A, naming no entry" });
    assert.equal(await valueOf(id, field), "A, naming no entry", `${id}: with no --read it writes over another writer's newest entry`);
  }
});

test("17.96 · library edit of an increment or an arc given a --read that is no whole number above 0 is refused as misuse, writing nothing", async (t) => {
  const { editAs, records, seqsOf, valueOf } = await planRecordsToEdit(t);
  for (const { id, field } of records) {
    const value = await valueOf(id, field);
    const before = await seqsOf(id);
    const newest = before.at(-1)!;
    for (const read of ["latest", "0", "-1", "1.5", "", `${newest}abc`]) {
      await assert.rejects(
        editAs("B", id, { [field]: "Over it unread" }, read),
        (error: unknown) => error instanceof VerbRefusal && error.misuse === true && error.message.includes("--read"),
        `${id}: --read ${JSON.stringify(read)}`,
      );
      assert.deepEqual(await seqsOf(id), before, `${id}: nothing is written`);
      assert.equal(await valueOf(id, field), value);
    }
  }
});
