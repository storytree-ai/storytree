import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { isDeepStrictEqual } from "node:util";

import { useStoryKinds } from "../../project/index.js";
import type { RecordType, SchemaRecord } from "../../records/index.js";
import { fileSlip, slip } from "../../testing/slip-kind.js";
import { assertCreated, at, BACKENDS, createInOrder, dependencyLoop, laterThan, missingReference, NO_CAPABILITY, NO_STORY, schemaError, UNSTORABLE, untyped, type Library } from "./testing/work-model.js";
import { withLibrary } from "../../testing/with-library.js";

for (const backend of BACKENDS) describe(backend.label, () => {
  test("4.1 a story, a capability under it and a contract under that come back from projectTree nested: story › capability › contract", () => withLibrary(backend, async (library) => {
    const nested = await planNested(library);
    await refuseGivenIds(library, nested);
    const ordered = await planInCreationOrder(library, nested.signUp);
    await moveAndRetire(library, nested.signUp, ordered);
  }));

  test("4.3 a capability naming a missing or retired story is refused, as is a contract naming a missing capability", (t) => (t.after(useStoryKinds([slip])), withLibrary(backend, async ({ work, records, transactions }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const elsewhere = await work.addStory({ title: "Visitor can sign in" });
    const capability = await work.addCapability({ title: "Email form", story: story.id });
    const contract = await work.addContract({ title: "Rejects a bad email", capability: capability.id });
    const other = await fileSlip(records, "Launch v1");
    const retiredStory = await work.addStory({ title: "Visitor can pay" });
    const retiredCapability = await work.addCapability({ title: "Card form", story: story.id });
    await records.retire(retiredStory.id, "out of scope");
    await records.retire(retiredCapability.id, "out of scope");
    const before = await transactions.history();

    const refused: [attempt: () => Promise<unknown>, field: string, id: string, found?: RecordType][] = [
      [() => work.addCapability({ title: "Email form", story: NO_STORY }), "story", NO_STORY],
      [() => work.addCapability({ title: "Email form", story: retiredStory.id }), "story", retiredStory.id],
      [() => work.addCapability({ title: "Email form", story: "" }), "story", ""],
      [() => work.addCapability({ title: "Email form", story: story.id.toUpperCase() }), "story", story.id.toUpperCase()],
      [() => work.addCapability({ title: "Email form", story: capability.id }), "story", capability.id, "capability"],
      [() => work.addCapability({ title: "Email form", story: other.id }), "story", other.id, "slip" as RecordType],
      [() => work.editCapability(capability.id, { story: NO_STORY }), "story", NO_STORY],
      [() => work.editCapability(capability.id, { story: retiredStory.id }), "story", retiredStory.id],
      [() => work.editCapability(capability.id, { title: "Renamed", story: contract.id }), "story", contract.id, "contract"],
      [() => work.addContract({ title: "Rejects a bad email", capability: NO_CAPABILITY }), "capability", NO_CAPABILITY],
      [() => work.addContract({ title: "Rejects a bad email", capability: retiredCapability.id }), "capability", retiredCapability.id],
      [() => work.addContract({ title: "Rejects a bad email", capability: story.id }), "capability", story.id, "story"],
      [() => work.addContract({ title: "Rejects a bad email", capability: contract.id }), "capability", contract.id, "contract"],
    ];
    for (const [attempt, field, id, found] of refused) {
      await assert.rejects(attempt(), missingReference(field, id, found));
    }
    assert.deepEqual(await transactions.history(), before, "none of them wrote anything");

    for (const bad of UNSTORABLE) {
      await assert.rejects(work.addCapability({ title: "Email form", story: bad }), schemaError("capability", ["story"]));
      await assert.rejects(work.editCapability(capability.id, { story: bad }), schemaError("capability", ["story"]));
      await assert.rejects(work.addContract({ title: "Rejects a bad email", capability: bad }), schemaError("contract", ["capability"]));
    }
    assert.deepEqual(await transactions.history(), before, "none of them wrote anything");

    for (const id of [story.id, contract.id, other.id, retiredCapability.id, NO_CAPABILITY, ...UNSTORABLE]) {
      assert.equal(await work.editCapability(id, { title: "Renamed" }), null, `editCapability(${JSON.stringify(id)})`);
    }
    assert.deepEqual(await transactions.history(), before, "none of them wrote anything");
    assert.deepEqual(await transactions.get(story.id), story, "the story keeps its title");

    const moved = await work.editCapability(capability.id, { story: elsewhere.id });
    assert.deepEqual(moved, { ...capability, fields: { title: "1 · Email form", story: elsewhere.id, proposed: true }, updatedAt: moved?.updatedAt });
    const second = await work.addCapability({ title: "Password rules", story: elsewhere.id });
    await assertCreated(transactions, second, "capability", { title: "2 · Password rules", story: elsewhere.id, proposed: true });
    const covered = await work.addContract({ title: "Refuses a short password", capability: second.id });
    await assertCreated(transactions, covered, "contract", { title: "2.1 · Refuses a short password", capability: second.id });
  })));

  test("4.4 a capability depending on a capability that does not exist is refused", () => withLibrary(backend, async ({ work, records, transactions }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "Email form", story: story.id });
    const mailer = await work.addCapability({ title: "Mailer", story: story.id });
    const contract = await work.addContract({ title: "Rejects a bad email", capability: form.id });
    const dropped = await work.addCapability({ title: "SMS sender", story: story.id });
    await records.retire(dropped.id, "email only, for now");
    const before = await transactions.history();

    const link = { title: "Confirmation link", story: story.id };
    const refused: [attempt: () => Promise<unknown>, id: string, found?: RecordType][] = [
      [() => work.addCapability({ ...link, dependsOn: [NO_CAPABILITY] }), NO_CAPABILITY],
      [() => work.addCapability({ ...link, dependsOn: [form.id, NO_CAPABILITY, mailer.id] }), NO_CAPABILITY],
      [() => work.addCapability({ ...link, dependsOn: [dropped.id] }), dropped.id],
      [() => work.addCapability({ ...link, dependsOn: [form.id, form.id.toUpperCase()] }), form.id.toUpperCase()],
      [() => work.addCapability({ ...link, dependsOn: [story.id] }), story.id, "story"],
      [() => work.addCapability({ ...link, dependsOn: [mailer.id, contract.id] }), contract.id, "contract"],
      [() => work.editCapability(form.id, { dependsOn: [NO_CAPABILITY] }), NO_CAPABILITY],
      [() => work.editCapability(form.id, { dependsOn: [mailer.id, dropped.id] }), dropped.id],
      [() => work.editCapability(form.id, { title: "Signup form", dependsOn: [story.id] }), story.id, "story"],
    ];
    for (const [attempt, id, found] of refused) {
      await assert.rejects(attempt(), missingReference("dependsOn", id, found));
    }
    for (const bad of UNSTORABLE) {
      await assert.rejects(work.addCapability({ ...link, dependsOn: [form.id, bad] }), schemaError("capability", ["dependsOn"]));
      await assert.rejects(work.editCapability(form.id, { dependsOn: [bad] }), schemaError("capability", ["dependsOn"]));
    }
    assert.deepEqual(await transactions.history(), before, "none of them wrote anything");
    assert.deepEqual(await transactions.get(form.id), form, "the edited capability is unchanged");

    const linked = await work.addCapability({ ...link, dependsOn: [form.id, mailer.id] });
    assert.deepEqual(new Set(linked.fields.dependsOn), new Set([form.id, mailer.id]));
    assert.deepEqual((await transactions.get(linked.id))?.fields, { ...link, title: "3 · Confirmation link", dependsOn: [], proposed: true });
    const none = await work.addCapability({ title: "Welcome email", story: story.id, dependsOn: [] });
    await assertCreated(transactions, none, "capability", { title: "4 · Welcome email", story: story.id, dependsOn: [], proposed: true });
    const edited = await work.editCapability(form.id, { dependsOn: [mailer.id] });
    assert.deepEqual(edited?.fields, { title: "1 · Email form", story: story.id, proposed: true, dependsOn: [mailer.id] });
    const tree = await work.projectTree();
    assert.deepEqual(
      Object.fromEntries(tree.stories.flatMap((node) => node.capabilities.map(({ id, dependsOn }) => [id, new Set(dependsOn)]))),
      { [form.id]: new Set([mailer.id]), [mailer.id]: new Set(), [linked.id]: new Set([form.id, mailer.id]), [none.id]: new Set() },
    );
  }));

  test("4.5 a dependency loop between capabilities, A → B → A or longer, is refused and nothing is written", () => withLibrary(backend, async ({ work, records, transactions }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const add = (title: string, dependsOn?: string[]) =>
      work.addCapability({ title, story: story.id, ...(dependsOn === undefined ? {} : { dependsOn }) });

    const a = await add("A");
    const b = await add("B", [a.id]);
    const a2 = await add("A2");
    const c2 = await add("C2", [a2.id]);
    const b2 = await add("B2", [c2.id]);
    const deadEnd = await add("Dead end");
    const before = await transactions.history();

    const loops: [attempt: () => Promise<unknown>, path: string[]][] = [
      [() => work.editCapability(a.id, { dependsOn: [b.id] }), [a.id, b.id, a.id]],
      [() => work.editCapability(a.id, { dependsOn: [a.id] }), [a.id, a.id]],
      [() => work.editCapability(a2.id, { dependsOn: [b2.id] }), [a2.id, b2.id, c2.id, a2.id]],
      [() => work.editCapability(a2.id, { title: "A2, renamed", dependsOn: [deadEnd.id, b.id, b2.id] }), [a2.id, b2.id, c2.id, a2.id]],
      [() => work.editCapability(c2.id, { dependsOn: [a2.id, b2.id] }, { read: { dependsOn: [a2.id] } }), [c2.id, b2.id, c2.id]],
    ];
    for (const [attempt, path] of loops) {
      await assert.rejects(attempt(), dependencyLoop(path));
    }
    assert.deepEqual(await transactions.history(), before, "none of them wrote anything");
    for (const record of [a, b, a2, b2, c2, deadEnd]) {
      assert.deepEqual(await work.dependsOn(record.id), record.fields.dependsOn ?? [], `${record.fields.title} is unchanged`);
    }

    const x = await add("X");
    const y = await add("Y", [x.id]);
    const z = await add("Z", [x.id]);
    const w = await add("W");
    assert.deepEqual(new Set((await work.editCapability(w.id, { dependsOn: [y.id, z.id] }))?.fields.dependsOn), new Set([y.id, z.id]));
    assert.deepEqual((await work.editCapability(x.id, { dependsOn: [deadEnd.id] }))?.fields.dependsOn, [deadEnd.id]);
    assert.equal((await work.editCapability(c2.id, { title: "C2, renamed" }))?.fields.title, "C2, renamed");
    assert.deepEqual((await work.editCapability(b.id, { dependsOn: [] }, { read: { dependsOn: [a.id] } }))?.fields.dependsOn, []);
    assert.deepEqual((await work.editCapability(a.id, { dependsOn: [b.id] }))?.fields.dependsOn, [b.id]);

    const l1 = await add("L1");
    const l2 = await add("L2", [l1.id]);
    await records.edit(l1.id, { dependsOn: [l2.id] });
    const into = await add("Into");
    assert.deepEqual((await work.editCapability(into.id, { dependsOn: [l1.id] }))?.fields.dependsOn, [l1.id]);
    await assert.rejects(work.editCapability(l1.id, { dependsOn: [into.id] }, { read: { dependsOn: [l2.id] } }), dependencyLoop([l1.id, into.id, l1.id]));
    assert.deepEqual((await work.editCapability(l2.id, { dependsOn: [] }, { read: { dependsOn: [l1.id] } }))?.fields.dependsOn, []);

    const p = await add("P");
    const q = await add("Q");
    await Promise.all(Array.from({ length: 8 }, () => transactions.get("warm-up")));
    const raceStart = await transactions.history();
    const [first, second] = await Promise.allSettled([
      work.editCapability(p.id, { dependsOn: [q.id] }),
      work.editCapability(q.id, { dependsOn: [p.id] }),
    ]);
    const dependsOn = async (id: string) => await work.dependsOn(id);
    const stored = [await dependsOn(p.id), await dependsOn(q.id)];
    assert.ok(!isDeepStrictEqual(stored, [[q.id], [p.id]]), "no loop was stored: P → Q and Q → P were both written");
    if (first.status === "fulfilled") {
      assert.equal(second.status, "rejected", "both edits were written");
      dependencyLoop([q.id, p.id, q.id])(second.status === "rejected" ? second.reason : undefined);
      assert.deepEqual(stored, [[q.id], []]);
    } else {
      assert.equal(second.status, "fulfilled", `both edits were refused: ${String(first.reason)}`);
      dependencyLoop([p.id, q.id, p.id])(first.reason);
      assert.deepEqual(stored, [[], [p.id]]);
    }
    assert.equal((await transactions.history()).length, raceStart.length + 1, "one edit was written, and only one");
  }));

  test("4.6 a capability is born proposed; the agent switches the flag off, and back on, with its writer in history; one written before the flag reads proposed", () => withLibrary(backend, async ({ work, records, transactions }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const capability = await work.addCapability({ title: "Email form", story: story.id });
    const contract = await work.addContract({ title: "Rejects a bad email", capability: capability.id });
    assert.equal(capability.fields.proposed, true, "born proposed");

    assert.equal((await work.setProposed(capability.id, false, { actor: "agent-a" }))?.fields.proposed, false);
    assert.equal(((await records.get(capability.id))?.fields as { proposed?: boolean } | undefined)?.proposed, false, "stored");
    assert.equal((await transactions.history({ id: capability.id })).at(-1)?.actor, "agent-a", "with its writer");
    assert.equal((await work.setProposed(capability.id, true))?.fields.proposed, true, "and back on");

    const before = await transactions.history();
    assert.equal(await work.setProposed(contract.id, false), null, "only a capability has the flag");
    assert.equal(await work.setProposed("capability_000000000000", false), null);
    assert.deepEqual(await transactions.history(), before, "nothing written");

    await transactions.save({ id: "capability-old", type: "capability", version: 1, fields: { title: "Old one", story: story.id } });
    assert.equal(((await records.get("capability-old"))?.fields as { proposed?: boolean } | undefined)?.proposed, true, "a capability written before the flag reads proposed");
  }));

  test("4.52 a capability names a parent capability of its own story at any depth and keeps the story's next plain number; the tree carries its parent, a parent cleared makes it a top capability again, and a parent that is no live capability of its story, itself or one inside it is refused, as is moving to another story a capability with a parent or with capabilities inside it, with nothing written", () => withLibrary(backend, async ({ work, records, transactions }) => {
    const story = await work.addStory({ title: "Host keeps running" });
    const behind = { levels: ["packages/host/src/watch"] };
    const watch = await work.addCapability({ title: "Watching the host", story: story.id });
    const restart = await work.addCapability({ title: "Restarting it", story: story.id, parent: watch.id }, behind);
    assert.deepEqual([restart.fields.title, restart.fields.parent], ["2 · Restarting it", watch.id], "a child takes the story's next plain number");
    const backoff = await work.addCapability({ title: "Backing off", story: story.id, parent: restart.id }, { levels: ["packages/host/src/watch/restart"] });
    assert.deepEqual([backoff.fields.title, backoff.fields.parent], ["3 · Backing off", restart.id], "a grandchild under a child");
    const logs = await work.addCapability({ title: "Reading the logs", story: story.id });
    assert.equal((await work.editCapability(logs.id, { parent: watch.id }, behind))?.fields.parent, watch.id, "an edit sets a parent");

    const nodes = async () => (await work.projectTree()).stories[0]!.capabilities.map((node) => ({ id: node.id, title: node.title, ...("parent" in node ? { parent: node.parent } : {}) })).sort((a, b) => a.title.localeCompare(b.title));
    assert.deepEqual(await nodes(), [
      { id: watch.id, title: "1 · Watching the host" },
      { id: restart.id, title: "2 · Restarting it", parent: watch.id },
      { id: backoff.id, title: "3 · Backing off", parent: restart.id },
      { id: logs.id, title: "4 · Reading the logs", parent: watch.id },
    ], "the tree carries each parent, and none on a top capability");

    const cleared = await work.editCapability(logs.id, { parent: undefined });
    assert.equal(cleared !== null && "parent" in cleared.fields, false, "a parent cleared, with no levels given, leaves a top capability");
    assert.deepEqual((await nodes()).find(({ id }) => id === logs.id), { id: logs.id, title: "4 · Reading the logs" });

    const elsewhere = await work.addStory({ title: "Host reports" });
    const foreign = await work.addCapability({ title: "Paging the owner", story: elsewhere.id });
    const gone = await work.addCapability({ title: "Rotating the logs", story: story.id });
    await records.retire(gone.id, "dropped");
    const before = await transactions.history();
    for (const [attempt, why] of [
      [() => work.addCapability({ title: "Orphan", story: story.id, parent: NO_CAPABILITY }, behind), "no capability"],
      [() => work.addCapability({ title: "Orphan", story: story.id, parent: gone.id }, behind), "a retired capability"],
      [() => work.addCapability({ title: "Orphan", story: story.id, parent: story.id }, behind), "a story"],
      [() => work.addCapability({ title: "Orphan", story: story.id, parent: foreign.id }, behind), "another story's capability"],
      [() => work.editCapability(logs.id, { parent: foreign.id }, behind), "another story's capability, on edit"],
      [() => work.editCapability(watch.id, { parent: watch.id }, behind), "itself"],
      [() => work.editCapability(watch.id, { parent: restart.id }, behind), "its child"],
      [() => work.editCapability(watch.id, { parent: backoff.id }, behind), "its grandchild"],
      [() => work.editCapability(restart.id, { story: elsewhere.id }), "a capability with a parent moved to another story"],
      [() => work.editCapability(watch.id, { story: elsewhere.id }), "a capability with capabilities inside it moved to another story"],
    ] as const) await assert.rejects(attempt(), schemaError("capability", ["parent"]), why);
    assert.deepEqual(await transactions.history(), before, "nothing was written");
  }));

  test("4.53 a child capability planned or corrected with no folder with its own entry file or nested package behind its parent is refused, naming the parent and why; nothing is written", () => withLibrary(backend, async ({ work, transactions }) => {
    const story = await work.addStory({ title: "Host keeps running" });
    const watch = await work.addCapability({ title: "Watching the host", story: story.id });
    const logs = await work.addCapability({ title: "Reading the logs", story: story.id });
    const before = await transactions.history();
    for (const [attempt, why] of [
      [() => work.addCapability({ title: "Restarting it", story: story.id, parent: watch.id }), "planned with no levels"],
      [() => work.addCapability({ title: "Restarting it", story: story.id, parent: watch.id }, { levels: [] }), "planned with none"],
      [() => work.editCapability(logs.id, { parent: watch.id }), "corrected with no levels"],
      [() => work.editCapability(logs.id, { parent: watch.id }, { levels: [] }), "corrected with none"],
    ] as const) {
      await assert.rejects(attempt(), (error: unknown) => {
        schemaError("capability", ["parent"])(error);
        const message = (error as Error).message;
        assert.ok(message.includes(watch.id), `the problem names the parent: ${message}`);
        for (const said of ["entry file", "index.ts", "index.js", "__init__.py", "nested package"]) assert.ok(message.includes(said), `the problem says why, naming ${said}: ${message}`);
        return true;
      }, why);
    }
    assert.deepEqual(await transactions.history(), before, "nothing was written");
  }));
});

