import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { contractHealth } from "@storytree/contract-health";
import { removeTemp } from "@storytree/test-waits";
import { workRecords } from "@storytree/work-records";

import { checkStory } from "./record-run.mjs";
import { contractsCoveredBy, contractsOf, judge, markPending, packageOf, recordHealth } from "./test-run.mjs";
import { CI, withLibrary } from "./testing/health-fixtures.mjs";

test("7.1 judge: a contract passes only if every test it has passed; any failure fails it; a skipped test, or none, leaves it not checked", () => {
  const result = (name, status, extra = {}) => ({ name, suites: [], file: "C:\\repo\\a.test.ts", status, ...extra });
  const { verdicts, unmapped } = judge({
    contracts: ["1.1", "1.2", "1.3", "2.1", "2.2", "8.1", "8.2"],
    results: [
      result("1.1 [memory] one", "passed"),
      result("1.1 [postgres] one", "passed"),
      result("1.2 [memory] two", "passed"),
      result("1.2 [postgres] two", "failed", { message: "boom" }),
      result("2.1 [memory] some", "passed"),
      result("2.1 [postgres] some", "skipped", { message: "no server" }),
      result("8.1 live proof", "skipped", { message: "owner-gated" }),
      { name: "2.2 [address] inside", suites: ["8.2 around it"], file: "C:\\repo\\a.test.ts", status: "passed" },
      result("robustness [memory] no number", "passed"),
      result("9.9 a contract the story does not have", "passed"),
    ],
    coverage: () => new Set(),
  });
  const brief = (number) => {
    const { state, note } = verdicts.get(number);
    return note === undefined ? { state } : { state, note };
  };
  assert.deepEqual(brief("1.1"), { state: "passing", note: "2/2 tests passed" });
  assert.deepEqual(brief("1.2"), { state: "failing", note: "1/2 tests passed; first failure: boom" }, "a failure quotes its message");
  assert.deepEqual(brief("1.3"), { state: "not-checked" }, "no tests");
  assert.deepEqual(brief("2.1"), { state: "not-checked" }, "a skipped test is not a pass");
  assert.deepEqual(brief("2.2"), { state: "not-checked" }, "its only test counts for 8.2");
  assert.deepEqual(brief("8.1"), { state: "not-checked" }, "all skipped");
  assert.deepEqual(brief("8.2"), { state: "passing", note: "1/1 tests passed" });
  assert.match(verdicts.get("2.1").reason, /1 of 2 tests skipped/);
  assert.match(verdicts.get("8.1").reason, /skipped.*owner-gated/);
  assert.match(verdicts.get("1.3").reason, /no test ran/);
  assert.deepEqual(unmapped.map(({ name }) => name), ["robustness [memory] no number", "9.9 a contract the story does not have"]);
});

test("7.17 · judge: each passing or failing verdict names the tests counted for it, with the suites around each; a not-checked one names none", () => {
  const result = (name, status, suites = []) => ({ name, suites, file: "/repo/a.test.ts", status });
  const { verdicts } = judge({
    contracts: ["1.1", "1.2", "1.3"],
    results: [result("1.1 one", "passed"), result("inside", "passed", ["1.1 around it"]), result("1.2 two", "failed"), result("1.3 three", "skipped")],
    coverage: () => new Set(),
  });
  assert.deepEqual(verdicts.get("1.1").tests, ["1.1 one", "1.1 around it › inside"]);
  assert.deepEqual(verdicts.get("1.2").tests, ["1.2 two"]);
  assert.equal("tests" in verdicts.get("1.3"), false);
});

test("7.1 judge: a test file that produced no results leaves the contracts it holds not checked, never failing, and names the file", () => {
  const crashed = "C:\\repo\\packages\\library\\src\\transactions\\pg.test.ts";
  const { verdicts, crashedFiles } = judge({
    contracts: ["2.1", "2.2", "3.1"],
    results: [
      { name: "packages\\library\\src\\transactions\\pg.test.ts", suites: [], file: crashed, status: "failed", message: "test failed" },
      { name: "2.1 [memory] save", suites: [], file: "C:\\repo\\memory.test.ts", status: "passed" },
      { name: "2.2 [memory] edit", suites: [], file: "C:\\repo\\memory.test.ts", status: "failed", message: "boom" },
      { name: "3.1 [memory] schema", suites: [], file: "C:\\repo\\schema.test.ts", status: "passed" },
    ],
    coverage: (file) => (file === crashed ? new Set(["2.1", "2.2"]) : new Set()),
  });
  assert.equal(verdicts.get("2.1").state, "not-checked", "its memory half passed, but its postgres half never ran");
  assert.match(verdicts.get("2.1").reason, /pg\.test\.ts produced no results/);
  assert.equal(verdicts.get("2.1").crashed, true, "5.6: marked as a run that could not reproduce its verdict");
  assert.equal(verdicts.get("2.2").state, "failing", "a failure seen is still a failure");
  assert.equal(verdicts.get("3.1").state, "passing");
  assert.deepEqual(crashedFiles, [{ file: crashed, contracts: ["2.1", "2.2"] }]);
});

