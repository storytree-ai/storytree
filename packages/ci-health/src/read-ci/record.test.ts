import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";

import { contractHealth } from "@storytree/contract-health";
import { connect, type Library } from "@storytree/library";
import { recordHealth, verdictOf, type RecordedVerdict } from "../index.js";

type Recording = Pick<ReturnType<typeof contractHealth<Library>>, "recordVerified" | "recordVerifiedAll" | "recordHealthRun" | "health">;

async function kettle(t: { after(fn: () => Promise<void>): void }): Promise<{ lib: Library; contractIds: Map<string, string> }> {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const name = `t-${randomBytes(4).toString("hex")}`;
  const lib = await storytree.openProject(name);
  t.after(async () => {
    try {
      await storytree.dropProject(name);
    } finally {
      await storytree.close();
    }
  });
  const story = await lib.addStory({ title: "The cli" });
  const capability = await lib.addCapability({ story: story.id, title: "1 · Front door" });
  const contractIds = new Map<string, string>();
  for (const [number, words] of [[1, "a"], [2, "b"], [3, "c"], [4, "d"]] as const) {
    contractIds.set(`1.${number}`, (await lib.addContract({ capability: capability.id, title: `1.${number} · It does ${words}` })).id);
  }
  return { lib, contractIds };
}

test("3.1 · recordHealth writes each passing or failing verdict to the verified column, with who and how many tests, and nothing for not checked", async (t) => {
  const { lib, contractIds } = await kettle(t);
  const verdicts = new Map<string, RecordedVerdict>([
    ["1.1", { state: "passing", note: "2/2 tests passed" }],
    ["1.2", { state: "failing", note: "1/2 tests passed" }],
    ["1.3", { state: "not-checked", reason: "no tests" }],
  ]);
  const written = await recordHealth(lib, contractIds, verdicts, { by: "storytree test run", source: "local" });
  assert.deepEqual(written, { passing: 1, failing: 1, notChecked: 1, marked: 0 });

  const passing = await contractHealth(lib).health(contractIds.get("1.1")!);
  assert.equal(passing.verified.state, "passing");
  assert.equal(passing.verified.by, "storytree test run");
  assert.equal(passing.verified.note, "2/2 tests passed");
  assert.deepEqual(passing.reported, { state: "not-checked" }, "the reported column is left alone");
  assert.equal((await contractHealth(lib).health(contractIds.get("1.2")!)).verified.state, "failing");
  assert.deepEqual(await contractHealth(lib).healthHistory(contractIds.get("1.3")!), [], "nothing is written for a contract not checked");
  assert.deepEqual(await contractHealth(lib).healthHistory(contractIds.get("1.4")!), [], "nor for one with no verdict");
});

test("3.1 · recordHealth writes as the writer it is given: a run on CI says so, with its commit in the note", async (t) => {
  const { lib, contractIds } = await kettle(t);
  const verdicts = new Map<string, RecordedVerdict>([["1.1", { state: "passing", note: "2/2 tests passed" }]]);
  await recordHealth(lib, contractIds, verdicts, { by: "storytree test run on CI", source: "ci", commit: "9f3734a0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6" });
  const { verified } = await contractHealth(lib).health(contractIds.get("1.1")!);
  assert.equal(verified.by, "storytree test run on CI");
  assert.equal(verified.note, "2/2 tests passed, at commit 9f3734a0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6");
});

test("3.22 · a verdict judged from a run's results names its tests, and recordHealth writes those names on each passing or failing contract's verified entry", async (t) => {
  const { lib, contractIds } = await kettle(t);
  const passing = verdictOf([
    { name: "1.1 · it does a", suites: [], status: "passed" },
    { name: "keeps the rest", suites: ["1.1 · it does a, nested"], status: "passed" },
  ]);
  assert.deepEqual(passing.tests, ["1.1 · it does a", "1.1 · it does a, nested › keeps the rest"]);
  const failing = verdictOf([{ name: "1.2 · it does b", suites: [], status: "failed", message: "expected b" }]);
  await recordHealth(lib, contractIds, new Map<string, RecordedVerdict>([["1.1", passing], ["1.2", failing]]), { by: "storytree test run", source: "local" });
  assert.deepEqual((await contractHealth(lib).health(contractIds.get("1.1")!)).verified.tests, ["1.1 · it does a", "1.1 · it does a, nested › keeps the rest"]);
  assert.deepEqual((await contractHealth(lib).health(contractIds.get("1.2")!)).verified.tests, ["1.2 · it does b"]);
});

