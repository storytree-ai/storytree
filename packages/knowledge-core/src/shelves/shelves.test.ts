import assert from "node:assert/strict";
import { test } from "node:test";

import { knowledge } from "../ghosts/ghosts.js";
import { History } from "../testing/changes.js";
import { underShelves } from "../index.js";
import { EMPTY_SHELF, LOOP_LABEL } from "./shelves.js";

const core = (history: History) => underShelves(history.changes, knowledge(history.changes));

test("1.1 depth is the longest chain from the shelf, the shelf-to-cover step counting 1, and link counts never change it", () => {
  const history = new History()
    .story("s").capability("cap", "s")
    .memory("c").memory("b", { links: ["c"] })
    .decision("a", { frontCoverOf: "cap", links: ["b", "c"] });
  const placed = core(history).placed;
  assert.equal(placed.get("a")?.depth, 1);
  assert.equal(placed.get("b")?.depth, 2);
  assert.equal(placed.get("c")?.depth, 3, "the shortcut a -> c does not pull c up to 2");

  const more = history.memory("fan-1", { links: ["c"] }).memory("fan-2", { links: ["c"] });
  assert.equal(core(more).placed.get("c")?.depth, 3, "more links into c, from notes on no shelf, leave its depth alone");
});

test("1.2 a note two shelves reach appears once at its greatest depth, naming both; a cover keeps its own shelf as home", () => {
  const history = new History()
    .story("s").capability("older", "s").capability("newer", "s")
    .memory("shared")
    .decision("deep", { frontCoverOf: "older", links: ["shared"] })
    .memory("middle", { links: ["deep"] })
    .decision("top", { frontCoverOf: "newer", links: ["middle", "shared"] });
  const { placed } = core(history);
  assert.deepEqual(placed.get("shared"), { note: "shared", depth: 4, home: "older", entrances: ["older", "newer"], loop: undefined });
  assert.equal(placed.get("deep")?.home, "older", "a front cover keeps its own shelf");
  assert.equal(placed.get("deep")?.depth, 3, "reached deeper from the newer shelf, it sits at its greatest depth");
  assert.deepEqual(placed.get("deep")?.entrances, ["older", "newer"]);
  assert.equal(placed.get("middle")?.home, "newer", "reached from one shelf only");

  const tie = new History()
    .story("s").capability("b-cap", "s").capability("a-cap", "s")
    .memory("n").decision("x", { frontCoverOf: "b-cap", links: ["n"] }).decision("y", { frontCoverOf: "a-cap", links: ["n"] });
  assert.equal(core(tie).placed.get("n")?.home, "b-cap", "the oldest shelf wins, whatever the ids");
});

test("1.3 a loop is drawn as a labelled error at one group depth, and what lies beyond it keeps its longest chain", () => {
  const history = new History()
    .story("s").capability("cap", "s")
    .memory("b").memory("c", { links: ["b", "d"] }).memory("d")
    .update("b", { links: ["c"] })
    .decision("a", { frontCoverOf: "cap", links: ["b"] })
    .memory("x").memory("y", { links: ["x"] }).update("x", { links: ["y"] });
  const { placed, loops, outside } = core(history);
  assert.equal(placed.get("b")?.depth, 2);
  assert.equal(placed.get("c")?.depth, 2);
  assert.equal(placed.get("d")?.depth, 3);
  assert.equal(placed.get("b")?.loop, placed.get("c")?.loop);
  const reached = loops.find(({ members }) => members.includes("b"));
  assert.deepEqual(reached, { id: placed.get("b")?.loop, members: ["b", "c"], depth: 2, label: LOOP_LABEL });
  assert.match(LOOP_LABEL, /refused/, "the label calls it an error, not a supported shape");

  const unreachable = loops.find(({ members }) => members.includes("x"));
  assert.equal(unreachable?.depth, undefined, "an unreachable loop has no depth");
  assert.deepEqual(outside, ["x", "y"]);
  assert.equal(placed.has("x"), false);
});