test("7.26 · judge: with loadFailures, a file that exits with an error code before any test in it reports fails each contract its titles name, named by the file; without it, once a test in the file reported, or with no exit code, the file is a crash and they are not checked", () => {
  const at = (name) => `/factory/plugins/cli/src/${name}`;
  const fileFailure = (name, extra = {}) => ({ name, suites: [], file: at(name), status: "failed", message: "test failed", ...extra });
  const held = { [at("load.test.mjs")]: ["2.2", "2.1", "9.9"], [at("reported.test.mjs")]: ["3.1", "3.2"], [at("killed.test.mjs")]: ["4.1"] };
  const judged = (options) => judge({
    contracts: ["2.1", "2.2", "3.1", "3.2", "4.1"],
    results: [
      fileFailure("load.test.mjs", { exitCode: 1 }),
      fileFailure("reported.test.mjs", { exitCode: 1 }),
      { name: "3.1 reported before the file died", suites: [], file: at("reported.test.mjs"), status: "passed" },
      fileFailure("killed.test.mjs"),
      { name: "2.2 elsewhere", suites: [], file: at("other.test.mjs"), status: "passed" },
    ],
    coverage: (file) => new Set(held[file]),
    show: (file) => file.slice("/factory/".length),
    ...options,
  });
  const states = (verdicts) => [...verdicts.values()].map(({ number, state, passed, failed }) => [number, state, passed, failed]);

  const factory = judged({ loadFailures: true });
  assert.deepEqual(states(factory.verdicts), [["2.1", "failing", 0, 1], ["2.2", "failing", 1, 1], ["3.1", "not-checked", 1, 0], ["3.2", "not-checked", 0, 0], ["4.1", "not-checked", 0, 0]]);
  assert.match(factory.verdicts.get("2.1").note, /load\.test\.mjs/, "the file is named as the failure");
  assert.deepEqual(factory.unloadedFiles, [{ file: at("load.test.mjs"), contracts: ["2.1", "2.2"] }]);
  assert.deepEqual(factory.crashedFiles, [{ file: at("reported.test.mjs"), contracts: ["3.1", "3.2"] }, { file: at("killed.test.mjs"), contracts: ["4.1"] }]);
  assert.deepEqual(factory.unmapped, []);

  const own = judged({});
  assert.deepEqual(states(own.verdicts), [["2.1", "not-checked", 0, 0], ["2.2", "not-checked", 1, 0], ["3.1", "not-checked", 1, 0], ["3.2", "not-checked", 0, 0], ["4.1", "not-checked", 0, 0]]);
  assert.deepEqual(own.unloadedFiles, []);
  assert.deepEqual(own.crashedFiles.map(({ file }) => file), [at("load.test.mjs"), at("reported.test.mjs"), at("killed.test.mjs")]);
});

test("7.27 · judge: a range written with a hyphen counts for each contract in it, so a failed test so titled fails every contract in its leading list", () => {
  const named = ["2.2", "2.8", "2.9", "2.15", "2.16", "2.17", "2.34"];
  const result = { name: "2.2, 2.8, 2.9, 2.15-2.17, 2.34 against the real command line", suites: [], file: "/factory/plugins/voice/src/real.test.ts", status: "failed", message: "boom" };
  const { verdicts, unmapped } = judge({ contracts: [...named, "2.14", "2.18"], results: [result], coverage: () => new Set() });
  assert.deepEqual(unmapped, []);
  assert.deepEqual([...verdicts.values()].map(({ number, state, failed }) => [number, state, failed]), [...named.map((number) => [number, "failing", 1]), ["2.14", "not-checked", 0], ["2.18", "not-checked", 0]]);
});

test("7.30 · judge: contract numbers joined by \" · \" at the start of a title each count for the test's result, ranges and comma lists among them, while a number, range or list opening the words after the last \" · \" counts for none", async (t) => {
  for (const [title, numbers] of [
    ["3.20 · 3.14 · in a real browser, each territory is filled", ["3.14", "3.20"]],
    ["13.1 · 13.31 · 13.32 · 3.64 · the lag catalogue times switching", ["3.64", "13.1", "13.31", "13.32"]],
    ["4.1 · 4.2–4.3, 4.5 · words", ["4.1", "4.2", "4.3", "4.5"]],
    ["3.1, 3.2 · 3.4-3.5 / 3.7 and 3.8 · words", ["3.1", "3.2", "3.4", "3.5", "3.7", "3.8"]],
    ["5.1 · 2.5 seconds later", ["5.1"]],
    ["5.1 · 2.5–2.7, 3.5 seconds later", ["5.1"]],
    ["5.1 · 5.2 · 2.5 seconds later", ["5.1", "5.2"]],
  ]) {
    await t.test(title, () => {
      const contracts = ["2.5", "2.6", "2.7", "3.1", "3.2", "3.4", "3.5", "3.7", "3.8", "3.14", "3.20", "3.64", "4.1", "4.2", "4.3", "4.5", "5.1", "5.2", "13.1", "13.31", "13.32"];
      const { verdicts, unmapped } = judge({ contracts, results: [{ name: title, suites: [], file: "a.test.ts", status: "failed", message: "boom" }], coverage: () => new Set() });
      assert.deepEqual([...verdicts.values()].filter(({ total }) => total > 0).map(({ number, state, failed }) => [number, state, failed]), numbers.map((number) => [number, "failing", 1]));
      assert.deepEqual(unmapped, []);
    });
  }
});

