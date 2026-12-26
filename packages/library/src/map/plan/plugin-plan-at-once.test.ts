import assert from "node:assert/strict";
import { test } from "node:test";

import type { SchemaRecord } from "../../records/index.js";
import { amid } from "../../work/in-flight/testing/amid.js";
import { memory, postgres } from "../../work/in-flight/testing/pending-changes.js";

const ADDRESS = { title: "1 · The address", contracts: [] };
const SPEECH = { title: "2 · Speech", contracts: [] };

for (const backend of [memory, postgres]) {
  test(`4.68 [${backend.label}] a plugin plan's import that retires a capability moves its front cover to the story and keeps a shelf another library instance adds to that cover at the same moment`, async () => {
    const library = await backend.open();
    try {
      const { work, records } = library;
      const { story } = await work.importPluginPlan("voice", { story: { title: "Voice" }, capabilities: [ADDRESS, SPEECH] });
      const [address, speech] = (await records.list("capability")).sort((one, two) => one.fields.title.localeCompare(two.fields.title)).map(({ id }) => id) as [string, string];
      const cover = await records.create("decision", { title: "Speak through the browser", text: "The browser speaks.", status: "accepted", frontCoverOf: [speech] });
      const shelves = async (): Promise<string[]> => [...(((await records.get(cover.id)) as SchemaRecord<"decision">).fields.frontCoverOf ?? [])].sort();

      await amid(library, cover.id, (_, one) => one.work.importPluginPlan("voice", { story: { title: "Voice" }, capabilities: [ADDRESS] }), [
        (_, two) =>
          two.records.inOneWrite(async () => {
            const stored = (await two.records.get(cover.id)) as SchemaRecord<"decision">;
            await two.records.edit(cover.id, { frontCoverOf: [...(stored.fields.frontCoverOf ?? []), address] });
          }),
      ]);

      assert.deepEqual(await shelves(), [story, address].sort());
      assert.equal(await records.get(speech), null, "the dropped capability was retired");
    } finally {
      await library.cleanup();
    }
  });
}