test("3.16 · recordHealth records a skip's kind, marks a verdict the run did not reproduce as not re-run at the commit, and writes the same mark only once", async (t) => {
  const { lib, contractIds } = await kettle(t);
  const id = (number: string) => contractIds.get(number)!;
  const failed = await contractHealth(lib).recordVerified(id("1.1"), "failing", { by: "storytree test run", note: "11/13 tests passed" });
  const passed = await contractHealth(lib).recordVerified(id("1.3"), "passing", { by: "storytree test run" });
  await contractHealth(lib).recordVerified(id("1.4"), "passing", { by: "acceptance run", note: "3/3 checks passed" });
  const writer = { by: "storytree test run on CI", source: "ci" as const, commit: "abc123" };
  const verdicts = new Map<string, RecordedVerdict>([
    ["1.1", { state: "not-checked", skip: "owner", reason: "1 of 1 tests skipped (owner: needs a sign-in)" }],
    ["1.2", { state: "not-checked", skip: "platform:win32", reason: "1 of 1 tests skipped" }],
    ["1.3", { state: "not-checked", crashed: true, reason: "a.test.ts produced no results" }],
    ["1.4", { state: "not-checked", reason: "no tests" }],
  ]);

  await recordHealth(lib, contractIds, verdicts, writer);

  const verified = async (number: string) => (await contractHealth(lib).health(id(number))).verified;
  const owner = await verified("1.1");
  assert.equal(owner.state, "not-checked");
  assert.equal(owner.skip, "owner");
  assert.deepEqual(owner.was, { state: "failing", at: failed.at }, "the failing it did not reproduce");
  assert.match(owner.note ?? "", /^not re-run at commit abc123: 1 of 1 tests skipped/);
  assert.deepEqual((await contractHealth(lib).healthHistory(id("1.1"))).map(({ state }) => state), ["failing", "not-checked"], "history keeps the old verdict");
  assert.equal((await verified("1.2")).skip, "platform:win32", "a skip is recorded even with nothing earlier");
  assert.deepEqual((await verified("1.3")).was, { state: "passing", at: passed.at }, "a verdict a crash left unreproduced");
  assert.equal((await verified("1.3")).skip, undefined);
  assert.equal((await contractHealth(lib).healthHistory(id("1.4"))).length, 1, "no tests to re-run it: a verdict from elsewhere (an acceptance run) stands");

  await recordHealth(lib, contractIds, verdicts, { ...writer, commit: "def456" });
  assert.equal((await contractHealth(lib).healthHistory(id("1.1"))).length, 2, "the same mark is not written again");
  assert.match((await verified("1.1")).note ?? "", /abc123/, "it still says since when");
});

test("3.17 · recordHealth writes its writer's source on every entry it writes, a not re-run mark too", async (t) => {
  const { lib, contractIds } = await kettle(t);
  const id = (number: string) => contractIds.get(number)!;
  await contractHealth(lib).recordVerified(id("1.2"), "passing", { by: "storytree test run" });
  const verdicts = new Map<string, RecordedVerdict>([
    ["1.1", { state: "passing", note: "2/2 tests passed" }],
    ["1.2", { state: "not-checked", skip: "other", reason: "1 of 1 tests skipped" }],
  ]);
  await recordHealth(lib, contractIds, verdicts, { by: "storytree test run on CI", source: "ci", commit: "abc123" });
  assert.equal((await contractHealth(lib).health(id("1.1"))).verified.source, "ci");
  assert.equal((await contractHealth(lib).health(id("1.2"))).verified.source, "ci", "the not re-run mark says its source too");
  await recordHealth(lib, contractIds, new Map([["1.1", { state: "failing", note: "1/2 tests passed" }]]), { by: "a local test run", source: "local" });
  assert.equal((await contractHealth(lib).health(id("1.1"))).verified.source, "local");
});