test("7.1 · judge: every contract in a leading list shares the test's result, once each", async (t) => {
  for (const [title, numbers] of [
    ["2.2, 2.4 · choosing a project mentions 9.9 in prose", ["2.2", "2.4"]],
    ["2.2, 2.3 recovery", ["2.2", "2.3"]],
    ["4.1 and 4.3 queued arcs", ["4.1", "4.3"]],
    ["2.10 / 7.6 [memory] writer history", ["2.10", "7.6"]],
    ["2.1–2.4 the board names each window", ["2.1", "2.2", "2.3", "2.4"]],
    ["3.1, 3.4–3.6 the open overlay", ["3.1", "3.4", "3.5", "3.6"]],
    ["2.2, 2.2–2.4 / 2.4 and 2.3", ["2.2", "2.3", "2.4"]],
    ["3.6: delete a project", ["3.6"]],
    ["1.4, 1.6: deliver writes the hooks", ["1.4", "1.6"]],
  ]) {
    await t.test(title, () => {
      for (const [status, state] of [["passed", "passing"], ["failed", "failing"], ["skipped", "not-checked"]]) {
        const { verdicts, unmapped } = judge({
          contracts: [...numbers, "9.9"],
          results: [{ name: title, suites: [], file: "a.test.ts", status }],
          coverage: () => new Set(),
        });
        for (const number of numbers) {
          assert.equal(verdicts.get(number).state, state, `${number}: ${status}`);
          assert.equal(verdicts.get(number).total, 1, `${number} counts the test once`);
          assert.equal(verdicts.get(number)[status], 1);
        }
        assert.equal(verdicts.get("9.9").total, 0, "a number in prose gets no credit");
        assert.deepEqual(unmapped, []);
      }
    });
  }
});

test("7.1 · judge: only the outermost numbered prefix gives credit, ignoring unknown numbers and later prose", () => {
  const result = (name, suites = []) => ({ name, suites, file: "a.test.ts", status: "passed" });
  const unknown = result("9.8, 9.9 · unknown contracts", ["unnumbered suite"]);
  const prose = result("mentions 2.2, 2.4 in prose");
  const { verdicts, unmapped } = judge({
    contracts: ["2.2", "2.4", "8.1", "8.2"],
    results: [
      result("2.2, 2.4 · inside", ["unnumbered suite", "8.1, 8.2 · outer", "2.2 · inner"]),
      result("9.9, 2.4 · includes a known contract"),
      result("2.2"),
      result("2.2 checks version 8.1 and 8.2, then 2.4"),
      result("2.2 8.1 is prose without a list separator"),
      unknown,
      prose,
      result("2.4 · inside an unknown numbered suite", ["9.8, 9.9 · outer"]),
    ],
    coverage: () => new Set(),
  });
  assert.deepEqual([...verdicts].map(([number, { total }]) => [number, total]), [
    ["2.2", 3], ["2.4", 1], ["8.1", 1], ["8.2", 1],
  ]);
  assert.deepEqual(unmapped.map(({ name }) => name), [unknown.name, prose.name, "2.4 · inside an unknown numbered suite"]);
});

test("7.1 · contractsCoveredBy: a crashed multi-contract file leaves every named contract not checked", (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "own-health-"));
  t.after(() => removeTemp(directory));
  const file = path.join(directory, "planted.test.ts");
  writeFileSync(file, 'test("2.2, 2.4–2.6 / 7.6 and 8.1 · mentions 9.9 in prose", () => {});');
  const numbers = ["2.2", "2.4", "2.5", "2.6", "7.6", "8.1"];
  const coverage = (source) => contractsCoveredBy(source, { root: directory });
  assert.deepEqual([...coverage(file)], numbers);
  const { verdicts, crashedFiles } = judge({
    contracts: [...numbers, "9.9"],
    results: [
      ...numbers.map((number) => ({ name: `${number} · another test`, suites: [], file: "other.test.ts", status: "passed" })),
      { name: file, suites: [], file, status: "failed" },
    ],
    coverage,
  });
  assert.deepEqual(crashedFiles, [{ file, contracts: numbers }]);
  for (const number of numbers) {
    assert.equal(verdicts.get(number).state, "not-checked");
    assert.match(verdicts.get(number).reason, /produced no results/);
  }
});

test("7.1 a leading range too wide to be real, or with an unsafe end, credits nothing instead of crashing; one up to 256 numbers wide still credits", (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "own-health-"));
  t.after(() => removeTemp(directory));
  const file = path.join(directory, "planted.test.ts");
  const oversized = ["3.1–3.9007199254740991 oversized", "3.1–3.257 too wide", "3.1–3.128, 3.129–3.257 too wide together", "3.1–3.9007199254740993 unsafe"];
  writeFileSync(file, [...oversized, "3.1–3.256 wide"].map((title) => `test(${JSON.stringify(title)}, () => {});`).join("\n"));
  assert.equal(contractsCoveredBy(file, { root: directory }).size, 256);
  const { verdicts, unmapped } = judge({
    contracts: ["3.1", "3.2"],
    results: oversized.map((name) => ({ name, suites: [], file: "a.test.ts", status: "failed" })),
    coverage: () => new Set(),
  });
  assert.equal(verdicts.get("3.1").state, "not-checked");
  assert.deepEqual(unmapped.map(({ name }) => name), oversized);
});

