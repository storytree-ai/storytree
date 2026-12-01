// Capability 7 · Front door
import assert from "node:assert/strict";
import { test } from "node:test";

import { withStorytree, untyped } from "../testing/library-api.js";
import { uniqueProjectName } from "../testing/pg.js";

test("7.23 recordFyi keeps what the owner should know with its title, what happened, when, what it is about and who noticed it; unheardFyis lists those he has not heard, oldest first; markFyisHeard marks them heard, so they are listed no more but stay in history, and refuses an id that is no FYI with nothing written (ADR-1184 D3)", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const later = await lib.recordFyi({ title: "The exemptions list changed", what: "Two paths were added to the secret check's exemptions", about: "PR #31", by: "session:lane", at: "2026-10-27T09:00:00.000Z" }, { actor: "session:lane" });
    const earlier = await lib.recordFyi({ title: "A routine was paused", what: "The nightly sweep was switched off", about: "process_000000000001", by: "routine:sweep", at: "2026-10-26T09:00:00.000Z" });
    assert.deepEqual(later.fields, { title: "The exemptions list changed", what: "Two paths were added to the secret check's exemptions", about: "PR #31", by: "session:lane", at: "2026-10-27T09:00:00.000Z" });
    assert.equal((await lib.history({ id: later.id })).at(-1)!.actor, "session:lane");
    assert.deepEqual((await lib.unheardFyis()).map(({ id }) => id), [earlier.id, later.id], "oldest first");

    await assert.rejects(lib.markFyisHeard([earlier.id, "fyi_000000000000"]), /fyi_000000000000/);
    assert.deepEqual((await lib.unheardFyis()).map(({ id }) => id), [earlier.id, later.id], "a refused mark writes nothing");

    assert.deepEqual(await lib.markFyisHeard([earlier.id], { actor: "person:owner" }), [earlier.id]);
    assert.equal((await lib.history({ id: earlier.id })).at(-1)!.actor, "person:owner");
    assert.deepEqual((await lib.unheardFyis()).map(({ id }) => id), [later.id]);
    const heard = await lib.get(earlier.id);
    assert.match((heard!.fields as { heardAt?: string }).heardAt ?? "", /^\d{4}-\d{2}-\d{2}T/, "a heard FYI stays, with when it was heard");
    assert.deepEqual(await lib.markFyisHeard([earlier.id]), [], "one already heard is left as it was");

    await assert.rejects(lib.recordFyi(untyped({ title: "", what: "x", about: "y", by: "z" })), (error: Error) => error.name === "SchemaError");
    const now = await lib.recordFyi({ title: "No time given", what: "It is stamped now", about: "packages/library", by: "watcher" });
    assert.match(now.fields.at, /^\d{4}-\d{2}-\d{2}T/);

    await lib.markFyisHeard([later.id, now.id]);
    const tied = await Promise.all(["One", "Two", "Three"].map((title) => lib.recordFyi({ title, what: "At the same moment", about: "PR #32", by: "watcher", at: "2026-10-28T09:00:00.000Z" })));
    assert.deepEqual((await lib.unheardFyis()).map(({ id }) => id), tied.map(({ id }) => id).sort(), "FYIs of the same moment are listed by id");
  });
});

