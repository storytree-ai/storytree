import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { ARC, BACKENDS, WORK } from "./testing/work-in-flight.js";
import { withLibrary } from "./testing/with-library.js";

const part = (increment: string, noLongerHolds: string) => ({ increment, extent: "part" as const, noLongerHolds });
const whole = (increment: string, noLongerHolds: string) => ({ increment, extent: "whole" as const, noLongerHolds });
const byIncrement = (list: readonly { readonly increment: string }[] | undefined) => [...(list ?? [])].sort((a, b) => a.increment.localeCompare(b.increment));

for (const backend of BACKENDS) describe(backend.label, () => {
  test("10.106 an increment names each earlier increment it overtakes, whole or in part, with what no longer holds, when added, edited or closed; an edit replaces the list, a close replaces that increment's entry and keeps the others, a corrected closure keeps them, and the older increment is not written", () => withLibrary(backend, async ({ flight, records }) => {
    const arc = await flight.createArc(ARC);
    const landed = () => flight.addIncrement({ arc: arc.id, ...WORK, outcome: { disposition: "landed", pr: "#1", date: "2026-11-01" } });
    const [stream, land, rain] = [await landed(), await landed(), await landed()];
    const olderHistories = () => Promise.all([stream, land, rain].map(({ id }) => records.history({ id })));
    const unwritten = await olderHistories();
    const overtakesOf = async (id: string) => byIncrement(((await records.get(id))?.fields as { overtakes?: { increment: string }[] } | undefined)?.overtakes);

    const newer = await flight.addIncrement({ arc: arc.id, ...WORK, overtakes: [part(stream.id, "The stream no longer floods")] });
    assert.deepEqual(await overtakesOf(newer.id), [part(stream.id, "The stream no longer floods")], "added with it");

    await flight.editIncrement(newer.id, { overtakes: [whole(land.id, "The land is not shaped")] }, { read: { overtakes: [part(stream.id, "The stream no longer floods")] } });
    assert.deepEqual(await overtakesOf(newer.id), [whole(land.id, "The land is not shaped")], "an edit replaces the list");
    await flight.editIncrement(newer.id, { overtakes: [part(stream.id, "The stream is shallow"), whole(land.id, "The land is not shaped")] }, { read: { overtakes: [whole(land.id, "The land is not shaped")] } });

    await flight.closeIncrement(newer.id, { disposition: "landed", pr: "#4", date: "2026-11-07", overtakes: [whole(stream.id, "There is no stream"), part(rain.id, "Rain falls only near her")] });
    const merged = byIncrement([whole(stream.id, "There is no stream"), whole(land.id, "The land is not shaped"), part(rain.id, "Rain falls only near her")]);
    assert.deepEqual(await overtakesOf(newer.id), merged, "the close replaces the stream's entry, keeps the land's and adds the rain's");
    assert.deepEqual(((await records.get(newer.id))?.fields as { outcome?: unknown }).outcome, { disposition: "landed", pr: "#4", date: "2026-11-07" });

    await flight.correctIncrementClosure(newer.id, { disposition: "failed", note: "Reverted" }, "It was reverted");
    assert.deepEqual(await overtakesOf(newer.id), merged, "a closure corrected away keeps it");
    await flight.correctIncrementClosure(newer.id, { disposition: "landed", pr: "#9" }, "It landed after all");
    assert.deepEqual(await overtakesOf(newer.id), merged, "and so does one corrected back");

    const quiet = await flight.addIncrement({ arc: arc.id, ...WORK, overtakes: [part(stream.id, "No bridge")] });
    await flight.closeIncrement(quiet.id, { disposition: "landed", pr: "#5" });
    assert.deepEqual(await overtakesOf(quiet.id), [part(stream.id, "No bridge")], "a close naming none keeps what is named");

    const first = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.closeIncrement(first.id, { disposition: "landed", pr: "#6", overtakes: [whole(rain.id, "No rain")] });
    assert.deepEqual(await overtakesOf(first.id), [whole(rain.id, "No rain")], "named first at the close");

    assert.deepEqual(await olderHistories(), unwritten, "no older increment was written");
  }));

  test("10.107 overtaking an id no increment has, the increment itself, one increment twice, with no line or a blank one, or neither whole nor in part, is refused on add, edit and close with nothing written, the increment left open", () => withLibrary(backend, async ({ flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const add = () => flight.addIncrement({ arc: arc.id, ...WORK });
    const [older, target] = [await add(), await add()];
    const kept = [part(older.id, "The stream is gone")];
    const accepted = await flight.addIncrement({ arc: arc.id, ...WORK, overtakes: kept });
    assert.deepEqual(accepted.fields.overtakes, kept, "a whole entry is taken");
    await flight.editIncrement(target.id, { overtakes: kept });

    const refusals = {
      "an id no record has": [part("increment_000000000000", "Gone")],
      "an arc's id": [part(arc.id, "Gone")],
      "one good entry and one unknown": [part(older.id, "Gone"), part("increment_000000000000", "Gone")],
      "one increment twice": [part(older.id, "Gone"), whole(older.id, "All gone")],
      "an empty line": [part(older.id, "")],
      "a blank line": [part(older.id, " \t ")],
      "no line": [{ increment: older.id, extent: "part" }],
      "neither whole nor part": [{ increment: older.id, extent: "some", noLongerHolds: "Gone" }],
    };
    const history = await transactions.history();
    for (const [what, list] of Object.entries(refusals)) {
      const overtakes = list as never;
      await assert.rejects(flight.addIncrement({ arc: arc.id, ...WORK, overtakes }), `add: ${what}`);
      await assert.rejects(flight.editIncrement(target.id, { overtakes }, { read: { overtakes: kept } }), `edit: ${what}`);
      await assert.rejects(flight.closeIncrement(target.id, { disposition: "landed", pr: "#2", overtakes }), `close: ${what}`);
      assert.deepEqual(await transactions.history(), history, `nothing was written: ${what}`);
    }
    await assert.rejects(flight.editIncrement(target.id, { overtakes: [whole(target.id, "Itself")] }, { read: { overtakes: kept } }), /this increment itself/, "edit: itself");
    await assert.rejects(flight.closeIncrement(target.id, { disposition: "landed", pr: "#2", overtakes: [whole(target.id, "Itself")] }), "close: itself");
    assert.deepEqual(await transactions.history(), history, "nothing was written: itself");

    const left = (await records.get(target.id))?.fields as { status: string; overtakes?: unknown };
    assert.deepEqual([left.status, left.overtakes], ["proposal", kept]);
  }));
});
