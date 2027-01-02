import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { connect } from "../../project/index.js";
import { MissingReferenceError, SchemaError, type SchemaRecord } from "../../records/index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import type { WorkModel } from "../../map/index.js";
import { flightOn, WorkInFlight } from "../index.js";
import { ARC, memory, postgres, WORK, type Library } from "./testing/pending-changes.js";
import { withLibrary } from "./testing/with-library.js";

for (const backend of [memory, postgres]) describe(backend.label, () => {
  test("10.54 an active increment takes a pending change to a story, capability, contract or link it did not plan, leaving the live record alone; a second change merges; one another open increment holds is refused naming it", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "Email form", story: story.id });
    const promise = await work.addContract({ title: "Accepts a valid address", capability: form.id });
    const mailer = await work.addCapability({ title: "Mailer", story: story.id });
    const sends = await work.addEdge({ from: mailer.id, to: form.id });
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
    const unsent = { record: sends.id, type: "edge", base: await latest(sends.id), retire: "read some other way" };
    assert.deepEqual(await flight.pendChange(increment.id, { record: sends.id, retire: "read some other way" }), { pending: unsent }, "a link waits as they do");
    assert.deepEqual(await records.get(sends.id), sends, "the live link is left alone");

    await flight.advanceIncrement(other.id, "active");
    const held = await transactions.history();
    await assert.rejects(flight.pendChange(other.id, { record: form.id, retire: "unwanted" }), (error: unknown) => error instanceof RangeError && error.message.includes(increment.id));
    assert.deepEqual(await transactions.history(), held, "nothing was written");
    assert.equal(await flight.pendChange("increment_000000000000", { record: form.id, retire: "x" }), null);
  }));

  test("10.55 an increment's branch reads the plan with its pending changes laid over, every other reader the live plan; a pending change whose record has changed since it was read is named stale with the entry that moved it", () => withLibrary(backend, async ({ work, flight, transactions }) => {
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
  }));

  test("10.55 an increment's branch reads a pending parent and no longer reads a pending cleared one, while the live plan keeps its own nesting", () => withLibrary(backend, async ({ work, flight }) => {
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
  }));

  test("10.56 pending changes apply through the editors when the increment lands, the history entry of a record it changes or retires marked with the pull request; stale or refused ones are parked as residue on its arc, naming the history entry that moved a changed record; applying again applies nothing twice", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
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
    await work.addContract({ title: "1.3 · Planned by another session", capability: form.id });
    await flight.pendChange(increment.id, { record: renumbered.id, fields: { title: "1.3 · Rejects a bad address" } });
    await work.editCapability(link.id, { title: "2 · Emailed link" }, { actor: "session:other" });
    const movedLink = (await transactions.history({ id: link.id, newest: 1 }))[0]!;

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
  }));

  test("10.56 a landed close applies the pending changes first; a change already applied under the same mark, as after a crash part-way, counts as applied, not stale", () => withLibrary(backend, async ({ work, flight, records }) => {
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
  }));

  test("10.56 an increment closed landed with no pull request (a factory increment) applies its pending change, the history entry marked with its landing, leaving nothing pending", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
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
  }));

  test("10.56 a second change pended to a record on top of the increment's own earlier apply applies at the next merge, not counted applied while the record stays as it was", () => withLibrary(backend, async ({ work, flight, records }) => {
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
  }));

  test("10.60 an apply cut off part-way, as a hook's deadline cuts it, leaves pending only the changes it had not applied; the gate reads none it applied as stale, and the next apply finishes the rest", () => withLibrary(backend, async ({ work, flight, records }) => {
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
  }));

  test("10.56 a live write since a pending edit was read stales it only when it moved a field the edit sets: marking the capability built leaves its pending description to apply at the landing", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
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
  }));

  test("4.53, 10.56 a parent queued with no levels is refused, and one queued with levels is applied at a landing given none, as is a pending clear; a parent retired since it was queued, or one that now closes a loop, is parked as residue and not applied", () => withLibrary(backend, async ({ work, flight, records }) => {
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
  }));

  test("10.57 an increment closed failed or withdrawn drops its pending changes, its history saying so, and the live plan is left as it was", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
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
  }));

  test("10.59 an open increment drops one pending change by its record, with a reason, its history saying so and the live plan left as it was; a record it holds no change for, a waiting link an existing contract is pending a move onto, or a closed increment, is refused with nothing written", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "Email form", story: story.id });
    const link = await work.addCapability({ title: "Confirmation link", story: story.id });
    const promise = await work.addContract({ title: "Accepts a valid address", capability: form.id });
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

    const moving = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.advanceIncrement(moving.id, "active");
    const waiting = await flight.pendNew(moving.id, { type: "edge", fields: { from: link.id, to: form.id } });
    assert.ok(waiting !== null && "pending" in waiting, JSON.stringify(waiting));
    const edge = waiting.pending.record;
    await flight.pendChange(moving.id, { record: promise.id, fields: { edge } });
    const moved = await transactions.history();
    await assert.rejects(flight.dropPending(moving.id, edge, "unwanted"), (error: unknown) => error instanceof RangeError && (error.message.includes(edge) || error.message.includes(promise.id)), "a contract is pending a move onto it");
    assert.deepEqual(await transactions.history(), moved, "nothing was written");
    await flight.dropPending(moving.id, promise.id, "stays where it is");
    await flight.dropPending(moving.id, edge, "unwanted");
    assert.equal(((await records.get(moving.id)) as SchemaRecord<"increment">).fields.pending, undefined, "with the move gone the link drops");
  }));

  test("10.61 a pending edit to a plugin's story, capability or contract is refused before it is staged, naming the plugin's plan file, with nothing written, while another story's record still pends", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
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
  }));

  test("10.63 an edge planned before an active increment takes a pending retirement or edit like a capability: the live edge stays until the landing, the branch's plan drops or shows it, and the landing applies it through the edge's editor", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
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
  }));

  test("10.66 a landing applies a capability retirement queued before the retirement of the edge onto it and before the edit taking it off another capability's dependsOn, so all four apply with no residue", () => withLibrary(backend, async ({ work, flight, records }) => {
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
  }));

  const numberedPlan = async ({ work, flight, records }: Library) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Context service" });
    const retrieval = await work.addCapability({ title: "3 · Retrieval", story: story.id });
    const api = await work.addCapability({ title: "5 · Context API", story: story.id });
    const notes = await work.addCapability({ title: "Notes", story: story.id });
    await work.editCapability(notes.id, { title: "Notes" });
    const planned = async (capability: string, title: string) => (await work.addContract({ title, capability })).id;
    const finds = await planned(retrieval.id, "Finds a matter's documents");
    const ranks = await planned(api.id, "Ranks by recency");
    const cites = await planned(api.id, "Cites its sources");
    const names = await planned(api.id, "Names its matter");
    const logs = await planned(notes.id, "Logs each read");
    const active = async () => {
      const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
      await flight.advanceIncrement(increment.id, "active");
      return increment.id;
    };
    const titleOf = async (id: string) => ((await records.get(id)) as SchemaRecord<"contract">).fields.title;
    const pendedOn = async (increment: string) => ((await records.get(increment)) as SchemaRecord<"increment">).fields.pending ?? [];
    const afterOf = async (increment: string, record: string) => {
      const change = (await pendedOn(increment)).find((entry) => entry.record === record);
      return change !== undefined && "after" in change ? change.after : undefined;
    };
    return { story, retrieval, api, notes, finds, ranks, cites, names, logs, planned, active, titleOf, pendedOn, afterOf };
  };

  const takenBy = (number: string, holder: string, increment: string) => (error: unknown) => {
    assert.ok(error instanceof SchemaError && error.type === "contract", `expected a contract SchemaError, got: ${String(error)}`);
    assert.deepEqual(error.fields, ["title"]);
    for (const part of [`contract number ${number} is taken`, holder, increment]) assert.ok(error.message.includes(part), `the refusal names ${part}: ${error.message}`);
    return true;
  };

  test("4.66 a number an open increment's pending change gives a contract on a capability is held: another contract planned on or moved to it is numbered past it", () => withLibrary(backend, async (library) => {
    const { work, flight } = library;
    const { retrieval, finds, ranks, cites, names, planned, active, titleOf } = await numberedPlan(library);
    const [first, second] = [await active(), await active()];
    const added = async (title: string) => titleOf(await planned(retrieval.id, title));

    await flight.pendChange(first, { record: ranks, fields: { capability: retrieval.id, title: "3.4 · Ranks by recency" } });
    assert.equal(await added("Reads notes"), "3.5 · Reads notes", "planned past a pended move's number");
    await flight.pendChange(second, { record: finds, fields: { title: "3.8 · Finds a matter's documents" } });
    assert.equal((await work.editContract(cites, { capability: retrieval.id }))?.fields.title, "3.9 · Cites its sources", "moved past a number another increment's retitle gives");
    await flight.pendChange(first, { record: names, fields: { capability: retrieval.id } });
    assert.equal(await added("Drops duplicates"), "3.11 · Drops duplicates", "planned past the number a move pended with no title takes");
  }));

  test("4.66 a number a pending change gives a contract on an edge of the capability's story is held on its capabilities too", () => withLibrary(backend, async (library) => {
    const { work, flight } = library;
    const { retrieval, api, ranks, planned, active, titleOf } = await numberedPlan(library);
    const link = await work.addEdge({ from: retrieval.id, to: api.id });
    const first = await active();

    await flight.pendChange(first, { record: ranks, fields: { edge: link.id, title: "3.6 · Ranks by recency" } });
    assert.equal(await titleOf(await planned(retrieval.id, "Reads notes")), "3.7 · Reads notes");
    await assert.rejects(work.addContract({ title: "3.6 · Asks for the matter", edge: link.id }), takenBy("3.6", ranks, first));
  }));

  test("4.66 a title giving another contract a number a pending change holds is refused naming the increment, on planning, correcting and pending alike, with nothing written; a number a live contract holds that is itself pended off it is not refused", () => withLibrary(backend, async (library) => {
    const { work, flight, transactions } = library;
    const { retrieval, finds, ranks, cites, names, active, afterOf } = await numberedPlan(library);
    const [first, second] = [await active(), await active()];
    await flight.pendChange(first, { record: ranks, fields: { capability: retrieval.id, title: "3.2 · Ranks by recency" } });

    const before = await transactions.history();
    const taken = takenBy("3.2", ranks, first);
    await assert.rejects(work.addContract({ title: "3.2 · Reads notes", capability: retrieval.id }), taken);
    await assert.rejects(work.editContract(finds, { title: "3.2 · Finds a matter's documents" }), taken);
    await assert.rejects(work.editContract(cites, { capability: retrieval.id, title: "3.2 · Cites its sources" }), taken);
    await assert.rejects(flight.pendChange(second, { record: cites, fields: { capability: retrieval.id, title: "3.2 · Cites its sources" } }), taken, "pended on another increment");
    await assert.rejects(flight.pendChange(first, { record: names, fields: { capability: retrieval.id, title: "3.2 · Names its matter" } }), taken, "pended on the same increment");
    assert.deepEqual(await transactions.history(), before, "nothing was written");

    await flight.pendChange(first, { record: finds, fields: { title: "3.7 · Finds a matter's documents" } });
    await flight.pendChange(second, { record: cites, fields: { capability: retrieval.id, title: "3.1 · Cites its sources" } });
    assert.equal((await afterOf(second, cites))?.["title"], "3.1 · Cites its sources", "the number its live holder is pended off is pended");
  }));

  test("4.66 a contract is never refused the number only its own pending change holds, a move takes that number, and a change dropped or left on a closed increment frees its number", () => withLibrary(backend, async (library) => {
    const { work, flight, records } = library;
    const { retrieval, finds, ranks, cites, names, active, afterOf } = await numberedPlan(library);
    const [first, second] = [await active(), await active()];

    await flight.pendChange(first, { record: finds, fields: { title: "3.8 · Finds a matter's documents" } });
    await flight.pendChange(first, { record: finds, fields: { title: "3.8 · Finds the documents" } });
    assert.equal((await afterOf(first, finds))?.["title"], "3.8 · Finds the documents", "pended again with its own number");
    assert.equal((await work.editContract(finds, { title: "3.8 · Finds each document" }))?.fields.title, "3.8 · Finds each document", "and given it live");

    await flight.pendChange(first, { record: ranks, fields: { capability: retrieval.id, title: "3.9 · Ranks by recency" } });
    assert.equal((await work.editContract(ranks, { capability: retrieval.id }))?.fields.title, "3.9 · Ranks by recency", "its own pending number is not one to move past");

    await flight.pendChange(first, { record: cites, fields: { capability: retrieval.id, title: "3.12 · Cites its sources" } });
    await assert.rejects(work.addContract({ title: "3.12 · Reads notes", capability: retrieval.id }), takenBy("3.12", cites, first));
    await flight.dropPending(first, cites, "kept where it is");
    assert.equal((await work.addContract({ title: "3.12 · Reads notes", capability: retrieval.id })).fields.title, "3.12 · Reads notes", "a dropped change frees its number");

    await flight.pendChange(second, { record: names, fields: { capability: retrieval.id, title: "3.15 · Names its matter" } });
    await assert.rejects(work.addContract({ title: "3.15 · Drops duplicates", capability: retrieval.id }), takenBy("3.15", names, second));
    await records.edit(second, { status: "closed", outcome: { date: "2026-12-23", note: "abandoned", disposition: "failed" } });
    assert.equal((await work.addContract({ title: "3.15 · Drops duplicates", capability: retrieval.id })).fields.title, "3.15 · Drops duplicates", "a closed increment holds none");
  }));

  test("4.66 a move pended back to its live capability is refused the live number another pending change has since been given, naming that increment, with nothing written; that change dropped, the move back restores the number", () => withLibrary(backend, async (library) => {
    const { flight, transactions } = library;
    const { retrieval, api, ranks, cites, active, afterOf } = await numberedPlan(library);
    const [first, second] = [await active(), await active()];
    await flight.pendChange(first, { record: ranks, fields: { capability: retrieval.id } });
    await flight.pendChange(second, { record: cites, fields: { title: "5.1 · Cites its sources" } });

    const before = await transactions.history();
    await assert.rejects(flight.pendChange(first, { record: ranks, fields: { capability: api.id } }), takenBy("5.1", cites, second));
    assert.deepEqual(await transactions.history(), before, "nothing was written");

    await flight.dropPending(second, cites, "keeps its own number");
    await flight.pendChange(first, { record: ranks, fields: { capability: api.id } });
    assert.deepEqual(await afterOf(first, ranks), { capability: api.id, title: "5.1 · Ranks by recency" });
  }));

  test("10.87 a contract move pended with no title pends the title it will take, numbered as a live move numbers it, and answers with it; pending the same move again keeps that number", () => withLibrary(backend, async (library) => {
    const { flight, records, transactions } = library;
    const { retrieval, notes, ranks, cites, logs, planned, active, titleOf, afterOf } = await numberedPlan(library);
    const increment = await active();
    const base = async (id: string) => (await transactions.history({ id, newest: 1 }))[0]!.seq;
    const writer = { actor: "session:lane", testedNumbers: ["3.2"] };

    const ranked = await records.get(ranks);
    const rankedBase = await base(ranks);
    assert.deepEqual(await flight.pendChange(increment, { record: ranks, fields: { capability: retrieval.id } }, writer), {
      pending: { record: ranks, type: "contract", base: rankedBase, before: { capability: (ranked as SchemaRecord<"contract">).fields.capability, title: "5.1 · Ranks by recency" }, after: { capability: retrieval.id, title: "3.3 · Ranks by recency" } },
    }, "past the new capability's contracts and the tests it is told of");
    assert.deepEqual(await records.get(ranks), ranked, "the live contract is left alone");

    await flight.pendChange(increment, { record: logs, fields: { capability: retrieval.id } });
    assert.deepEqual(await afterOf(increment, logs), { capability: retrieval.id, title: "3.4 · Logs each read" }, "one with no number takes one, past the move pended before it");
    await planned(retrieval.id, "Reads notes");
    await flight.pendChange(increment, { record: ranks, fields: { capability: retrieval.id } });
    assert.deepEqual(await afterOf(increment, ranks), { capability: retrieval.id, title: "3.3 · Ranks by recency" }, "pended again, it keeps its number");

    await flight.pendChange(increment, { record: cites, fields: { capability: notes.id } });
    assert.deepEqual(await afterOf(increment, cites), { capability: notes.id }, "a move that renumbers nothing pends no title");
    assert.equal(await titleOf(ranks), "5.1 · Ranks by recency");
  }));

  test("10.87 a move pended back to its live capability restores the live number, keeping any pended words", () => withLibrary(backend, async (library) => {
    const { flight } = library;
    const { retrieval, api, notes, ranks, cites, logs, active, titleOf, afterOf } = await numberedPlan(library);
    const increment = await active();
    const move = (record: string, capability: string) => flight.pendChange(increment, { record, fields: { capability } });

    await move(ranks, retrieval.id);
    await move(ranks, api.id);
    assert.deepEqual(await afterOf(increment, ranks), { capability: api.id, title: "5.1 · Ranks by recency" });

    await move(cites, retrieval.id);
    await flight.pendChange(increment, { record: cites, fields: { title: "3.2 · Cites every source" } });
    await move(cites, api.id);
    assert.deepEqual(await afterOf(increment, cites), { capability: api.id, title: "5.2 · Cites every source" });

    await move(logs, retrieval.id);
    await move(logs, notes.id);
    await flight.applyPending(increment, "#900");
    assert.equal(await titleOf(logs), "Logs each read", "one with no number goes back with none");
    assert.equal(await titleOf(cites), "5.2 · Cites every source");
  }));

  test("10.87 a move pended after a retitle numbers the pended words for the new capability, keeping the live title as the one before", () => withLibrary(backend, async (library) => {
    const { flight, transactions } = library;
    const { retrieval, api, cites, active, pendedOn } = await numberedPlan(library);
    const increment = await active();
    const base = (await transactions.history({ id: cites, newest: 1 }))[0]!.seq;
    await flight.pendChange(increment, { record: cites, fields: { title: "5.2 · Cites every source" } });

    const moved = { record: cites, type: "contract", base, before: { title: "5.2 · Cites its sources", capability: api.id }, after: { title: "3.2 · Cites every source", capability: retrieval.id } };
    assert.deepEqual(await flight.pendChange(increment, { record: cites, fields: { capability: retrieval.id } }), { pending: moved });
    assert.deepEqual(await pendedOn(increment), [moved]);
  }));

  test("10.87 the landing gives a moved contract exactly the title the pend answered, whatever was planned meanwhile; one with no number moved to an edge is pended numbered too", () => withLibrary(backend, async (library) => {
    const { work, flight } = library;
    const { retrieval, api, ranks, logs, planned, active, titleOf, afterOf } = await numberedPlan(library);
    const link = await work.addEdge({ from: retrieval.id, to: api.id });
    const increment = await active();

    const writer = { actor: "session:lane", testedNumbers: ["3.2"] };
    await flight.pendChange(increment, { record: ranks, fields: { capability: retrieval.id } }, writer);
    await flight.pendChange(increment, { record: logs, fields: { edge: link.id } });
    assert.deepEqual(await afterOf(increment, logs), { edge: link.id, title: "3.4 · Logs each read" });
    assert.equal(await titleOf(await planned(retrieval.id, "Reads notes")), "3.5 · Reads notes");

    const landed = await flight.applyPending(increment, "#901");
    assert.deepEqual(landed, { applied: [ranks, logs] });
    assert.equal(await titleOf(ranks), "3.3 · Ranks by recency");
    assert.equal(await titleOf(logs), "3.4 · Logs each read");
  }));

  test("10.88 a live move of a contract whose move is pending takes the pended number off with it: a pended title differing from the live one only by its number is dropped, and one with other words stays pending under the live number and is not stale", () => withLibrary(backend, async (library) => {
    const { work, flight, records } = library;
    const { story, retrieval, ranks, cites, active, titleOf, pendedOn } = await numberedPlan(library);
    const reports = await work.addCapability({ title: "7 · Reports", story: story.id });
    const increment = await active();
    await flight.pendChange(increment, { record: ranks, fields: { capability: retrieval.id, title: "3.2 · Ranks by recency" } });
    await flight.pendChange(increment, { record: cites, fields: { capability: retrieval.id, title: "3.3 · Cites every source" } });
    const base = (await pendedOn(increment))[1]!.base;

    for (const record of [ranks, cites]) {
      await work.editContract(record, { capability: reports.id });
      await flight.trimPending(increment, record, ["capability"]);
    }
    assert.equal(await titleOf(ranks), "7.1 · Ranks by recency");
    assert.equal(await titleOf(cites), "7.2 · Cites its sources");
    assert.deepEqual(await pendedOn(increment), [
      { record: cites, type: "contract", base, before: { title: "7.2 · Cites its sources" }, after: { title: "7.2 · Cites every source" } },
    ]);
    assert.deepEqual(await flight.stalePending(increment), []);
    assert.deepEqual(await flight.applyPending(increment, "#902"), { applied: [cites] });
    assert.equal(((await records.get(cites)) as SchemaRecord<"contract">).fields.title, "7.2 · Cites every source");
  }));

  test("10.88 a live move onto an edge takes the pended number off too: a pended title differing from the live one only by its number is dropped, and one with other words stays pending under the live number and is not stale", () => withLibrary(backend, async (library) => {
    const { work, flight, records } = library;
    const { story, retrieval, api, notes, logs, planned, active, titleOf, pendedOn, afterOf } = await numberedPlan(library);
    const reports = await work.addCapability({ title: "7 · Reports", story: story.id });
    const link = await work.addEdge({ from: retrieval.id, to: api.id });
    const reported = await work.addEdge({ from: reports.id, to: api.id });
    const counts = await planned(notes.id, "Counts each read");
    const increment = await active();
    await flight.pendChange(increment, { record: logs, fields: { edge: link.id } });
    await flight.pendChange(increment, { record: counts, fields: { edge: link.id } });
    await flight.pendChange(increment, { record: counts, fields: { title: "3.3 · Counts every read" } });
    assert.deepEqual(await afterOf(increment, logs), { edge: link.id, title: "3.2 · Logs each read" });
    const base = (await pendedOn(increment))[1]!.base;

    for (const record of [logs, counts]) {
      await work.editContract(record, { edge: reported.id });
      await flight.trimPending(increment, record, ["edge"]);
    }
    assert.equal(await titleOf(logs), "7.1 · Logs each read");
    assert.equal(await titleOf(counts), "7.2 · Counts each read");
    assert.deepEqual(await pendedOn(increment), [
      { record: counts, type: "contract", base, before: { title: "7.2 · Counts each read" }, after: { title: "7.2 · Counts every read" } },
    ]);
    assert.deepEqual(await flight.stalePending(increment), []);
    assert.deepEqual(await flight.applyPending(increment, "#903"), { applied: [counts] });
    assert.equal(((await records.get(counts)) as SchemaRecord<"contract">).fields.title, "7.2 · Counts every read");
  }));

  test("10.88 a live move onto an edge takes a pending move onto a capability off, its number with it: a pended title differing only by its number leaves nothing pending, and one with other words stays pending under the live number, not stale, and lands without moving the contract", () => withLibrary(backend, async (library) => {
    const { work, flight, records } = library;
    const { retrieval, api, ranks, cites, active, pendedOn } = await numberedPlan(library);
    const link = await work.addEdge({ from: retrieval.id, to: api.id });
    const increment = await active();
    await flight.pendChange(increment, { record: ranks, fields: { capability: retrieval.id } });
    await flight.pendChange(increment, { record: cites, fields: { capability: retrieval.id } });
    await flight.pendChange(increment, { record: cites, fields: { title: "3.3 · Cites every source" } });
    const base = (await pendedOn(increment))[1]!.base;

    for (const record of [ranks, cites]) {
      await work.editContract(record, { edge: link.id });
      await flight.trimPending(increment, record, ["edge"]);
    }
    assert.deepEqual(await pendedOn(increment), [
      { record: cites, type: "contract", base, before: { title: "5.2 · Cites its sources" }, after: { title: "5.2 · Cites every source" } },
    ]);
    assert.deepEqual(await flight.stalePending(increment), []);
    assert.deepEqual(await flight.applyPending(increment, "#904"), { applied: [cites] });
    const landed = ((await records.get(cites)) as SchemaRecord<"contract">).fields;
    assert.deepEqual([landed.edge, landed.capability, landed.title], [link.id, undefined, "5.2 · Cites every source"]);
  }));

  test("10.88 a live move onto a capability takes a pending move onto an edge off, its number with it: a pended title differing only by its number leaves nothing pending, and one with other words stays pending under the live number, not stale, and lands without moving the contract", () => withLibrary(backend, async (library) => {
    const { work, flight, records } = library;
    const { story, retrieval, api, notes, names, logs, planned, active, titleOf, pendedOn } = await numberedPlan(library);
    const reports = await work.addCapability({ title: "7 · Reports", story: story.id });
    const link = await work.addEdge({ from: retrieval.id, to: api.id });
    const counts = await planned(notes.id, "Counts each read");
    const increment = await active();
    await flight.pendChange(increment, { record: logs, fields: { edge: link.id } });
    await flight.pendChange(increment, { record: counts, fields: { edge: link.id } });
    await flight.pendChange(increment, { record: counts, fields: { title: "3.3 · Counts every read" } });
    await flight.pendChange(increment, { record: names, fields: { edge: link.id } });
    const base = (await pendedOn(increment))[1]!.base;

    for (const record of [logs, counts, names]) {
      await work.editContract(record, { capability: reports.id });
      await flight.trimPending(increment, record, ["capability"]);
    }
    assert.deepEqual([await titleOf(logs), await titleOf(counts), await titleOf(names)], ["7.1 · Logs each read", "7.2 · Counts each read", "7.3 · Names its matter"]);
    assert.deepEqual(await pendedOn(increment), [
      { record: counts, type: "contract", base, before: { title: "7.2 · Counts each read" }, after: { title: "7.2 · Counts every read" } },
    ]);
    assert.deepEqual(await flight.stalePending(increment), []);
    assert.deepEqual(await flight.applyPending(increment, "#905"), { applied: [counts] });
    const landed = ((await records.get(counts)) as SchemaRecord<"contract">).fields;
    assert.deepEqual([landed.capability, landed.edge, landed.title], [reports.id, undefined, "7.2 · Counts every read"]);
  }));

  const changeOf = async ({ records }: Library, increment: string, record: string) => {
    const pending = ((await records.get(increment)) as SchemaRecord<"increment">).fields.pending ?? [];
    const change = pending.find((entry) => entry.record === record);
    return change !== undefined && "after" in change ? { before: change.before, after: change.after } : assert.fail(`no pending edit to ${record}: ${JSON.stringify(change)}`);
  };

  const placed = async ({ records }: Library, id: string) => {
    const { capability, edge, title } = ((await records.get(id)) as SchemaRecord<"contract">).fields;
    return { capability, edge, title };
  };

  test("10.98 a move onto a capability pended over a pending move onto an edge replaces it: only the capability is pending, numbered as one move from the live place with any pended words, a later retitle keeps it, naming both places is refused, and it lands there alone", () => withLibrary(backend, async (library) => {
    const { work, flight, transactions } = library;
    const { story, retrieval, api, notes, ranks, cites, names, logs, planned, active, pendedOn } = await numberedPlan(library);
    const reports = await work.addCapability({ title: "7 · Reports", story: story.id });
    const archive = await work.addCapability({ title: "Archive", story: story.id });
    await work.editCapability(archive.id, { title: "Archive" });
    const link = await work.addEdge({ from: reports.id, to: api.id });
    const counts = await planned(notes.id, "Counts each read");
    const increment = await active();
    const pend = (record: string, fields: Record<string, unknown>) => flight.pendChange(increment, { record, fields });

    for (const record of [ranks, cites, names, logs, counts]) await pend(record, { edge: link.id });
    await pend(cites, { title: "5.2 · Cites every source" });
    await pend(counts, { title: "7.2 · Counts every read" });
    const base = (await pendedOn(increment))[0]!.base;

    const answered = await pend(ranks, { capability: retrieval.id });
    assert.deepEqual(answered, { pending: { record: ranks, type: "contract", base, before: { capability: api.id, title: "5.1 · Ranks by recency" }, after: { capability: retrieval.id, title: "3.2 · Ranks by recency" } } });
    await pend(cites, { capability: retrieval.id });
    assert.deepEqual(await changeOf(library, increment, cites), { before: { capability: api.id, title: "5.2 · Cites its sources" }, after: { capability: retrieval.id, title: "3.3 · Cites every source" } });
    await pend(logs, { capability: retrieval.id });
    assert.deepEqual((await changeOf(library, increment, logs)).after, { capability: retrieval.id, title: "3.4 · Logs each read" }, "not the number the edge gave it");
    await pend(names, { capability: notes.id });
    assert.deepEqual(await changeOf(library, increment, names), { before: { capability: api.id }, after: { capability: notes.id } });
    await pend(counts, { capability: archive.id });
    assert.deepEqual((await changeOf(library, increment, counts)).after, { capability: archive.id, title: "Counts every read" }, "a capability with no number gives one with no live number none, as one move would");

    await pend(ranks, { title: "3.2 · Ranks by date" });
    assert.deepEqual((await changeOf(library, increment, ranks)).after, { capability: retrieval.id, title: "3.2 · Ranks by date" });
    const written = await transactions.history();
    await assert.rejects(pend(ranks, { capability: api.id, edge: link.id }), (error: unknown) => error instanceof SchemaError && error.message.includes('names "capability" or "edge", never both'));
    assert.deepEqual(await transactions.history(), written, "nothing was written");

    assert.deepEqual(await flight.stalePending(increment), []);
    assert.deepEqual(await flight.applyPending(increment, "#906"), { applied: [ranks, cites, names, logs, counts] });
    assert.deepEqual(await placed(library, ranks), { capability: retrieval.id, edge: undefined, title: "3.2 · Ranks by date" });
    assert.deepEqual(await placed(library, cites), { capability: retrieval.id, edge: undefined, title: "3.3 · Cites every source" });
    assert.deepEqual(await placed(library, names), { capability: notes.id, edge: undefined, title: "5.3 · Names its matter" });
    assert.deepEqual(await placed(library, logs), { capability: retrieval.id, edge: undefined, title: "3.4 · Logs each read" });
    assert.deepEqual(await placed(library, counts), { capability: archive.id, edge: undefined, title: "Counts every read" });
  }));

  test("10.98 a move onto an edge pended over a pending move onto a capability replaces it: only the edge is pending, under the live number or, with none, the next of the edge's dependent capability, with any pended words, a later retitle keeps it, and it lands there alone", () => withLibrary(backend, async (library) => {
    const { work, flight } = library;
    const { retrieval, api, notes, ranks, cites, names, logs, planned, active, pendedOn } = await numberedPlan(library);
    const link = await work.addEdge({ from: api.id, to: retrieval.id });
    const counts = await planned(notes.id, "Counts each read");
    const increment = await active();
    const pend = (record: string, fields: Record<string, unknown>) => flight.pendChange(increment, { record, fields });

    for (const record of [ranks, cites, logs, counts]) await pend(record, { capability: retrieval.id });
    await pend(names, { capability: notes.id });
    await pend(cites, { title: "3.3 · Cites every source" });
    await pend(counts, { title: "3.5 · Counts every read" });
    const base = (await pendedOn(increment))[0]!.base;

    const answered = await pend(ranks, { edge: link.id });
    assert.deepEqual(answered, { pending: { record: ranks, type: "contract", base, before: { edge: null, title: "5.1 · Ranks by recency" }, after: { edge: link.id, title: "5.1 · Ranks by recency" } } });
    await pend(cites, { edge: link.id });
    assert.deepEqual(await changeOf(library, increment, cites), { before: { edge: null, title: "5.2 · Cites its sources" }, after: { edge: link.id, title: "5.2 · Cites every source" } });
    await pend(names, { edge: link.id });
    assert.deepEqual(await changeOf(library, increment, names), { before: { edge: null }, after: { edge: link.id } });
    await pend(logs, { edge: link.id });
    assert.deepEqual((await changeOf(library, increment, logs)).after, { edge: link.id, title: "5.4 · Logs each read" }, "not the abandoned capability's number");
    await pend(counts, { edge: link.id });
    assert.deepEqual((await changeOf(library, increment, counts)).after, { edge: link.id, title: "5.5 · Counts every read" });

    await pend(ranks, { title: "5.1 · Ranks by date" });
    assert.deepEqual((await changeOf(library, increment, ranks)).after, { edge: link.id, title: "5.1 · Ranks by date" });

    assert.deepEqual(await flight.stalePending(increment), []);
    assert.deepEqual(await flight.applyPending(increment, "#907"), { applied: [ranks, cites, logs, counts, names] });
    assert.deepEqual(await placed(library, ranks), { capability: undefined, edge: link.id, title: "5.1 · Ranks by date" });
    assert.deepEqual(await placed(library, cites), { capability: undefined, edge: link.id, title: "5.2 · Cites every source" });
    assert.deepEqual(await placed(library, names), { capability: undefined, edge: link.id, title: "5.3 · Names its matter" });
    assert.deepEqual(await placed(library, logs), { capability: undefined, edge: link.id, title: "5.4 · Logs each read" });
    assert.deepEqual(await placed(library, counts), { capability: undefined, edge: link.id, title: "5.5 · Counts every read" });
  }));

  test("10.98 a move pended back to the live capability or edge over a pending move to the other kind of place restores the live number, whatever its prefix, keeping any pended words, and lands there alone", () => withLibrary(backend, async (library) => {
    const { work, flight } = library;
    const { retrieval, api, notes, ranks, cites, logs, planned, active } = await numberedPlan(library);
    const link = await work.addEdge({ from: retrieval.id, to: api.id });
    const reads = await planned(api.id, "9.4 · Reads the index");
    const sorts = await planned(api.id, "9.5 · Sorts the index");
    const asks = (await work.addContract({ title: "9.7 · Asks for the matter", edge: link.id })).id;
    const tells = (await work.addContract({ title: "9.8 · Tells the caller", edge: link.id })).id;
    const waits = (await work.addContract({ title: "9.9 · Waits for the matter", edge: link.id })).id;
    const increment = await active();
    const pend = (record: string, fields: Record<string, unknown>) => flight.pendChange(increment, { record, fields });

    for (const record of [ranks, cites, reads, sorts, logs]) await pend(record, { edge: link.id });
    await pend(cites, { title: "5.2 · Cites every source" });
    await pend(sorts, { title: "9.5 · Sorts every index" });
    for (const record of [ranks, cites, reads, sorts]) await pend(record, { capability: api.id });
    await pend(logs, { capability: notes.id });
    assert.deepEqual(await changeOf(library, increment, ranks), { before: { capability: api.id }, after: { capability: api.id } });
    assert.deepEqual((await changeOf(library, increment, cites)).after, { capability: api.id, title: "5.2 · Cites every source" });
    assert.deepEqual(await changeOf(library, increment, reads), { before: { capability: api.id }, after: { capability: api.id } }, "its number is not moved to the capability's prefix");
    assert.deepEqual((await changeOf(library, increment, sorts)).after, { capability: api.id, title: "9.5 · Sorts every index" });
    const logged = (await changeOf(library, increment, logs)).after;
    assert.deepEqual([logged["capability"], logged["edge"], logged["title"] ?? "Logs each read"], [notes.id, undefined, "Logs each read"], "one with no live number goes back with none");

    for (const record of [asks, tells]) await pend(record, { capability: api.id });
    await pend(waits, { capability: notes.id });
    await pend(tells, { title: "5.5 · Tells every caller" });
    for (const record of [asks, tells, waits]) await pend(record, { edge: link.id });
    assert.deepEqual(await changeOf(library, increment, asks), { before: { edge: link.id, title: "9.7 · Asks for the matter" }, after: { edge: link.id, title: "9.7 · Asks for the matter" } });
    assert.deepEqual((await changeOf(library, increment, tells)).after, { edge: link.id, title: "9.8 · Tells every caller" });
    assert.deepEqual(await changeOf(library, increment, waits), { before: { edge: link.id }, after: { edge: link.id } });

    assert.deepEqual(await flight.stalePending(increment), []);
    assert.deepEqual(await flight.applyPending(increment, "#908"), { applied: [ranks, cites, reads, sorts, logs, asks, tells, waits] });
    for (const [record, title] of [[ranks, "5.1 · Ranks by recency"], [cites, "5.2 · Cites every source"], [reads, "9.4 · Reads the index"], [sorts, "9.5 · Sorts every index"]] as const) {
      assert.deepEqual(await placed(library, record), { capability: api.id, edge: undefined, title });
    }
    assert.deepEqual(await placed(library, logs), { capability: notes.id, edge: undefined, title: "Logs each read" });
    for (const [record, title] of [[asks, "9.7 · Asks for the matter"], [tells, "9.8 · Tells every caller"], [waits, "9.9 · Waits for the matter"]] as const) {
      assert.deepEqual(await placed(library, record), { capability: undefined, edge: link.id, title });
    }
  }));

  test("10.98 a move onto a capability with no number pended over a pending move onto a numbered one takes no number from it: the contract has its live number or none, with any pended words, and lands with that title", () => withLibrary(backend, async (library) => {
    const { work, flight } = library;
    const { story, retrieval, notes, ranks, cites, logs, active } = await numberedPlan(library);
    const archive = await work.addCapability({ title: "Archive", story: story.id });
    await work.editCapability(archive.id, { title: "Archive" });
    const increment = await active();
    const pend = (record: string, fields: Record<string, unknown>) => flight.pendChange(increment, { record, fields });

    for (const record of [ranks, cites, logs]) await pend(record, { capability: retrieval.id });
    await pend(cites, { title: "3.3 · Cites every source" });
    await pend(ranks, { capability: notes.id });
    await pend(cites, { capability: notes.id });
    await pend(logs, { capability: archive.id });
    const after = async (record: string, live: string) => {
      const change = (await changeOf(library, increment, record)).after;
      return [change["capability"], change["title"] ?? live];
    };
    assert.deepEqual(
      { ranks: await after(ranks, "5.1 · Ranks by recency"), cites: await after(cites, "5.2 · Cites its sources"), logs: await after(logs, "Logs each read") },
      { ranks: [notes.id, "5.1 · Ranks by recency"], cites: [notes.id, "5.2 · Cites every source"], logs: [archive.id, "Logs each read"] },
    );

    assert.deepEqual(await flight.applyPending(increment, "#909"), { applied: [ranks, cites, logs] });
    assert.deepEqual(await placed(library, ranks), { capability: notes.id, edge: undefined, title: "5.1 · Ranks by recency" });
    assert.deepEqual(await placed(library, cites), { capability: notes.id, edge: undefined, title: "5.2 · Cites every source" });
    assert.deepEqual(await placed(library, logs), { capability: archive.id, edge: undefined, title: "Logs each read" });
  }));

  test("10.98 a move onto an edge pended over a pending move onto an edge out of another capability takes the number one move from the live place would give, and lands with it", () => withLibrary(backend, async (library) => {
    const { work, flight } = library;
    const { story, retrieval, api, logs, active } = await numberedPlan(library);
    const reports = await work.addCapability({ title: "7 · Reports", story: story.id });
    const link = await work.addEdge({ from: retrieval.id, to: api.id });
    const reported = await work.addEdge({ from: reports.id, to: api.id });
    const increment = await active();

    await flight.pendChange(increment, { record: logs, fields: { edge: link.id } });
    await flight.pendChange(increment, { record: logs, fields: { edge: reported.id } });
    assert.deepEqual((await changeOf(library, increment, logs)).after, { edge: reported.id, title: "7.1 · Logs each read" });

    assert.deepEqual(await flight.applyPending(increment, "#910"), { applied: [logs] });
    assert.deepEqual(await placed(library, logs), { capability: undefined, edge: reported.id, title: "7.1 · Logs each read" });
  }));

  test("10.58 settling closed increments' leftover pending changes applies those of each that landed and drops those of each that did not, and finds nothing the second time", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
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
  }));

  test("10.87 a pending move of a contract since retired holds no number: another increment's move onto that capability takes it", () => withLibrary(backend, async ({ work, flight, records }) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "1 · Email form", story: story.id });
    const link = await work.addCapability({ title: "2 · Confirmation link", story: story.id });
    const valid = await work.addContract({ title: "1.1 · Accepts a valid address", capability: form.id });
    const bad = await work.addContract({ title: "1.2 · Rejects a bad address", capability: form.id });
    const active = async () => {
      const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
      await flight.advanceIncrement(increment.id, "active");
      return increment.id;
    };
    const first = await active();
    const second = await active();
    const titleOn = async (increment: string, record: string) => {
      const result = await flight.pendChange(increment, { record, fields: { capability: link.id } });
      return result !== null && "pending" in result && "after" in result.pending ? result.pending.after["title"] : assert.fail(JSON.stringify(result));
    };
    assert.equal(await titleOn(first, bad.id), "2.1 · Rejects a bad address");
    await records.retire(bad.id, "overtaken");
    assert.equal(await titleOn(second, valid.id), "2.1 · Accepts a valid address");
  }));

  test("10.91 pendChanges given an active increment and a list of plan changes pends each as if pended alone in that order, numbers included, in one history entry, and returns each result in order; when any one is refused it throws that refusal and nothing is written", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const plan = async () => {
      const story = await work.addStory({ title: "Visitor can sign up" });
      const form = await work.addCapability({ title: "1 · Email form", story: story.id });
      const link = await work.addCapability({ title: "2 · Confirmation link", story: story.id });
      const valid = await work.addContract({ title: "1.1 · Accepts a valid address", capability: form.id });
      const bad = await work.addContract({ title: "1.2 · Rejects a bad address", capability: form.id });
      const sent = await work.addContract({ title: "2.1 · Emails a link", capability: link.id });
      const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
      await flight.advanceIncrement(increment.id, "active");
      const blank = await work.addContract({ title: "1.3 · Rejects a blank address", capability: form.id });
      return { increment: increment.id, form: form.id, link: link.id, valid: valid.id, bad: bad.id, sent: sent.id, blank: blank.id };
    };
    type Plan = Awaited<ReturnType<typeof plan>>;
    const changes = (p: Plan) => [
      { record: p.bad, fields: { capability: p.link } },
      { record: p.blank, fields: { capability: p.link } },
      { record: p.valid, fields: { capability: p.link } },
      { record: p.sent, retire: "overtaken" },
      { record: p.bad, fields: { description: "Says why" } },
    ];
    const options = { actor: "session:lane", testedNumbers: ["2.2"] };
    const named = (p: Plan, value: unknown): unknown =>
      JSON.parse(Object.entries(p).reduce((text, [name, id]) => text.replaceAll(id, name), JSON.stringify(value, (key, one: unknown) => (key === "base" ? undefined : one))));
    const pendingOf = async (p: Plan) => ((await records.get(p.increment)) as SchemaRecord<"increment">).fields.pending;

    const alone = await plan();
    const listed = await plan();
    const onebyone = [];
    for (const change of changes(alone)) onebyone.push(await flight.pendChange(alone.increment, change, options));
    const before = await transactions.history();
    const results = await flight.pendChanges(listed.increment, changes(listed), options);
    const written = (await transactions.history()).slice(before.length);

    assert.deepEqual(named(listed, results), named(alone, onebyone), "each result as if pended alone, in order");
    assert.deepEqual(
      results!.map((result) => ("plannedHere" in result ? "planned here" : "after" in result.pending ? result.pending.after["title"] : "retired")),
      ["2.3 · Rejects a bad address", "planned here", "2.4 · Accepts a valid address", "retired", "2.3 · Rejects a bad address"],
      "each number over the ones before it, past the one a test carries",
    );
    assert.deepEqual(named(listed, await pendingOf(listed)), named(alone, await pendingOf(alone)), "the same list is stored");
    for (const entry of (await pendingOf(listed))!) {
      assert.equal(entry.base, (await transactions.history({ id: entry.record, newest: 1 }))[0]!.seq, `${entry.record} read at its newest entry`);
    }
    assert.deepEqual(written.map(({ recordId, action, actor }) => [recordId, action, actor]), [[listed.increment, "updated", "session:lane"]], "one history entry, on the increment");

    const refused = await plan();
    const unchanged = await transactions.history();
    await assert.rejects(
      flight.pendChanges(refused.increment, [
        { record: refused.valid, fields: { capability: refused.link } },
        { record: refused.sent, retire: "overtaken" },
        { record: refused.sent, fields: { title: "2.1 · Emails a new link" } },
        { record: refused.bad, fields: { capability: refused.link } },
      ]),
      (error: unknown) => error instanceof RangeError && error.message.includes(refused.sent) && error.message.includes("pending retirement"),
    );
    assert.deepEqual(await transactions.history(), unchanged, "nothing was written");
    assert.equal(await pendingOf(refused), undefined);
    assert.equal(await flight.pendChanges("increment_000000000000", [{ record: refused.valid, fields: { capability: refused.link } }]), null);
  }));

  test("4.67 a contract waiting on a link that waits on an open increment holds its number: the next contract of the story numbered from that capability is given the number after it, one naming the number is refused naming the increment, and a closed increment holds none", () => withLibrary(backend, async (library) => {
    const { work, records, transactions } = library;
    const { retrieval, api, notes, active, titleOf, planned } = await numberedPlan(library);
    const reads = await work.addEdge({ from: api.id, to: notes.id });
    const increment = await active();
    const [edge, waiting] = ["edge_0000000000aa", "contract_0000000000aa"];
    await records.edit(increment, {
      pending: [
        { record: edge, type: "edge", base: 0, before: {}, after: { from: retrieval.id, to: api.id } },
        { record: waiting, type: "contract", base: 0, before: {}, after: { edge, title: "3.2 · Retrieval asks the API" } },
      ],
    });

    assert.equal(await titleOf(await planned(retrieval.id, "Reads notes")), "3.3 · Reads notes", "planned past the waiting contract's number");
    const before = await transactions.history();
    const taken = takenBy("3.2", waiting, increment);
    await assert.rejects(work.addContract({ title: "3.2 · Drops duplicates", capability: retrieval.id }), taken, "on the capability");
    await assert.rejects(work.addContract({ title: "3.2 · Drops duplicates", edge: reads.id }), taken, "on a link of the story");
    assert.deepEqual(await transactions.history(), before, "nothing was written");

    await records.edit(increment, { status: "closed", outcome: { date: "2026-12-26", note: "abandoned", disposition: "failed" } });
    assert.equal((await work.addContract({ title: "3.2 · Drops duplicates", capability: retrieval.id })).fields.title, "3.2 · Drops duplicates", "a closed increment holds none");
  }));
});

