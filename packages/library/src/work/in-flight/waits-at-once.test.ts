import assert from "node:assert/strict";
import { test } from "node:test";

import type { SchemaRecord } from "../../records/index.js";
import { ARC, memory, postgres, WORK, type Instance, type Library } from "./testing/pending-changes.js";

async function instances(library: Library, count: number): Promise<Instance[]> {
  const opened: Instance[] = [];
  while (opened.length < count) opened.push(await library.another());
  return opened;
}

for (const backend of [memory, postgres]) {
  const contract = (title: string, body: (library: Library) => Promise<void>): void => {
    test(`10.89 [${backend.label}] ${title}`, async () => {
      const library = await backend.open();
      try {
        await body(library);
      } finally {
        await library.cleanup();
      }
    });
  };

  contract("waits added together by addWait to one increment, and to one arc, from separate library instances are all kept", async (library) => {
    const { flight, records } = library;
    const arc = await flight.createArc(ARC);
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    const work: string[] = [];
    const arcs: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      work.push((await flight.addIncrement({ arc: arc.id, ...WORK })).id);
      arcs.push((await flight.createArc(ARC)).id);
    }
    const each = await instances(library, 3);
    for (const [waiter, blockers] of [[increment.id, work], [arc.id, arcs]] as const) {
      await Promise.all(blockers.map((on, index) => each[index]!.flight.addWait(waiter, on, `after blocker ${index}`)));

      const stored = ((await records.get(waiter)) as SchemaRecord<"arc" | "increment">).fields.waits ?? [];
      assert.deepEqual(stored.map(({ on, reason }) => [on, reason]).sort(), blockers.map((on, index) => [on, `after blocker ${index}`]).sort());
    }
  });

  contract("an owner wait and an event wait added together to one increment by addWaitFor from separate library instances are both kept", async (library) => {
    const { flight, records } = library;
    const arc = await flight.createArc(ARC);
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    const [one, two] = await instances(library, 2);

    await Promise.all([
      one!.flight.addWaitFor(increment.id, { releaser: "owner", note: "Sign in to the mailer", why: "Sending waits on it" }),
      two!.flight.addWaitFor(increment.id, { releaser: "event", note: "The mailer approves the domain", checkBack: "2999-01-01" }),
    ]);

    const stored = ((await records.get(increment.id)) as SchemaRecord<"increment">).fields.waitsFor ?? [];
    assert.deepEqual(stored.map(({ releaser, note }) => [releaser, note]).sort(), [["event", "The mailer approves the domain"], ["owner", "Sign in to the mailer"]]);
  });
}
