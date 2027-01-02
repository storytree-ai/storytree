import assert from "node:assert/strict";
import { test } from "node:test";

import { useStoryKinds, type Library } from "../index.js";
import { clipping, cutting, scrap } from "../testing/reading-kinds.js";

import { retire } from "./catalogue.js";
import { link } from "./links.js";
import { LibrarianRefusal } from "./notes.js";
import { withLibrary } from "./testing/pg.js";

const file = (library: Library, kind: string, fields: Record<string, unknown>) =>
  library.createStoryRecord(kind as never, fields as never) as Promise<{ id: string }>;

const fieldsOf = async (library: Library, id: string): Promise<unknown> => (await library.get(id))?.fields;

test("35.17 · the librarian links from a handed kind through its own declared write, once, keeping earlier links, and refuses a target of a kind it does not declare in its wording; a kind declaring no target kinds links any", async (t) => {
  t.after(useStoryKinds([cutting, scrap]));
  await withLibrary(async (library) => {
    const first = await library.defineTerm({ term: "graft", meaning: "A joined shoot." });
    const second = await library.defineTerm({ term: "stock", meaning: "The plant grafted onto." });
    const decision = await library.recordDecision({ title: "Cut in spring", text: "Cut in spring.", status: "accepted" });
    const held = await file(library, "cutting", { title: "Apple" });

    const linked = await link(library, held.id, first.id);
    assert.equal(linked.id, held.id);
    assert.deepEqual(await fieldsOf(library, held.id), { title: "Apple", links: [first.id], cited: 1 }, "written by the kind's own write");

    const { cursor } = await library.changesSince(0);
    assert.equal((await link(library, held.id, first.id)).id, held.id);
    await assert.rejects(
      link(library, held.id, decision.id),
      (error: unknown) => error instanceof LibrarianRefusal && error.message.startsWith("a cutting cites only definitions and cuttings"),
    );
    assert.deepEqual((await library.changesSince(cursor)).changes, [], "linking again and a refused target write nothing");

    await link(library, held.id, second.id);
    assert.deepEqual(await fieldsOf(library, held.id), { title: "Apple", links: [first.id, second.id], cited: 2 });

    const loose = await file(library, "scrap", { title: "Offcut" });
    await link(library, loose.id, decision.id);
    assert.deepEqual(await fieldsOf(library, loose.id), { title: "Offcut", links: [decision.id], cited: 1 });
  });
});

test("35.18 · a note a live handed record names in a declared pointer field is not retired, the refusal naming the record and field, and retires once no live record names it", async (t) => {
  t.after(useStoryKinds([clipping]));
  await withLibrary(async (library) => {
    const cited = await library.defineTerm({ term: "graft", meaning: "A joined shoot." });
    const answer = await library.defineTerm({ term: "stock", meaning: "The plant grafted onto." });
    const held = await file(library, "clipping", { title: "Apple", cites: [cited.id], answeredBy: answer.id });
    const refused = (field: string) => (error: unknown) => error instanceof LibrarianRefusal && error.message.includes(`${held.id} (${field})`);

    await assert.rejects(retire(library, cited.id, "wrong"), refused("cites"));
    await assert.rejects(retire(library, answer.id, "wrong"), refused("answeredBy"));
    assert.deepEqual([(await library.get(cited.id))?.id, (await library.get(answer.id))?.id], [cited.id, answer.id], "both still live");

    await library.editStoryRecord(held.id, { cites: [] }, { read: { cites: [cited.id] } });
    await retire(library, cited.id, "no longer pointed at");
    await library.retire(held.id, "clipped away");
    await retire(library, answer.id, "no live record names it");
    assert.deepEqual([await library.get(cited.id), await library.get(answer.id)], [null, null]);
  });
});