test("7.1 · contractsCoveredBy reads only test titles: a comment or a fixture string naming a contract covers nothing", (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "own-health-"));
  t.after(() => removeTemp(directory));
  const file = path.join(directory, "planted.test.ts");
  writeFileSync(
    file,
    [
      "/** Health as `1.2 · a doc comment` describes it. */",
      'const fixture = { name: "1.3 · a fixture string" };',
      'const TITLE = "1.4 · titled through a constant";',
      'test("1.1 · a test", () => {});',
      "test(TITLE, () => {});",
      'const SHARED = "1.6 · titled through a template";',
      "test(`${SHARED} (one way)`, () => {});",
      'contract(\n  "1.5", "titled through a helper", () => {});',
    ].join("\n"),
  );
  assert.deepEqual([...contractsCoveredBy(file, { root: directory })].sort(), ["1.1", "1.4", "1.5", "1.6"]);
});

test("7.1 · contractsCoveredBy finds the contract numbers a test file names, in itself and in the modules it imports", (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "own-health-"));
  t.after(() => removeTemp(directory));
  const src = path.join(directory, "src");
  mkdirSync(path.join(src, "transactions"), { recursive: true });
  const plant = (file, lines) => writeFileSync(path.join(src, file), lines.join("\n"));
  plant("transactions/pg.test.ts", ['import { suite } from "./behaviour-suite.js";', 'import { helper } from "../helper.js";', "suite();"]);
  plant("transactions/behaviour-suite.ts", ['import { more } from "./more";', 'export function suite() { test("2.1 · commits", () => {}); test("2.3 · rolls back", () => {}); }']);
  plant("transactions/more.ts", ['import { suite } from "./behaviour-suite.js";', 'test("2.2 · nests", () => {});']);
  plant("helper.ts", ['test("4.1 · helps", () => {});']);
  plant("named.test.ts", ['import "./transactions/more.js";', 'test("1.1 · opens", () => {});', 'test("1.13, 1.2 · closes", () => {});']);
  writeFileSync(path.join(directory, "outside.ts"), 'test("9.9 · beyond the root", () => {});');
  plant("reaches-out.test.ts", ['import "../outside.js";', 'test("3.1 · inside", () => {});']);
  const covered = (file) => [...contractsCoveredBy(path.join(src, file), { root: src })].sort();
  assert.deepEqual(covered("transactions/pg.test.ts"), ["2.1", "2.2", "2.3", "4.1"]);
  assert.deepEqual(covered("named.test.ts"), ["1.1", "1.13", "1.2", "2.1", "2.2", "2.3"], "its own titles and an import's");
  assert.deepEqual(covered("reaches-out.test.ts"), ["3.1"], "a module outside the root covers nothing");
});

async function kettle(lib) {
  const story = await lib.addStory({ title: "The cli" });
  const capability = await lib.addCapability({ story: story.id, title: "1 · Front door" });
  for (const [number, words] of [[1, "a"], [2, "b"], [3, "c"], [4, "d"]]) {
    await lib.addContract({ capability: capability.id, title: `1.${number} · It does ${words}` });
  }
  return (await lib.projectTree()).stories[0];
}

test("7.1 · own health reads a story's contracts from the library, each number from its title, and its package from its title", async () => {
  await withLibrary(async (lib) => {
    const story = await kettle(lib);
    const { numbers, contractIds } = contractsOf(story);
    assert.deepEqual([...numbers].sort(), ["1.1", "1.2", "1.3", "1.4"]);
    assert.deepEqual(numbers, story.capabilities[0].contracts.map(({ title }) => title.split(" ")[0]));
    assert.deepEqual([...contractIds.values()], story.capabilities[0].contracts.map(({ id }) => id));
    const idTitled = (title) => story.capabilities[0].contracts.find((contract) => contract.title === title).id;
    assert.deepEqual(contractIds, new Map([["1.1", idTitled("1.1 · It does a")], ["1.2", idTitled("1.2 · It does b")], ["1.3", idTitled("1.3 · It does c")], ["1.4", idTitled("1.4 · It does d")]]));
  });
  assert.equal(packageOf({ id: "story-a", title: "Session management" }), "session-management");
  assert.equal(packageOf({ id: "story-b", title: "The arc surface" }), "arc-surface");
  assert.equal(packageOf({ id: "story-c", title: "The library" }), "library");
  assert.equal(packageOf({ id: "story_f9fb5136c28f", title: "The command line" }), "cli", "a package named otherwise");
  assert.equal(packageOf({ id: "story_c27bd2a8f61e", title: "Storytree's own repository checks" }), "repo-checks", "this repository's own checks, whose tests own health would otherwise never find");
  assert.equal(packageOf({ id: "story_182aab94fc80", title: "Red-blue learning loop" }), "ci-harvest", "a story whose package.json names it, not its title");
});

