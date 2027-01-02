import assert from "node:assert/strict";
import { test } from "node:test";

import { z } from "zod";

import type { Library } from "../../door/api/index.js";
import { useStoryKinds, type StoryRecordKind } from "../../index.js";
import { VerbRefusal } from "../../verbs/verb.js";
import { whereOf, writtenLibrary } from "./where.js";

const place = (kind: string): StoryRecordKind => ({ kind, version: 1, schema: z.object({ title: z.string() }).strict(), reading: { place: { noun: kind } } });
const BERTH = place("berth");
const MOORING = place("mooring");

test("28.17 · a write names where it goes, a project or a record whose kind declares itself a place: none is refused saying what to give, a project is read from the folder's factory's circle, and such a record lands in the library holding it (ADR-1348 D3)", async (t) => {
  t.after(useStoryKinds([BERTH, MOORING]));
  const records = { factory: { berth_f: "berth" }, site: { berth_s: "berth", mooring_s: "mooring" }, other: {} } as Record<string, Record<string, string>>;
  const libraries = new Map<string, Library>();
  const named = (name: string): Library => ({
    name,
    get: async (id: string) => (records[name]![id] === undefined ? null : { id, type: records[name]![id] }),
    reach: async (project: string) => {
      if (project === "other") throw Object.assign(new Error(`Project "other" is neither factory "factory" nor a project that names it.`), { name: "OutsideCircleError" });
      if (project === "gone") throw Object.assign(new Error(`Project "gone" is not on this server.`), { name: "ProjectGoneError" });
      if (project === "down") throw new Error("connection refused");
      return libraries.get(project)!;
    },
    reachAll: async () => [{ project: "site", opened: libraries.get("site")! }, { project: "gone", unopened: "it is not on this server" }],
  }) as unknown as Library;
  for (const name of ["factory", "site", "other"]) libraries.set(name, named(name));
  const factory = libraries.get("factory")!;
  const refused = (pattern: RegExp) => (error: unknown) => error instanceof VerbRefusal && error.misuse && pattern.test(error.message);

  assert.deepEqual(JSON.parse(JSON.stringify(whereOf({ project: " site ", berth: "  ", title: "x" }))), { project: "site" });
  await assert.rejects(writtenLibrary(factory, {}), refused(/names where it goes.*give project.*this folder's is "factory".*the berth or the mooring/));
  assert.equal(await writtenLibrary(factory, { project: "factory" }), factory);
  assert.equal((await writtenLibrary(factory, { project: "site" })).name, "site");
  await assert.rejects(writtenLibrary(factory, { project: "other" }), refused(/"other" is neither factory.*A write names this folder's project \("factory"\)/));
  await assert.rejects(writtenLibrary(factory, { project: "gone" }), refused(/"gone" is not on this server/));
  await assert.rejects(writtenLibrary(factory, { project: "down" }), (error: unknown) => !(error instanceof VerbRefusal) && error instanceof Error && error.message === "connection refused", "a library that fails to open is no refusal");
  assert.equal(await writtenLibrary(factory, { berth: "berth_f" }), factory, "a berth in the folder's own library");
  assert.equal((await writtenLibrary(factory, { mooring: "mooring_s" })).name, "site", "a mooring carries its project, found in the circle");
  assert.equal((await writtenLibrary(factory, { project: "site", berth: "berth_s", mooring: "mooring_s" })).name, "site");
  await assert.rejects(writtenLibrary(factory, { project: "factory", berth: "berth_s" }), refused(/Project "factory" holds no berth berth_s/));
  await assert.rejects(writtenLibrary(factory, { berth: "berth_f", mooring: "mooring_s" }), refused(/Project "factory" holds no mooring mooring_s/));
  await assert.rejects(writtenLibrary(factory, { mooring: "berth_s" }), refused(/No library this folder reads holds mooring berth_s/), "an id of another kind is no mooring");
});

test("28.18 · a library of the folder's factory's circle whose database is dropped while it is searched for the record a write names holds nothing: the write is refused as no library holding it, or lands in a later one holding it, and any other failure reading it is no refusal", async (t) => {
  t.after(useStoryKinds([BERTH, MOORING]));
  const pgError = (code: string, message: string) => Object.assign(new Error(message), { code });
  const member = (name: string, get: (id: string) => Promise<unknown>): Library => ({ name, get }) as unknown as Library;
  const site = member("site", async (id) => ({ berth_s: { id, type: "berth" }, mooring_s: { id, type: "mooring" } } as Record<string, unknown>)[id] ?? null);
  const dropped = () => member("dropped", async () => { throw pgError("3D000", 'database "storytree_dropped" does not exist'); });
  const ending = (then: (id: string) => Promise<unknown> = async () => { throw pgError("3D000", 'database "storytree_ending" does not exist'); }) => {
    let calls = 0;
    return member("ending", async (id) => {
      calls += 1;
      if (calls === 1) throw pgError("57P01", "terminating connection due to administrator command");
      return then(id);
    });
  };
  const connectionRefused = new Error("connection refused");
  const down = member("down", async () => { throw connectionRefused; });
  const folder = (...circle: Library[]): Library => ({
    name: "factory",
    get: async () => null,
    reachAll: async () => circle.map((opened) => ({ project: opened.name, opened })),
  }) as unknown as Library;
  const refused = (pattern: RegExp) => (error: unknown) => error instanceof VerbRefusal && error.misuse && pattern.test(error.message);

  await assert.rejects(writtenLibrary(folder(dropped()), { mooring: "mooring_s" }), refused(/^No library this folder reads holds mooring mooring_s:/), "a database gone (3D000) holds nothing");
  await assert.rejects(writtenLibrary(folder(dropped()), { berth: "berth_s" }), refused(/^No library this folder reads holds berth berth_s:/), "one kind is searched for as another is");
  assert.equal(await writtenLibrary(folder(dropped(), site), { mooring: "mooring_s" }), site, "the gone one is skipped, not the search stopped");
  assert.equal(await writtenLibrary(folder(dropped(), site), { berth: "berth_s" }), site);
  await assert.rejects(writtenLibrary(folder(ending()), { mooring: "mooring_s" }), refused(/^No library this folder reads holds mooring mooring_s:/), "a forced drop ending the connection (57P01), then the database gone (3D000), holds nothing");
  assert.equal(await writtenLibrary(folder(ending(), site), { mooring: "mooring_s" }), site);
  const rejoined = ending(async (id) => (id === "mooring_s" ? { id, type: "mooring" } : null));
  assert.equal(await writtenLibrary(folder(rejoined, site), { mooring: "mooring_s" }), rejoined, "a 57P01 whose second read holds it is where the write lands");
  assert.equal(await writtenLibrary(folder(ending(async () => null), site), { mooring: "mooring_s" }), site, "a 57P01 whose second read holds nothing lets the search go on");
  await assert.rejects(writtenLibrary(folder(ending(async () => { throw connectionRefused; }), site), { mooring: "mooring_s" }), (error: unknown) => error === connectionRefused, "a 57P01 whose second read fails otherwise passes that failure through, no refusal");
  await assert.rejects(writtenLibrary(folder(down, site), { mooring: "mooring_s" }), (error: unknown) => error === connectionRefused, "any other failure reading a member is passed through, no refusal");
});