test("3.20 · a verdict kept in its column whose follow-up write the writer's role refuses is named untold, and the rest are recorded; a refused verdict still fails", async (t) => {
  const { lib, contractIds } = await kettle(t);
  const refused = Object.assign(new Error('new row violates row-level security policy for table "record_event"'), { code: "42501" });
  let refuseVerdict = false;
  const ci = {
    health: (id) => contractHealth(lib).health(id),
    recordHealthRun: (run) => contractHealth(lib).recordHealthRun(run),
    recordVerifiedAll: async (verdicts) => {
      if (refuseVerdict) throw refused;
      return contractHealth(lib).recordVerifiedAll(verdicts);
    },
    recordVerified: async (id, state, options) => {
      if (refuseVerdict) throw refused;
      const entry = await contractHealth(lib).recordVerified(id, state, options);
      if (id === contractIds.get("1.1")) throw refused;
      return entry;
    },
  } as Recording as Library;
  const verdicts = new Map<string, RecordedVerdict>([
    ["1.1", { state: "failing", note: "1/2 tests passed" }],
    ["1.2", { state: "passing", note: "2/2 tests passed" }],
  ]);
  const written = await recordHealth(ci, contractIds, verdicts, { by: "storytree test run on CI", source: "ci" });
  assert.deepEqual(written, { passing: 1, failing: 1, notChecked: 0, marked: 0, untold: [`1.1 (${contractIds.get("1.1")})`] });
  assert.equal((await contractHealth(lib).health(contractIds.get("1.1")!)).verified.state, "failing");
  assert.equal((await contractHealth(lib).health(contractIds.get("1.2")!)).verified.state, "passing", "the verdicts after it are recorded");

  refuseVerdict = true;
  await assert.rejects(recordHealth(ci, contractIds, new Map([["1.3", { state: "passing", note: "1/1 tests passed" }]]), { by: "storytree test run on CI", source: "ci" }), /row-level security/);
});

test("3.23 · recording a story's verdicts writes every one that tells the owner nothing together, in one write, and only a failing one, or one green again, on its own", async (t) => {
  const { lib, contractIds } = await kettle(t);
  const id = (number: string): string => contractIds.get(number)!;
  await contractHealth(lib).recordVerified(id("1.4"), "failing", { by: "an earlier run" });
  const alone: string[] = [];
  const counting = {
    health: (contract) => contractHealth(lib).health(contract),
    recordHealthRun: (run) => contractHealth(lib).recordHealthRun(run),
    recordVerifiedAll: (verdicts) => contractHealth(lib).recordVerifiedAll(verdicts),
    recordVerified: (contract, state, options) => (alone.push(contract), contractHealth(lib).recordVerified(contract, state, options)),
  } as Recording as Library;
  const written = await recordHealth(counting, contractIds, new Map<string, RecordedVerdict>([
    ["1.1", { state: "passing", note: "2/2 tests passed" }],
    ["1.2", { state: "failing", note: "1/2 tests passed" }],
    ["1.3", { state: "passing", note: "1/1 tests passed" }],
    ["1.4", { state: "passing", note: "3/3 tests passed" }],
  ]), { by: "storytree test run on CI", source: "ci", commit: "abc123" });
  assert.deepEqual(written, { passing: 3, failing: 1, notChecked: 0, marked: 0 });
  assert.deepEqual(alone, [id("1.2"), id("1.4")], "the red one and the one green again are written on their own, to be told");
  const [one, three] = await Promise.all([contractHealth(lib).health(id("1.1")), contractHealth(lib).health(id("1.3"))]);
  assert.equal(one.verified.at, three.verified.at, "the quiet ones in one write");
  assert.equal(one.verified.note, "2/2 tests passed, at commit abc123", "written as one at a time writes it");
  assert.equal(one.ci?.state, "passing", "with CI's copy");
  assert.equal((await contractHealth(lib).health(id("1.4"))).verified.state, "passing");
});