test("7.1 checking a story runs its own package's tests and records each contract's verified health from them; a run with no report, or a story with no package, records nothing", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "own-health-check-"));
  t.after(() => removeTemp(root));
  await withLibrary(async (lib) => {
    const story = await kettle(lib);
    const { contractIds } = contractsOf(story);
    const ran = [];
    const quiet = { log: () => {}, error: () => {} };
    const result = (name, status) => ({ name, suites: [], file: path.join(root, "packages/cli/src/kettle.test.mjs"), status });
    const run = async (globs) => {
      ran.push(...globs);
      return { code: 1, results: [result("1.1 it does a", "passed"), result("1.2 it does b", "failed")] };
    };

    assert.equal(await checkStory(lib, story, { by: "storytree test run" }, { root, runTests: run, ...quiet }), true);
    assert.deepEqual(ran, [], "a story with no package runs no tests");
    assert.deepEqual(await contractHealth(lib).healthHistory(contractIds.get("1.1")), []);

    mkdirSync(path.join(root, "packages/cli/src"), { recursive: true });
    assert.equal(await checkStory(lib, story, { by: "storytree test run" }, { root, runTests: async () => ({ code: 1, results: undefined }), ...quiet }), false);
    assert.deepEqual(await contractHealth(lib).healthHistory(contractIds.get("1.1")), [], "a run with no report records nothing");

    assert.equal(await checkStory(lib, story, { by: "storytree test run" }, { root, runTests: run, ...quiet }), true);
    assert.deepEqual(ran, ["packages/cli/src/**/*.test.ts", "packages/cli/src/**/*.test.mjs"]);
    assert.equal((await contractHealth(lib).health(contractIds.get("1.1"))).verified.state, "passing");
    assert.equal((await contractHealth(lib).health(contractIds.get("1.2"))).verified.state, "failing");
    assert.deepEqual(await contractHealth(lib).healthHistory(contractIds.get("1.3")), [], "a contract with no test is left not checked");
  });
});

test("7.1, 7.2 · storytree's own check of a story records a contract not checked, never failing, and tells no red FYI, when its test file exited with an error before any test in it reported", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "own-health-unloaded-"));
  t.after(() => removeTemp(root));
  mkdirSync(path.join(root, "packages/cli/src"), { recursive: true });
  const name = "packages/cli/src/kettle.test.mjs";
  const file = path.join(root, name);
  writeFileSync(file, 'test("1.1 it does a", () => {});\n');
  await withLibrary(async (lib) => {
    const story = await kettle(lib);
    const { contractIds } = contractsOf(story);
    await contractHealth(lib).recordVerified(contractIds.get("1.1"), "passing");
    const run = async () => ({ code: 1, results: [{ name, suites: [], file, status: "failed", message: "test failed", exitCode: 1 }] });
    assert.equal(await checkStory(lib, story, { by: "storytree test run" }, { root, runTests: run, log: () => {}, error: () => {} }), true);
    const { state, was } = (await contractHealth(lib).health(contractIds.get("1.1"))).verified;
    const fyis = (await workRecords(lib).unplacedFyis()).map(({ fields }) => fields.title);
    assert.deepEqual({ state, was: was?.state, fyis }, { state: "not-checked", was: "passing", fyis: [] });
  });
});

test("7.4 a range wider than 256 contracts names none for the pending marks, so a fixture's oversized title stops no run", (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "own-health-"));
  t.after(() => removeTemp(directory));
  const file = path.join(directory, "fixture.test.ts");
  writeFileSync(file, ['test("3.1–3.9007199254740991 oversized", () => {});', 'test("3.1–3.257 one past the cap", () => {});', 'test("4.1–4.256 at the cap", () => {});'].join("\n"));
  assert.deepEqual([...contractsCoveredBy(file, { root: directory })], Array.from({ length: 256 }, (_, n) => `4.${n + 1}`));
});

test("7.1 a test whose title's range is wider than 256 contracts credits none and is reported unmapped", () => {
  const oversized = { name: "3.1–3.9007199254740991 oversized", suites: [], file: "a.test.ts", status: "passed" };
  const { verdicts, unmapped } = judge({ contracts: ["3.1"], results: [oversized], coverage: () => new Set() });
  assert.equal(verdicts.get("3.1").total, 0);
  assert.deepEqual(unmapped, [oversized]);
});

