import assert from "node:assert/strict";
import { test } from "node:test";

import { connect, LIBRARY_SCHEMA } from "../../project/index.js";
import { MemoryTransactions, MissingReferenceError, SchemaError, SchemaRecords, type SchemaRecord, type Transactions } from "../../records/index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { WorkModel } from "../../map/index.js";
import { WorkInFlight } from "../index.js";

interface Instance {
  readonly work: WorkModel;
  readonly flight: WorkInFlight;
  readonly records: SchemaRecords;
}

interface Library extends Instance {
  readonly transactions: Transactions;
  another(): Promise<Instance>;
  cleanup(): Promise<void>;
}

interface Backend {
  readonly label: string;
  open(): Promise<Library>;
}

const memory: Backend = {
  label: "memory",
  async open() {
    const transactions = new MemoryTransactions();
    const instance = (): Instance => {
      const records = new SchemaRecords(transactions, LIBRARY_SCHEMA);
      const work = new WorkModel(records);
      return { work, flight: new WorkInFlight(records, work), records };
    };
    return { ...instance(), transactions, another: async () => instance(), cleanup: async () => {} };
  },
};

const postgres: Backend = {
  label: "postgres",
  async open() {
    const name = uniqueProjectName();
    const connections: Awaited<ReturnType<typeof connect>>[] = [];
    const open = async () => {
      const storytree = await connect({ url: testServerUrl() });
      connections.push(storytree);
      return storytree.openProject(name);
    };
    const cleanup = async (): Promise<void> => {
      try {
        await Promise.all(connections.map((storytree) => storytree.close()));
      } finally {
        await dropTestDatabases([`storytree_${name}`]);
      }
    };
    try {
      const project = await open();
      const another = async (): Promise<Instance> => {
        const { work, flight, records } = await open();
        return { work, flight, records };
      };
      return { work: project.work, flight: project.flight, records: project.records, transactions: project.transactions, another, cleanup };
    } catch (error) {
      await cleanup();
      throw error;
    }
  },
};

const ARC = { title: "Launch v1", intent: "Ship sign-up", endState: "Visitors can sign up" };
const WORK = { title: "Email form", objective: "Build the form", body: "Form, then its checks." };

async function onList(records: SchemaRecords, increment: string): Promise<[string, unknown][]> {
  const pending = ((await records.get(increment)) as SchemaRecord<"increment">).fields.pending ?? [];
  return byRecord(pending.map((change) => [change.record, "after" in change ? change.after : change.retire]));
}

function byRecord(pairs: [string, unknown][]): [string, unknown][] {
  return pairs.sort(([one], [two]) => one.localeCompare(two));
}

async function titleOf(records: SchemaRecords, capability: string): Promise<string> {
  return ((await records.get(capability)) as SchemaRecord<"capability">).fields.title;
}

function holding(work: WorkModel, capability: string): { readonly held: WorkModel; readonly reached: Promise<void>; release(): void } {
  let reach!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolve) => (reach = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  const held = Object.create(work) as WorkModel;
  held.editCapability = async (...given: Parameters<WorkModel["editCapability"]>) => {
    if (given[0] === capability) {
      reach();
      await released;
    }
    return work.editCapability(...given);
  };
  return { held, reached, release };
}

async function held(library: Library, titles: readonly string[]) {
  const { work, flight } = library;
  const arc = await flight.createArc(ARC);
  const story = await work.addStory({ title: "Visitor can sign up" });
  const capabilities: string[] = [];
  for (const title of titles) capabilities.push((await work.addCapability({ title, story: story.id })).id);
  const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
  await flight.advanceIncrement(increment.id, "active");
  return { arc: arc.id, increment: increment.id, capabilities };
}

