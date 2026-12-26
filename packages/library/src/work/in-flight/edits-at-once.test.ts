import assert from "node:assert/strict";
import { test } from "node:test";

import { waitUntil } from "@storytree/test-waits";

import { MissingReferenceError, type SchemaRecord } from "../../records/index.js";
import { amid, instances } from "./testing/amid.js";
import { ARC, memory, postgres, WORK, type Instance, type Library } from "./testing/pending-changes.js";

async function setUp(library: Library) {
  const { flight } = library;
  const arc = await flight.createArc(ARC);
  const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
  const targets: string[] = [];
  for (let index = 0; index < 3; index += 1) targets.push((await flight.addIncrement({ arc: arc.id, ...WORK })).id);
  return { arc: arc.id, increment: increment.id, targets };
}

async function linksOf(library: Library, id: string): Promise<string[]> {
  return [...(((await library.records.get(id)) as SchemaRecord<"arc" | "increment">).fields.links ?? [])].sort();
}

async function settledWithin<T>(calls: Promise<T>): Promise<T> {
  let settled = false;
  const watched = calls.finally(() => (settled = true));
  watched.catch(() => undefined);
  await waitUntil(() => settled, 10_000, "a function edit and a call in flight on one instance to both finish");
  return watched;
}

for (const backend of [memory, postgres]) {
  const contract = (title: string, body: (library: Library) => Promise<void>): void => {
    test(`10.90 [${backend.label}] ${title}`, async () => {
      const library = await backend.open();
      try {
        await body(library);
      } finally {
        await library.cleanup();
      }
    });
  };

  contract("editIncrement and editArc given a function of the stored fields, started together from separate library instances, keep every entry each adds", async (library) => {
    const { increment, arc, targets } = await setUp(library);
    const each: Instance[] = [];
    for (const _ of targets) each.push(await library.another());

    const edited = await Promise.all(targets.map((target, index) => each[index]!.flight.editIncrement(increment, (stored) => ({ links: [...(stored.links ?? []), target] }))));
    await Promise.all(targets.map((target, index) => each[index]!.flight.editArc(arc, (stored) => ({ links: [...(stored.links ?? []), target] }))));

    assert.deepEqual(await linksOf(library, increment), [...targets].sort());
    assert.deepEqual(await linksOf(library, arc), [...targets].sort());
    assert.deepEqual(edited.map((record) => record?.id), targets.map(() => increment));
    assert.ok(edited.some((record) => record?.fields.links?.length === targets.length), "the last write answers with the record holding every link");
  });

  contract("what the function returns is refused as fields are, writing nothing, and a missing record gives null without the function being called", async (library) => {
    const { increment, arc } = await setUp(library);
    const { flight, records } = library;
    const history = await records.history();

    await assert.rejects(flight.editIncrement(increment, () => ({ status: "active" }) as never), /editIncrement changes .*not "status"/);
    await assert.rejects(flight.editArc(arc, () => ({ links: ["increment_000000000000"] })), (error: unknown) => error instanceof MissingReferenceError && error.field === "links" && error.id === "increment_000000000000");

    let called = 0;
    const counted = () => {
      called += 1;
      return { title: "Never written" };
    };
    assert.equal(await flight.editIncrement("increment_000000000000", counted), null);
    assert.equal(await flight.editArc("arc_000000000000", counted), null);
    assert.equal(called, 0);
    assert.deepEqual(await records.history(), history, "nothing was written");
  });

  contract("a function edit started while another edit on the same instance is in flight finishes, and both are written", async (library) => {
    const { increment, arc, targets } = await setUp(library);
    const { flight, records } = library;
    const [target] = targets as [string];

    await settledWithin(Promise.all([
      flight.editIncrement(increment, { title: "Renamed work" }),
      flight.editIncrement(increment, (stored) => ({ links: [...(stored.links ?? []), target] })),
    ]));
    await settledWithin(Promise.all([
      flight.editArc(arc, { title: "Renamed arc" }),
      flight.editArc(arc, (stored) => ({ links: [...(stored.links ?? []), target] })),
    ]));

    assert.equal(((await records.get(increment)) as SchemaRecord<"increment">).fields.title, "Renamed work");
    assert.equal(((await records.get(arc)) as SchemaRecord<"arc">).fields.title, "Renamed arc");
    assert.deepEqual(await linksOf(library, increment), [target]);
    assert.deepEqual(await linksOf(library, arc), [target]);
  });

  test(`10.101 [${backend.label}] texts appended to one increment's body with appendBody at the same moment from separate library instances are all kept`, async () => {
    const library = await backend.open();
    try {
      const { increment } = await setUp(library);
      const paragraphs = async (): Promise<string[]> => ((await library.records.get(increment)) as SchemaRecord<"increment">).fields.body.split("\n\n").sort();

      await amid(library, increment, (one) => one.editIncrement(increment, { appendBody: "Sent one from the first." }), [(two) => two.editIncrement(increment, { appendBody: "Sent one from the second." })]);

      assert.deepEqual(await paragraphs(), [WORK.body, "Sent one from the first.", "Sent one from the second."].sort());

      const more = ["Third.", "Fourth.", "Fifth."];
      const each = await instances(library, more.length);
      await Promise.all(more.map((appendBody, index) => each[index]!.flight.editIncrement(increment, { appendBody })));

      assert.deepEqual(await paragraphs(), [WORK.body, "Sent one from the first.", "Sent one from the second.", ...more].sort());
    } finally {
      await library.cleanup();
    }
  });
}