test("3.23 · recordHealth at a second commit with a failing verdict that repeats the first's adds no history entry for it, nor for a passing verdict that repeats beside it, while each contract's current record carries the second commit's note, written in the one batch (5.39)", async (t) => {
  const { lib, contractIds } = await kettle(t);
  const id = (number: string): string => contractIds.get(number)!;
  const verdicts = new Map<string, RecordedVerdict>([
    ["1.1", { state: "failing", note: "1/2 tests passed", tests: ["1.1 · it does a"] }],
    ["1.2", { state: "passing", note: "2/2 tests passed", tests: ["1.2 · it does b"] }],
  ]);
  const first = "a".repeat(40);
  const second = "b".repeat(40);
  await recordHealth(lib, contractIds, verdicts, { by: "storytree test run on CI", source: "ci", commit: first });
  await recordHealth(lib, contractIds, verdicts, { by: "storytree test run on CI", source: "ci", commit: second });
  assert.deepEqual((await contractHealth(lib).healthHistory(id("1.1"))).map(({ state, note }) => [state, note]), [
    ["failing", `1/2 tests passed, at commit ${first}`],
  ], "the red contract's second red run is no history entry");
  assert.deepEqual((await contractHealth(lib).healthHistory(id("1.2"))).map(({ state, note }) => [state, note]), [["passing", `2/2 tests passed, at commit ${first}`]], "nor is the green one's second run");
  assert.equal((await contractHealth(lib).health(id("1.1"))).verified.note, `1/2 tests passed, at commit ${second}`, "though the red one's current entry carries the second commit's note");
  assert.equal((await contractHealth(lib).health(id("1.2"))).verified.note, `2/2 tests passed, at commit ${second}`, "and so does the green one's");
});

test("3.29 · recordHealth at a commit writes one health run holding every verdict it recorded, passing, failing and each not-checked mark it wrote, with its note, commit, by, source and run, and leaves out a verdict it wrote nothing for", async (t) => {
  const { lib, contractIds } = await kettle(t);
  const id = (number: string): string => contractIds.get(number)!;
  const commit = "9f3734a0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6";
  const run = "https://github.com/acme/shop/actions/runs/7";
  const writer = { by: "storytree test run on CI", source: "ci" as const, commit, run };
  const start = Date.now();
  await recordHealth(lib, contractIds, new Map<string, RecordedVerdict>([
    ["1.1", { state: "passing", note: "2/2 tests passed" }],
    ["1.2", { state: "failing", note: "1/2 tests passed" }],
    ["1.3", { state: "not-checked", skip: "owner", reason: "1 of 1 tests skipped" }],
    ["1.4", { state: "not-checked", reason: "no tests" }],
  ]), writer);

  const runs = await contractHealth(lib).healthRuns([...contractIds.values()]);
  assert.equal(runs.length, 1, "one run for the one call");
  const [written] = runs;
  assert.ok(Date.parse(written!.at) >= start && Date.parse(written!.at) <= Date.now(), `${written!.at} is when it was written`);
  const { verdicts, ...rest } = written!;
  assert.deepEqual(rest, { commit, at: written!.at, by: "storytree test run on CI", source: "ci", run });
  const seen = ` at commit ${commit}, run ${run}`;
  assert.deepEqual([...verdicts].sort((a, b) => a.contract.localeCompare(b.contract)), [
    { contract: id("1.1"), state: "passing", note: `2/2 tests passed,${seen}` },
    { contract: id("1.2"), state: "failing", note: `1/2 tests passed,${seen}` },
    { contract: id("1.3"), state: "not-checked", note: `1 of 1 tests skipped,${seen}` },
  ].sort((a, b) => a.contract.localeCompare(b.contract)), "the three it recorded, each with the note its entry carries; not the one it wrote nothing for");
  for (const verdict of verdicts) {
    assert.equal((await contractHealth(lib).health(verdict.contract)).verified.note, verdict.note, "the run's note is the entry's");
  }
});

test("3.29 · a recordHealth at another commit with the same verdicts adds a second health run while the contracts' history gains no entry", async (t) => {
  const { lib, contractIds } = await kettle(t);
  const verdicts = new Map<string, RecordedVerdict>([["1.1", { state: "passing", note: "2/2 tests passed" }]]);
  const first = "a".repeat(40);
  const second = "b".repeat(40);
  await recordHealth(lib, contractIds, verdicts, { by: "storytree test run on CI", source: "ci", commit: first });
  await recordHealth(lib, contractIds, verdicts, { by: "storytree test run on CI", source: "ci", commit: second });
  const runs = await contractHealth(lib).healthRuns([contractIds.get("1.1")!]);
  assert.deepEqual(runs.map(({ commit, verdicts: held }) => [commit, held.map(({ state, note }) => [state, note])]), [
    [first, [["passing", `2/2 tests passed, at commit ${first}`]]],
    [second, [["passing", `2/2 tests passed, at commit ${second}`]]],
  ], "a run for each commit, oldest first");
  assert.equal((await contractHealth(lib).healthHistory(contractIds.get("1.1")!)).length, 1, "the second verdict changed nothing");
});