test("7.4 before its tests run, own health marks pending each contract a numbered test at its commit names, its own or a dependant's, that is not verified passing or skipped, so the worklist holds its capability back until the run records it", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "own-health-pending-"));
  t.after(() => removeTemp(root));
  mkdirSync(path.join(root, "packages/cli/src"), { recursive: true });
  mkdirSync(path.join(root, "packages/app/src"), { recursive: true });
  writeFileSync(path.join(root, "packages/cli/src/kettle.test.mjs"), 'test("1.1 it does a", () => {});\ntest("1.2 it does b", () => {});\ntest("1.3 it does c", () => {});\n');
  writeFileSync(path.join(root, "packages/app/src/door.test.mjs"), 'test("cli 1.4 it does d through the app", () => {});\n');
  await withLibrary(async (lib) => {
    const planned = await kettle(lib);
    await lib.setProposed(planned.capabilities[0].id, false);
    const { contractIds } = contractsOf(planned);
    await contractHealth(lib).recordVerified(contractIds.get("1.1"), "passing");
    await contractHealth(lib).recordVerified(contractIds.get("1.2"), "failing");
    await contractHealth(lib).recordVerified(contractIds.get("1.3"), "not-checked", { skip: "owner" });
    const writer = { by: "storytree test run on CI", commit: "abc123" };

    const marked = await markPending(lib, (await contractHealth(lib).projectTree()).stories[0], writer, { root });
    const inTreeOrder = planned.capabilities[0].contracts.map(({ title }) => title.split(" ")[0]);
    assert.deepEqual(marked, inTreeOrder.filter((number) => ["1.2", "1.4"].includes(number)), "a passing or skipped contract is left as it is");
    assert.equal((await contractHealth(lib).health(contractIds.get("1.2"))).verified.state, "failing", "a pending mark is no verdict");
    const [held] = await contractHealth(lib).healthWorklist();
    assert.deepEqual(held.why.contracts, [contractIds.get("1.2")]);
    assert.equal(held.waits?.by, writer.by);
    assert.match(held.waits?.note ?? "", /abc123/);

    const result = (name, file, status) => ({ name, suites: [], file: path.join(root, file), status });
    const run = async () => ({ code: 1, results: [result("1.1 it does a", "packages/cli/src/kettle.test.mjs", "passed"), result("1.2 it does b", "packages/cli/src/kettle.test.mjs", "failed"), result("cli 1.4 it does d through the app", "packages/app/src/door.test.mjs", "passed")] });
    await checkStory(lib, (await lib.projectTree()).stories[0], writer, { root, runTests: run, log: () => {}, error: () => {} });
    const [offered] = await contractHealth(lib).healthWorklist();
    assert.equal(offered.waits, undefined, "recorded, it is offered by what the run found");
    assert.equal(offered.why.reason, "failing");
  });
});

test("7.1 checking a story also runs a dependant's test titled with the story's package and a contract, like cli 1.3, crediting only those titles", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "own-health-dependant-"));
  t.after(() => removeTemp(root));
  mkdirSync(path.join(root, "packages/cli/src"), { recursive: true });
  mkdirSync(path.join(root, "packages/session-management/src/tools"), { recursive: true });
  mkdirSync(path.join(root, "packages/library/src"), { recursive: true });
  const own = path.join(root, "packages/cli/src/kettle.test.mjs");
  const dependant = path.join(root, "packages/session-management/src/tools/door.test.ts");
  writeFileSync(own, 'test("1.1 it does a", () => {});\n');
  const prefixed = ["cli", "1.3: the tool does what the command does"].join(" ");
  writeFileSync(dependant, `test(${JSON.stringify(prefixed)}, () => {});\ntest("1.4 Session management's own 1.4", () => {});\n`);
  writeFileSync(path.join(root, "packages/library/src/other.test.ts"), 'test("1.3 the library\'s own 1.3", () => {});\n');
  await withLibrary(async (lib) => {
    const story = await kettle(lib);
    const { contractIds } = contractsOf(story);
    const ran = [];
    const run = async (globs) => {
      ran.push(...globs);
      return {
        code: 1,
        results: [
          { name: "1.1 it does a", suites: [], file: own, status: "passed" },
          { name: prefixed, suites: [], file: dependant, status: "passed" },
          { name: "1.4 Session management's own 1.4", suites: [], file: dependant, status: "failed" },
        ],
      };
    };
    assert.equal(await checkStory(lib, story, { by: "storytree test run" }, { root, runTests: run, log: () => {}, error: () => {} }), true);
    assert.deepEqual(ran, ["packages/cli/src/**/*.test.ts", "packages/cli/src/**/*.test.mjs", "packages/session-management/src/tools/door.test.ts"]);
    assert.equal((await contractHealth(lib).health(contractIds.get("1.3"))).verified.state, "passing", "the dependant's prefixed title proves 1.3");
    assert.deepEqual(await contractHealth(lib).healthHistory(contractIds.get("1.4")), [], "a dependant's own unprefixed 1.4 is not the story's");
  });
});

test("7.5 a dependant's test titled with the story's package and a number the story lacks is named with the story it points at, and credits nothing", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "own-health-stray-"));
  t.after(() => removeTemp(root));
  mkdirSync(path.join(root, "packages/cli/src"), { recursive: true });
  mkdirSync(path.join(root, "packages/app-setup/src"), { recursive: true });
  const dependant = path.join(root, "packages/app-setup/src/setup.test.ts");
  const stray = ["cli", "8.4 the setup check names what is missing"].join(" ");
  const proving = ["cli", "1.3 the tool does what the command does"].join(" ");
  writeFileSync(dependant, `test(${JSON.stringify(stray)}, () => {});\ntest(${JSON.stringify(proving)}, () => {});\n`);
  await withLibrary(async (lib) => {
    const story = await kettle(lib);
    const { contractIds } = contractsOf(story);
    const run = async () => ({
      code: 0,
      results: [
        { name: stray, suites: [], file: dependant, status: "passed" },
        { name: proving, suites: [], file: dependant, status: "passed" },
      ],
    });
    const lines = [];
    assert.equal(await checkStory(lib, story, { by: "storytree test run" }, { root, runTests: run, log: (line) => lines.push(line), error: () => {} }), true);
    const output = lines.join("\n");
    assert.match(output, /8\.4/, "the stray number is named");
    assert.ok(output.includes(stray), "the stray title is named");
    assert.ok(output.includes("The cli"), "the story it points at is named");
    assert.ok(output.includes("packages/app-setup/src/setup.test.ts"), "its file is named");
    assert.ok(!output.includes(proving), "a title the story has is not named");
    assert.equal((await contractHealth(lib).health(contractIds.get("1.3"))).verified.state, "passing");
  });
});