async function planNested({ work, transactions }: Library) {
  assert.deepEqual(await work.projectTree(), { stories: [], arcs: [] }, "an empty plan");

  const story = await work.addStory({ title: "Visitor can sign up", description: "By email, with a confirmation link" });
  await assertCreated(transactions, story, "story", { title: "Visitor can sign up", description: "By email, with a confirmation link" });
  const capability = await work.addCapability({ title: "Email form", story: story.id });
  await assertCreated(transactions, capability, "capability", { title: "1 · Email form", story: story.id, proposed: true });
  const contract = await work.addContract({ title: "Rejects a bad email", capability: capability.id });
  await assertCreated(transactions, contract, "contract", { title: "1.1 · Rejects a bad email", capability: capability.id });

  const signUp = {
    id: story.id,
    title: "Visitor can sign up",
    description: "By email, with a confirmation link",
    capabilities: [
      { id: capability.id, title: "1 · Email form", dependsOn: [], proposed: true, contracts: [{ id: contract.id, title: "1.1 · Rejects a bad email" }] },
    ],
  };
  assert.deepEqual(
    await work.projectTree(),
    { stories: [signUp], arcs: [] },
    "the story holds its capability, which holds its contract; a description appears only where there is one",
  );
  return { story, capability, contract, signUp };
}

