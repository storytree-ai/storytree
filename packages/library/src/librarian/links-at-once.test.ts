import assert from "node:assert/strict";
import { test } from "node:test";

import { withLibrary } from "../testing/pg.js";
import { decision, linkedTogether } from "./testing/at-once.js";

test("35.15 · links made together from one note by separate library instances are all on it, the link made twice stored once", async () => {
  await withLibrary(async (library) => {
    const source = (await decision(library, "Send through Mailgun")).id;
    const { stored, targets } = await linkedTogether(library, source, decision);
    assert.deepEqual([...stored].sort(), [...targets].sort());
  });
});
