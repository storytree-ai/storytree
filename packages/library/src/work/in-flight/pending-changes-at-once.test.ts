import assert from "node:assert/strict";
import { test } from "node:test";

import type { SchemaRecord, SchemaRecords } from "../../records/index.js";
import type { WorkModel } from "../../map/index.js";
import { WorkInFlight } from "../index.js";
import { ARC, memory, postgres, WORK, type Instance, type Library } from "./testing/pending-changes.js";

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

function holdingRetire(records: SchemaRecords, id: string): { readonly reached: Promise<void>; release(): void } {
  let reach!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolve) => (reach = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  const retire = records.retire.bind(records);
  records.retire = async (...given: Parameters<SchemaRecords["retire"]>) => {
    if (given[0] === id) {
      reach();
      await released;
    }
    return retire(...given);
  };
  return { reached, release };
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

  contract("10.86", "a change pended while a merge applies a change that sets only a same-story dependsOn stays pending, not stale, and applies at the next merge", async (library) => {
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
  });

  contract("10.86", "after an earlier merge's apply and a later live edit, a change pended while a same-story dependsOn is applied stays pending, not stale, and applies at the next merge", async (library) => {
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
  });

  contract("10.86", "a change pended while a landed close applies a change that sets only a same-story dependsOn is applied before the increment closes", async (library) => {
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
  });

  contract("10.86", "a stale entry and a refused entry that each gain a change while a merge's apply runs stay pending with the newer value, and no residue is made for them", async (library) => {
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
  });

  contract("10.86", "a retirement pended again with a new reason while a merge's apply is retiring its record leaves nothing pending on the retired record", async (library) => {
    const { flight, records } = library;
    const { increment, capabilities } = await held(library, ["1 · Email form", "2 · Mailer"]);
    const mail = capabilities[1]!;
    await flight.pendChange(increment, { record: mail, retire: "unwanted" });
    const applier = await library.another();
    const editor = holdingRetire(applier.records, mail);
    const applying = new WorkInFlight(applier.records, applier.work).applyPending(increment, "#41");
    await Promise.race([editor.reached, applying]);

    await flight.pendChange(increment, { record: mail, retire: "the link is sent some other way" });
    editor.release();

    assert.deepEqual(await applying, { applied: [mail] });
    assert.equal(await records.get(mail), null);
    assert.deepEqual(await onList(records, increment), []);
    assert.deepEqual(await flight.stalePending(increment), []);
  });
}