type Nested = Awaited<ReturnType<typeof planNested>>;

async function refuseGivenIds({ work, transactions }: Library, { story, capability, contract }: Nested): Promise<void> {
  const before = await transactions.history();
  await assert.rejects(work.addStory(untyped({ id: story.id, title: "Replaced?" })), schemaError("story", ["id"]));
  await assert.rejects(
    work.addCapability(untyped({ id: capability.id, title: "Replaced?", story: story.id })),
    schemaError("capability", ["id"]),
  );
  await assert.rejects(
    work.addContract(untyped({ id: contract.id, title: "Replaced?", capability: capability.id })),
    schemaError("contract", ["id"]),
  );
  assert.deepEqual(await transactions.history(), before, "nothing was written");
  await laterThan(contract);
}

async function planInCreationOrder({ work, records }: Library, signUp: Nested["signUp"]) {
  const stories = await createInOrder(3, (n) => work.addStory({ title: `Story ${n}` }));
  const planned = at(stories, 0);
  const tried = at(stories, 1);
  const capabilities = await createInOrder(3, (n) => work.addCapability({ title: `Capability ${n}`, story: planned.id }));
  const first = at(capabilities, 0);
  const contracts = await createInOrder(3, (n) => work.addContract({ title: `Contract ${n}`, capability: first.id }));
  const link = await work.addCapability({
    title: "Confirmation link",
    story: tried.id,
    description: "Sent once the form is valid",
    dependsOn: [at(capabilities, 2).id, first.id],
  });
  await laterThan(link);
  const expiry = await work.addContract({ title: "The link expires", capability: link.id, description: "After 24 hours" });
  await laterThan(expiry);
  const late = await work.addCapability({ title: "Late capability", story: planned.id });
  await records.create("definition", { term: "Delivery", meaning: "Not part of the plan", links: [planned.id] });
  await records.create("health", { node: expiry.id, column: "reported", state: "passing" });

  const leaf = (record: SchemaRecord<"capability">) => ({ id: record.id, title: record.fields.title, dependsOn: [], proposed: true, contracts: [] });
  const firstNode = {
    id: first.id,
    title: first.fields.title,
    dependsOn: [],
    proposed: true,
    contracts: contracts.map((record) => ({ id: record.id, title: record.fields.title })),
  };
  const linkNode = {
    id: link.id,
    title: link.fields.title,
    description: "Sent once the form is valid",
    dependsOn: [at(capabilities, 2).id, first.id],
    proposed: true,
    contracts: [{ id: expiry.id, title: expiry.fields.title, description: "After 24 hours" }],
  };
  const others = stories.slice(2).map((record) => ({ id: record.id, title: record.fields.title, capabilities: [] }));
  assert.deepEqual(
    await work.projectTree(),
    {
      stories: [
        signUp,
        { id: planned.id, title: "Story 0", capabilities: [firstNode, ...capabilities.slice(1).map(leaf), leaf(late)] },
        { id: tried.id, title: "Story 1", capabilities: [linkNode] },
        ...others,
      ],
      arcs: [],
    },
    "every child under its own parent, in creation order at every level",
  );
  return { planned, tried, capabilities, contracts, late, leaf, firstNode, linkNode, others };
}

async function moveAndRetire(
  { work, records }: Library,
  signUp: Nested["signUp"],
  { planned, tried, capabilities, contracts, late, leaf, firstNode, linkNode, others }: Awaited<ReturnType<typeof planInCreationOrder>>,
): Promise<void> {
  const moved = at(capabilities, 1);
  await work.editCapability(moved.id, { story: tried.id });
  const dropped = at(contracts, 1);
  await records.retire(dropped.id, "covered by contract 0");
  assert.deepEqual(await work.projectTree(), {
    stories: [
      signUp,
      {
        id: planned.id,
        title: "Story 0",
        capabilities: [
          { ...firstNode, contracts: firstNode.contracts.filter((node) => node.id !== dropped.id) },
          ...capabilities.slice(2).map(leaf),
          leaf(late),
        ],
      },
      { id: tried.id, title: "Story 1", capabilities: [leaf(moved), linkNode] },
      ...others,
    ],
    arcs: [],
  });
}