test("3.29 · a health run the library refuses, for want of a grant on the run table (42501) or of the table (42P01), fails nothing recorded: recordHealth returns, says the run was not kept and why, and the verdicts stand; any other error still throws", async (t) => {
  const { lib, contractIds } = await kettle(t);
  const commit = "d".repeat(40);
  const writer = { by: "storytree test run on CI", source: "ci" as const, commit };
  const verdicts = new Map<string, RecordedVerdict>([
    ["1.1", { state: "passing", note: "2/2 tests passed" }],
    ["1.2", { state: "failing", note: "1/2 tests passed" }],
    ["1.3", { state: "not-checked", skip: "owner", reason: "1 of 1 tests skipped" }],
  ]);
  const refusing = (library: Library, error: Error): Library => ({
    health: (contract) => contractHealth(library).health(contract),
    recordVerified: (contract, state, options) => contractHealth(library).recordVerified(contract, state, options),
    recordVerifiedAll: (all) => contractHealth(library).recordVerifiedAll(all),
    recordHealthRun: () => Promise.reject(error),
  } as Recording as Library);

  for (const [code, message] of [["42501", 'permission denied for table health_run'], ["42P01", 'relation "health_run" does not exist']] as const) {
    const fresh = await kettle(t);
    const id = (number: string): string => fresh.contractIds.get(number)!;
    const written = await recordHealth(refusing(fresh.lib, Object.assign(new Error(message), { code })), fresh.contractIds, verdicts, writer);
    assert.deepEqual({ ...written, run: undefined }, { passing: 1, failing: 1, notChecked: 1, marked: 1, run: undefined }, `${code}: the verdicts are counted as ever`);
    assert.equal(written.run?.kept, false, `${code}: the result says the run was not kept`);
    assert.ok(written.run?.kept === false && written.run.why.includes(message), `${code}: and why, with the library's own words: ${JSON.stringify(written.run)}`);
    assert.equal((await contractHealth(fresh.lib).health(id("1.1"))).verified.state, "passing", `${code}: the verdicts it recorded stand`);
    assert.equal((await contractHealth(fresh.lib).health(id("1.2"))).verified.state, "failing");
    assert.equal((await contractHealth(fresh.lib).health(id("1.3"))).verified.state, "not-checked");
    assert.deepEqual(await contractHealth(fresh.lib).healthRuns([...fresh.contractIds.values()]), [], `${code}: no run was written`);
  }

  await assert.rejects(recordHealth(refusing(lib, Object.assign(new Error("connection terminated"), { code: "08006" })), contractIds, verdicts, writer), /connection terminated/);
  await assert.rejects(recordHealth(refusing(lib, new Error("no code at all")), contractIds, verdicts, writer), /no code at all/);

  const kept = await recordHealth(lib, contractIds, verdicts, { ...writer, commit: "e".repeat(40) });
  assert.equal(kept.run, undefined, "a run that was written says nothing of it");
  assert.equal((await contractHealth(lib).healthRuns([...contractIds.values()])).length, 1);
});

test("3.29 · recordHealth with a writer that has no commit writes no health run, and a verdict for a retired contract is left out of the run", async (t) => {
  const { lib, contractIds } = await kettle(t);
  const all = [...contractIds.values()];
  await recordHealth(lib, contractIds, new Map<string, RecordedVerdict>([["1.1", { state: "passing", note: "2/2 tests passed" }]]), { by: "a local test run", source: "local" });
  assert.deepEqual(await contractHealth(lib).healthRuns(all), [], "a writer with no commit: no run");

  await lib.retire(contractIds.get("1.2")!, "out of scope");
  const commit = "c".repeat(40);
  const written = await recordHealth(lib, contractIds, new Map<string, RecordedVerdict>([
    ["1.1", { state: "passing", note: "2/2 tests passed" }],
    ["1.2", { state: "passing", note: "1/1 tests passed" }],
  ]), { by: "storytree test run on CI", source: "ci", commit });
  assert.deepEqual(written.retired, [`1.2 (${contractIds.get("1.2")})`]);
  const [run, ...others] = await contractHealth(lib).healthRuns(all);
  assert.deepEqual(others, []);
  assert.deepEqual(run!.verdicts.map(({ contract }) => contract), [contractIds.get("1.1")], "only the verdict it recorded");
  assert.equal(run!.commit, commit);
});