test("7.28 · own health runs, marks pending and records a factory plugin story's tests from factory/plugins/<plugin>/src, and counts a test there that names another story's contract", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "own-health-plugin-"));
  t.after(() => removeTemp(root));
  const planted = (file, ...titles) => {
    const at = path.join(root, file);
    mkdirSync(path.dirname(at), { recursive: true });
    writeFileSync(at, titles.map((title) => `test(${JSON.stringify(title)}, () => {});\n`).join(""));
    return at;
  };
  const prefixed = (story, rest) => [story, rest].join(" ");
  const own = planted("factory/plugins/whistle/src/blow.test.mjs", "1.1 it blows", prefixed("whistle", "1.1 it blows again"));
  const door = planted("factory/plugins/whistle/src/door.test.ts", prefixed("cli", "1.3 the whistle opens the door"));
  const fromCli = planted("packages/cli/src/blows.test.mjs", prefixed("whistle", "1.2 the command line blows it"));
  await withLibrary(async (lib) => {
    const cli = await kettle(lib);
    await lib.importPluginPlan("whistle", { story: { title: "Hear the kettle whistle" }, capabilities: [{ title: "1 · Blowing", contracts: [{ title: "1.1 · It blows" }, { title: "1.2 · It trills" }, { title: "1.3 · It stops" }] }] });
    const planned = async () => (await contractHealth(lib).projectTree()).stories.find(({ plugin }) => plugin === "whistle");
    const { contractIds } = contractsOf(await planned());
    const writer = { by: "storytree test run" };
    const quiet = { log: () => {}, error: () => {} };
    const ran = [];
    const running = (results) => async (globs) => {
      ran.length = 0;
      ran.push(...globs);
      return { code: 1, results };
    };

    assert.deepEqual((await markPending(lib, await planned(), writer, { root })).sort(), ["1.1", "1.2"]);
    const blown = [
      { name: "1.1 it blows", suites: [], file: own, status: "passed" },
      { name: prefixed("whistle", "1.2 the command line blows it"), suites: [], file: fromCli, status: "failed" },
    ];
    assert.equal(await checkStory(lib, await planned(), writer, { root, runTests: running(blown), ...quiet }), true);
    assert.deepEqual(ran, ["factory/plugins/whistle/src/**/*.test.ts", "factory/plugins/whistle/src/**/*.test.mjs", "packages/cli/src/blows.test.mjs"]);
    assert.equal((await contractHealth(lib).health(contractIds.get("1.1"))).verified.state, "passing");
    assert.equal((await contractHealth(lib).health(contractIds.get("1.2"))).verified.state, "failing");
    assert.deepEqual(await contractHealth(lib).healthHistory(contractIds.get("1.3")), []);

    const opened = [{ name: prefixed("cli", "1.3 the whistle opens the door"), suites: [], file: door, status: "passed" }];
    mkdirSync(path.join(root, "packages/cli/src"), { recursive: true });
    assert.equal(await checkStory(lib, cli, writer, { root, runTests: running(opened), ...quiet }), true);
    assert.deepEqual(ran, ["packages/cli/src/**/*.test.ts", "packages/cli/src/**/*.test.mjs", "factory/plugins/whistle/src/door.test.ts"]);
    assert.equal((await contractHealth(lib).health(contractsOf(cli).contractIds.get("1.3"))).verified.state, "passing");
  });
});

test("7.6 own health's log names each failing test, with the suites around it, its file and its assertion message, and no test that passed", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "own-health-failing-"));
  t.after(() => removeTemp(root));
  mkdirSync(path.join(root, "packages/cli/src"), { recursive: true });
  const file = path.join(root, "packages/cli/src/kettle.test.mjs");
  await withLibrary(async (lib) => {
    const story = await kettle(lib);
    const run = async () => ({
      code: 1,
      results: [
        { name: "1.1 it does a", suites: [], file, status: "passed" },
        { name: "it boils twice", suites: ["1.2 it does b"], file, status: "failed", message: "the count matches\n\n1 !== 2" },
      ],
    });
    const lines = [];
    assert.equal(await checkStory(lib, story, { by: "storytree test run" }, { root, runTests: run, log: (line) => lines.push(line), error: (line) => lines.push(line) }), true);
    const output = lines.join("\n");
    assert.ok(output.includes("1.2 it does b > it boils twice"), "the failing test is named within its suite");
    assert.ok(output.includes("packages/cli/src/kettle.test.mjs"), "its file is named");
    assert.ok(output.includes("the count matches") && output.includes("1 !== 2"), "its assertion message is shown");
    assert.ok(!output.includes("1.1 it does a"), "a test that passed is not named");
  });
});

