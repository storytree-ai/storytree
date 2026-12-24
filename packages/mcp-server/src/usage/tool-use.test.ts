import assert from "node:assert/strict";
import { test } from "node:test";

import { readToolUse, type ToolLine } from "./tool-use.js";

const served = ["show_plan", "search_notes", "retire"].map((verb) => ({ verb, consumers: ["agent"] as const }));
const line = (session: string, verb: string, more: Partial<ToolLine> = {}): ToolLine => ({ session, verb, outcome: "answered", ...more });

test("8.1 · every served tool is counted with its use, consumers and any base-set reason or time range; a person's, watcher's or base-set tool is not judged and an unserved tool is apart", () => {
  const baseSet = "the owner's word keeps it";
  const range = { days: 7, why: "every lane calls it" };
  const long = { days: 90, why: "it runs once a quarter" };
  const use = readToolUse([
    line("a", "show_plan"),
    line("a", "show_plan"),
    line("b", "show_plan"),
    line("b", "made_up_tool"),
  ], [...served, { verb: "settings", consumers: ["agent", "user"] }, { verb: "watch_tool", consumers: ["watcher"] }, { verb: "base_tool", consumers: ["agent"], baseSet }, { verb: "ranged_tool", consumers: ["agent"], range }, { verb: "kept_ranged_tool", consumers: ["agent"], baseSet, range: long }]);
  const of = (verb: string) => use.surfaces.find((surface) => surface.verb === verb);
  assert.deepEqual(of("show_plan"), { door: "tool", verb: "show_plan", declared: true, consumers: ["agent"], judged: true, calls: 3, sessions: 2 });
  assert.deepEqual(of("retire"), { door: "tool", verb: "retire", declared: true, consumers: ["agent"], judged: true, calls: 0, sessions: 0 });
  assert.equal(of("settings")?.judged, false, "a person's own calls write no line, so its zero is no sign it went unused");
  assert.deepEqual(of("watch_tool"), { door: "tool", verb: "watch_tool", declared: true, consumers: ["watcher"], judged: false, calls: 0, sessions: 0 }, "the watcher's calls carry no agent session, so they write no line");
  assert.deepEqual(of("base_tool"), { door: "tool", verb: "base_tool", declared: true, consumers: ["agent"], baseSet, judged: false, calls: 0, sessions: 0 });
  assert.deepEqual(of("ranged_tool"), { door: "tool", verb: "ranged_tool", declared: true, consumers: ["agent"], range, judged: true, calls: 0, sessions: 0 });
  assert.deepEqual(of("kept_ranged_tool"), { door: "tool", verb: "kept_ranged_tool", declared: true, consumers: ["agent"], baseSet, range: long, judged: false, calls: 0, sessions: 0 });
  assert.deepEqual(of("made_up_tool"), { door: "tool", verb: "made_up_tool", declared: false, judged: true, calls: 1, sessions: 1 });
  assert.deepEqual(use.surfaces.map((surface) => surface.verb), ["show_plan", "base_tool", "kept_ranged_tool", "ranged_tool", "retire", "search_notes", "settings", "watch_tool", "made_up_tool"], "most used first, the unserved last");
  assert.equal(use.calls, 4);
});

test("8.2 · each tool name refused as unknown is counted with what the refusal named, and the door's unknowns per 1,000 calls", () => {
  const use = readToolUse([
    line("a", "show_plan"),
    line("a", "plan", { outcome: "unknown", word: "plan", named: "show_plan" }),
    line("b", "plan", { outcome: "unknown", word: "plan", named: "show_plan" }),
    line("b", "lsit", { outcome: "unknown", word: "lsit" }),
  ], served);
  assert.deepEqual(use.misses, [
    { door: "tool", where: "plan", word: "plan", named: "show_plan", count: 2 },
    { door: "tool", where: "lsit", word: "lsit", count: 1 },
  ]);
  assert.equal(use.unknownPer1000, 750);
  assert.equal(readToolUse([], served).unknownPer1000, null, "no calls, no rate");
});

test("8.3 · tool failures are counted by class, apart from refusals by design", () => {
  const use = readToolUse([
    line("a", "show_plan", { outcome: "failed", class: "TypeError" }),
    line("b", "show_plan", { outcome: "failed", class: "TypeError" }),
    line("b", "retire", { outcome: "failed" }),
    line("b", "retire", { outcome: "refused" }),
  ], served);
  assert.deepEqual(use.failures, [
    { door: "tool", verb: "show_plan", class: "TypeError", count: 2 },
    { door: "tool", verb: "retire", class: "unnamed", count: 1 },
  ]);
  assert.deepEqual(use.refusals, [{ door: "tool", verb: "retire", count: 1 }]);
});