test("10.92 [postgres] pending contract moves makes the same number of round trips to the server for thirty as for two, and however many contract changes open increments already hold", async () => {
  const name = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    const project = await storytree.openProject(name);
    const { work, pool } = project;
    const flight = flightOn(project.records, project.work);
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "1 · Email form", story: story.id });
    const link = await work.addCapability({ title: "2 · Confirmation link", story: story.id });
    const contracts: string[] = [];
    for (let n = 1; n <= 65; n++) contracts.push((await work.addContract({ title: `1.${n} · Contract ${n}`, capability: form.id })).id);
    const increments: string[] = [];
    for (let n = 0; n < 4; n++) {
      const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
      await flight.advanceIncrement(increment.id, "active");
      increments.push(increment.id);
    }
    const [single, held, pair, many] = increments as [string, string, string, string];
    const move = (id: string) => ({ record: id, fields: { capability: link.id } });
    let count = 0;
    const counted = new WeakSet<object>();
    const counting = <T extends { query: (...args: never[]) => unknown }>(client: T): T => {
      if (counted.has(client)) return client;
      counted.add(client);
      const query = client.query.bind(client) as (...args: unknown[]) => unknown;
      client.query = ((...args: unknown[]) => (count++, query(...args))) as T["query"];
      return client;
    };
    type Taken = { query: (...args: never[]) => unknown };
    const taken = pool.connect.bind(pool) as unknown as (done?: (error: unknown, client: Taken | undefined, release: unknown) => void) => Promise<Taken> | undefined;
    pool.connect = ((done?: (error: unknown, client: Taken | undefined, release: unknown) => void) =>
      done === undefined ? taken()!.then(counting) : taken((error, client, release) => done(error, client === undefined ? client : counting(client), release))) as unknown as typeof pool.connect;
    const queries = async (write: () => Promise<unknown>): Promise<number> => {
      count = 0;
      await write();
      return count;
    };

    await flight.pendChange(single, move(contracts[0]!));
    await flight.dropPending(single, contracts[0]!, "warm-up");
    const onNone = await queries(() => flight.pendChange(single, move(contracts[1]!)));
    for (const id of contracts.slice(2, 32)) await flight.pendChange(held, move(id));
    const onThirty = await queries(() => flight.pendChange(single, move(contracts[32]!)));
    assert.ok(onNone > 0, "control: the queries are counted");
    assert.equal(onThirty, onNone, `one move takes ${onThirty} queries with thirty already pending, ${onNone} with none`);

    const two = await queries(() => flight.pendChanges(pair, contracts.slice(33, 35).map(move)));
    const thirty = await queries(() => flight.pendChanges(many, contracts.slice(35).map(move)));
    assert.ok(two > 0, "control: the list's queries are counted");
    assert.equal(thirty, two, `thirty moves take ${thirty} queries, two ${two}`);
    assert.ok(onNone <= 15 && two <= 15, `a few round trips: ${onNone} for one move, ${two} for a list`);
  } finally {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${name}`]);
    }
  }
});

test("10.108 [postgres] a pending plan change naming a story, capability or edge no live record carries is refused naming the project whose library was searched, with nothing pended", async () => {
  const name = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    const project = await storytree.openProject(name);
    const { work, records, transactions } = project;
    const flight = flightOn(project.records, project.work);
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "Email form", story: story.id });
    const promise = await work.addContract({ title: "Accepts a valid address", capability: form.id });
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.advanceIncrement(increment.id, "active");
    const before = await transactions.history();

    const refused = (field: string, id: string, expected: string) => (error: unknown): boolean => {
      assert.ok(error instanceof MissingReferenceError, String(error));
      assert.equal(error.message, `field "${field}" names "${id}": there is no ${expected} with that id in project "${name}" (it is missing or retired)`);
      return true;
    };
    await assert.rejects(
      flight.pendChange(increment.id, { record: "capability_000000000000", fields: { title: "Sign-up form" } }),
      refused("record", "capability_000000000000", "story, capability, contract or edge"),
    );
    await assert.rejects(
      flight.pendChange(increment.id, { record: form.id, fields: { story: "story_000000000000" } }),
      refused("story", "story_000000000000", "story"),
    );
    await assert.rejects(
      flight.pendChange(increment.id, { record: form.id, fields: { dependsOn: ["capability_000000000000"] } }),
      refused("dependsOn", "capability_000000000000", "capability"),
    );
    await assert.rejects(
      flight.pendChange(increment.id, { record: promise.id, fields: { capability: "capability_000000000000" } }),
      refused("capability", "capability_000000000000", "capability"),
    );
    await assert.rejects(
      flight.pendChange(increment.id, { record: promise.id, fields: { edge: "edge_000000000000" } }),
      refused("edge", "edge_000000000000", "edge"),
    );
    await assert.rejects(
      flight.pendNew(increment.id, { type: "edge", fields: { from: form.id, to: "capability_000000000000" } }),
      refused("to", "capability_000000000000", "capability"),
    );
    await assert.rejects(
      flight.pendChange(increment.id, { record: form.id, fields: { parent: "capability_000000000000" } }),
      (error: unknown): boolean => {
        assert.ok(error instanceof SchemaError, String(error));
        assert.deepEqual(
          { type: error.type, fields: error.fields, message: error.message },
          { type: "capability", fields: ["parent"], message: `capability: capability_000000000000 is no live capability in project "${name}"` },
        );
        return true;
      },
    );
    assert.deepEqual(await transactions.history(), before, "nothing was pended");
    assert.equal(((await records.get(increment.id)) as SchemaRecord<"increment"> | null)?.fields.pending, undefined);
  } finally {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${name}`]);
    }
  }
});
