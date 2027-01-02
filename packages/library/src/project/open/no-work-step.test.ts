import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";

import { connect, RetireRefusedError, type Library } from "../../index.js";
import { LIBRARY_FAMILIES, type LibraryVerbContext } from "../../door/commands/index.js";
import { mounted, type DoorWords, type Verb, type VerbInputs } from "../../door/commands/verbs.js";
import { declareOwnSteps } from "../../records/index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../testing/pg.js";

const RESEARCH = { title: "Mailer sending limits", description: "How fast the mailer sends.", researched: "2027-01-02", findings: "The mailer sends ten messages a second." };

const FROZEN = "2027-01-02T03:00:00.000Z";

const EXPERIMENT = {
  title: "Twin build of the sign-up page",
  description: "Does the Map help agents on a long build?",
  arms: [{ name: "map-reads-on", description: "The factory as it runs" }, { name: "map-reads-off", description: "The factory with Map reads denied" }],
  hypotheses: ["Lanes with Map reads spend fewer tokens before their first edit"],
  measures: ["Tokens per landed increment"],
  criteria: { helps: "The on arm passes more", noHelp: "The arms stay within 5 points", inconclusive: "Either arm stops early" },
  budget: "The owner's subscription",
  stopRules: ["Stop at 14 days"],
};

const PRINCIPLE = { title: "Send in batches", description: "Batch the mail.", statement: "Send mail in batches.", why: "The mailer is limited.", howToApply: "Queue it." };

const told = async (library: Library) => (await library.list("fyi")).map(({ fields }) => [fields.title, fields.about]).sort();

const recordResearchAndPlans = async (library: Library, label: string) => {
  const written = await library.writeKnowledge("research", { ...RESEARCH, title: `${label} research` });
  const note = await library.writeKnowledge("principle", { ...PRINCIPLE, title: `${label}: send in batches` });
  await library.refile(note.id, "research", { ...RESEARCH, title: `${label} refiled research` });
  const born = await library.writeKnowledge("experiment", { ...EXPERIMENT, title: `${label} frozen at birth`, frozen: FROZEN });
  const open = await library.writeKnowledge("experiment", { ...EXPERIMENT, title: `${label} frozen by an edit` });
  await library.editNote(open.id, { frozen: FROZEN });
  assert.deepEqual(
    await Promise.all([written.id, note.id, born.id, open.id].map(async (id) => {
      const record = await library.get(id);
      return [record?.type, (record?.fields as { frozen?: string } | undefined)?.frozen];
    })),
    [["research", undefined], ["research", undefined], ["experiment", FROZEN], ["experiment", FROZEN]],
    "each was recorded",
  );
  return [
    [`Plan frozen: ${label} frozen at birth (no results yet)`, born.id],
    [`Plan frozen: ${label} frozen by an edit (no results yet)`, open.id],
    [`Research report: ${label} refiled research`, note.id],
    [`Research report: ${label} research`, written.id],
  ];
};

const planned = async (library: Library, pendingOf?: string) =>
  (await library.projectTree({ pendingOf })).stories.map((story) => [story.title, story.capabilities.map((capability) => [capability.title, capability.contracts.map((contract) => contract.title)])]);

const listed = async (library: Library) => (await library.healthWorklist()).map(({ capability }) => capability).sort();

const openWork = async (library: Library) => (await library.projectTree()).stories[0]!.capabilities[0]!.openWork;

