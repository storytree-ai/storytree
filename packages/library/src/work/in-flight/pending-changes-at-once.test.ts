import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { SchemaRecord, SchemaRecords } from "../../records/index.js";
import type { WorkModel } from "../../map/index.js";
import { WorkInFlight } from "../index.js";
import { ARC, memory, postgres, WORK, type Instance, type Library } from "./testing/pending-changes.js";
import { withLibrary } from "./testing/with-library.js";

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

function holdingAfterNewLink(work: WorkModel): { readonly held: WorkModel; readonly reached: Promise<void>; release(): void } {
  let reach!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolve) => (reach = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  const held = Object.create(work) as WorkModel;
  held.addEdge = async (...given: Parameters<WorkModel["addEdge"]>) => {
    const added = await work.addEdge(...given);
    reach();
    await released;
    return added;
  };
  held.addContract = work.addContract.bind(work);
  return { held, reached, release };
}

function holdingWrite(records: SchemaRecords, method: "create" | "edit" | "retire", first: string): { readonly reached: Promise<void>; release(): void } {
  let reach!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolve) => (reach = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  const write = (records[method] as (...given: unknown[]) => Promise<unknown>).bind(records);
  records[method] = (async (...given: unknown[]) => {
    if (given[0] === first) {
      reach();
      await released;
    }
    return write(...given);
  }) as never;
  return { reached, release };
}

function cuttingAfterWrite(work: WorkModel, capability: string): { readonly cut: WorkModel; readonly written: Promise<void>; resume(): void } {
  let wrote!: () => void;
  let resume!: () => void;
  const written = new Promise<void>((resolve) => (wrote = resolve));
  const resumed = new Promise<void>((resolve) => (resume = resolve));
  const cut = Object.create(work) as WorkModel;
  cut.editCapability = async (...given: Parameters<WorkModel["editCapability"]>) => {
    const edited = await work.editCapability(...given);
    if (given[0] !== capability) return edited;
    wrote();
    await resumed;
    return edited;
  };
  return { cut, written, resume };
}

function cuttingAfterRetire(records: SchemaRecords, id: string): Promise<void> {
  return new Promise((retired) => {
    const retire = records.retire.bind(records);
    records.retire = async (...given: Parameters<SchemaRecords["retire"]>) => {
      await retire(...given);
      if (given[0] !== id) return;
      retired();
      await new Promise<never>(() => {});
    };
  });
}

async function titleAndDescription(records: SchemaRecords, capability: string): Promise<[string, string | undefined] | null> {
  const record = (await records.get(capability)) as SchemaRecord<"capability"> | null;
  return record === null ? null : [record.fields.title, record.fields.description];
}

