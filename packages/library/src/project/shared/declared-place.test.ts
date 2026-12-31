import assert from "node:assert/strict";
import { test } from "node:test";

import { useStoryKinds, type Library } from "../../index.js";
import { posting } from "../../testing/reading-kinds.js";
import { VerbRefusal } from "../../verbs/verb.js";
import { whereOf, writtenLibrary } from "./where.js";

test("28.33 · a write naming a record of a handed kind that places a write lands in the library holding it, and one no library holds is refused by the kind's declared noun and the id", async (t) => {
  t.after(useStoryKinds([posting]));
  const records = { factory: { posting_f: "posting" }, site: { posting_s: "posting", stray_s: "doodle" } } as Record<string, Record<string, string>>;
  const member = (name: string, others: Library[] = []): Library => ({
    name,
    get: async (id: string) => (records[name]![id] === undefined ? null : { id, type: records[name]![id] }),
    reachAll: async () => others.map((opened) => ({ project: opened.name, opened })),
  }) as unknown as Library;
  const site = member("site");
  const factory = member("factory", [site]);
  const refused = (pattern: RegExp) => (error: unknown) => error instanceof VerbRefusal && error.misuse && pattern.test(error.message);

  assert.equal((await writtenLibrary(factory, whereOf({ posting: "posting_s" }))).name, "site", "found in the circle");
  assert.equal(await writtenLibrary(factory, whereOf({ posting: " posting_f " })), factory, "held by the folder's own library");
  await assert.rejects(writtenLibrary(factory, whereOf({ posting: "posting_x" })), refused(/^No library this folder reads holds job posting posting_x:/));
  await assert.rejects(writtenLibrary(factory, whereOf({ posting: "stray_s" })), refused(/^No library this folder reads holds job posting stray_s:/), "an id of another kind is none");
  await assert.rejects(writtenLibrary(factory, whereOf({ project: "factory", posting: "posting_s" })), refused(/Project "factory" holds no job posting posting_s/));
});