test("1.68 · with no work step registered, a project opens, plans, searches, records research and health, and lists its health worklist, none of it reading or writing the work records stored there", async (t) => {
  const name = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  t.after(async () => {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${name}`]);
    }
  });

  const working = await storytree.openProject(name);
  const story = await working.addStory({ title: "Visitor can sign up" });
  const form = await working.addCapability({ title: "Email form", story: story.id });
  const rejects = await working.addContract({ title: "Rejects a bad email", capability: form.id });
  const arc = await working.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
  const increment = await working.addIncrement({ arc: arc.id, title: "Tighten the form", objective: "Trim addresses", body: "Red then green", capabilities: [form.id] });
  await working.advanceIncrement(increment.id, "active");
  await working.pendChange(increment.id, { record: rejects.id, fields: { title: "1.2 · Rejects a bad email" } });

  const storedArcs = [{ id: arc.id, title: "Launch", stories: [story.id] }];
  const storedWork = [{ increment: increment.id, title: "Tighten the form", active: true }];
  assert.deepEqual((await working.projectTree()).arcs, storedArcs, "control: with the steps registered the arc is in the tree");
  assert.deepEqual(await openWork(working), storedWork, "control: and the increment is the capability's open work");
  assert.deepEqual(await listed(working), [], "control: and routes it off the worklist");
  assert.deepEqual(await planned(working, increment.id), [["Visitor can sign up", [["1 · Email form", ["1.2 · Rejects a bad email"]]]]], "control: and its pending renumbering is read into the tree");
  await assert.rejects(working.addContract({ title: "1.2 · Accepts a plus address", capability: form.id }), /contract number 1\.2 is taken: a pending change on increment_/, "control: and holds its number");

  const restore = declareOwnSteps([]);
  try {
    const library = await storytree.openProject(name);

    const leaving = await library.addStory({ title: "Visitor can leave" });
    const closing = await library.addCapability({ title: "Account closing", story: leaving.id });
    await library.addContract({ title: "Closes the account", capability: closing.id });
    const plus = await library.addContract({ title: "Accepts a plus address", capability: form.id });
    assert.equal(plus.fields.title, "1.2 · Accepts a plus address", "no pending change holds the number");

    const plan = [
      ["Visitor can sign up", [["1 · Email form", ["1.1 · Rejects a bad email", "1.2 · Accepts a plus address"]]]],
      ["Visitor can leave", [["1 · Account closing", ["1.1 · Closes the account"]]]],
    ];
    assert.deepEqual((await library.projectTree()).arcs, [], "the tree carries no arcs");
    assert.deepEqual(await planned(library), plan, "the plan reads back as written");
    assert.deepEqual(await planned(library, increment.id), plan, "and no pending change is read into it");
    assert.equal(await openWork(library), undefined, "no capability carries open work");

    const research = await library.writeKnowledge("research", RESEARCH);
    assert.deepEqual((await library.get(research.id))?.fields, RESEARCH);
    assert.deepEqual((await library.search("mailer")).map(({ id }) => id), [research.id], "a search finds it");

    const failed = await library.recordVerified(rejects.id, "failing", { by: "run 1", note: "0/1 tests passed" });
    assert.deepEqual((await library.health(rejects.id)).verified, { state: "failing", by: "run 1", at: failed.at, note: "0/1 tests passed" });
    assert.deepEqual((await library.list("fyi")).filter(({ fields }) => fields.about === rejects.id), [], "nothing reacts to the verdict");

    assert.deepEqual(await listed(library), [form.id, closing.id].sort(), "the open increment routes nothing off the worklist");
    assert.deepEqual((await library.healthWorklist()).find(({ capability }) => capability === form.id), {
      capability: form.id,
      title: "1 · Email form",
      story: story.id,
      status: "unhealthy",
      why: { reason: "failing", mover: "agent", contracts: [rejects.id], since: failed.at },
      since: failed.at,
      failure: "0/1 tests passed",
    });
  } finally {
    restore();
  }

  const again = await storytree.openProject(name);
  assert.deepEqual((await again.projectTree()).arcs, storedArcs, "control: with the steps back the arc is read again");
  assert.deepEqual(await openWork(again), storedWork, "control: and the open work");
  const closing = (await again.projectTree()).stories[1]!.capabilities[0]!.id;
  assert.deepEqual(await listed(again), [closing], "control: and the increment routes its capability again");
  await again.recordVerified(rejects.id, "passing", { by: "run 2" });
  assert.deepEqual((await again.list("fyi")).filter(({ fields }) => fields.about === rejects.id).map(({ fields }) => fields.title), ["Green again: 1.1 · Rejects a bad email"], "control: and a turned verdict is told again");
});

test("1.68 · with no plan-hold step registered, library edit writes story, capability, contract and edge edits live for a session holding a branch increment", async (t) => {
  const name = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  t.after(async () => {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${name}`]);
    }
  });

  const working = await storytree.openProject(name);
  const story = await working.addStory({ title: "Visitor can sign up" });
  const form = await working.addCapability({ title: "Email form", story: story.id });
  const mail = await working.addCapability({ title: "Welcome email", story: story.id });
  const contract = await working.addContract({ title: "Rejects a bad email", capability: form.id });
  const edge = await working.addEdge({ from: form.id, to: mail.id });
  const arc = await working.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const increment = await working.addIncrement({ arc: arc.id, title: "Tighten the form", objective: "Trim addresses", body: "Red then green", capabilities: [form.id] });
  await working.advanceIncrement(increment.id, "active");

  const restore = declareOwnSteps([]);
  try {
    const library = await storytree.openProject(name);
    const edit = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "edit")! as Verb<VerbInputs, LibraryVerbContext>;
    const context: LibraryVerbContext = {
      library, project: name, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" },
      claims: async () => [{ session: "lane", increment: increment.id, since: "2027-01-02T00:00:00.000Z", branch: "claude/tighten-form" }],
      testedNumbers: async () => ({ tested: [], untested: [] }),
    };
    const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
    const changes = [
      [story.id, "Visitor can join"],
      [form.id, "The address form"],
      [contract.id, "The address checks"],
      [edge.id, "The form sends the welcome email"],
    ] as const;
    const answers = [];
    for (const [id, description] of changes) answers.push((await edit.act({ "<id>": id, "<fields>": { description } }, context, words)).text);

    assert.deepEqual(answers, [
      `Edited story ${story.id}: description.`,
      `Edited capability ${form.id}: description.`,
      `Edited contract ${contract.id}: description.`,
      `Edited edge ${edge.id}: description.`,
    ]);
    assert.deepEqual(await Promise.all(changes.map(async ([id]) => ((await library.get(id))?.fields as { description?: string } | undefined)?.description)), changes.map(([, description]) => description));
    assert.equal(((await library.get(increment.id))?.fields as { pending?: unknown[] }).pending, undefined, "the held increment gains no pending edit");
  } finally {
    restore();
  }
});

