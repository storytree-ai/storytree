import assert from "node:assert/strict";
import { test } from "node:test";

import type { SchemaRecord } from "../../records/index.js";
import type { WorkInFlight } from "../index.js";
import { amid, instances, type Write } from "./testing/amid.js";
import { ARC, memory, postgres, WORK, type Library } from "./testing/pending-changes.js";

async function waitsOn(library: Library, id: string): Promise<[string, string][]> {
  const waits = ((await library.records.get(id)) as SchemaRecord<"arc" | "increment">).fields.waits ?? [];
  return waits.map(({ on, reason }): [string, string] => [on, reason]).sort();
}

async function waitsForOf(library: Library, id: string): Promise<[string, string][]> {
  const waits = ((await library.records.get(id)) as SchemaRecord<"increment">).fields.waitsFor ?? [];
  return waits.map(({ releaser, note }): [string, string] => [releaser, note]).sort();
}

async function eventWaiting(library: Library) {
  const { work, flight } = library;
  const story = await work.addStory({ title: "Map" });
  const capability = await work.addCapability({ title: "Story node render", story: story.id });
  const contract = await work.addContract({ title: "3.49 · A fresh start opens within its bound", capability: capability.id, proof: { by: "test-criterion", reason: "a test times the start" } });
  const arc = await flight.createArc(ARC);
  const increment = await flight.addIncrement({ arc: arc.id, ...WORK, links: [contract.id], waitsFor: [{ releaser: "event", note: "the next lag run", checkBack: "2999-01-01" }] });
  return { contract: contract.id, capability: capability.id, increment: increment.id };
}

const VERDICT = "VERDICT: 3.49 verified failing.";
const RELEASED = `${VERDICT} That released its event wait, "the next lag run" (check-back 2999-01-01).\n\n${WORK.body}`;
const SIGN_IN = { releaser: "owner", note: "Sign in to the mailer", why: "Sending waits on it" } as const;

async function heldOnOf(library: Library, id: string): Promise<string[]> {
  return [...(((await library.records.get(id)) as SchemaRecord<"increment">).fields.heldOn ?? [])].sort();
}

async function heldWork(library: Library) {
  const { flight } = library;
  const arc = await flight.createArc(ARC);
  const ask = async (title: string): Promise<string> => (await flight.raiseQuestion({ arc: arc.id, title, stakes: "The words", statement: title, context: "None yet", options: "Warm or plain" })).id;
  const [settled, kept, takenOff, added] = [await ask("Which tone?"), await ask("Which mailer?"), await ask("Which colour?"), await ask("Which day?")];
  const increment = (await flight.addIncrement({ arc: arc.id, ...WORK, heldOn: [settled, kept, takenOff] })).id;
  const rehold: Write = (two) => two.editIncrement(increment, (stored) => ({ heldOn: [...(stored.heldOn ?? []).filter((held) => held !== takenOff), added] }));
  return { increment, settled, kept, added, rehold };
}

