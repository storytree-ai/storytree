import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { DependencyLoopError, type SchemaRecord, type SchemaRecords } from "../../records/index.js";
import type { WorkModel } from "../../map/index.js";
import { WorkInFlight } from "../index.js";
import { ARC, memory, postgres, WORK, type Library } from "./testing/pending-changes.js";
import { withLibrary } from "./testing/with-library.js";

const sorted = (...ids: string[]): string[] => [...ids].sort();

async function listPlan({ work, flight }: Library, alsoLinked: readonly string[] = []) {
  const arc = await flight.createArc(ARC);
  const story = await work.addStory({ title: "Visitor can sign up" });
  const add = async (title: string, storyId = story.id): Promise<string> => (await work.addCapability({ title, story: storyId })).id;
  const form = await add("1 · Email form");
  const link = await add("2 · Confirmation link");
  const mail = await add("3 · Mailer");
  const digest = await add("4 · Digest");
  const receipts = await add("5 · Receipts");
  const toLink = (await work.addEdge({ from: form, to: link })).id;
  const olderLinks: string[] = [];
  for (const title of alsoLinked) olderLinks.push((await work.addEdge({ from: form, to: await add(title) })).id);
  const increment = (await flight.addIncrement({ arc: arc.id, ...WORK })).id;
  await flight.advanceIncrement(increment, "active");

  const another = async (): Promise<string> => add("Sender", (await work.addStory({ title: "Visitor gets mail" })).id);
  const addedLive = async (to: string, from = form): Promise<string> => (await work.addEdge({ from, to }, { actor: "session:other" })).id;
  const list = async (dependsOn: string[] | undefined, record = form): Promise<void> => {
    const result = await flight.pendChange(increment, { record, fields: { dependsOn } });
    assert.ok(result !== null && "pending" in result, JSON.stringify(result));
  };
  const reached = async (id = form): Promise<string[]> => sorted(...(await work.dependsOn(id))!);
  const shown = async (): Promise<string[]> => {
    const branch = (await flight.withPending(increment, await work.projectTree()))!;
    return sorted(...branch.stories.find(({ id }) => id === story.id)!.capabilities.find(({ id }) => id === form)!.dependsOn);
  };
  const lands = async (pr = "#41"): Promise<void> => {
    assert.deepEqual(await flight.applyPending(increment, pr), { applied: [form] });
  };
  return { story, add, another, form, link, mail, digest, receipts, toLink, olderLinks, increment, addedLive, list, reached, shown, lands };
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

async function whileApplying(library: Library, form: string, increment: string, meanwhile: () => Promise<void>): Promise<void> {
  const applier = await library.another();
  const editor = holding(applier.work, form);
  const applying = new WorkInFlight(applier.records, editor.held).applyPending(increment, "#41");
  await Promise.race([editor.reached, applying]);
  await meanwhile();
  editor.release();
  assert.deepEqual(await applying, { applied: [form] });
}

function pausingAfterFirstRead(records: SchemaRecords, type: string): { readonly reached: Promise<void>; paused(): boolean; release(): void } {
  let reach!: () => void;
  let release!: () => void;
  let paused = false;
  const reached = new Promise<void>((resolve) => (reach = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  const read = (records.list as (...given: unknown[]) => Promise<unknown>).bind(records);
  records.list = (async (...given: unknown[]) => {
    const found = await read(...given);
    if (given[0] === type && !paused) {
      paused = true;
      reach();
      await released;
    }
    return found;
  }) as never;
  return { reached, paused: () => paused, release };
}

for (const backend of [memory, postgres]) describe(backend.label, () => {
  const loop = (path: readonly string[]) => (error: unknown) => {
    assert.ok(error instanceof DependencyLoopError, `expected a DependencyLoopError, got: ${String(error)}`);
    assert.deepEqual(error.path, path);
    return true;
  };

  test("10.83 a live depends_on edit taken off a pending change that also sets the title leaves the title alone pending, with nothing left of the list", () => withLibrary(backend, async (library) => {
    const { work, flight, records } = library;
    const { form, link, mail, increment } = await listPlan(library);
    const pended = await flight.pendChange(increment, { record: form, fields: { title: "1 · Address form", dependsOn: [link, mail] } });
    assert.ok(pended !== null && "pending" in pended, JSON.stringify(pended));
    await work.editCapability(form, { dependsOn: [mail] }, { read: { dependsOn: await work.dependsOn(form) } });

    await flight.trimPending(increment, form, ["dependsOn"]);

    assert.deepEqual(((await records.get(increment)) as SchemaRecord<"increment">).fields.pending, [
      { record: form, type: "capability", base: pended.pending.base, before: { title: "1 · Email form" }, after: { title: "1 · Address form" } },
    ]);
  }));

  test("10.102 a link another session added live after a pending depends_on list was written is still there after the landing, beside the links the list names, with no residue", () => withLibrary(backend, async (library) => {
    const { records } = library;
    const { form, link, mail, digest, increment, addedLive, list, reached, lands } = await listPlan(library);
    await list([link, mail]);
    const toDigest = await addedLive(digest);

    await lands();

    assert.deepEqual(await reached(), sorted(link, mail, digest));
    assert.deepEqual((await records.get(toDigest))?.fields, { from: form, to: digest }, "the link added live is the same record");
    assert.equal(((await records.get(increment)) as SchemaRecord<"increment">).fields.pending, undefined);
  }));

  test("10.102 the landing drops the links inside and outside the story that the writer left out and keeps one added live meanwhile, a live edit of the description not making the list stale", () => withLibrary(backend, async (library) => {
    const { work, flight, records } = library;
    const { another, form, link, mail, digest, toLink, increment, addedLive, list, reached, lands } = await listPlan(library);
    const sender = await another();
    await work.editCapability(form, { dependsOn: [link, sender] }, { read: { dependsOn: await work.dependsOn(form) } });
    await list([mail]);
    await addedLive(digest);
    await work.editCapability(form, { description: "Typed by hand" }, { actor: "session:other" });
    assert.deepEqual(await flight.stalePending(increment), []);

    await lands();

    assert.deepEqual(await reached(), sorted(mail, digest));
    assert.equal(await records.get(toLink), null);
  }));

  const leftEmpty = (cleared: readonly [] | undefined) => async (library: Library) => {
    const { digest, addedLive, list, reached, lands } = await listPlan(library);
    await list(cleared === undefined ? undefined : [...cleared]);
    await addedLive(digest);

    await lands();

    assert.deepEqual(await reached(), [digest]);
  };

  test("10.102 a pending depends_on list left empty drops the link the plan showed when it was written and keeps one added live meanwhile", () => withLibrary(backend, leftEmpty([])));
  test("10.102 a pending depends_on list left cleared drops the link the plan showed when it was written and keeps one added live meanwhile", () => withLibrary(backend, leftEmpty(undefined)));

  test("10.102 a link the list names that another session retired live meanwhile is not put back, the link the writer added made", () => withLibrary(backend, async (library) => {
    const { records } = library;
    const { link, mail, toLink, list, reached, lands } = await listPlan(library);
    await list([link, mail]);
    await records.retire(toLink, "the form no longer reads the link", { actor: "session:other" });

    await lands();

    assert.deepEqual(await reached(), [mail]);
  }));

  test("10.102 a link added live meanwhile that holds a contract does not get the list parked: it lands, the link and its contract staying", () => withLibrary(backend, async (library) => {
    const { work, records } = library;
    const { link, mail, digest, addedLive, list, reached, lands } = await listPlan(library);
    await list([link, mail]);
    const toDigest = await addedLive(digest);
    const promise = await work.addContract({ title: "Reads only confirmed addresses", edge: toDigest });

    await lands();

    assert.deepEqual(await reached(), sorted(link, mail, digest));
    assert.deepEqual((await records.get(promise.id))?.fields, promise.fields);
  }));

  test("10.102 a list written again is judged against the plan as it stood at that writing: a link shown then and left out goes, one added live after it stays", () => withLibrary(backend, async (library) => {
    const { link, mail, digest, receipts, addedLive, list, reached, lands } = await listPlan(library);
    await list([link, mail]);
    await addedLive(digest);
    await list([link, mail]);
    await addedLive(receipts);

    await lands();

    assert.deepEqual(await reached(), sorted(link, mail, receipts));
  }));

  test("10.102 a later pending change to another field of the capability does not judge its list again: a link added live between the two still stays", () => withLibrary(backend, async (library) => {
    const { flight, records } = library;
    const { form, link, mail, digest, increment, addedLive, list, reached, lands } = await listPlan(library);
    await list([link, mail]);
    await addedLive(digest);
    await flight.pendChange(increment, { record: form, fields: { title: "1 · Address form" } });

    await lands();

    assert.deepEqual(await reached(), sorted(link, mail, digest));
    assert.equal(((await records.get(form)) as SchemaRecord<"capability">).fields.title, "1 · Address form");
  }));

  test("10.102 a link the increment is pending to retire, named again in its later list, is made again, and one added live meanwhile stays", () => withLibrary(backend, async (library) => {
    const { flight } = library;
    const { form, link, mail, digest, toLink, increment, addedLive, list, reached } = await listPlan(library);
    await flight.pendChange(increment, { record: toLink, retire: "read it some other way" });
    await list([link, mail]);
    await addedLive(digest);

    assert.deepEqual(await flight.applyPending(increment, "#41"), { applied: [toLink, form] });

    assert.deepEqual(await reached(), sorted(link, mail, digest));
  }));

  test("10.102 a list written again while the first is being applied drops what it leaves out of the first at the next landing, and keeps a link added live meanwhile", () => withLibrary(backend, async (library) => {
    const { records } = library;
    const { form, link, mail, digest, receipts, increment, addedLive, list, reached, lands } = await listPlan(library);
    await list([link, mail]);
    const applier = await library.another();
    const editor = holding(applier.work, form);
    const applying = new WorkInFlight(applier.records, editor.held).applyPending(increment, "#41");
    await Promise.race([editor.reached, applying]);

    await list([link, receipts]);
    editor.release();
    assert.deepEqual(await applying, { applied: [form] });
    assert.deepEqual(await reached(), sorted(link, mail), "the first list landed");
    await addedLive(digest);

    await lands("#42");

    assert.deepEqual(await reached(), sorted(link, receipts, digest));
    assert.equal(((await records.get(increment)) as SchemaRecord<"increment">).fields.pending, undefined);
  }));

  test("10.102 a list written again while the first is being applied, by a writer who was shown a link added live and left it out, drops it at the next landing with what the first added", () => withLibrary(backend, async (library) => {
    const { form, link, mail, digest, receipts, increment, addedLive, list, reached, lands } = await listPlan(library);
    await list([link, mail]);
    await addedLive(digest);
    await whileApplying(library, form, increment, () => list([link, receipts]));
    assert.deepEqual(await reached(), sorted(link, mail, digest), "the first list landed");

    await lands("#42");

    assert.deepEqual(await reached(), sorted(link, receipts));
  }));

  test("10.102 a link the first list drops, named again by a list written while the first is being applied, comes back at the next landing", () => withLibrary(backend, async (library) => {
    const { form, link, mail, receipts, increment, list, reached, lands } = await listPlan(library);
    await list([mail]);
    await whileApplying(library, form, increment, () => list([link, receipts]));
    assert.deepEqual(await reached(), [mail], "the first list landed");

    await lands("#42");

    assert.deepEqual(await reached(), sorted(link, receipts));
  }));

  test("10.103 the plan read with the increment's pending changes shows a depends_on list as it then lands: a link added live among them, none retired live, left out or pending retirement", () => withLibrary(backend, async (library) => {
    const { work, flight, records } = library;
    const { form, link, mail, digest, receipts, toLink, olderLinks, increment, addedLive, list, reached, shown } = await listPlan(library, ["6 · Coupons"]);
    const retiring = olderLinks[0]!;
    await addedLive(receipts);
    const pended = await flight.pendChange(increment, { record: retiring, retire: "no coupons on the form" });
    assert.ok(pended !== null && "pending" in pended, JSON.stringify(pended));
    await list([link, mail]);
    await addedLive(digest);
    await records.retire(toLink, "the form no longer reads the link", { actor: "session:other" });
    const live = await work.projectTree();

    assert.deepEqual(await shown(), sorted(mail, digest));

    assert.deepEqual(await work.projectTree(), live, "the live plan is left as it was");
    assert.deepEqual(await flight.applyPending(increment, "#41"), { applied: [retiring, form] });
    assert.deepEqual(await reached(), sorted(mail, digest), "and that is what lands");
  }));

  test("10.103 a new link that closes a loop with a pending depends_on list as it would land, through a link added live since it was written, is refused with nothing written", () => withLibrary(backend, async (library) => {
    const { flight, transactions } = library;
    const { form, link, mail, digest, increment, addedLive, list } = await listPlan(library);
    await list([link, mail]);
    await addedLive(digest);
    const before = await transactions.history();

    await assert.rejects(flight.pendNew(increment, { type: "edge", fields: { from: digest, to: form } }), loop([digest, form, digest]));

    assert.deepEqual(await transactions.history(), before, "nothing was written");
  }));

  test("10.104 a depends_on edit of a capability the increment planned that closes a loop with a waiting link, alone or with a live one, is refused with nothing written, and one closing none is still answered planned here", () => withLibrary(backend, async (library) => {
    const { flight, transactions } = library;
    const { add, form, mail, digest, increment, addedLive } = await listPlan(library);
    await addedLive(form, mail);
    const welcome = await add("6 · Welcome email");
    const waiting = await flight.pendNew(increment, { type: "edge", fields: { from: form, to: welcome } });
    assert.ok(waiting !== null && "pending" in waiting, JSON.stringify(waiting));
    const before = await transactions.history();

    for (const [to, path] of [
      [form, [welcome, form, welcome]],
      [mail, [welcome, mail, form, welcome]],
    ] as const) {
      await assert.rejects(flight.pendChange(increment, { record: welcome, fields: { dependsOn: [to] } }), loop(path));
    }
    assert.deepEqual(await flight.pendChange(increment, { record: welcome, fields: { dependsOn: [digest] } }), { plannedHere: true });
    assert.deepEqual(await transactions.history(), before, "nothing was written");
  }));

  test("10.104 a depends_on edit of a capability the increment planned that closes a loop with a pending depends_on list is refused with nothing written", () => withLibrary(backend, async (library) => {
    const { flight, transactions } = library;
    const { add, form, increment, list } = await listPlan(library);
    const welcome = await add("6 · Welcome email");
    await list([welcome]);
    const before = await transactions.history();

    await assert.rejects(flight.pendChange(increment, { record: welcome, fields: { dependsOn: [form] } }), loop([welcome, form, welcome]));

    assert.deepEqual(await transactions.history(), before, "nothing was written");
  }));

  test("10.105 a list stored with only its cross-story ids before it is read and lands as exactly the links it names: one retired live meanwhile made again, one added live meanwhile retired", () => withLibrary(backend, async (library) => {
    const { work, records, transactions } = library;
    const { another, form, link, mail, digest, toLink, increment, addedLive, reached, shown, lands } = await listPlan(library);
    const sender = await another();
    await work.editCapability(form, { dependsOn: [link, sender] }, { read: { dependsOn: await work.dependsOn(form) } });
    const [latest] = await transactions.history({ id: form, newest: 1 });
    await records.edit(increment, { pending: [{ record: form, type: "capability", base: latest!.seq, before: { dependsOn: [sender] }, after: { dependsOn: [link, mail] } }] });
    const toDigest = await addedLive(digest);
    await records.retire(toLink, "the form no longer reads the link", { actor: "session:other" });
    assert.deepEqual(await shown(), sorted(link, mail));

    await lands();

    assert.deepEqual(await reached(), sorted(link, mail));
    assert.equal(await records.get(toDigest), null);
  }));
});

test(`10.102 [${memory.label}] a link added by another library instance while the landing is applying the list is still there afterwards`, async () => {
  const library = await memory.open();
  const { link, mail, digest, increment, list, form, reached } = await listPlan(library);
  await list([link, mail]);
  const applier = await library.another();
  const other = await library.another();
  const reading = pausingAfterFirstRead(applier.records, "edge");
  const applying = applier.flight.applyPending(increment, "#41");
  await Promise.race([reading.reached, applying]);
  assert.ok(reading.paused(), "the landing was held part-way");

  const added = other.work.addEdge({ from: form, to: digest });
  await new Promise<void>((resolve) => setImmediate(resolve));
  reading.release();
  await Promise.all([added, applying]);

  assert.deepEqual(await applying, { applied: [form] });
  assert.deepEqual(await reached(), sorted(link, mail, digest));
});