for (const backend of [memory, postgres]) {
  const contract = (number: string, title: string, body: (library: Library) => Promise<void>): void => {
    test(`${number} [${backend.label}] ${title}`, async () => {
      const library = await backend.open();
      try {
        await body(library);
      } finally {
        await library.cleanup();
      }
    });
  };
  contract("10.54", "an active increment takes a pending change to a story, capability or contract it did not plan, leaving the live record alone; a second change merges; one another open increment holds is refused naming it", async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "Email form", story: story.id });
    const promise = await work.addContract({ title: "Accepts a valid address", capability: form.id });
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    const other = await flight.addIncrement({ arc: arc.id, ...WORK });
    const latest = async (id: string) => (await transactions.history({ id, newest: 1 }))[0]!.seq;

    const unchanged = await transactions.history();
    await assert.rejects(flight.pendChange(increment.id, { record: form.id, fields: { title: "Sign-up form" } }), RangeError, "a proposal takes none");
    await flight.advanceIncrement(increment.id, "active");
    const planned = await work.addCapability({ title: "Confirmation link", story: story.id });
    const claimed = await transactions.history();
    assert.deepEqual(await flight.pendChange(increment.id, { record: planned.id, fields: { title: "Link" } }), { plannedHere: true }, "one it planned is edited live");
    await assert.rejects(flight.pendChange(increment.id, { record: arc.id, retire: "gone" }), (error: unknown) => error instanceof MissingReferenceError && error.field === "record");
    await assert.rejects(flight.pendChange(increment.id, { record: story.id, fields: { titel: "x" } as never }), SchemaError);
    await assert.rejects(flight.pendChange(increment.id, { record: form.id, fields: { story: "story_000000000000" } }), MissingReferenceError);
    await assert.rejects(flight.pendChange(increment.id, { record: promise.id, fields: { edge: "edge_000000000000" } }), (error: unknown) => error instanceof MissingReferenceError && error.field === "edge", "a move onto an edge names a live one");
    assert.deepEqual(await transactions.history(), claimed, "nothing was written");
    assert.ok(unchanged.length < claimed.length);

    const base = await latest(form.id);
    const first = await flight.pendChange(increment.id, { record: form.id, fields: { title: "Sign-up form", description: "Where they type it" } });
    assert.deepEqual(first, { pending: { record: form.id, type: "capability", base, before: { title: form.fields.title, description: null }, after: { title: "Sign-up form", description: "Where they type it" } } });
    assert.deepEqual(await records.get(form.id), form, "the live record is left alone");
    await work.editCapability(form.id, { description: "Typed by hand" });
    await flight.pendChange(increment.id, { record: form.id, fields: { title: "Address form" } });
    await flight.pendChange(increment.id, { record: promise.id, retire: "overtaken by the address form" });
    await assert.rejects(flight.pendChange(increment.id, { record: promise.id, fields: { title: "x" } }), RangeError, "an edit after a pending retirement");
    assert.deepEqual(((await records.get(increment.id)) as SchemaRecord<"increment"> | null)?.fields.pending, [
      { record: form.id, type: "capability", base, before: { title: form.fields.title, description: null }, after: { title: "Address form", description: "Where they type it" } },
      { record: promise.id, type: "contract", base: await latest(promise.id), retire: "overtaken by the address form" },
    ], "merged: the first base and before stay");

    await flight.advanceIncrement(other.id, "active");
    const held = await transactions.history();
    await assert.rejects(flight.pendChange(other.id, { record: form.id, retire: "unwanted" }), (error: unknown) => error instanceof RangeError && error.message.includes(increment.id));
    assert.deepEqual(await transactions.history(), held, "nothing was written");
    assert.equal(await flight.pendChange("increment_000000000000", { record: form.id, retire: "x" }), null);
  });

  contract("10.55", "an increment's branch reads the plan with its pending changes laid over, every other reader the live plan; a pending change whose record has changed since it was read is named stale with the entry that moved it", async ({ work, flight, transactions }) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const other = await work.addStory({ title: "Visitor can sign in" });
    const form = await work.addCapability({ title: "Email form", story: story.id, description: "Where they type it" });
    const link = await work.addCapability({ title: "Confirmation link", story: story.id });
    const promise = await work.addContract({ title: "Accepts a valid address", capability: form.id });
    const kept = await work.addContract({ title: "Rejects a bad address", capability: form.id });
    await work.setAnchor({ what: "a shop builder", audience: "small shops" });
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.advanceIncrement(increment.id, "active");
    const live = await work.projectTree();
    assert.deepEqual(await flight.withPending(increment.id, live), live, "none pending: the live plan, its anchor kept");
    assert.deepEqual(await flight.stalePending(increment.id), []);

    await flight.pendChange(increment.id, { record: form.id, fields: { title: "Address form", description: undefined, dependsOn: [link.id], story: other.id } });
    await flight.pendChange(increment.id, { record: promise.id, retire: "overtaken" });
    await flight.pendChange(increment.id, { record: kept.id, fields: { capability: link.id } });
    const branch = await flight.withPending(increment.id, live);
    const signUp = branch!.stories.find(({ id }) => id === story.id);
    const signIn = branch!.stories.find(({ id }) => id === other.id);
    assert.deepEqual(signUp!.capabilities.map(({ id, contracts }) => [id, contracts.map(({ id }) => id)]), [[link.id, [kept.id]]], "the form moved out; the kept contract moved to the link");
    assert.deepEqual(signIn!.capabilities.map(({ id, title, description, dependsOn, contracts }) => ({ id, title, description, dependsOn, contracts })), [
      { id: form.id, title: "Address form", description: undefined, dependsOn: [link.id], contracts: [] },
    ], "edited, its description dropped, and its retired contract gone");
    assert.deepEqual(await work.projectTree(), live, "every other reader reads the live plan");
    assert.equal(await flight.withPending("increment_000000000000", live), null);

    assert.deepEqual(await flight.stalePending(increment.id), [], "nothing has moved since");
    const base = (await transactions.history({ id: promise.id, newest: 1 }))[0]!.seq;
    await work.editContract(promise.id, { description: "Typed by another session" }, { actor: "session:other" });
    const moved = (await transactions.history({ id: promise.id, newest: 1 }))[0]!;
    assert.deepEqual(await flight.stalePending(increment.id), [
      { record: promise.id, type: "contract", base, moved: { seq: moved.seq, action: "updated", at: moved.at, actor: "session:other" } },
    ]);
    assert.equal(await flight.stalePending("increment_000000000000"), null);
  });

  contract("10.55", "an increment's branch reads a pending parent and no longer reads a pending cleared one, while the live plan keeps its own nesting", async ({ work, flight }) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "Email form", story: story.id });
    const receipts = await work.addCapability({ title: "Receipts", story: story.id });
    const labels = await work.addCapability({ title: "Labels", story: story.id });
    const options = { actor: "session:lane", levels: ["packages/sign-up/src/form"] };
    await work.editCapability(labels.id, { parent: form.id }, options);
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.advanceIncrement(increment.id, "active");
    const live = await work.projectTree();

    await flight.pendChange(increment.id, { record: receipts.id, fields: { parent: form.id } }, options);
    await flight.pendChange(increment.id, { record: labels.id, fields: { parent: undefined } });
    const branch = await flight.withPending(increment.id, live);
    const nesting = Object.fromEntries(branch!.stories[0]!.capabilities.map((capability) => [capability.id, "parent" in capability ? capability.parent : "top"]));
    assert.deepEqual(nesting, { [form.id]: "top", [receipts.id]: form.id, [labels.id]: "top" });
    assert.deepEqual(await work.projectTree(), live, "every other reader reads the live nesting");
  });

  contract("10.56", "pending changes apply through the editors when the increment lands, marked with the pull request; stale or refused ones are parked as residue on its arc; applying again applies nothing twice", async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "1 · Email form", story: story.id });
    const link = await work.addCapability({ title: "2 · Confirmation link", story: story.id });
    const promise = await work.addContract({ title: "1.1 · Accepts a valid address", capability: form.id });
    const renumbered = await work.addContract({ title: "1.2 · Rejects a bad address", capability: form.id });
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.advanceIncrement(increment.id, "active");
    await flight.pendChange(increment.id, { record: form.id, fields: { title: "1 · Address form", description: "Where they type it" } });
    await flight.pendChange(increment.id, { record: promise.id, retire: "overtaken by the address form" });
    await flight.pendChange(increment.id, { record: link.id, fields: { title: "2 · Link" } });
    await flight.pendChange(increment.id, { record: renumbered.id, fields: { title: "1.3 · Rejects a bad address" } });
    await work.editCapability(link.id, { title: "2 · Emailed link" }, { actor: "session:other" });
    const movedLink = (await transactions.history({ id: link.id, newest: 1 }))[0]!;
    await work.addContract({ title: "1.3 · Planned by another session", capability: form.id });

    const result = await flight.applyPending(increment.id, "#41");
    const edited = (await records.get(form.id)) as SchemaRecord<"capability">;
    assert.deepEqual([edited.fields.title, edited.fields.description], ["1 · Address form", "Where they type it"]);
    assert.equal((await transactions.history({ id: form.id, newest: 1 }))[0]!.reason, `applied at the merge of PR #41 (${increment.id})`);
    assert.equal(await records.get(promise.id), null, "the retirement applied");
    assert.equal(((await records.get(link.id)) as SchemaRecord<"capability">).fields.title, "2 · Emailed link", "a stale change is not applied");
    assert.equal(((await records.get(renumbered.id)) as SchemaRecord<"contract">).fields.title, "1.2 · Rejects a bad address", "a change the editor refuses is not applied");
    assert.deepEqual(result?.applied, [form.id, promise.id]);
    assert.deepEqual(result?.residue?.changes.map(({ record }) => record), [link.id, renumbered.id]);
    const residue = (await records.get(result!.residue!.increment)) as SchemaRecord<"increment">;
    assert.deepEqual([residue.fields.arc, residue.fields.status], [arc.id, "proposal"]);
    assert.ok(residue.fields.body.includes(link.id) && residue.fields.body.includes(`#${movedLink.seq}`), "names the record and the history entry that moved it");
    assert.ok(residue.fields.body.includes(renumbered.id) && residue.fields.body.includes("1.3"), "names the refused record and why");
    assert.equal(((await records.get(increment.id)) as SchemaRecord<"increment">).fields.pending, undefined, "nothing is left pending");
    assert.match((await transactions.history({ id: increment.id, newest: 1 }))[0]!.reason ?? "", new RegExp(`: 2 applied, 2 queued as residue on ${result!.residue!.increment}$`), "the landing summary says the refused changes are queued as residue");

    const settled = await transactions.history();
    assert.deepEqual(await flight.applyPending(increment.id, "#41"), { applied: [] });
    assert.deepEqual(await transactions.history(), settled, "nothing is applied twice");
    assert.equal(await flight.applyPending("increment_000000000000", "#41"), null);
  });

  contract("10.56", "a landed close applies the pending changes first; a change already applied under the same mark, as after a crash part-way, counts as applied, not stale", async ({ work, flight, records }) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "Email form", story: story.id });
    const link = await work.addCapability({ title: "Confirmation link", story: story.id });
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.advanceIncrement(increment.id, "active");
    await flight.pendChange(increment.id, { record: form.id, fields: { title: "Address form" } });
    await flight.pendChange(increment.id, { record: link.id, fields: { title: "Link" } });
    await records.edit(form.id, { title: "Address form" }, { reason: `applied at the merge of PR #9 (${increment.id})` });

    const closed = await flight.closeIncrement(increment.id, { pr: "#9", disposition: "landed" });
    assert.equal(closed?.fields.status, "closed");
    assert.equal(closed?.fields.pending, undefined);
    assert.equal(((await records.get(link.id)) as SchemaRecord<"capability">).fields.title, "Link");
    assert.equal((await flight.arcView(arc.id))?.increments.length, 1, "no residue: the half-applied change was already applied");
  });

  contract("10.56", "an increment closed landed with no pull request (a factory increment) applies its pending change, the history entry marked with its landing, leaving nothing pending", async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "Email form", story: story.id });
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.advanceIncrement(increment.id, "active");
    await flight.pendChange(increment.id, { record: form.id, fields: { title: "Address form" } });

    const closed = await flight.closeIncrement(increment.id, { disposition: "landed", note: "landed in the factory" });
    assert.equal(closed?.fields.status, "closed");
    assert.equal(closed?.fields.pending, undefined, "nothing stays pending");
    assert.equal(((await records.get(form.id)) as SchemaRecord<"capability">).fields.title, "Address form", "the live record is edited");
    assert.equal((await transactions.history({ id: form.id, newest: 1 }))[0]!.reason, `applied at the landing of ${increment.id}`);
  });

  contract("10.56", "a second change pended to a record on top of the increment's own earlier apply applies at the next merge, not counted applied while the record stays as it was", async ({ work, flight, records }) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "1 · Email form", story: story.id });
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.advanceIncrement(increment.id, "active");
    await flight.pendChange(increment.id, { record: form.id, fields: { title: "1 · Address form" } });
    assert.deepEqual(await flight.applyPending(increment.id, "#145"), { applied: [form.id] });

    await flight.pendChange(increment.id, { record: form.id, fields: { title: "1 · Address and name form" } });
    assert.deepEqual(await flight.stalePending(increment.id), [], "pended on the live record: not stale");
    assert.deepEqual(await flight.applyPending(increment.id, "#184"), { applied: [form.id] });
    assert.equal(((await records.get(form.id)) as SchemaRecord<"capability">).fields.title, "1 · Address and name form", "the second change applied");
  });

  contract("10.60", "an apply cut off part-way, as a hook's deadline cuts it, leaves pending only the changes it had not applied; the gate reads none it applied as stale, and the next apply finishes the rest", async ({ work, flight, records }) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "1 · Email form", story: story.id });
    const link = await work.addCapability({ title: "2 · Confirmation link", story: story.id });
    const code = await work.addCapability({ title: "3 · Confirmation code", story: story.id });
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.advanceIncrement(increment.id, "active");
    for (const [id, title] of [[form.id, "1 · Address form"], [link.id, "2 · Link"], [code.id, "3 · Code"]] as const) {
      await flight.pendChange(increment.id, { record: id, fields: { title } });
    }
    let reached!: () => void;
    const cut = new Promise<void>((resolve) => (reached = resolve));
    const cutWork = Object.create(work) as WorkModel;
    cutWork.editCapability = (async (id: string, ...rest: Parameters<WorkModel["editCapability"]> extends [string, ...infer R] ? R : never) => {
      if (id !== link.id) return work.editCapability(id, ...rest);
      reached();
      return new Promise(() => {});
    }) as WorkModel["editCapability"];
    void new WorkInFlight(records, cutWork).applyPending(increment.id, "#145");
    await cut;

    const left = ((await records.get(increment.id)) as SchemaRecord<"increment">).fields.pending?.map(({ record }) => record);
    assert.deepEqual(left, [link.id, code.id], "what it applied no longer reads pending");
    assert.deepEqual(await flight.stalePending(increment.id), [], "the gate finds nothing stale");

    await records.edit(link.id, { title: "2 · Link" }, { reason: `applied at the merge of PR #145 (${increment.id})` });
    assert.deepEqual(await flight.stalePending(increment.id), [], "applied by its own increment: not stale");

    const rest = await flight.applyPending(increment.id, "#151");
    assert.deepEqual(rest, { applied: [link.id, code.id] });
    assert.equal(((await records.get(code.id)) as SchemaRecord<"capability">).fields.title, "3 · Code");
    assert.equal(((await records.get(increment.id)) as SchemaRecord<"increment">).fields.pending, undefined, "nothing is left pending");
  });

  contract("10.56", "a live write since a pending edit was read stales it only when it moved a field the edit sets: marking the capability built leaves its pending description to apply at the landing", async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "Email form", story: story.id, description: "Where they type it" });
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.advanceIncrement(increment.id, "active");
    await flight.pendChange(increment.id, { record: form.id, fields: { description: "Where they type their address" } });
    await work.setProposed(form.id, false, { actor: "session:same" });
    assert.deepEqual(await flight.stalePending(increment.id), [], "the gate finds nothing stale");

    const result = await flight.applyPending(increment.id, "#7");
    const edited = (await records.get(form.id)) as SchemaRecord<"capability">;
    assert.deepEqual([edited.fields.description, edited.fields.proposed], ["Where they type their address", false], "the edit applied over the built flag, which it left alone");
    assert.deepEqual(result, { applied: [form.id] }, "no residue parked");

    const again = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.advanceIncrement(again.id, "active");
    await flight.pendChange(again.id, { record: form.id, fields: { description: "Typed here" } });
    await work.editCapability(form.id, { description: "Typed elsewhere" }, { actor: "session:other" });
    const moved = (await transactions.history({ id: form.id, newest: 1 }))[0]!;
    assert.deepEqual((await flight.stalePending(again.id))?.map(({ moved }) => moved.seq), [moved.seq], "a field the edit sets has moved: stale");
    assert.deepEqual((await flight.applyPending(again.id, "#8"))?.residue?.changes.map(({ record }) => record), [form.id]);
    assert.equal(((await records.get(form.id)) as SchemaRecord<"capability">).fields.description, "Typed elsewhere", "never applied over the newer value");
  });

  contract("4.53, 10.56", "a parent queued with no levels is refused, and one queued with levels is applied at a landing given none, as is a pending clear; a parent retired since it was queued, or one that now closes a loop, is parked as residue and not applied", async ({ work, flight, records }) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const add = async (title: string) => (await work.addCapability({ title, story: story.id })).id;
    const form = await add("Email form");
    const receipts = await add("Receipts");
    const labels = await add("Labels");
    const coupons = await add("Coupons");
    const hints = await add("Hints");
    const phone = await add("Phone");
    const dialling = await add("Dialling code");
    const options = { actor: "session:lane", levels: ["packages/sign-up/src/form"] };
    await work.editCapability(labels, { parent: form }, options);
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.advanceIncrement(increment.id, "active");
    await assert.rejects(flight.pendChange(increment.id, { record: receipts, fields: { parent: form } }), /has no folder with its own entry file/);
    await flight.pendChange(increment.id, { record: receipts, fields: { parent: form } }, options);
    await flight.pendChange(increment.id, { record: labels, fields: { parent: undefined } });
    await flight.pendChange(increment.id, { record: hints, fields: { parent: coupons } }, options);
    await flight.pendChange(increment.id, { record: phone, fields: { parent: dialling } }, options);
    await records.retire(coupons, "coupons are dropped");
    await work.editCapability(dialling, { parent: phone }, options);

    const result = await flight.applyPending(increment.id, "#41");
    const parentOf = async (id: string) => ((await records.get(id)) as SchemaRecord<"capability">).fields.parent ?? "top";
    assert.deepEqual(
      { applied: result?.applied, parents: [await parentOf(receipts), await parentOf(labels), await parentOf(hints), await parentOf(phone)] },
      { applied: [receipts, labels], parents: [form, "top", "top", "top"] },
      JSON.stringify(result?.residue?.changes),
    );
    const residue = result?.residue?.changes.map((change) => [change.record, change.why === "refused" ? change.refusal : change.why]) ?? [];
    assert.deepEqual(residue.map(([record]) => record), [hints, phone]);
    assert.match(residue[0]![1]!, /no live capability/);
    assert.match(residue[1]![1]!, /cannot sit inside itself/);
  });

  contract("10.57", "an increment closed failed or withdrawn drops its pending changes, its history saying so, and the live plan is left as it was", async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "Email form", story: story.id });
    for (const disposition of ["failed", "withdrawn"] as const) {
      const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
      await flight.advanceIncrement(increment.id, "active");
      await flight.pendChange(increment.id, { record: form.id, retire: "unwanted" });
      const closed = await flight.closeIncrement(increment.id, { note: "did not land", disposition });
      assert.equal(closed?.fields.pending, undefined);
      assert.match((await transactions.history({ id: increment.id, newest: 1 }))[0]!.reason ?? "", /dropped 1 pending plan change/);
      assert.deepEqual(await records.get(form.id), form, "the live plan is left as it was");
    }
  });

  contract("10.59", "an open increment drops one pending change by its record, with a reason, its history saying so and the live plan left as it was; a record it holds no change for, or a closed increment, is refused with nothing written", async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "Email form", story: story.id });
    const link = await work.addCapability({ title: "Confirmation link", story: story.id });
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.advanceIncrement(increment.id, "active");
    await flight.pendChange(increment.id, { record: form.id, fields: { title: "Address form" } });
    await flight.pendChange(increment.id, { record: link.id, retire: "unwanted" });

    const dropped = await flight.dropPending(increment.id, form.id, "overtaken by the plugin's own plan");
    assert.deepEqual(dropped?.fields.pending?.map(({ record }) => record), [link.id], "only that one is dropped");
    assert.match((await transactions.history({ id: increment.id, newest: 1 }))[0]!.reason ?? "", new RegExp(`dropped the pending change to capability ${form.id}: overtaken by the plugin's own plan`));
    assert.deepEqual(await records.get(form.id), form, "the live plan is left as it was");

    const before = await transactions.history();
    await assert.rejects(flight.dropPending(increment.id, form.id, "again"), (error: unknown) => error instanceof RangeError && error.message.includes(form.id), "no change left for it");
    await flight.dropPending(increment.id, link.id, "unwanted after all");
    assert.equal(((await records.get(increment.id)) as SchemaRecord<"increment">).fields.pending, undefined, "the last one leaves none");
    await flight.pendChange(increment.id, { record: link.id, retire: "unwanted" });
    await flight.closeIncrement(increment.id, { note: "landed elsewhere", disposition: "withdrawn" });
    const closed = await transactions.history();
    await assert.rejects(flight.dropPending(increment.id, link.id, "late"), RangeError, "a closed increment");
    assert.deepEqual(await transactions.history(), closed, "nothing was written");
    assert.ok(before.length < closed.length);
    assert.equal(await flight.dropPending("increment_000000000000", form.id, "x"), null);
  });

  contract("10.61", "a pending edit to a plugin's story, capability or contract is refused before it is staged, naming the plugin's plan file, with nothing written, while another story's record still pends", async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const plugin = await work.importPluginPlan("voice", {
      story: { title: "Voice" },
      capabilities: [{ title: "1 · The address", proposed: true, contracts: [{ title: "1.1 · A wrong path is answered 404" }] }],
    });
    const [address] = plugin.added.filter((id) => id.startsWith("capability_"));
    const [notFound] = plugin.added.filter((id) => id.startsWith("contract_"));
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.advanceIncrement(increment.id, "active");

    const before = await transactions.history();
    for (const [record, fields] of [[plugin.story, { description: "Talk by voice" }], [address!, { description: "Where it listens" }], [notFound!, { description: "A typo is answered 404" }]] as const) {
      await assert.rejects(flight.pendChange(increment.id, { record, fields }), (error: unknown) => error instanceof SchemaError && /voice's plan: edit plugins\/voice's plan file/.test(error.message), record);
    }
    assert.deepEqual(await transactions.history(), before, "nothing was written");
    assert.equal(((await records.get(increment.id)) as SchemaRecord<"increment">).fields.pending, undefined, "nothing is pending to drop at a close");

    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "Email form", story: story.id });
    const later = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.advanceIncrement(later.id, "active");
    assert.ok(await flight.pendChange(later.id, { record: form.id, fields: { description: "Where they type it" } }), "another story's record still pends");
  });

  contract("10.63", "an edge planned before an active increment takes a pending retirement or edit like a capability: the live edge stays until the landing, the branch's plan drops or shows it, and the landing applies it through the edge's editor", async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "Email form", story: story.id });
    const link = await work.addCapability({ title: "Confirmation link", story: story.id });
    const mail = await work.addCapability({ title: "Mailer", story: story.id });
    const sends = await work.addEdge({ from: link.id, to: form.id });
    const mails = await work.addEdge({ from: link.id, to: mail.id });
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.advanceIncrement(increment.id, "active");
    const live = await work.projectTree();

    const before = await transactions.history();
    await assert.rejects(flight.pendChange(increment.id, { record: mails.id, fields: { to: form.id } }), SchemaError, "an edge keeps its two capabilities");
    assert.deepEqual(await transactions.history(), before, "nothing was written");
    const base = (await transactions.history({ id: sends.id, newest: 1 }))[0]!.seq;
    assert.deepEqual(await flight.pendChange(increment.id, { record: sends.id, retire: "the link reads the form some other way" }), {
      pending: { record: sends.id, type: "edge", base, retire: "the link reads the form some other way" },
    });
    await flight.pendChange(increment.id, { record: mails.id, fields: { description: "Sent by the mailer" } });
    assert.deepEqual(await records.get(sends.id), sends, "the live edge stays");
    assert.deepEqual(new Set(await work.dependsOn(link.id)), new Set([form.id, mail.id]), "the live plan keeps the link");

    const branch = await flight.withPending(increment.id, live);
    const signUp = branch!.stories.find(({ id }) => id === story.id)!;
    assert.deepEqual(signUp.edges?.map(({ id, description }) => [id, description]), [[mails.id, "Sent by the mailer"]], "the branch drops the retired edge and shows the edit");
    assert.deepEqual(signUp.capabilities.find(({ id }) => id === link.id)?.dependsOn, [mail.id], "and its dependent no longer depends on it");

    assert.deepEqual((await flight.applyPending(increment.id, "#900"))?.applied, [sends.id, mails.id]);
    assert.equal(await records.get(sends.id), null, "the retirement applied at the landing");
    assert.equal(((await records.get(mails.id)) as SchemaRecord<"edge">).fields.description, "Sent by the mailer");
    assert.equal((await transactions.history({ id: mails.id, newest: 1 }))[0]!.reason, `applied at the merge of PR #900 (${increment.id})`);
    assert.deepEqual(await work.dependsOn(link.id), [mail.id]);
  });

  contract("10.66", "a landing applies a capability retirement queued before the retirement of the edge onto it and before the edit taking it off another capability's dependsOn, so all four apply with no residue", async ({ work, flight, records }) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const other = await work.addStory({ title: "Visitor gets mail" });
    const form = await work.addCapability({ title: "Email form", story: story.id });
    const link = await work.addCapability({ title: "Confirmation link", story: story.id });
    const mail = await work.addCapability({ title: "Mailer", story: story.id });
    const digest = await work.addCapability({ title: "Digest", story: other.id, dependsOn: [form.id] });
    const sends = await work.addEdge({ from: mail.id, to: link.id });
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.advanceIncrement(increment.id, "active");
    await flight.pendChange(increment.id, { record: form.id, retire: "the form goes" });
    await flight.pendChange(increment.id, { record: link.id, retire: "the link goes" });
    await flight.pendChange(increment.id, { record: sends.id, retire: "the mailer no longer sends it" });
    await flight.pendChange(increment.id, { record: digest.id, fields: { dependsOn: [] } });

    const landed = await flight.applyPending(increment.id, "#901");
    assert.deepEqual([...landed!.applied].sort(), [form.id, link.id, sends.id, digest.id].sort(), "all four applied");
    assert.equal(landed!.residue, undefined, "nothing parked as residue");
    assert.equal(await records.get(form.id), null);
    assert.equal(await records.get(link.id), null);
    assert.equal(await records.get(sends.id), null);
    assert.deepEqual(await work.dependsOn(digest.id), []);
    assert.equal(((await records.get(increment.id)) as SchemaRecord<"increment">).fields.pending, undefined);
  });

  contract("10.58", "settling closed increments' leftover pending changes applies those of each that landed and drops those of each that did not, and finds nothing the second time", async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "Email form", story: story.id });
    const link = await work.addCapability({ title: "Confirmation link", story: story.id });
    const landed = await flight.addIncrement({ arc: arc.id, ...WORK });
    const failed = await flight.addIncrement({ arc: arc.id, ...WORK });
    for (const [increment, record] of [[landed, form], [failed, link]] as const) {
      await flight.advanceIncrement(increment.id, "active");
      await flight.pendChange(increment.id, { record: record.id, fields: { title: "Renamed" } });
    }
    await records.edit(landed.id, { status: "closed", outcome: { date: "2026-10-11", pr: "1130", disposition: "landed" } });
    await records.edit(failed.id, { status: "closed", outcome: { date: "2026-10-11", note: "abandoned", disposition: "failed" } });

    const settled = await flight.settleClosedPending();
    assert.deepEqual(settled.map(({ increment, applied, dropped }) => ({ increment, applied, dropped })).sort((one, two) => one.dropped - two.dropped), [
      { increment: landed.id, applied: [form.id], dropped: 0 },
      { increment: failed.id, applied: [], dropped: 1 },
    ]);
    assert.equal(((await records.get(form.id)) as SchemaRecord<"capability">).fields.title, "Renamed");
    assert.equal((await transactions.history({ id: form.id, newest: 1 }))[0]!.reason, `applied at the merge of PR #1130 (${landed.id})`);
    assert.equal(((await records.get(link.id)) as SchemaRecord<"capability">).fields.title, link.fields.title, "dropped, not applied");
    assert.deepEqual(await flight.settleClosedPending(), []);
  });

  contract("10.85", "seven changes pended together on one increment from seven library instances are all on its list", async (library) => {
    const { records } = library;
    const { increment, capabilities } = await held(library, ["1 · One", "2 · Two", "3 · Three", "4 · Four", "5 · Five", "6 · Six", "7 · Seven"]);
    const instances: Instance[] = [];
    for (const _ of capabilities) instances.push(await library.another());

    await Promise.all(capabilities.map((record, index) => instances[index]!.flight.pendChange(increment, { record, fields: { title: `${index + 1} · Renamed` } })));

    assert.deepEqual(await onList(records, increment), byRecord(capabilities.map((record, index) => [record, { title: `${index + 1} · Renamed` }])));
  });

  contract("10.85", "pends, drops and trims started together from separate library instances leave the list holding every change pended and none dropped or trimmed off", async (library) => {
    const { flight, records } = library;
    const { increment, capabilities } = await held(library, ["1 · Pended", "2 · Pended", "3 · Dropped", "4 · Dropped", "5 · Trimmed", "6 · Trimmed"]);
    const [first, second, droppedOne, droppedTwo, trimmedOne, trimmedTwo] = capabilities as [string, string, string, string, string, string];
    for (const record of [droppedOne, droppedTwo]) await flight.pendChange(increment, { record, retire: "unwanted" });
    for (const record of [trimmedOne, trimmedTwo]) await flight.pendChange(increment, { record, fields: { title: "Renamed", description: "Described" } });
    const instances: Instance[] = [];
    for (const _ of capabilities) instances.push(await library.another());
    const [one, two, three, four, five, six] = instances.map((instance) => instance.flight) as [WorkInFlight, WorkInFlight, WorkInFlight, WorkInFlight, WorkInFlight, WorkInFlight];

    await Promise.all([
      one.pendChange(increment, { record: first, fields: { title: "1 · Renamed" } }),
      three.dropPending(increment, droppedOne, "overtaken"),
      five.trimPending(increment, trimmedOne, ["title"]),
      two.pendChange(increment, { record: second, fields: { title: "2 · Renamed" } }),
      four.dropPending(increment, droppedTwo, "overtaken"),
      six.trimPending(increment, trimmedTwo, ["title"]),
    ]);

    assert.deepEqual(await onList(records, increment), byRecord([
      [first, { title: "1 · Renamed" }],
      [second, { title: "2 · Renamed" }],
      [trimmedOne, { description: "Described" }],
      [trimmedTwo, { description: "Described" }],
    ]));
  });

  contract("10.86", "a change to another record pended while a merge's apply is writing is still on the list afterwards, its live record untouched", async (library) => {
    const { flight, records } = library;
    const { increment, capabilities } = await held(library, ["1 · Email form", "2 · Mailer", "3 · Confirmation link"]);
    const [form, mail, link] = capabilities as [string, string, string];
    await flight.pendChange(increment, { record: form, fields: { title: "1 · Address form" } });
    await flight.pendChange(increment, { record: mail, fields: { title: "2 · Sender" } });
    const applier = await library.another();
    const editor = holding(applier.work, form);
    const applying = new WorkInFlight(applier.records, editor.held).applyPending(increment, "#41");
    await Promise.race([editor.reached, applying]);

    await flight.pendChange(increment, { record: link, fields: { title: "3 · Link" } });
    editor.release();

    assert.deepEqual(await applying, { applied: [form, mail] });
    assert.deepEqual(await onList(records, increment), [[link, { title: "3 · Link" }]]);
    assert.deepEqual([await titleOf(records, form), await titleOf(records, mail), await titleOf(records, link)], ["1 · Address form", "2 · Sender", "3 · Confirmation link"]);
  });

  contract("10.86", "a field added, a value changed and a retirement pended onto entries a merge's apply is writing stay pending, none stale, and apply at the next merge", async (library) => {
    const { flight, records } = library;
    const { increment, capabilities } = await held(library, ["1 · Email form", "2 · Confirmation link", "3 · Mailer"]);
    const [form, link, mail] = capabilities as [string, string, string];
    await flight.pendChange(increment, { record: form, fields: { title: "1 · Address form" } });
    await flight.pendChange(increment, { record: link, fields: { title: "2 · Link" } });
    await flight.pendChange(increment, { record: mail, fields: { title: "3 · Sender" } });
    const applier = await library.another();
    const editor = holding(applier.work, form);
    const applying = new WorkInFlight(applier.records, editor.held).applyPending(increment, "#41");
    await Promise.race([editor.reached, applying]);

    await flight.pendChange(increment, { record: form, fields: { description: "Where they type it" } });
    await flight.pendChange(increment, { record: link, fields: { title: "2 · Emailed link" } });
    await flight.pendChange(increment, { record: mail, retire: "the link is sent some other way" });
    editor.release();
    await applying;

    assert.deepEqual((await onList(records, increment)).map(([record]) => record), [...capabilities].sort((one, two) => one.localeCompare(two)), "each is still pending");
    assert.deepEqual(await flight.stalePending(increment), []);
    const next = await flight.applyPending(increment, "#42");
    assert.deepEqual([[...next!.applied].sort(), next!.residue], [[...capabilities].sort(), undefined]);
    const edited = (await records.get(form)) as SchemaRecord<"capability">;
    assert.deepEqual([edited.fields.title, edited.fields.description], ["1 · Address form", "Where they type it"]);
    assert.equal(await titleOf(records, link), "2 · Emailed link");
    assert.equal(await records.get(mail), null);
    assert.deepEqual(await onList(records, increment), []);
  });

  contract("10.86", "a change pended while a landed close is applying is applied before the increment closes, and one pended after it closed is refused", async (library) => {
    const { flight, records } = library;
    const { arc, increment, capabilities } = await held(library, ["1 · Email form", "2 · Confirmation link"]);
    const [form, link] = capabilities as [string, string];
    await flight.pendChange(increment, { record: form, fields: { title: "1 · Address form" } });
    const closer = await library.another();
    const editor = holding(closer.work, form);
    const closing = new WorkInFlight(closer.records, editor.held).closeIncrement(increment, { pr: "#41", disposition: "landed" });
    await Promise.race([editor.reached, closing]);

    await flight.pendChange(increment, { record: link, fields: { title: "2 · Link" } });
    editor.release();

    assert.equal((await closing)?.fields.status, "closed");
    assert.deepEqual([await titleOf(records, form), await titleOf(records, link)], ["1 · Address form", "2 · Link"]);
    assert.deepEqual(await onList(records, increment), []);
    assert.equal((await flight.arcView(arc))?.increments.length, 1, "no residue");
    await assert.rejects(flight.pendChange(increment, { record: link, fields: { title: "2 · Late" } }), (error: unknown) => error instanceof RangeError && /is closed/.test(error.message));
    assert.deepEqual(await onList(records, increment), []);
  });

  contract("10.86", "a change pended from one library instance as another closes the increment landed is either applied or refused as closed, never left on the closed increment", async (library) => {
    const { flight, records } = library;
    const { increment, capabilities } = await held(library, ["1 · Email form", "2 · Confirmation link"]);
    const [form, link] = capabilities as [string, string];
    await flight.pendChange(increment, { record: form, fields: { title: "1 · Address form" } });
    const closer = await library.another();
    const pender = await library.another();

    const [closed, pended] = await Promise.allSettled([
      closer.flight.closeIncrement(increment, { pr: "#41", disposition: "landed" }),
      pender.flight.pendChange(increment, { record: link, fields: { title: "2 · Link" } }),
    ]);

    assert.equal(closed.status, "fulfilled", closed.status === "rejected" ? String(closed.reason) : "");
    assert.deepEqual(await onList(records, increment), [], "nothing is left on the closed increment");
    if (pended.status === "rejected") assert.match(String(pended.reason), /RangeError: .*is closed/);
    assert.equal(await titleOf(records, link), pended.status === "fulfilled" ? "2 · Link" : "2 · Confirmation link");
  });
}