for (const backend of [memory, postgres]) {
  const numbered = (number: string, title: string, body: (library: Library) => Promise<void>): void => {
    test(`${number} [${backend.label}] ${title}`, async () => {
      const library = await backend.open();
      try {
        await body(library);
      } finally {
        await library.cleanup();
      }
    });
  };
  const contract = (title: string, body: (library: Library) => Promise<void>): void => numbered("10.89", title, body);
  const clearing = (title: string, body: (library: Library) => Promise<void>): void => numbered("10.99", title, body);
  const unholding = (title: string, body: (library: Library) => Promise<void>): void => numbered("10.100", title, body);

  unholding("settling a question takes its hold off an increment and keeps a hold another library instance adds to it, and one it takes off, at the same moment", async (library) => {
    const { increment, settled, kept, rehold, added } = await heldWork(library);

    await amid(library, increment, (one) => one.settleQuestion(settled, { answer: "Warm" }), [rehold]);

    assert.deepEqual(await heldOnOf(library, increment), [kept, added].sort());
  });

  unholding("retiring a question takes its hold off an increment and keeps a hold another library instance adds to it, and one it takes off, at the same moment", async (library) => {
    const { increment, settled, kept, rehold, added } = await heldWork(library);

    await amid(library, increment, (one) => one.retireQuestion(settled, "No longer asked"), [rehold]);

    assert.deepEqual(await heldOnOf(library, increment), [kept, added].sort());
    assert.equal((await library.records.get(settled)), null, "the question was retired");
  });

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

  clearing("removeWait takes its wait off an increment and keeps a wait added to it at the same moment from a separate library instance", async (library) => {
    const { flight } = library;
    const arc = await flight.createArc(ARC);
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    const [cleared, kept, added] = [await flight.addIncrement({ arc: arc.id, ...WORK }), await flight.addIncrement({ arc: arc.id, ...WORK }), await flight.addIncrement({ arc: arc.id, ...WORK })];
    await flight.addWait(increment.id, cleared.id, "to be cleared");
    await flight.addWait(increment.id, kept.id, "stays");

    await amid(library, increment.id, (one) => one.removeWait(increment.id, cleared.id), [(two) => two.addWait(increment.id, added.id, "added meanwhile")]);

    assert.deepEqual(await waitsOn(library, increment.id), [[kept.id, "stays"], [added.id, "added meanwhile"]].sort());
  });

  clearing("removeWaitFor takes the owner wait off an increment and keeps an event wait added to it at the same moment from a separate library instance", async (library) => {
    const { flight } = library;
    const arc = await flight.createArc(ARC);
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK, waitsFor: [SIGN_IN] });

    await amid(library, increment.id, (one) => one.removeWaitFor(increment.id, "owner"), [(two) => two.addWaitFor(increment.id, { releaser: "event", note: "The mailer approves the domain", checkBack: "2999-01-01" })]);

    assert.deepEqual(await waitsForOf(library, increment.id), [["event", "The mailer approves the domain"]]);
  });

  clearing("a blocker's landing clears the wait on it and keeps a wait added to the waiting increment at the same moment from a separate library instance", async (library) => {
    const { flight } = library;
    const arc = await flight.createArc(ARC);
    const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
    const blocker = await flight.addIncrement({ arc: arc.id, ...WORK });
    const added = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.addWait(increment.id, blocker.id, "until it lands");

    await amid(library, increment.id, (one) => one.closeIncrement(blocker.id, { pr: "#1", disposition: "landed" }), [(two) => two.addWait(increment.id, added.id, "added meanwhile")]);

    assert.deepEqual(await waitsOn(library, increment.id), [[added.id, "added meanwhile"]]);
  });

  clearing("a blocker arc's closing clears the wait on it and keeps the waits added to the waiting arc at the same moment from separate library instances", async (library) => {
    const { flight } = library;
    const waiter = await flight.createArc(ARC);
    const blocker = await flight.createArc(ARC);
    const only = await flight.addIncrement({ arc: blocker.id, ...WORK });
    await flight.addWait(waiter.id, blocker.id, "until it closes");
    const others: string[] = [];
    for (let index = 0; index < 6; index += 1) others.push((await flight.createArc(ARC)).id);

    const count = await amid(library, waiter.id, (one) => one.closeIncrement(only.id, { pr: "#1", disposition: "landed" }), others.map((on, index): Write => (two) => two.addWait(waiter.id, on, `added meanwhile ${index}`)));

    assert.ok(count < others.length, "there was a write left for every read of the waiting arc");
    assert.deepEqual(await waitsOn(library, waiter.id), others.slice(0, count).map((on, index) => [on, `added meanwhile ${index}`]).sort());
  });

  clearing("releaseOnVerdict releases the event wait and keeps an owner wait added to the increment at the same moment from a separate library instance", async (library) => {
    const { contract: failed, capability, increment } = await eventWaiting(library);

    await amid(library, increment, (one) => one.releaseOnVerdict(failed, capability, VERDICT), [(two) => two.addWaitFor(increment, SIGN_IN)]);

    assert.deepEqual(await waitsForOf(library, increment), [["owner", "Sign in to the mailer"]]);
    assert.equal(((await library.records.get(increment)) as SchemaRecord<"increment">).fields.body, RELEASED);
  });

  clearing("releaseOnVerdict releases the event wait and keeps a body edit made at the same moment from a separate library instance", async (library) => {
    const { contract: failed, capability, increment } = await eventWaiting(library);

    await amid(library, increment, (one) => one.releaseOnVerdict(failed, capability, VERDICT), [(two) => two.editIncrement(increment, (stored) => ({ body: `${stored.body} Checked by hand.` }))]);

    assert.equal(((await library.records.get(increment)) as SchemaRecord<"increment">).fields.body, `${RELEASED} Checked by hand.`);
    assert.deepEqual(await waitsForOf(library, increment), []);
  });
}
