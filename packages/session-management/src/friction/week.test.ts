// Capability 17 · Friction
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import type { Library } from "@storytree/library";

import { withLibrary, withProduct } from "./testing/pg.js";
import { frictionWeek } from "./index.js";

const NOW = new Date("2026-03-11T12:00:00.000Z");
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

async function fileAt(t: TestContext, library: Library, at: number, title: string, reinforcedDays: readonly string[] = []) {
  t.mock.timers.setTime(at);
  return library.writeKnowledge("friction", {
    title,
    description: title,
    statement: title,
    evidence: "`pnpm test` exit code 1",
    impact: "Lost time",
    ...(reinforcedDays.length === 0 ? {} : { reinforcedBy: reinforcedDays.map((date) => ({ branch: "fix/x", date, evidence: "#1: again" })) }),
  });
}

test("17.37 · frictionWeek counts the reports created in [now less 7 days, now], settled ones included, and the recurrences dated on the 7 UTC days ending on now's day, on reports of any age", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW.getTime() });
  await withLibrary(async (library) => {
    const dismissed = await fileAt(t, library, NOW.getTime() - 3 * 24 * 60 * 60 * 1000, "dismissed in the week");
    const routed = await fileAt(t, library, NOW.getTime() - 2 * 24 * 60 * 60 * 1000, "routed in the week");
    await fileAt(t, library, NOW.getTime() - WEEK_MS, "exactly 7 days before now");
    await fileAt(t, library, NOW.getTime(), "exactly now", ["2026-03-11", "2026-03-11", "2026-03-12"]);
    await fileAt(t, library, NOW.getTime() - WEEK_MS - 1, "1 ms too old", ["2026-03-04", "2026-03-05"]);
    await fileAt(t, library, NOW.getTime() + 1000, "after now");
    await fileAt(t, library, NOW.getTime() - 40 * 24 * 60 * 60 * 1000, "long ago", ["2026-03-10"]);
    t.mock.timers.setTime(NOW.getTime());
    await library.editNote(dismissed.id, { route: "nothing", routeReason: "Not a fault" });
    await library.editNote(routed.id, { route: "process", routeReason: "Upstream outage" });

    assert.deepEqual(await frictionWeek(library, NOW), { filed: 4, recurrences: 4 });
  });
});

test("17.37 · frictionWeek over a library with no friction, or none in the week, is zero and zero", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW.getTime() });
  await withLibrary(async (library) => {
    assert.deepEqual(await frictionWeek(library, NOW), { filed: 0, recurrences: 0 });
    await fileAt(t, library, NOW.getTime() - 20 * 24 * 60 * 60 * 1000, "old", ["2026-02-26"]);
    assert.deepEqual(await frictionWeek(library, NOW), { filed: 0, recurrences: 0 });
    assert.deepEqual(await frictionWeek(library, new Date("2026-03-01T00:00:00.000Z")), { filed: 0, recurrences: 1 }, "the clock it is given decides the week");
  });
});

test("17.37 · frictionWeek of a product project counts its factory's friction, not the product's own", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW.getTime() });
  await withProduct(async (product, factory) => {
    await fileAt(t, factory, NOW.getTime() - 24 * 60 * 60 * 1000, "factory friction", ["2026-03-10", "2026-03-11"]);
    await fileAt(t, factory, NOW.getTime() - 2 * 24 * 60 * 60 * 1000, "more factory friction");
    await fileAt(t, product, NOW.getTime() - 24 * 60 * 60 * 1000, "kept in the product", ["2026-03-10"]);
    assert.deepEqual(await frictionWeek(product, NOW), { filed: 2, recurrences: 2 });
  });
});