test("1.68 · with no work step registered, retiring a capability another depends on is refused, naming the dependent, and both stay in the plan", async (t) => {
  const name = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  t.after(async () => {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${name}`]);
    }
  });

  const working = await storytree.openProject(name);
  const story = await working.addStory({ title: "Visitor can sign up" });
  const form = await working.addCapability({ title: "Email form", story: story.id });
  const mail = await working.addCapability({ title: "Welcome email", story: story.id, dependsOn: [form.id] });

  const restore = declareOwnSteps([]);
  try {
    const library = await storytree.openProject(name);
    await assert.rejects(library.retire(form.id, "no longer needed"), (error) => {
      assert.ok(error instanceof RetireRefusedError, String(error));
      assert.deepEqual([error.id, error.heldBy], [form.id, [mail.id]]);
      return true;
    });
    assert.deepEqual(await planned(library), [["Visitor can sign up", [["1 · Email form", []], ["2 · Welcome email", []]]]]);
  } finally {
    restore();
  }
});

test("1.68 · with no work step registered, research written or refiled and an experiment written or edited frozen write no FYI, and with the steps back each writes one", async (t) => {
  const name = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  t.after(async () => {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${name}`]);
    }
  });

  await storytree.openProject(name);
  const restore = declareOwnSteps([]);
  try {
    const library = await storytree.openProject(name);
    await recordResearchAndPlans(library, "Alone");
    assert.deepEqual(await told(library), [], "no FYI is written about any of them");
  } finally {
    restore();
  }

  const again = await storytree.openProject(name);
  const expected = await recordResearchAndPlans(again, "Connected");
  assert.deepEqual(await told(again), expected, "control: with the steps back each of them is told");
});
