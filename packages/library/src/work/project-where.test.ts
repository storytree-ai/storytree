import assert from "node:assert/strict";
import { test } from "node:test";

import type { Library } from "../door/api/index.js";
import "../project/open/record-schemas.js";
import { VerbRefusal } from "../verbs/verb.js";
import { whereOf, writtenLibrary } from "../project/shared/where.js";

test("28.17 · a write names where it goes, a project, an arc or an increment: none is refused saying what to give, and an arc or increment lands in the library holding it (ADR-1348 D3)", async () => {
  const records = { factory: { arc_f: "arc" }, site: { arc_s: "arc", increment_s: "increment" } } as Record<string, Record<string, string>>;
  const libraries = new Map<string, Library>();
  const named = (name: string): Library => ({
    name,
    get: async (id: string) => (records[name]![id] === undefined ? null : { id, type: records[name]![id] }),
    reach: async (project: string) => libraries.get(project)!,
    reachAll: async () => [{ project: "site", opened: libraries.get("site")! }, { project: "gone", unopened: "it is not on this server" }],
  }) as unknown as Library;
  for (const name of ["factory", "site"]) libraries.set(name, named(name));
  const factory = libraries.get("factory")!;
  const refused = (pattern: RegExp) => (error: unknown) => error instanceof VerbRefusal && error.misuse && pattern.test(error.message);

  assert.deepEqual(whereOf({ project: " site ", arc: "  ", title: "x" }), { project: "site", arc: undefined, increment: undefined });
  await assert.rejects(writtenLibrary(factory, {}), refused(/names where it goes.*give project.*this folder's is "factory".*arc or the increment/));
  assert.equal(await writtenLibrary(factory, { arc: "arc_f" }), factory, "an arc in the folder's own library");
  assert.equal((await writtenLibrary(factory, { increment: "increment_s" })).name, "site", "an increment carries its project, found in the circle");
  assert.equal((await writtenLibrary(factory, { project: "site", arc: "arc_s", increment: "increment_s" })).name, "site");
  await assert.rejects(writtenLibrary(factory, { project: "factory", arc: "arc_s" }), refused(/Project "factory" holds no arc arc_s/));
  await assert.rejects(writtenLibrary(factory, { arc: "arc_f", increment: "increment_s" }), refused(/Project "factory" holds no increment increment_s/));
  await assert.rejects(writtenLibrary(factory, { increment: "arc_s" }), refused(/No library this folder reads holds increment arc_s/), "an id of another kind is no increment");
});
