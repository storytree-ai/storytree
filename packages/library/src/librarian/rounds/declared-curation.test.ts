import assert from "node:assert/strict";
import { test } from "node:test";

import { useStoryKinds, type Library } from "../../index.js";
import { doodle, memo } from "../../testing/reading-kinds.js";

import { roundDue, worklist } from "../index.js";
import { withLibrary } from "../testing/pg.js";
import { worklistView } from "./rounds.js";

const file = (library: Library, kind: string, fields: Record<string, unknown>) =>
  library.createStoryRecord(kind as never, fields as never) as Promise<{ id: string }>;

test("26.16 · a write to a handed kind that declares itself curated makes the round due and its lapsed records, as of the round's time, are on the worklist; a kind that does not declare it makes no round due", async (t) => {
  t.after(useStoryKinds([memo, doodle]));
  await withLibrary(async (library) => {
    const { cursor } = await library.changesSince(0);
    await file(library, "doodle", { title: "A spiral" });
    assert.deepEqual(await roundDue(library, { since: cursor }), { graduation: true, rest: false }, "a kind that is not curated");

    const lapsed = await file(library, "memo", { title: "Renew the hose", lapses: "2030-06-01" });
    await file(library, "memo", { title: "Renew the shed", lapses: "2040-06-01" });
    assert.deepEqual(await roundDue(library, { since: cursor }), { graduation: true, rest: true }, "a curated kind changed");

    const full = await worklist(library, { since: cursor, now: new Date("2031-01-01T00:00:00Z") });
    assert.deepEqual(full.rest?.questions.map((record) => record.id), [lapsed.id]);
    assert.deepEqual(worklistView(full).rest?.questions, [{ id: lapsed.id, type: "memo", title: "Renew the hose" }]);
  });
});
