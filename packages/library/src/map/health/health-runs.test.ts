import assert from "node:assert/strict";
import { test } from "node:test";

import type { Library } from "../../index.js";
import { withLibrary } from "../../testing/pg.js";

const FIRST = "a".repeat(40);
const SECOND = "b".repeat(40);
const THIRD = "c".repeat(40);

async function contracts(library: Library): Promise<{ one: string; two: string; three: string }> {
  const story = await library.addStory({ title: "Visitor can sign up" });
  const capability = await library.addCapability({ title: "Email form", story: story.id });
  const one = await library.addContract({ title: "1.1 · Rejects a bad email", capability: capability.id });
  const two = await library.addContract({ title: "1.2 · Accepts a plus address", capability: capability.id });
  const three = await library.addContract({ title: "1.3 · Trims the email", capability: capability.id });
  return { one: one.id, two: two.id, three: three.id };
}

test("5.40 · recordHealthRun returns the run it kept, with its time, and healthRuns reads the runs back oldest first, each narrowed to the contracts asked for and none that names none of them", async () => {
  await withLibrary(async (library) => {
    const { one, two, three } = await contracts(library);
    const start = Date.now();
    const first = await library.recordHealthRun({
      commit: FIRST,
      by: "storytree test run on CI",
      source: "ci",
      run: "https://github.com/acme/shop/actions/runs/7",
      verdicts: [
        { contract: one, state: "passing", note: "2/2 tests passed" },
        { contract: two, state: "failing", note: "1/2 tests passed" },
      ],
    });
    const second = await library.recordHealthRun({ commit: SECOND, by: "a local test run", source: "local", verdicts: [{ contract: two, state: "passing" }] });
    const third = await library.recordHealthRun({ commit: THIRD, by: "storytree test run on CI", source: "ci", verdicts: [{ contract: three, state: "not-checked", note: "not re-run" }] });
    const end = Date.now();

    for (const run of [first, second, third]) {
      assert.equal(new Date(run.at).toISOString(), run.at, "its time is an ISO 8601 timestamp");
      assert.ok(Date.parse(run.at) >= start && Date.parse(run.at) <= end, `${run.at} is when it was written`);
    }
    assert.deepEqual(first, {
      commit: FIRST,
      at: first.at,
      by: "storytree test run on CI",
      source: "ci",
      run: "https://github.com/acme/shop/actions/runs/7",
      verdicts: [
        { contract: one, state: "passing", note: "2/2 tests passed" },
        { contract: two, state: "failing", note: "1/2 tests passed" },
      ],
    });
    assert.deepEqual(second, { commit: SECOND, at: second.at, by: "a local test run", source: "local", verdicts: [{ contract: two, state: "passing" }] }, "a run with no run name and a verdict with no note carry neither");
    assert.deepEqual(third, { commit: THIRD, at: third.at, by: "storytree test run on CI", source: "ci", verdicts: [{ contract: three, state: "not-checked", note: "not re-run" }] });

    assert.deepEqual(await library.healthRuns([one, two, three]), [first, second, third], "every run, oldest first");
    assert.deepEqual(await library.healthRuns([one]), [{ ...first, verdicts: [first.verdicts[0]] }], "only the runs that name the contract, narrowed to it");
    assert.deepEqual(await library.healthRuns([two]), [{ ...first, verdicts: [first.verdicts[1]] }, second]);
    assert.deepEqual(await library.healthRuns([three, one]), [{ ...first, verdicts: [first.verdicts[0]] }, third], "in the order they were written, whatever order the contracts are asked for in");
    assert.deepEqual(await library.healthRuns([]), [], "no contracts, no runs");
    assert.deepEqual(await library.healthRuns(["contract_000000000000"]), [], "a contract no run names, none");
  });
});

test("5.40 · a health run is kept apart from the contracts' health: it adds no history entry and changes no contract's current health", async () => {
  await withLibrary(async (library) => {
    const { one } = await contracts(library);
    const before = await library.history();
    await library.recordHealthRun({ commit: FIRST, by: "storytree test run on CI", source: "ci", verdicts: [{ contract: one, state: "failing", note: "0/1 tests passed" }] });
    assert.deepEqual(await library.history(), before, "no record's history grew");
    assert.deepEqual(await library.healthHistory(one), []);
    assert.deepEqual((await library.health(one)).verified, { state: "not-checked" });
  });
});
