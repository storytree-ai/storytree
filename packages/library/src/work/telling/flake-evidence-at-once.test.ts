import assert from "node:assert/strict";
import { test } from "node:test";

import type { SchemaRecord } from "../../records/index.js";
import type { WorkInFlight } from "../index.js";
import { memory, postgres, type Instance } from "../in-flight/testing/pending-changes.js";

function betweenReadAndWrite(flight: WorkInFlight, meanwhile: () => Promise<unknown>): void {
  const edit = flight.editIncrement.bind(flight);
  let started = false;
  flight.editIncrement = async (...given) => {
    if (!started) {
      started = true;
      await meanwhile();
    }
    return edit(...given);
  };
}

for (const backend of [memory, postgres]) {
  test(`32.13 [${backend.label}] evidence of a flake added to its open investigation keeps text another library instance adds to that increment's body at the same moment, and evidence of the same flake another instance adds then is not added twice`, async () => {
    const library = await backend.open();
    try {
      const { work, flight, records } = library;
      const story = await work.addStory({ title: "Map" });
      const seen = (at: string) => ({ test: "packages/forms/src/email.test.ts", story: story.id, seen: at, evidence: `${at}: timed out`, found: "The watcher retried it", by: "the watcher" });
      const id = (await flight.investigateFlake(seen("PR #1 at aaa1111")))!;
      const body = async (): Promise<string> => ((await records.get(id)) as SchemaRecord<"increment">).fields.body;
      const before = await body();
      const other: Instance = await library.another();
      const telling: Instance = await library.another();

      betweenReadAndWrite(telling.flight, () => other.flight.editIncrement(id, { appendBody: "Checked by hand." }));
      assert.equal(await telling.flight.investigateFlake(seen("PR #2 at bbb2222")), id);

      const kept = `${before}\n\nChecked by hand.\n- PR #2 at bbb2222: timed out`;
      assert.equal(await body(), kept);

      const again: Instance = await library.another();
      betweenReadAndWrite(again.flight, () => other.flight.investigateFlake(seen("PR #3 at ccc3333")));
      assert.equal(await again.flight.investigateFlake(seen("PR #3 at ccc3333")), id);

      assert.equal(await body(), `${kept}\n- PR #3 at ccc3333: timed out`);
    } finally {
      await library.cleanup();
    }
  });
}