test("1.4 forty covers on their shelves and five notes on none give forty at depth 1 and five outside; an empty shelf says so", () => {
  const history = new History().story("s");
  for (let cap = 0; cap < 10; cap++) history.capability(`cap-${cap}`, "s");
  history.capability("bare", "s");
  for (let cover = 0; cover < 40; cover++) history.decision(`cover-${String(cover).padStart(2, "0")}`, { frontCoverOf: `cap-${cover % 10}` });
  for (let loose = 0; loose < 5; loose++) history.decision(`project-${loose}`);
  const { placed, outside, shelves } = core(history);

  assert.equal(placed.size, 40);
  assert.ok([...placed.values()].every(({ depth, entrances }) => depth === 1 && entrances.length === 1));
  assert.deepEqual(outside, ["project-0", "project-1", "project-2", "project-3", "project-4"]);
  assert.deepEqual(shelves.find(({ node }) => node === "cap-3")?.covers, ["cover-03", "cover-13", "cover-23", "cover-33"]);
  assert.deepEqual(shelves.find(({ node }) => node === "bare"), { node: "bare", story: "s", covers: [], empty: EMPTY_SHELF });
  assert.equal(shelves.find(({ node }) => node === "cap-3")?.empty, undefined);
  assert.equal(shelves.find(({ node }) => node === "s")?.story, "s", "a story's own shelf is on its own island");
});

test("1.19 a decision naming two shelves is a cover on each at depth 1, drawn once with its first named shelf as its home, and what it links to hangs below it once", () => {
  const history = new History()
    .story("s").capability("older", "s").capability("newer", "s").capability("other", "s")
    .memory("below")
    .decision("both", { frontCoverOf: ["newer", "older"], links: ["below"] })
    .decision("single", { frontCoverOf: "other" });
  const { placed, shelves } = core(history);

  assert.equal(placed.size, 3, "each note is drawn once, the two-shelf cover included");
  const both = placed.get("both");
  assert.deepEqual({ depth: both?.depth, home: both?.home, loop: both?.loop }, { depth: 1, home: "newer", loop: undefined }, "the first shelf it names is its home, not the oldest");
  assert.deepEqual([...(both?.entrances ?? [])].sort(), ["newer", "older"]);
  assert.deepEqual(shelves.find(({ node }) => node === "older")?.covers, ["both"]);
  assert.deepEqual(shelves.find(({ node }) => node === "newer")?.covers, ["both"]);
  assert.deepEqual(shelves.find(({ node }) => node === "other")?.covers, ["single"], "a cover naming one id, as a plain string, still sits on its one shelf");
  assert.equal(placed.get("below")?.depth, 2);
  assert.equal(placed.get("below")?.home, "newer");
  assert.deepEqual([...(placed.get("below")?.entrances ?? [])].sort(), ["newer", "older"]);
});

test("1.18 a live measure hangs under its story's shelf among the covers, oldest first with the decisions, at depth 1 with that shelf as its home; one whose story is retired or absent, or that is retired, is on no shelf", () => {
  const measure = (id: string, story: string) => ({ title: id, description: `${id}'s description`, story, reads: "milliseconds to first frame", unit: "ms", better: "lower", howRead: "median of five launches", machine: "the Mint box", runs: 5, version: 1 });
  const history = new History()
    .story("s").capability("cap", "s").story("gone").story("t")
    .memory("below")
    .decision("older", { frontCoverOf: "s" })
    .create("cold-start", "measure", { ...measure("cold-start", "s"), links: ["below"] })
    .decision("newer", { frontCoverOf: "s" })
    .create("orphan", "measure", measure("orphan", "gone"))
    .create("nowhere", "measure", measure("nowhere", "story_000000000000"))
    .create("dropped", "measure", measure("dropped", "s"))
    .retire("gone").retire("dropped");
  const { placed, shelves } = core(history);

  assert.deepEqual(shelves.find(({ node }) => node === "s")?.covers, ["older", "cold-start", "newer"], "on its story's shelf, oldest first among the decisions");
  assert.deepEqual(placed.get("cold-start"), { note: "cold-start", depth: 1, home: "s", entrances: ["s"], loop: undefined });
  assert.equal(placed.get("below")?.depth, 2, "a note it links to hangs one below it, as below a cover");
  assert.deepEqual(shelves.find(({ node }) => node === "cap")?.covers, [], "not on its story's capabilities' shelves");
  assert.deepEqual(shelves.find(({ node }) => node === "t")?.covers, [], "nor on another story's");
  for (const off of ["orphan", "nowhere", "dropped"]) {
    assert.equal(placed.has(off), false, `${off} is placed nowhere`);
    assert.ok(shelves.every(({ covers }) => !covers.includes(off)), `${off} is on no shelf`);
  }
});
