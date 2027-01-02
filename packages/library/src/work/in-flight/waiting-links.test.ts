import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { DependencyLoopError, type SchemaRecord } from "../../records/index.js";
import { ARC, memory, postgres, WORK, type Library } from "./testing/pending-changes.js";
import { withLibrary } from "./testing/with-library.js";

for (const backend of [memory, postgres]) describe(backend.label, () => {
  const linkedPlan = async ({ work, flight, records }: Library) => {
    const arc = await flight.createArc(ARC);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "1 · Email form", story: story.id });
    const link = await work.addCapability({ title: "2 · Confirmation link", story: story.id });
    const mail = await work.addCapability({ title: "3 · Mailer", story: story.id });
    const active = async () => {
      const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
      await flight.advanceIncrement(increment.id, "active");
      return increment.id;
    };
    const waits = async (increment: string, change: Parameters<typeof flight.pendNew>[1]) => {
      const result = await flight.pendNew(increment, change);
      assert.ok(result !== null && "pending" in result, JSON.stringify(result));
      return result.pending.record;
    };
    const linked = (increment: string, from: { id: string }, to: { id: string }, description?: string) =>
      waits(increment, { type: "edge", fields: { from: from.id, to: to.id, ...(description === undefined ? {} : { description }) } });
    const promised = (increment: string, edge: string, title: string, description?: string) =>
      waits(increment, { type: "contract", fields: { edge, title, ...(description === undefined ? {} : { description }) } });
    const pendingOf = async (increment: string) => ((await records.get(increment)) as SchemaRecord<"increment">).fields.pending;
    const waitingOn = async (increment: string) => (await pendingOf(increment))?.map(({ record }) => record);
    return { arc, story, form, link, mail, active, linked, promised, pendingOf, waitingOn };
  };

  const loop = (path: readonly string[]) => (error: unknown) => {
    assert.ok(error instanceof DependencyLoopError, `expected a DependencyLoopError, got: ${String(error)}`);
    assert.deepEqual(error.path, path);
    return true;
  };

  test("10.93 an active increment takes a new link between two capabilities it did not plan, and a new contract on that link, as pending changes, each with the id and the contract the number it lands with, no live record written; a link out of a capability it planned is not held, one into it is, and one the live rules refuse writes nothing", () => withLibrary(backend, async (library) => {
    const { work, flight, records, transactions } = library;
    const { arc, story, form, link, pendingOf } = await linkedPlan(library);
    await work.addContract({ title: "Sends the link", capability: link.id });
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    const reads = { type: "edge" as const, fields: { from: link.id, to: form.id, description: "Reads the typed address" } };
    await assert.rejects(async () => flight.pendNew(increment.id, reads), RangeError, "a proposal takes none");
    await flight.advanceIncrement(increment.id, "active");
    const planned = await work.addCapability({ title: "4 · Welcome email", story: story.id });
    const other = await work.addStory({ title: "Visitor gets mail" });
    const sender = await work.addCapability({ title: "Sender", story: other.id });
    const live = await work.projectTree();
    const before = await transactions.history();

    const made = await flight.pendNew(increment.id, reads);
    assert.ok(made !== null && "pending" in made, JSON.stringify(made));
    const edge = made.pending.record;
    assert.match(edge, /^edge_[0-9a-f]{12}$/);
    assert.deepEqual(made, { pending: { record: edge, type: "edge", base: 0, before: {}, after: reads.fields } });
    const contracts = [];
    for (const fields of [{ edge, title: "The link reads the checked address" }, { edge, title: "Nothing unchecked is read", description: "Not one address" }]) {
      const result = await flight.pendNew(increment.id, { type: "contract", fields });
      assert.ok(result !== null && "pending" in result, JSON.stringify(result));
      assert.match(result.pending.record, /^contract_[0-9a-f]{12}$/);
      contracts.push(result.pending);
    }
    assert.deepEqual(contracts, [
      { record: contracts[0]!.record, type: "contract", base: 0, before: {}, after: { edge, title: "2.2 · The link reads the checked address" } },
      { record: contracts[1]!.record, type: "contract", base: 0, before: {}, after: { edge, title: "2.3 · Nothing unchecked is read", description: "Not one address" } },
    ]);
    assert.deepEqual(await pendingOf(increment.id), [made.pending, ...contracts]);
    for (const id of [edge, ...contracts.map(({ record }) => record)]) assert.equal(await records.get(id), null, `${id} is not live`);
    assert.deepEqual(await work.projectTree(), live, "the live plan is as it was");
    assert.deepEqual([...new Set((await transactions.history()).slice(before.length).map(({ recordId }) => recordId))], [increment.id], "only the increment was written");

    const staged = await transactions.history();
    assert.deepEqual(await flight.pendNew(increment.id, { type: "edge", fields: { from: planned.id, to: form.id } }), { plannedHere: true });
    await assert.rejects(flight.pendNew(increment.id, { type: "edge", fields: { from: link.id, to: sender.id } }), /another story's capability/);
    await assert.rejects(flight.pendNew(increment.id, { type: "edge", fields: { from: link.id, to: form.id } }), /already depends on/, "it already waits");
    await assert.rejects(flight.pendNew(increment.id, { type: "contract", fields: { edge, title: "2.1 · Sends it again" } }), /contract number 2\.1 is taken/);
    assert.equal(await flight.pendNew("increment_000000000000", reads), null);
    assert.deepEqual(await transactions.history(), staged, "none of them wrote anything");

    const into = await flight.pendNew(increment.id, { type: "edge", fields: { from: form.id, to: planned.id } });
    assert.ok(into !== null && "pending" in into, `a link into a capability it planned waits: ${JSON.stringify(into)}`);
  }));

  test("10.93 an active increment refuses a new contract on a link that does not wait on it, one live or waiting on another increment, naming the increment and the link, with nothing written", () => withLibrary(backend, async (library) => {
    const { work, flight, records, transactions } = library;
    const { form, link, mail, active, linked, pendingOf } = await linkedPlan(library);
    const live = await work.addEdge({ from: mail.id, to: form.id });
    const [first, second] = [await active(), await active()];
    const elsewhere = await linked(second, link, form);
    const before = await transactions.history();

    for (const edge of [live.id, elsewhere]) {
      await assert.rejects(
        flight.pendNew(first, { type: "contract", fields: { edge, title: "Reads the checked address" } }),
        { name: "RangeError", message: `increment ${JSON.stringify(first)} holds no waiting link ${JSON.stringify(edge)}: only a contract on one waits with it` },
      );
    }

    assert.equal(await pendingOf(first), undefined);
    assert.deepEqual(await records.list("contract"), []);
    assert.deepEqual(await transactions.history(), before, "nothing was written");
  }));

  test("10.94 a new link that would close a loop with the increment's waiting links or pending depends_on lists is refused, one its pending retirement frees is taken, and one with the ends of a link waiting on another open increment is refused naming it, an opposite one taken", () => withLibrary(backend, async (library) => {
    const { work, flight, transactions } = library;
    const { story, form, link, mail, active, linked } = await linkedPlan(library);
    const add = async (title: string) => work.addCapability({ title, story: story.id });
    const [digest, receipts, coupons, hints] = [await add("4 · Digest"), await add("5 · Receipts"), await add("6 · Coupons"), await add("7 · Hints")];
    await work.addEdge({ from: mail.id, to: link.id });
    const old = await work.addEdge({ from: coupons.id, to: hints.id });
    const [first, second] = [await active(), await active()];
    await linked(first, link, form);

    let before = await transactions.history();
    await assert.rejects(flight.pendNew(first, { type: "edge", fields: { from: form.id, to: link.id } }), loop([form.id, link.id, form.id]), "a waiting link closes it");
    await assert.rejects(flight.pendNew(first, { type: "edge", fields: { from: form.id, to: mail.id } }), loop([form.id, mail.id, link.id, form.id]), "a live link and a waiting one close it");
    assert.deepEqual(await transactions.history(), before, "nothing was written");

    await flight.pendChange(first, { record: digest.id, fields: { dependsOn: [receipts.id] } });
    before = await transactions.history();
    await assert.rejects(flight.pendNew(first, { type: "edge", fields: { from: receipts.id, to: digest.id } }), loop([receipts.id, digest.id, receipts.id]), "a pending depends_on list closes it");
    assert.deepEqual(await transactions.history(), before, "nothing was written");

    await flight.pendChange(first, { record: old.id, retire: "read the other way" });
    await linked(first, hints, coupons);

    before = await transactions.history();
    await assert.rejects(flight.pendNew(second, { type: "edge", fields: { from: link.id, to: form.id } }), (error: unknown) => error instanceof Error && error.message.includes(first), "the same ends wait on the first");
    assert.deepEqual(await transactions.history(), before, "nothing was written");
    await linked(second, form, link);

    await flight.closeIncrement(first, { note: "given up", disposition: "withdrawn" });
    await linked(await active(), link, form);
  }));

  test("10.94 a pending depends_on list that would close a loop with a waiting link, alone or with a live one, or with another pending depends_on list, is refused with nothing written", () => withLibrary(backend, async (library) => {
    const { work, flight, transactions } = library;
    const { story, form, link, mail, active, linked } = await linkedPlan(library);
    await work.addEdge({ from: mail.id, to: link.id });
    const digest = await work.addCapability({ title: "4 · Digest", story: story.id });
    const receipts = await work.addCapability({ title: "5 · Receipts", story: story.id });
    const increment = await active();
    await linked(increment, link, form);
    const before = await transactions.history();

    for (const [to, path] of [
      [link, [form.id, link.id, form.id]],
      [mail, [form.id, mail.id, link.id, form.id]],
    ] as const) {
      await assert.rejects(flight.pendChange(increment, { record: form.id, fields: { dependsOn: [to.id] } }), loop(path));
    }
    assert.deepEqual(await transactions.history(), before, "nothing was written");

    const taken = await flight.pendChange(increment, { record: digest.id, fields: { dependsOn: [receipts.id] } });
    assert.ok(taken !== null && "pending" in taken, JSON.stringify(taken));
    const listed = await transactions.history();
    await assert.rejects(flight.pendChange(increment, { record: receipts.id, fields: { dependsOn: [digest.id] } }), loop([receipts.id, digest.id, receipts.id]));
    assert.deepEqual(await transactions.history(), listed, "nothing was written");
  }));

  test("10.95 the plan read with an increment's pending changes shows its waiting links with their descriptions and contracts, and in the depends_on of the capability each starts from; the plan read without them shows none", () => withLibrary(backend, async (library) => {
    const { work, flight } = library;
    const { story, form, link, mail, active, linked, promised } = await linkedPlan(library);
    const sends = await work.addEdge({ from: mail.id, to: form.id, description: "Mails the address" });
    const other = await work.addStory({ title: "Visitor gets mail" });
    const inbox = await work.addCapability({ title: "Inbox", story: other.id });
    const reader = await work.addCapability({ title: "Reader", story: other.id });
    const increment = await active();
    const reads = await linked(increment, link, form, "Reads the typed address");
    const checked = await promised(increment, reads, "The link reads the checked address");
    const nothing = await promised(increment, reads, "Nothing unchecked is read", "Not one address");
    const posts = await linked(increment, link, mail);
    const opens = await linked(increment, reader, inbox);
    const live = await work.projectTree();

    const branch = (await flight.withPending(increment, live))!;
    const signUp = branch.stories.find(({ id }) => id === story.id)!;
    const mailed = branch.stories.find(({ id }) => id === other.id)!;
    const edgeOf = (id: string) => signUp.edges?.find((edge) => edge.id === id);
    assert.equal(signUp.edges?.length, 3);
    assert.deepEqual(edgeOf(sends.id), { id: sends.id, from: mail.id, to: form.id, description: "Mails the address", contracts: [] });
    assert.deepEqual(edgeOf(reads), {
      id: reads, from: link.id, to: form.id, description: "Reads the typed address",
      contracts: [
        { id: checked, title: "2.1 · The link reads the checked address" },
        { id: nothing, title: "2.2 · Nothing unchecked is read", description: "Not one address" },
      ],
    });
    assert.deepEqual(edgeOf(posts), { id: posts, from: link.id, to: mail.id, contracts: [] });
    assert.deepEqual(mailed.edges, [{ id: opens, from: reader.id, to: inbox.id, contracts: [] }], "a story with no live link shows its waiting one");
    const faces = Object.fromEntries([...signUp.capabilities, ...mailed.capabilities].map(({ id, dependsOn }) => [id, [...dependsOn].sort()]));
    assert.deepEqual(faces, { [form.id]: [], [link.id]: [form.id, mail.id].sort(), [mail.id]: [form.id], [inbox.id]: [], [reader.id]: [inbox.id] });

    assert.deepEqual(await work.projectTree(), live, "the live plan is left as it was");
    assert.deepEqual(live.stories.flatMap((one) => (one.edges ?? []).map(({ id }) => id)), [sends.id], "and shows none of them");
    assert.deepEqual(await flight.withPending(await active(), live), live, "nor does another increment's branch");
  }));

  test("10.96 when an increment lands, its waiting links, descriptions and contracts are created under the ids and numbers they waited with, and a second apply creates nothing", () => withLibrary(backend, async (library) => {
    const { work, flight, records, transactions } = library;
    const { arc, form, link, active, linked, promised, pendingOf } = await linkedPlan(library);
    const increment = await active();
    const edge = await linked(increment, link, form, "Reads the typed address");
    const checked = await promised(increment, edge, "The link reads the checked address");
    const nothing = await promised(increment, edge, "Nothing unchecked is read", "Not one address");
    await work.addContract({ title: "Planned meanwhile", capability: link.id });

    assert.deepEqual(await flight.applyPending(increment, "#41"), { applied: [edge, checked, nothing] });
    assert.deepEqual((await records.get(edge))?.fields, { from: link.id, to: form.id, description: "Reads the typed address" });
    assert.deepEqual((await records.get(checked))?.fields, { edge, title: "2.1 · The link reads the checked address" });
    assert.deepEqual((await records.get(nothing))?.fields, { edge, title: "2.2 · Nothing unchecked is read", description: "Not one address" });
    assert.deepEqual(await work.dependsOn(link.id), [form.id]);
    assert.equal(await pendingOf(increment), undefined);
    assert.equal((await flight.arcView(arc.id))?.increments.length, 1, "no residue");

    const settled = await transactions.history();
    assert.deepEqual(await flight.applyPending(increment, "#41"), { applied: [] });
    assert.deepEqual(await transactions.history(), settled, "a second apply creates nothing");
  }));

  test("10.96 a landed close of an increment whose earlier landing was cut off after creating its link counts that link applied, creating it once and its contract with it, with no residue", () => withLibrary(backend, async (library) => {
    const { flight, records } = library;
    const { arc, form, link, active, linked, promised, pendingOf } = await linkedPlan(library);
    const increment = await active();
    const edge = await linked(increment, link, form);
    const checked = await promised(increment, edge, "The link reads the checked address");
    await records.create("edge", { from: link.id, to: form.id }, { id: edge });

    const closed = await flight.closeIncrement(increment, { pr: "#9", disposition: "landed" });
    assert.equal(closed?.fields.status, "closed");
    assert.equal(await pendingOf(increment), undefined);
    assert.deepEqual((await records.list("edge")).map(({ id }) => id), [edge]);
    assert.deepEqual((await records.get(checked))?.fields, { edge, title: "2.1 · The link reads the checked address" });
    assert.equal((await flight.arcView(arc.id))?.increments.length, 1, "no residue");
  }));

  test("10.96 a new link whose reverse link is pending retirement lands with no residue, though it is queued before that retirement", () => withLibrary(backend, async (library) => {
    const { work, flight, records } = library;
    const { form, link, active, linked, pendingOf } = await linkedPlan(library);
    const old = await work.addEdge({ from: link.id, to: form.id });
    const increment = await active();
    await flight.pendChange(increment, { record: old.id, retire: "the form reads the link" });
    const edge = await linked(increment, form, link);
    const queuedFirst = [...(await pendingOf(increment))!].reverse();
    assert.deepEqual(queuedFirst.map(({ record }) => record), [edge, old.id]);
    await records.edit(increment, { pending: queuedFirst }, { read: { pending: await pendingOf(increment) } });

    const landed = await flight.applyPending(increment, "#42");
    assert.equal(landed?.residue, undefined, JSON.stringify(landed?.residue?.changes));
    assert.deepEqual([...landed!.applied].sort(), [edge, old.id].sort());
    assert.deepEqual([await work.dependsOn(form.id), await work.dependsOn(link.id)], [[link.id], []]);
    assert.equal(await pendingOf(increment), undefined);
  }));

  test("10.96 a new link whose reverse link a pending depends_on list drops lands with no residue, though it is queued before that list", () => withLibrary(backend, async (library) => {
    const { work, flight, records } = library;
    const { form, link, active, linked, pendingOf } = await linkedPlan(library);
    await work.addEdge({ from: link.id, to: form.id });
    const increment = await active();
    await flight.pendChange(increment, { record: link.id, fields: { dependsOn: [] } });
    const edge = await linked(increment, form, link);
    const queuedFirst = [...(await pendingOf(increment))!].reverse();
    assert.deepEqual(queuedFirst.map(({ record }) => record), [edge, link.id]);
    await records.edit(increment, { pending: queuedFirst }, { read: { pending: await pendingOf(increment) } });

    const landed = await flight.applyPending(increment, "#43");
    assert.equal(landed?.residue, undefined, JSON.stringify(landed?.residue?.changes));
    assert.deepEqual([...landed!.applied].sort(), [edge, link.id].sort());
    assert.deepEqual([await work.dependsOn(form.id), await work.dependsOn(link.id)], [[link.id], []]);
    assert.equal(await pendingOf(increment), undefined);
  }));

  const joinedOwnList = (unlinkedBy: "retirement" | "list", listFirst: boolean) => async (library: Library) => {
    const { work, flight, records } = library;
    const { arc, form, link, mail, active, linked, promised, pendingOf, waitingOn } = await linkedPlan(library);
    const old = await work.addEdge({ from: link.id, to: form.id });
    const increment = await active();
    const unlinking = unlinkedBy === "retirement" ? old.id : link.id;
    const unlink = () => flight.pendChange(increment, unlinkedBy === "retirement" ? { record: old.id, retire: "the form reads the link" } : { record: link.id, fields: { dependsOn: [] } });
    const list = () => flight.pendChange(increment, { record: form.id, fields: { dependsOn: [mail.id] } });
    for (const pend of listFirst ? [list, unlink] : [unlink, list]) await pend();
    const edge = await linked(increment, form, link, "Reads the link it sends");
    const checked = await promised(increment, edge, "The form reads only its own link");
    assert.deepEqual(await waitingOn(increment), [...(listFirst ? [form.id, unlinking] : [unlinking, form.id]), edge, checked]);

    const landed = await flight.applyPending(increment, "#47");

    assert.equal(landed?.residue, undefined, JSON.stringify(landed?.residue?.changes));
    assert.deepEqual([...landed!.applied].sort(), [unlinking, form.id, edge, checked].sort());
    assert.deepEqual((await records.get(edge))?.fields, { from: form.id, to: link.id, description: "Reads the link it sends" });
    assert.deepEqual((await records.get(checked))?.fields, { edge, title: "1.1 · The form reads only its own link" });
    assert.deepEqual([...(await work.dependsOn(form.id))!].sort(), [link.id, mail.id].sort());
    assert.deepEqual(await work.dependsOn(link.id), []);
    assert.equal(await pendingOf(increment), undefined);
    assert.equal((await flight.arcView(arc.id))?.increments.length, 1, "no residue");
  };

  test("10.96 a new link that joined its capability's own pending depends_on list lands under its id with its description and contract and no residue, where its reverse link is pending retirement and both are queued before it", () => withLibrary(backend, joinedOwnList("retirement", false)));
  test("10.96 a new link that joined its capability's own pending depends_on list lands under its id with its description and contract and no residue, where a pending depends_on list drops its reverse link and both are queued before it", () => withLibrary(backend, joinedOwnList("list", false)));
  test("10.96 a new link that joined its capability's own pending depends_on list lands under its id with its description and contract and no residue, where its reverse link is pending retirement, queued after that list, and both are queued before it", () => withLibrary(backend, joinedOwnList("retirement", true)));

  test("10.96 a new link lands under its id with its description and contract and no residue when its capability's pending depends_on list is queued ahead of the increment's move of the other end back into the story, another session having moved it out", () => withLibrary(backend, async (library) => {
    const { work, flight, records } = library;
    const { arc, story, form, link, mail, active, linked, promised, pendingOf, waitingOn } = await linkedPlan(library);
    const elsewhere = await work.addStory({ title: "Visitor gets mail" });
    const increment = await active();
    await flight.pendChange(increment, { record: form.id, fields: { dependsOn: [mail.id] } });
    const edge = await linked(increment, form, link, "Reads the link it sends");
    const checked = await promised(increment, edge, "The form reads only its own link");
    await work.editCapability(link.id, { story: elsewhere.id }, { actor: "session:other" });
    await flight.pendChange(increment, { record: link.id, fields: { story: story.id } });
    assert.deepEqual(await waitingOn(increment), [form.id, edge, checked, link.id]);

    const landed = await flight.applyPending(increment, "#48");

    assert.equal(landed?.residue, undefined, JSON.stringify(landed?.residue?.changes));
    assert.deepEqual([...landed!.applied].sort(), [form.id, edge, checked, link.id].sort());
    assert.deepEqual((await records.get(edge))?.fields, { from: form.id, to: link.id, description: "Reads the link it sends" });
    assert.deepEqual((await records.get(checked))?.fields, { edge, title: "1.1 · The form reads only its own link" });
    assert.deepEqual([...(await work.dependsOn(form.id))!].sort(), [link.id, mail.id].sort());
    assert.equal(await pendingOf(increment), undefined);
    assert.equal((await flight.arcView(arc.id))?.increments.length, 1, "no residue");
  }));

  test("10.96 a waiting link refused at the landing, as a loop or already there, is parked as residue on the arc with its contracts, none of them created", () => withLibrary(backend, async (library) => {
    const { work, flight, records } = library;
    const { arc, form, link, mail, active, linked, promised, pendingOf } = await linkedPlan(library);
    for (const [from, refusal, meanwhile] of [
      [link, /dependency loop/, () => work.addEdge({ from: form.id, to: link.id })],
      [mail, /already depends on/, () => work.addEdge({ from: mail.id, to: form.id })],
    ] as const) {
      const increment = await active();
      const edge = await linked(increment, from, form, "Reads the typed address");
      const checked = await promised(increment, edge, "Reads only the checked address");
      await meanwhile();

      const landed = await flight.applyPending(increment, "#44");
      assert.deepEqual(landed?.applied, []);
      const changes = landed?.residue?.changes ?? [];
      assert.deepEqual(changes.map(({ record, why }) => [record, why]), [[edge, "refused"], [checked, "refused"]]);
      assert.match(changes[0]!.why === "refused" ? changes[0]!.refusal : "", refusal);
      assert.equal(await records.get(edge), null);
      assert.equal(await records.get(checked), null);
      assert.equal(await pendingOf(increment), undefined);
      const residue = (await records.get(landed!.residue!.increment)) as SchemaRecord<"increment">;
      assert.deepEqual([residue.fields.arc, residue.fields.status], [arc.id, "proposal"]);
      for (const part of [edge, from.id, form.id, "Reads the typed address", checked, "Reads only the checked address"]) {
        assert.ok(residue.fields.body.includes(part), `the residue names ${part}: ${residue.fields.body}`);
      }
    }
    assert.deepEqual(await records.list("contract"), []);
  }));

  test("10.96 an increment closed failed or withdrawn creates none of its waiting links or contracts, its history saying they were dropped", () => withLibrary(backend, async (library) => {
    const { work, flight, records, transactions } = library;
    const { form, link, active, linked, promised, pendingOf } = await linkedPlan(library);
    const live = await work.projectTree();
    for (const disposition of ["failed", "withdrawn"] as const) {
      const increment = await active();
      const edge = await linked(increment, link, form);
      const checked = await promised(increment, edge, "The link reads the checked address");
      await flight.closeIncrement(increment, { note: "did not land", disposition });
      assert.equal(await pendingOf(increment), undefined);
      assert.match((await transactions.history({ id: increment, newest: 1 }))[0]!.reason ?? "", /dropped 2 pending plan changes/);
      assert.equal(await records.get(edge), null);
      assert.equal(await records.get(checked), null);
      assert.deepEqual(await work.projectTree(), live, "the live plan is as it was");
    }
  }));

  test("10.97 an edit of a waiting link's description or of a waiting contract rewrites what waits, the contract keeping its number, with no live record written", () => withLibrary(backend, async (library) => {
    const { flight, records } = library;
    const { form, link, active, linked, promised, pendingOf } = await linkedPlan(library);
    const increment = await active();
    const edge = await linked(increment, link, form, "Reads the typed address");
    const checked = await promised(increment, edge, "Checks the address");

    await flight.pendChange(increment, { record: edge, fields: { description: "Reads the checked address" } });
    await flight.pendChange(increment, { record: checked, fields: { title: "Rejects an unchecked address", description: "Nothing unchecked" } });

    assert.deepEqual(await pendingOf(increment), [
      { record: edge, type: "edge", base: 0, before: {}, after: { from: link.id, to: form.id, description: "Reads the checked address" } },
      { record: checked, type: "contract", base: 0, before: {}, after: { edge, title: "2.1 · Rejects an unchecked address", description: "Nothing unchecked" } },
    ]);
    assert.equal(await records.get(edge), null);
    assert.equal(await records.get(checked), null);
  }));

  test("10.97 a retirement pended on a waiting link or contract is refused, naming it and to drop it instead, with nothing written and both still waiting", () => withLibrary(backend, async (library) => {
    const { flight, transactions } = library;
    const { form, link, active, linked, promised, waitingOn } = await linkedPlan(library);
    const increment = await active();
    const edge = await linked(increment, link, form);
    const checked = await promised(increment, edge, "Checks the address");
    const before = await transactions.history();

    for (const [type, record] of [["edge", edge], ["contract", checked]] as const) {
      await assert.rejects(
        flight.pendChange(increment, { record, retire: "not wanted" }),
        { name: "RangeError", message: `${type} ${JSON.stringify(record)} only waits on this increment: drop it from the increment instead of retiring it` },
      );
    }

    assert.deepEqual(await waitingOn(increment), [edge, checked]);
    assert.deepEqual(await transactions.history(), before, "nothing was written");
  }));

  test("10.97 dropping a waiting contract drops it alone, and dropping a waiting link drops its waiting contracts with it, another link's left waiting", () => withLibrary(backend, async (library) => {
    const { work, flight, transactions } = library;
    const { form, link, mail, active, linked, promised, waitingOn } = await linkedPlan(library);
    const increment = await active();
    const reads = await linked(increment, link, form);
    const first = await promised(increment, reads, "Reads the address");
    const second = await promised(increment, reads, "Reads nothing else");
    const sends = await linked(increment, mail, form);
    const third = await promised(increment, sends, "Mails the address");
    const live = await work.projectTree();

    await flight.dropPending(increment, first, "said elsewhere");
    assert.deepEqual(await waitingOn(increment), [reads, second, sends, third]);
    await flight.dropPending(increment, reads, "the link is not needed");
    assert.deepEqual(await waitingOn(increment), [sends, third]);
    const reason = (await transactions.history({ id: increment, newest: 1 }))[0]!.reason ?? "";
    assert.ok(reason.includes(reads) && reason.includes("the link is not needed"), reason);
    assert.deepEqual(await work.projectTree(), live, "the live plan is as it was");
  }));

  test("10.97 a link added from a capability whose depends_on list is already pending is not undone by it: both land, the link under its id with its description and contract", () => withLibrary(backend, async (library) => {
    const { work, flight, records } = library;
    const { form, link, mail, active, linked, promised } = await linkedPlan(library);
    const increment = await active();
    await flight.pendChange(increment, { record: mail.id, fields: { dependsOn: [form.id] } });
    const edge = await linked(increment, mail, link, "Mails the link");
    const checked = await promised(increment, edge, "The mail holds the link");

    const branch = (await flight.withPending(increment, await work.projectTree()))!;
    assert.deepEqual([...branch.stories[0]!.capabilities.find(({ id }) => id === mail.id)!.dependsOn].sort(), [form.id, link.id].sort());

    const landed = await flight.applyPending(increment, "#45");
    assert.equal(landed?.residue, undefined, JSON.stringify(landed?.residue?.changes));
    assert.deepEqual([...(await work.dependsOn(mail.id))!].sort(), [form.id, link.id].sort());
    assert.deepEqual((await records.get(edge))?.fields, { from: mail.id, to: link.id, description: "Mails the link" });
    assert.deepEqual((await records.get(checked))?.fields, { edge, title: "3.1 · The mail holds the link" });
  }));

  test("10.97 a waiting link dropped leaves the pending depends_on list it joined, so the landing does not make it", () => withLibrary(backend, async (library) => {
    const { work, flight } = library;
    const { form, link, mail, active, linked } = await linkedPlan(library);
    const increment = await active();
    await flight.pendChange(increment, { record: mail.id, fields: { dependsOn: [form.id] } });
    const edge = await linked(increment, mail, link);
    await flight.dropPending(increment, edge, "not needed");

    const landed = await flight.applyPending(increment, "#46");
    assert.equal(landed?.residue, undefined, JSON.stringify(landed?.residue?.changes));
    assert.deepEqual(await work.dependsOn(mail.id), [form.id]);
  }));

  test("10.97 a depends_on list leaving out a link that waits from that capability is refused with nothing written, and one naming it is taken", () => withLibrary(backend, async (library) => {
    const { flight, transactions } = library;
    const { form, link, mail, active, linked } = await linkedPlan(library);
    const increment = await active();
    const edge = await linked(increment, mail, link);

    const before = await transactions.history();
    await assert.rejects(
      flight.pendChange(increment, { record: mail.id, fields: { dependsOn: [form.id] } }),
      (error: unknown) => error instanceof Error && (error.message.includes(edge) || error.message.includes(link.id)),
      "the refusal names the waiting link it leaves out",
    );
    assert.deepEqual(await transactions.history(), before, "nothing was written");
    const taken = await flight.pendChange(increment, { record: mail.id, fields: { dependsOn: [form.id, link.id] } });
    assert.ok(taken !== null && "pending" in taken, JSON.stringify(taken));
  }));
});