test("7.31 recordFyi about a research or frozen experiment record replaces its unheard automatic FYI, so one FYI about it stays unheard, the hand-written one; once the automatic one was heard, or for an FYI about anything else, it is added", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const fieldsAbout = async (about: string) => (await lib.unheardFyis()).filter(({ fields }) => fields.about === about).map(({ fields }) => fields);

    const research = await lib.writeKnowledge("research", { title: "Voice engines compared", description: "Three speech engines tried on the box", researched: "2026-11-05", findings: "One is fast enough" });
    assert.equal((await fieldsAbout(research.id)).length, 1);
    const onResearch = { title: "hand written", what: "Read the findings before choosing an engine", about: research.id, by: "session:lane", at: "2026-11-06T09:00:00.000Z" };
    await lib.recordFyi(onResearch, { actor: "session:lane" });
    assert.deepEqual(await fieldsAbout(research.id), [onResearch], "the hand-written FYI replaces the automatic one");

    const experiment = await lib.writeKnowledge("experiment", {
      title: "Twin build",
      description: "Does the Map help agents?",
      arms: [{ name: "on", description: "Map reads on" }, { name: "off", description: "Map reads off" }],
      hypotheses: ["Lanes with Map reads spend fewer tokens"],
      measures: ["Tokens per landed increment"],
      criteria: { helps: "Fewer tokens", noHelp: "Within 5%", inconclusive: "An arm stops early" },
      budget: "The owner's subscription",
      stopRules: ["Stop at 14 days"],
      frozen: "2026-11-05T03:00:00.000Z",
    });
    assert.equal((await fieldsAbout(experiment.id)).length, 1);
    const onExperiment = { title: "hand written", what: "The plan is frozen; results come in two weeks", about: experiment.id, by: "session:lane", at: "2026-11-06T10:00:00.000Z" };
    await lib.recordFyi(onExperiment);
    assert.deepEqual(await fieldsAbout(experiment.id), [onExperiment], "the hand-written FYI replaces the frozen plan's automatic one");

    const heardResearch = await lib.writeKnowledge("research", { title: "Speech engines again", description: "A second look", researched: "2026-11-06", findings: "Still one" });
    const automatic = (await lib.unheardFyis()).filter(({ fields }) => fields.about === heardResearch.id).map(({ id }) => id);
    assert.equal(automatic.length, 1);
    await lib.markFyisHeard(automatic);
    const afterHeard = { title: "hand written", what: "A second look is in", about: heardResearch.id, by: "session:lane", at: "2026-11-07T09:00:00.000Z" };
    await lib.recordFyi(afterHeard);
    assert.deepEqual(await fieldsAbout(heardResearch.id), [afterHeard]);
    assert.equal((await lib.list("fyi")).filter(({ fields }) => (fields as { about: string }).about === heardResearch.id).length, 2, "after the automatic one was heard, the hand-written one is added beside it");

    const first = { title: "One", what: "A pull request opened", about: "PR #3", by: "watcher", at: "2026-11-07T10:00:00.000Z" };
    const second = { title: "Two", what: "It went red", about: "PR #3", by: "watcher", at: "2026-11-07T11:00:00.000Z" };
    await lib.recordFyi(first);
    await lib.recordFyi(second);
    assert.deepEqual(await fieldsAbout("PR #3"), [first, second], "an FYI about anything else is added");
  });
});

test("7.28 recordPin keeps an agent's pin as a pin record, its anchor on a capability, part, exported name or store, a preset icon, a short label, its evidence, a commit and when; fields that do not fit are refused with nothing written", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const onPart = await lib.recordPin({ anchor: { capability: "capability_000000000001", part: "packages/web/src/cache", name: "memo" }, icon: "cache", label: "In-memory cache", evidence: "packages/web/src/cache/index.ts:12 keeps answers in a Map", commit: "0123abc", at: "2026-11-15T09:00:00.000Z" }, { actor: "session:lane" });
    assert.equal(onPart.type, "pin");
    assert.deepEqual((await lib.get(onPart.id))?.fields, { anchor: { capability: "capability_000000000001", part: "packages/web/src/cache", name: "memo" }, icon: "cache", label: "In-memory cache", evidence: "packages/web/src/cache/index.ts:12 keeps answers in a Map", commit: "0123abc", at: "2026-11-15T09:00:00.000Z" });
    assert.equal((await lib.history({ id: onPart.id })).at(-1)!.actor, "session:lane");
    const onStore = await lib.recordPin({ anchor: { store: "postgres://db/app", table: "users" }, icon: "store", label: "Accounts", evidence: "compose.yaml names it", commit: "0123abcd" });
    assert.match(onStore.fields.at, /^\d{4}-\d{2}-\d{2}T/, "left out, when is now");

    const before = (await lib.list("pin")).length;
    for (const misfit of [
      { anchor: { capability: "capability_000000000001" }, icon: "rocket", label: "x", evidence: "y", commit: "0123abc" },
      { anchor: { capability: "capability_000000000001" }, icon: "cache", label: "A label far longer than forty characters in all", evidence: "y", commit: "0123abc" },
      { anchor: { capability: "capability_000000000001" }, icon: "cache", label: "x", evidence: "y", commit: "main" },
      { anchor: { capability: "capability_000000000001", store: "postgres://db/app" }, icon: "cache", label: "x", evidence: "y", commit: "0123abc" },
      { anchor: { capability: "capability_000000000001" }, icon: "cache", label: "x", evidence: "", commit: "0123abc" },
    ]) await assert.rejects(lib.recordPin(untyped(misfit)), (error: Error) => error.name === "SchemaError", JSON.stringify(misfit));
    assert.equal((await lib.list("pin")).length, before, "a refused pin writes nothing");
  });
});