async function titlesOnList(records: SchemaRecords, increment: string): Promise<[string, unknown][]> {
  return (await onList(records, increment)).map(([record, after]) => [record, (after as { title?: string }).title]);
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

for (const backend of [memory, postgres]) describe(backend.label, () => {
  test("10.85 seven changes pended together on one increment from seven library instances are all on its list", () => withLibrary(backend, async (library) => {
    const { records } = library;
    const { increment, capabilities } = await held(library, ["1 · One", "2 · Two", "3 · Three", "4 · Four", "5 · Five", "6 · Six", "7 · Seven"]);
    const instances: Instance[] = [];
    for (const _ of capabilities) instances.push(await library.another());

    await Promise.all(capabilities.map((record, index) => instances[index]!.flight.pendChange(increment, { record, fields: { title: `${index + 1} · Renamed` } })));

    assert.deepEqual(await onList(records, increment), byRecord(capabilities.map((record, index) => [record, { title: `${index + 1} · Renamed` }])));
  }));

  test("10.85 pends, drops and trims started together from separate library instances leave the list holding every change pended and none dropped or trimmed off", () => withLibrary(backend, async (library) => {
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
  }));

  test("10.86 a change to another record pended while a merge's apply is writing is still on the list afterwards, its live record untouched", () => withLibrary(backend, async (library) => {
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
  }));

  test("10.86 a field added, a value changed and a retirement pended onto entries a merge's apply is writing stay pending, none stale, and apply at the next merge", () => withLibrary(backend, async (library) => {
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
  }));

  test("10.86 a waiting link's description and a waiting contract edited while a merge's apply is creating them stay pending as ordinary edits, not stale, and apply at the next merge", () => withLibrary(backend, async (library) => {
    const { flight, records } = library;
    const { arc, increment, capabilities } = await held(library, ["1 · Email form", "2 · Confirmation link"]);
    const [form, link] = capabilities as [string, string];
    const waits = async (change: Parameters<WorkInFlight["pendNew"]>[1]): Promise<string> => {
      const result = await flight.pendNew(increment, change);
      assert.ok(result !== null && "pending" in result, JSON.stringify(result));
      return result.pending.record;
    };
    const edge = await waits({ type: "edge", fields: { from: link, to: form, description: "Reads the typed address" } });
    const checked = await waits({ type: "contract", fields: { edge, title: "Checks the address" } });
    const fieldsOf = async (id: string) => (await records.get(id))?.fields;
    const applier = await library.another();
    const editor = holdingAfterNewLink(applier.work);
    const applying = new WorkInFlight(applier.records, editor.held).applyPending(increment, "#41");
    await Promise.race([editor.reached, applying]);

    await flight.pendChange(increment, { record: edge, fields: { description: "Reads the checked address" } });
    await flight.pendChange(increment, { record: checked, fields: { title: "Rejects an unchecked address" } });
    editor.release();

    assert.deepEqual(await applying, { applied: [edge, checked] });
    assert.deepEqual([await fieldsOf(edge), await fieldsOf(checked)], [{ from: link, to: form, description: "Reads the typed address" }, { edge, title: "2.1 · Checks the address" }]);
    const left = ((await records.get(increment)) as SchemaRecord<"increment">).fields.pending ?? [];
    assert.deepEqual(left.map(({ base: _, ...change }) => change), [
      { record: edge, type: "edge", before: { description: "Reads the typed address" }, after: { description: "Reads the checked address" } },
      { record: checked, type: "contract", before: { title: "2.1 · Checks the address" }, after: { title: "2.1 · Rejects an unchecked address" } },
    ]);
    assert.deepEqual(await flight.stalePending(increment), []);

    assert.deepEqual(await flight.applyPending(increment, "#42"), { applied: [edge, checked] });
    assert.deepEqual([await fieldsOf(edge), await fieldsOf(checked)], [{ from: link, to: form, description: "Reads the checked address" }, { edge, title: "2.1 · Rejects an unchecked address" }]);
    assert.deepEqual(await onList(records, increment), []);
    assert.equal((await flight.arcView(arc))?.increments.length, 1, "no residue");
  }));

  test("10.86 a change pended while a landed close is applying is applied before the increment closes, and one pended after it closed is refused", () => withLibrary(backend, async (library) => {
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
  }));

  test("10.86 a change pended from one library instance as another closes the increment landed is either applied or refused as closed, never left on the closed increment", () => withLibrary(backend, async (library) => {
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
  }));

  test("10.86 a change pended while a merge applies a change that sets only a same-story dependsOn stays pending, not stale, and applies at the next merge", () => withLibrary(backend, async (library) => {
    const { flight, records, work } = library;
    const { increment, capabilities } = await held(library, ["1 · Email form", "2 · Confirmation link"]);
    const [form, link] = capabilities as [string, string];
    await flight.pendChange(increment, { record: form, fields: { dependsOn: [link] } });
    const applier = await library.another();
    const editor = holding(applier.work, form);
    const applying = new WorkInFlight(applier.records, editor.held).applyPending(increment, "#41");
    await Promise.race([editor.reached, applying]);

    await flight.pendChange(increment, { record: form, fields: { title: "1 · Address form" } });
    editor.release();

    assert.deepEqual(await applying, { applied: [form] });
    assert.deepEqual(await titlesOnList(records, increment), [[form, "1 · Address form"]]);
    assert.deepEqual([await work.dependsOn(form), await titleOf(records, form)], [[link], "1 · Email form"]);
    assert.deepEqual(await flight.stalePending(increment), []);
    assert.deepEqual(await flight.applyPending(increment, "#42"), { applied: [form] });
    assert.deepEqual([await work.dependsOn(form), await titleOf(records, form)], [[link], "1 · Address form"]);
    assert.deepEqual(await onList(records, increment), []);
  }));

  test("10.86 after an earlier merge's apply and a later live edit, a change pended while a same-story dependsOn is applied stays pending, not stale, and applies at the next merge", () => withLibrary(backend, async (library) => {
    const { flight, records, work } = library;
    const { increment, capabilities } = await held(library, ["1 · Email form", "2 · Confirmation link"]);
    const [form, link] = capabilities as [string, string];
    await flight.pendChange(increment, { record: form, fields: { title: "1 · Address form" } });
    assert.deepEqual(await flight.applyPending(increment, "#41"), { applied: [form] });
    await work.editCapability(form, { description: "Typed by hand" }, { actor: "session:other" });
    await flight.pendChange(increment, { record: form, fields: { dependsOn: [link] } });
    const applier = await library.another();
    const editor = holding(applier.work, form);
    const applying = new WorkInFlight(applier.records, editor.held).applyPending(increment, "#42");
    await Promise.race([editor.reached, applying]);

    await flight.pendChange(increment, { record: form, fields: { description: "Where they type it" } });
    editor.release();

    assert.deepEqual(await applying, { applied: [form] });
    assert.deepEqual((await onList(records, increment)).map(([record]) => record), [form]);
    assert.deepEqual(await flight.stalePending(increment), []);
    assert.deepEqual(await flight.applyPending(increment, "#43"), { applied: [form] });
    const edited = (await records.get(form)) as SchemaRecord<"capability">;
    assert.deepEqual([edited.fields.title, edited.fields.description, await work.dependsOn(form)], ["1 · Address form", "Where they type it", [link]]);
    assert.deepEqual(await onList(records, increment), []);
  }));

  test("10.86 a change pended while a landed close applies a change that sets only a same-story dependsOn is applied before the increment closes", () => withLibrary(backend, async (library) => {
    const { flight, records, work } = library;
    const { arc, increment, capabilities } = await held(library, ["1 · Email form", "2 · Confirmation link"]);
    const [form, link] = capabilities as [string, string];
    await flight.pendChange(increment, { record: form, fields: { dependsOn: [link] } });
    const closer = await library.another();
    const editor = holding(closer.work, form);
    const closing = new WorkInFlight(closer.records, editor.held).closeIncrement(increment, { pr: "#41", disposition: "landed" });
    await Promise.race([editor.reached, closing]);

    await flight.pendChange(increment, { record: form, fields: { title: "1 · Address form" } });
    editor.release();

    assert.equal((await closing)?.fields.status, "closed");
    assert.deepEqual([await work.dependsOn(form), await titleOf(records, form)], [[link], "1 · Address form"]);
    assert.deepEqual(await onList(records, increment), []);
    assert.equal((await flight.arcView(arc))?.increments.length, 1, "no residue");
  }));

  test("10.86 a stale entry and a refused entry that each gain a change while a merge's apply runs stay pending with the newer value, and no residue is made for them", () => withLibrary(backend, async (library) => {
    const { flight, records, work } = library;
    const { arc, increment, capabilities } = await held(library, ["1 · Email form", "2 · Confirmation link", "3 · Mailer"]);
    const [form, link, mail] = capabilities as [string, string, string];
    await flight.pendChange(increment, { record: link, fields: { title: "1 · Link" } });
    await flight.pendChange(increment, { record: mail, fields: { title: "3 · Sender" } });
    await flight.pendChange(increment, { record: form, fields: { title: "1 · Address form" } });
    await work.editCapability(mail, { title: "3 · Mailer by hand" }, { actor: "session:other" });
    const applier = await library.another();
    const editor = holding(applier.work, form);
    const applying = new WorkInFlight(applier.records, editor.held).applyPending(increment, "#41");
    await Promise.race([editor.reached, applying]);

    await flight.pendChange(increment, { record: link, fields: { title: "2 · Link" } });
    await flight.pendChange(increment, { record: mail, fields: { title: "3 · Newer sender" } });
    editor.release();

    assert.deepEqual(await applying, { applied: [form] });
    assert.deepEqual(await onList(records, increment), byRecord([
      [link, { title: "2 · Link" }],
      [mail, { title: "3 · Newer sender" }],
    ]));
    assert.deepEqual([await titleOf(records, link), await titleOf(records, mail)], ["2 · Confirmation link", "3 · Mailer by hand"]);
    assert.equal((await flight.arcView(arc))?.increments.length, 1, "no residue");
  }));

  test("10.86 a retirement pended again with a new reason while a merge's apply is retiring its record leaves nothing pending on the retired record", () => withLibrary(backend, async (library) => {
    const { flight, records } = library;
    const { increment, capabilities } = await held(library, ["1 · Email form", "2 · Mailer"]);
    const mail = capabilities[1]!;
    await flight.pendChange(increment, { record: mail, retire: "unwanted" });
    const applier = await library.another();
    const editor = holdingWrite(applier.records, "retire", mail);
    const applying = new WorkInFlight(applier.records, applier.work).applyPending(increment, "#41");
    await Promise.race([editor.reached, applying]);

    await flight.pendChange(increment, { record: mail, retire: "the link is sent some other way" });
    editor.release();

    assert.deepEqual(await applying, { applied: [mail] });
    assert.equal(await records.get(mail), null);
    assert.deepEqual(await onList(records, increment), []);
    assert.deepEqual(await flight.stalePending(increment), []);
  }));

  const repended = (change: { fields: { title?: string; description?: string } } | { retire: string }, left: readonly [string, string | undefined] | null) => async (library: Library) => {
    const { flight, records } = library;
    const { increment, capabilities } = await held(library, ["1 · Email form"]);
    const form = capabilities[0]!;
    await flight.pendChange(increment, { record: form, fields: { title: "1 · Address form" } });
    const applier = await library.another();
    const editor = cuttingAfterWrite(applier.work, form);
    const applying = new WorkInFlight(applier.records, editor.cut).applyPending(increment, "#41");
    await Promise.race([editor.written, applying]);

    await flight.pendChange(increment, { record: form, ...change });

    assert.deepEqual(await flight.stalePending(increment), []);
    assert.deepEqual(await flight.applyPending(increment, "#42"), { applied: [form] });
    assert.deepEqual(await titleAndDescription(records, form), left);
    assert.deepEqual(await onList(records, increment), []);
  };

  test("10.86 after a merge's apply is cut off having written a record, a field added to it pended then is written by the next apply, not counted applied", () => withLibrary(backend, repended({ fields: { description: "Where they type it" } }, ["1 · Address form", "Where they type it"])));
  test("10.86 after a merge's apply is cut off having written a record, a new value for its field pended then is written by the next apply, not counted applied", () => withLibrary(backend, repended({ fields: { title: "1 · Sign-up form" } }, ["1 · Sign-up form", undefined])));
  test("10.86 after a merge's apply is cut off having written a record, a retirement of its record pended then is written by the next apply, not counted applied", () => withLibrary(backend, repended({ retire: "visitors sign up some other way" }, null)));

  test("10.86 a field pended before a merge's apply writes its record, the apply then cut off after that write, is written by the next apply", () => withLibrary(backend, async (library) => {
    const { flight, records } = library;
    const { increment, capabilities } = await held(library, ["1 · Email form"]);
    const form = capabilities[0]!;
    await flight.pendChange(increment, { record: form, fields: { title: "1 · Address form" } });
    const applier = await library.another();
    const cutter = cuttingAfterWrite(applier.work, form);
    const editor = holding(cutter.cut, form);
    const applying = new WorkInFlight(applier.records, editor.held).applyPending(increment, "#41");
    await Promise.race([editor.reached, applying]);

    await flight.pendChange(increment, { record: form, fields: { description: "Where they type it" } });
    editor.release();
    await Promise.race([cutter.written, applying]);

    assert.deepEqual(await flight.stalePending(increment), []);
    assert.deepEqual(await flight.applyPending(increment, "#42"), { applied: [form] });
    assert.deepEqual(await titleAndDescription(records, form), ["1 · Address form", "Where they type it"]);
    assert.deepEqual(await onList(records, increment), []);
  }));

  test("10.86 after a merge's apply is cut off having written every value of an entry, the next apply counts it applied and writes nothing more to the record", () => withLibrary(backend, async (library) => {
    const { flight, records, transactions } = library;
    const { increment, capabilities } = await held(library, ["1 · Email form"]);
    const form = capabilities[0]!;
    await flight.pendChange(increment, { record: form, fields: { title: "1 · Address form", description: "Where they type it" } });
    const applier = await library.another();
    const editor = cuttingAfterWrite(applier.work, form);
    const applying = new WorkInFlight(applier.records, editor.cut).applyPending(increment, "#41");
    await Promise.race([editor.written, applying]);
    const written = await transactions.history({ id: form });

    assert.deepEqual(await flight.applyPending(increment, "#42"), { applied: [form] });

    assert.deepEqual(await transactions.history({ id: form }), written);
    assert.deepEqual(await onList(records, increment), []);
  }));

  test("10.86 after a merge's apply is cut off having written an entry that clears a field, the next apply counts it applied and writes nothing more to the record", () => withLibrary(backend, async (library) => {
    const { flight, records, transactions, work } = library;
    const { increment, capabilities } = await held(library, ["1 · Email form"]);
    const form = capabilities[0]!;
    await work.editCapability(form, { description: "Where they type it" });
    await flight.pendChange(increment, { record: form, fields: { description: null } });
    const applier = await library.another();
    const editor = cuttingAfterWrite(applier.work, form);
    const applying = new WorkInFlight(applier.records, editor.cut).applyPending(increment, "#41");
    await Promise.race([editor.written, applying]);
    const written = await transactions.history({ id: form });
    assert.deepEqual(await titleAndDescription(records, form), ["1 · Email form", undefined]);

    assert.deepEqual(await flight.applyPending(increment, "#42"), { applied: [form] });

    assert.deepEqual(await transactions.history({ id: form }), written);
    assert.deepEqual(await onList(records, increment), []);
  }));

  test("10.86 after a merge's apply is cut off having retired a record, before its list write, the next apply counts the retirement applied and queues no residue", () => withLibrary(backend, async (library) => {
    const { flight, records } = library;
    const { arc, increment, capabilities } = await held(library, ["1 · Mailer"]);
    const mail = capabilities[0]!;
    await flight.pendChange(increment, { record: mail, retire: "unwanted" });
    const applier = await library.another();
    const retired = cuttingAfterRetire(applier.records, mail);
    const applying = new WorkInFlight(applier.records, applier.work).applyPending(increment, "#41");
    await Promise.race([retired, applying]);
    assert.deepEqual([await records.get(mail), await onList(records, increment)], [null, [[mail, "unwanted"]]]);

    assert.deepEqual(await flight.applyPending(increment, "#42"), { applied: [mail] });

    assert.deepEqual(await onList(records, increment), []);
    assert.equal((await flight.arcView(arc))?.increments.length, 1, "no residue");
  }));

  test("10.86 a change pended to a record the running apply has already written and taken off the list, over a later live edit, stays pending, not stale, and applies at the next merge", () => withLibrary(backend, async (library) => {
    const { flight, records, work } = library;
    const { increment, capabilities } = await held(library, ["1 · Email form", "2 · Mailer"]);
    const [form, mail] = capabilities as [string, string];
    await flight.pendChange(increment, { record: form, fields: { title: "1 · Address form" } });
    await flight.pendChange(increment, { record: mail, fields: { title: "2 · Sender" } });
    const applier = await library.another();
    const editor = holding(applier.work, mail);
    const applying = new WorkInFlight(applier.records, editor.held).applyPending(increment, "#41");
    await Promise.race([editor.reached, applying]);

    await work.editCapability(form, { title: "1 · Typed by hand" }, { actor: "session:other" });
    await flight.pendChange(increment, { record: form, fields: { title: "1 · Sign-up form" } });
    editor.release();

    assert.deepEqual(await applying, { applied: [form, mail] });
    assert.deepEqual(await titlesOnList(records, increment), [[form, "1 · Sign-up form"]]);
    assert.deepEqual(await flight.stalePending(increment), []);
    assert.deepEqual(await flight.applyPending(increment, "#42"), { applied: [form] });
    assert.equal(await titleOf(records, form), "1 · Sign-up form");
  }));

  test("10.86 a change pended under a merge's apply, whose record another session retires before the apply takes the written entry off the list, is still pending and named stale", () => withLibrary(backend, async (library) => {
    const { flight, records } = library;
    const { increment, capabilities } = await held(library, ["1 · Email form"]);
    const form = capabilities[0]!;
    await flight.pendChange(increment, { record: form, fields: { title: "1 · Address form" } });
    const applier = await library.another();
    const editor = cuttingAfterWrite(applier.work, form);
    const applying = new WorkInFlight(applier.records, editor.cut).applyPending(increment, "#41");
    await Promise.race([editor.written, applying]);

    await flight.pendChange(increment, { record: form, fields: { title: "1 · Sign-up form" } });
    await records.retire(form, "visitors sign up some other way", { actor: "session:other" });
    editor.resume();

    assert.deepEqual(await applying, { applied: [form] });
    assert.deepEqual(await titlesOnList(records, increment), [[form, "1 · Sign-up form"]]);
    assert.deepEqual((await flight.stalePending(increment))?.map(({ record, moved }) => [record, moved.action]), [[form, "retired"]]);
  }));

  test("10.86 a change pended under a merge's apply is compared afterwards with what that apply wrote: marking the record built leaves it not stale, a description typed where it had none names it stale", () => withLibrary(backend, async (library) => {
    const { flight, work } = library;
    const { increment, capabilities } = await held(library, ["1 · Email form"]);
    const form = capabilities[0]!;
    await flight.pendChange(increment, { record: form, fields: { title: "1 · Address form" } });
    const applier = await library.another();
    const editor = holding(applier.work, form);
    const applying = new WorkInFlight(applier.records, editor.held).applyPending(increment, "#41");
    await Promise.race([editor.reached, applying]);
    await flight.pendChange(increment, { record: form, fields: { description: "Where they type it" } });
    editor.release();
    await applying;

    await work.setProposed(form, false, { actor: "session:other" });
    assert.deepEqual(await flight.stalePending(increment), []);

    await work.editCapability(form, { description: "Typed by hand" }, { actor: "session:other" });
    assert.deepEqual((await flight.stalePending(increment))?.map(({ record }) => record), [form]);
  }));

  test("10.86 of two stale entries one of which gains a change while a merge's apply runs, the residue names only the other, and the one that gained a change stays pending", () => withLibrary(backend, async (library) => {
    const { flight, records, work } = library;
    const { increment, capabilities } = await held(library, ["1 · Email form", "2 · Confirmation link", "3 · Mailer"]);
    const [form, link, mail] = capabilities as [string, string, string];
    await flight.pendChange(increment, { record: link, fields: { title: "2 · Link" } });
    await flight.pendChange(increment, { record: mail, fields: { title: "3 · Sender" } });
    await flight.pendChange(increment, { record: form, fields: { title: "1 · Address form" } });
    await work.editCapability(link, { title: "2 · Link by hand" }, { actor: "session:other" });
    await work.editCapability(mail, { title: "3 · Mailer by hand" }, { actor: "session:other" });
    const applier = await library.another();
    const editor = holding(applier.work, form);
    const applying = new WorkInFlight(applier.records, editor.held).applyPending(increment, "#41");
    await Promise.race([editor.reached, applying]);

    await flight.pendChange(increment, { record: mail, fields: { title: "3 · Newer sender" } });
    editor.release();

    const residue = (await applying)!.residue!;
    assert.deepEqual(residue.changes.map(({ record }) => record), [link]);
    const { body } = ((await records.get(residue.increment)) as SchemaRecord<"increment">).fields;
    assert.deepEqual([body.includes(link), body.includes(mail)], [true, false], body);
    assert.deepEqual(await onList(records, increment), [[mail, { title: "3 · Newer sender" }]]);
  }));
});

async function pendedWhileHeld(library: Library, increment: string, record: string, holder: { readonly reached: Promise<void>; release(): void }, applying: Promise<unknown>): Promise<void> {
  const pender = await library.another();
  await Promise.race([holder.reached, applying]);
  const pended = pender.flight.pendChange(increment, { record, fields: { title: "3 · Link" } });
  await new Promise<void>((resolve) => setImmediate(resolve));
  holder.release();
  await Promise.all([pended, applying]);
}

test(`10.86 [${memory.label}] a change pended from another instance between an apply's read of the list and its write after an applied change is still pending`, async () => {
  const library = await memory.open();
  const { flight, records } = library;
  const { increment, capabilities } = await held(library, ["1 · Email form", "2 · Mailer", "3 · Confirmation link"]);
  const [form, mail, link] = capabilities as [string, string, string];
  await flight.pendChange(increment, { record: form, fields: { title: "1 · Address form" } });
  await flight.pendChange(increment, { record: mail, fields: { title: "2 · Sender" } });
  const applier = await library.another();
  const holder = holdingWrite(applier.records, "edit", increment);
  const applying = applier.flight.applyPending(increment, "#41");

  await pendedWhileHeld(library, increment, link, holder, applying);

  assert.deepEqual(await applying, { applied: [form, mail] });
  assert.deepEqual(await onList(records, increment), [[link, { title: "3 · Link" }]]);
});

test(`10.86 [${memory.label}] a change pended from another instance between an apply's read of the list and its closing write, as it queues a stale entry's residue, is still pending`, async () => {
  const library = await memory.open();
  const { flight, records, work } = library;
  const { increment, capabilities } = await held(library, ["1 · Email form", "2 · Confirmation link"]);
  const [form, link] = capabilities as [string, string];
  await flight.pendChange(increment, { record: form, fields: { title: "1 · Address form" } });
  await work.editCapability(form, { title: "1 · Typed by hand" }, { actor: "session:other" });
  const applier = await library.another();
  const holder = holdingWrite(applier.records, "create", "increment");
  const applying = applier.flight.applyPending(increment, "#41");

  await pendedWhileHeld(library, increment, link, holder, applying);

  assert.deepEqual((await applying)?.residue?.changes.map(({ record }) => record), [form]);
  assert.deepEqual(await onList(records, increment), [[link, { title: "3 · Link" }]]);
});

test(`10.86 [${memory.label}] a change pended from another instance between a landed close's read of the list and its closing write is refused as closed, not left on the closed increment`, async () => {
  const library = await memory.open();
  const { records } = library;
  const { increment, capabilities } = await held(library, ["1 · Email form"]);
  const closer = await library.another();
  const holder = holdingWrite(closer.records, "edit", increment);
  const closing = closer.flight.closeIncrement(increment, { pr: "#41", disposition: "landed" });

  await assert.rejects(pendedWhileHeld(library, increment, capabilities[0]!, holder, closing), /RangeError: .*is closed/);

  assert.equal((await closing)?.fields.status, "closed");
  assert.deepEqual(await onList(records, increment), []);
});