test("7.7 a contract retired between a run's checkout and its record is skipped with a logged line naming it, and the run records the rest and passes", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "own-health-retired-"));
  t.after(() => removeTemp(root));
  mkdirSync(path.join(root, "packages/cli/src"), { recursive: true });
  const file = path.join(root, "packages/cli/src/kettle.test.mjs");
  await withLibrary(async (lib) => {
    const story = await kettle(lib);
    const { contractIds } = contractsOf(story);
    const run = async () => {
      await lib.retire(contractIds.get("1.2"), "Overtaken");
      await lib.retire(contractIds.get("1.3"), "Overtaken");
      return {
        code: 0,
        results: [
          { name: "1.1 it does a", suites: [], file, status: "passed" },
          { name: "1.2 it does b", suites: [], file, status: "passed" },
          { name: "1.3 it does c", suites: [], file, status: "skipped", message: "owner: needs a sign-in" },
        ],
      };
    };
    const lines = [];
    assert.equal(await checkStory(lib, story, { by: "storytree test run" }, { root, runTests: run, log: (line) => lines.push(line), error: (line) => lines.push(line) }), true);
    assert.equal((await contractHealth(lib).health(contractIds.get("1.1"))).verified.state, "passing", "the rest of the run is recorded");
    const output = lines.join("\n");
    assert.ok(output.includes(`1.2 (${contractIds.get("1.2")})`), "the retired passing contract is named in the log");
    assert.ok(output.includes(`1.3 (${contractIds.get("1.3")})`), "so is the retired skipped one");
    const unknown = new Map([["9.9", { number: "9.9", state: "passing", note: "1/1 tests passed" }]]);
    await assert.rejects(recordHealth(lib, contractIds, unknown, { by: "storytree test run" }), /there is no contract 9\.9/, "a verdict naming no contract the run read is still refused, not skipped as retired");
  });
});

function dropping(lib, failures) {
  const left = [...failures];
  const tries = { count: 0 };
  const flaky = new Proxy(lib, {
    get(target, key) {
      if (key !== "recordVerified" && key !== "recordVerifiedAll") return Reflect.get(target, key, target);
      return async (...args) => {
        tries.count++;
        if (left.length > 0) throw left.shift();
        return target[key](...args);
      };
    },
  });
  return { flaky, tries };
}

const terminated = () => new Error("Connection terminated unexpectedly");
const timedOut = () => new Error("Connection terminated due to connection timeout");
const idleInTransaction = () => Object.assign(new Error("terminating connection due to idle-in-transaction timeout"), { code: "25P03" });

test("7.14 a connection lost at a story's record, dropped, timed out or ended as idle in a transaction, is retried after a pause and the story's health is recorded", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "own-health-dropped-"));
  t.after(() => removeTemp(root));
  mkdirSync(path.join(root, "packages/cli/src"), { recursive: true });
  const file = path.join(root, "packages/cli/src/kettle.test.mjs");
  await withLibrary(async (lib) => {
    const story = await kettle(lib);
    const { contractIds } = contractsOf(story);
    const { flaky, tries } = dropping(lib, [terminated(), timedOut(), idleInTransaction()]);
    const run = async () => ({ code: 0, results: [{ name: "1.1 it does a", suites: [], file, status: "passed" }] });
    const lines = [];
    const pauses = [];
    const pause = async (ms) => void pauses.push(ms);
    assert.equal(await checkStory(flaky, story, { by: "storytree test run" }, { root, runTests: run, pause, log: (line) => lines.push(line), error: (line) => lines.push(line) }), true);
    assert.equal((await contractHealth(lib).health(contractIds.get("1.1"))).verified.state, "passing", "the story's health is recorded once the library answers again");
    assert.equal(tries.count, 4, "each lost connection is tried again");
    assert.equal(pauses.length, 3, "with a pause before each retry");
    assert.ok(pauses.every((ms) => ms > 0));
    assert.ok(lines.some((line) => line.includes("Connection terminated unexpectedly") && /trying again/.test(line)), "the log says what was lost and that it tries again");
  });
});

test("7.14 a record that keeps losing its connection fails after a few tries, and any other error fails it at once", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "own-health-dropped-"));
  t.after(() => removeTemp(root));
  mkdirSync(path.join(root, "packages/cli/src"), { recursive: true });
  const file = path.join(root, "packages/cli/src/kettle.test.mjs");
  await withLibrary(async (lib) => {
    const story = await kettle(lib);
    const run = async () => ({ code: 0, results: [{ name: "1.1 it does a", suites: [], file, status: "passed" }] });
    const quiet = { root, runTests: run, pause: async () => {}, log: () => {}, error: () => {} };
    const gone = dropping(lib, Array.from({ length: 20 }, terminated));
    await assert.rejects(checkStory(gone.flaky, story, { by: "storytree test run" }, quiet), /Connection terminated unexpectedly/);
    assert.ok(gone.tries.count > 1 && gone.tries.count < 10, `a few tries, not endless: ${gone.tries.count}`);
    const refused = dropping(lib, [Object.assign(new Error("permission denied for table record"), { code: "42501" })]);
    await assert.rejects(checkStory(refused.flaky, story, { by: "storytree test run" }, quiet), /permission denied/);
    assert.equal(refused.tries.count, 1, "an error that is not a lost connection is not retried");
  });
});

