import assert from "node:assert/strict";
import { test } from "node:test";

import { useStoryKinds, type Library } from "@storytree/library";
import { workRecords } from "@storytree/work-records";

import { frictionParts } from "./closing.js";
import { withLibrary } from "./testing/pg.js";

const ARC = { title: "Launch v1", intent: "Ship sign-up", endState: "Visitors can sign up" };
const WORK = { title: "Email form", objective: "Build the form", body: "Form, then its checks." };

const report = async (library: Library, judgement: Record<string, string> = {}): Promise<string> => {
  const filed = await library.writeKnowledge("friction", { title: "The seed refused", description: "One line", statement: "It refused", evidence: "`pnpm seed` exit code 1", impact: "The seed waits" });
  if (Object.keys(judgement).length > 0) await library.editNote(filed.id, judgement);
  return filed.id;
};
const frictionOf = async (library: Library, id: string): Promise<Record<string, unknown>> => ((await library.get(id))?.fields ?? {}) as Record<string, unknown>;

test("1.16 · Closing an increment as landed resolves each friction in its remedies, stamped with its pull request (the increment when it has none), and a closure corrected to landed does the same", async () => {
  useStoryKinds(frictionParts);
  await withLibrary(async (library) => {
    const arc = await workRecords(library).createArc(ARC);
    const routed = await report(library, { route: "tool", routeReason: "Build the verb" });
    const unjudged = await report(library);
    const dismissed = await report(library, { route: "nothing", routeReason: "A one-off" });
    const untouched = await report(library, { route: "tool", routeReason: "Another fix" });
    const fix = await workRecords(library).addIncrement({ arc: arc.id, ...WORK, remedies: [routed, unjudged, dismissed] });
    await workRecords(library).closeIncrement(fix.id, { pr: "1290", disposition: "landed" });
    for (const id of [routed, unjudged, dismissed]) {
      const fields = await frictionOf(library, id);
      assert.deepEqual([fields["state"], fields["dischargedBy"]], ["resolved", "#1290"], `${id} is resolved, stamped with the pull request`);
    }
    assert.equal((await frictionOf(library, untouched))["state"], "routed", "a report it does not remedy is left");

    const noted = await report(library, { route: "process", routeReason: "Write it down" });
    const quiet = await workRecords(library).addIncrement({ arc: arc.id, ...WORK, remedies: [noted] });
    await workRecords(library).closeIncrement(quiet.id, { note: "Landed with the docs", disposition: "landed" });
    assert.deepEqual([(await frictionOf(library, noted))["state"], (await frictionOf(library, noted))["dischargedBy"]], ["resolved", quiet.id], "with no pull request the increment is the stamp");

    const late = await report(library, { route: "adr", routeReason: "Decide it" });
    const misread = await workRecords(library).addIncrement({ arc: arc.id, ...WORK, remedies: [late] });
    await workRecords(library).closeIncrement(misread.id, { note: "Thought it failed", disposition: "failed" });
    await workRecords(library).correctIncrementClosure(misread.id, { pr: "#77", disposition: "landed" }, "It landed after all");
    assert.deepEqual([(await frictionOf(library, late))["state"], (await frictionOf(library, late))["dischargedBy"]], ["resolved", "#77"], "a closure corrected to landed resolves it");
  });
});

test("1.17 · Closing an increment failed or withdrawn returns each friction in its remedies that reads routed to open, its route cleared, unless another open increment still remedies it; a closure corrected from landed does the same to the reports it resolved", async () => {
  useStoryKinds(frictionParts);
  await withLibrary(async (library) => {
    const arc = await workRecords(library).createArc(ARC);
    for (const disposition of ["failed", "withdrawn"] as const) {
      const owed = await report(library, { route: "tool", routeReason: "Build the verb" });
      const shared = await report(library, { route: "tool", routeReason: "Build the other verb" });
      const settled = await report(library, { route: "process", routeReason: "Fixed already", dischargedBy: "#3" });
      await workRecords(library).addIncrement({ arc: arc.id, ...WORK, remedies: [shared] });
      const attempt = await workRecords(library).addIncrement({ arc: arc.id, ...WORK, remedies: [owed, shared, settled] });
      await workRecords(library).closeIncrement(attempt.id, { note: "It did not work", disposition });
      const reopened = await frictionOf(library, owed);
      assert.deepEqual([reopened["state"], reopened["route"], reopened["routeReason"]], ["open", undefined, undefined], `closed ${disposition}, its remedy owed is back in the drain`);
      assert.deepEqual([(await frictionOf(library, shared))["state"], (await frictionOf(library, shared))["route"]], ["routed", "tool"], "another open increment still remedies it");
      assert.deepEqual([(await frictionOf(library, settled))["state"], (await frictionOf(library, settled))["dischargedBy"]], ["resolved", "#3"], "a report already resolved stays so");
    }

    const resolved = await report(library, { route: "tool", routeReason: "Build it" });
    const elsewhere = await report(library, { route: "tool", routeReason: "Built elsewhere", dischargedBy: "#5" });
    const wrong = await workRecords(library).addIncrement({ arc: arc.id, ...WORK, remedies: [resolved, elsewhere] });
    await workRecords(library).closeIncrement(wrong.id, { pr: "#40", disposition: "landed" });
    await workRecords(library).correctIncrementClosure(wrong.id, { note: "Reverted", disposition: "failed" }, "It was reverted");
    const back = await frictionOf(library, resolved);
    assert.deepEqual([back["state"], back["dischargedBy"], back["route"]], ["open", undefined, undefined], "a closure corrected from landed reopens what it resolved");
    assert.deepEqual([(await frictionOf(library, elsewhere))["state"], (await frictionOf(library, elsewhere))["dischargedBy"]], ["resolved", "#5"], "one another landing stamped stays resolved");
  });
});
