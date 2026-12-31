import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { contractHealth } from "@storytree/contract-health";
import { removeTemp } from "@storytree/test-waits";

import { checkStory } from "./record-run.mjs";
import { contractsOf, judge, readCiEvidence, recordingTarget } from "./test-run.mjs";
import { CI, withLibrary } from "./testing/health-fixtures.mjs";

test("7.1 checking the app story also runs the desktop app's tests as its own, crediting their numbered titles", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "own-health-frame-"));
  t.after(() => removeTemp(root));
  mkdirSync(path.join(root, "packages/app/src"), { recursive: true });
  mkdirSync(path.join(root, "apps/desktop/src/main"), { recursive: true });
  const own = path.join(root, "packages/app/src/projects.test.ts");
  const frame = path.join(root, "apps/desktop/src/main/start-check.test.ts");
  writeFileSync(own, 'test("1.1 it lists the projects", () => {});\n');
  writeFileSync(frame, 'test("1.2 a start that fails ends the app", () => {});\n');
  await withLibrary(async (lib) => {
    const added = await lib.addStory({ title: "The app" });
    const capability = await lib.addCapability({ story: added.id, title: "1 · Lifecycle" });
    for (const number of [1, 2]) await lib.addContract({ capability: capability.id, title: `1.${number} · It does ${number}` });
    const story = (await lib.projectTree()).stories[0];
    const { contractIds } = contractsOf(story);
    const ran = [];
    const run = async (globs) => {
      ran.push(...globs);
      return {
        code: 0,
        results: [
          { name: "1.1 it lists the projects", suites: [], file: own, status: "passed" },
          { name: "1.2 a start that fails ends the app", suites: [], file: frame, status: "passed" },
        ],
      };
    };
    assert.equal(await checkStory(lib, story, { by: "storytree test run" }, { root, runTests: run, log: () => {}, error: () => {} }), true);
    assert.deepEqual(ran, ["packages/app/src/**/*.test.ts", "packages/app/src/**/*.test.mjs", "apps/desktop/src/**/*.test.ts", "apps/desktop/src/**/*.test.mjs"]);
    assert.equal((await contractHealth(lib).health(contractIds.get("1.2"))).verified.state, "passing", "the desktop app's unprefixed 1.2 is the app story's");
  });
});

test("7.1 Windows CI at the same commit verifies Get storytree 1.9 and Front door 1.12, naming its run; unavailable or unrelated evidence gives no credit, and a run that saw no Windows leaves that pass standing", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "own-health-windows-"));
  t.after(() => removeTemp(root));
  const commit = "a".repeat(40);
  const windowsRun = "https://github.com/storytree-ai/storytree/actions/runs/123/attempts/1";
  const quiet = { log: () => {}, error: () => {} };
  for (const [title, pkg, number, file] of [
    ["The app setup", "app-setup", "1.9", "deliver/delivery.test.ts"],
    ["The cli", "cli", "1.12", "launched.test.ts"],
  ]) {
    mkdirSync(path.join(root, "packages", pkg, "src"), { recursive: true });
    await withLibrary(async (lib) => {
      const story = await lib.addStory({ title });
      const capability = await lib.addCapability({ story: story.id, title: "1 · Install and run" });
      const contract = await lib.addContract({ capability: capability.id, title: `${number} · Windows command preserves words` });
      const planned = (await lib.projectTree()).stories[0];
      const test = { name: `${number} Windows command preserves words`, suites: [], file: `packages/${pkg}/src/${file}` };
      const skipped = { ...test, file: path.join(root, test.file), status: "skipped", message: "platform:win32: needs the Windows command" };
      const evidence = { platform: "win32", commit, run: windowsRun, unit: pkg, code: 0, results: [{ ...test, status: "passed" }] };
      const directory = path.join(root, "evidence");
      const record = async (windows, results = [skipped]) => {
        await removeTemp(directory);
        if (windows !== undefined) {
          mkdirSync(path.join(directory, "unit-1"), { recursive: true });
          writeFileSync(path.join(directory, "unit-1", "result.json"), JSON.stringify(windows));
        }
        await checkStory(lib, planned, { by: "storytree test run on CI", commit }, {
          root, platform: "linux", ...quiet, evidence: [readCiEvidence(directory, { commit, run: windowsRun, platform: "win32" })], runTests: async () => ({ code: 0, results }),
        });
        return (await contractHealth(lib).health(contract.id)).verified;
      };
      for (const windows of [undefined, { ...evidence, commit: "b".repeat(40) }, { ...evidence, platform: "linux" },
        { ...evidence, run: windowsRun.replace("attempts/1", "attempts/2") }, { ...evidence, code: 1 }, { ...evidence, code: undefined },
        { ...evidence, results: [] }, { ...evidence, results: [{ ...test, status: "failed" }] },
        { ...evidence, results: [{ ...test, status: "skipped" }] },
        { ...evidence, results: [{ ...test, file: "packages/other/src/launched.test.ts", status: "passed" }] },
        { ...evidence, results: [{ ...test, suites: ["different suite"], status: "passed" }] },
        { ...evidence, results: [{ ...test, name: "different test", status: "passed" }] },
        { ...evidence, results: [{ ...test, status: "passed" }, { ...test, status: "failed" }] },
      ]) assert.equal((await record(windows)).state, "not-checked");
      assert.equal((await record(evidence, [{ ...skipped, message: "owner: needs a real install" }])).state, "not-checked");
      assert.equal((await record(evidence, [skipped, { ...skipped, name: `${number} another Windows proof` }])).state, "not-checked", "every skipped test needs its own proof");
      assert.equal((await record(evidence, [skipped, { ...skipped, name: `${number} local failure`, status: "failed" }])).state, "failing", "Windows cannot erase a local failure");
      const verified = await record(evidence);
      assert.equal(verified.state, "passing");
      assert.equal(verified.skip, undefined);
      assert.match(verified.note, /1\/1 tests passed/);
      assert.ok(verified.note.includes(commit));
      assert.equal(verified.note.split("; Windows: ")[1], `${windowsRun}, at commit ${commit}`, "names the actual Windows run");
      assert.equal((await record(undefined)).state, "passing", "a run without Windows evidence cannot re-run it, so the Windows pass stands");
      assert.equal((await record({ ...evidence, results: [{ ...test, status: "failed" }] })).state, "not-checked", "Windows evidence that does not prove it takes the pass away");
      await record(evidence);
      const outOfScope = { ...evidence, results: [{ ...test, file: "packages/other/src/launched.test.ts", status: "passed" }] };
      assert.equal((await record(outOfScope)).state, "passing", "a scoped Windows run that never ran the test's file cannot re-run it, so the Windows pass stands");
      assert.equal((await record({ ...evidence, results: [{ ...test, name: "different test", status: "passed" }] })).state, "not-checked", "a Windows run of the test's file without the test takes the pass away");
      mkdirSync(path.join(directory, "unit-2"));
      writeFileSync(path.join(directory, "unit-2", "result.json"), JSON.stringify({ ...evidence, unit: "other", results: [{ ...test, file: "packages/other/src/test.ts", status: "passed" }] }));
      assert.equal(readCiEvidence(directory, { commit, run: windowsRun, platform: "win32" }).results.length, 2, "reads every unit, not only the last");
      writeFileSync(path.join(directory, "unit-2", "result.json"), "{incomplete");
      assert.equal(readCiEvidence(directory, { commit, run: windowsRun, platform: "win32" }), undefined, "incomplete evidence grants no credit");
    });
  }
});

test("7.1 macOS CI at the same commit verifies Get storytree 1.11's Apple Silicon test, naming its run; Windows evidence cannot credit it, macOS evidence cannot credit a Windows skip, and a run that saw no macOS leaves that pass standing", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "own-health-macos-"));
  t.after(() => removeTemp(root));
  const commit = "c".repeat(40);
  const ciRun = "https://github.com/storytree-ai/storytree/actions/runs/456/attempts/1";
  const quiet = { log: () => {}, error: () => {} };
  mkdirSync(path.join(root, "packages", "app-setup", "src"), { recursive: true });
  await withLibrary(async (lib) => {
    const story = await lib.addStory({ title: "The app setup" });
    const capability = await lib.addCapability({ story: story.id, title: "1 · Get storytree" });
    const contract = await lib.addContract({ capability: capability.id, title: "1.11 · Apple Silicon payload" });
    const planned = (await lib.projectTree()).stories[0];
    const test = { name: "1.11: the pinned darwin-arm64 runtime runs on an Apple Silicon Mac", suites: [], file: "packages/app-setup/src/deliver/runtime.test.ts" };
    const skipped = { ...test, file: path.join(root, test.file), status: "skipped", message: "platform:darwin-arm64: only an Apple Silicon Mac can run Node's darwin-arm64 build" };
    const passedHere = { ...test, name: "1.11: a Mac runtime is staged from Node's pinned darwin-arm64 archive", file: path.join(root, test.file), status: "passed" };
    const mac = { platform: "darwin", commit, run: ciRun, unit: "app-setup", code: 0, results: [{ ...test, status: "passed" }] };
    const directories = { darwin: path.join(root, "macos-evidence"), win32: path.join(root, "windows-evidence") };
    const record = async (reports, results = [skipped, passedHere]) => {
      for (const directory of Object.values(directories)) await removeTemp(directory);
      for (const report of reports) {
        mkdirSync(path.join(directories[report.platform] ?? directories.darwin, "unit-1"), { recursive: true });
        writeFileSync(path.join(directories[report.platform] ?? directories.darwin, "unit-1", "result.json"), JSON.stringify(report));
      }
      const evidence = Object.entries(directories).map(([platform, directory]) => readCiEvidence(directory, { commit, run: ciRun, platform }));
      await checkStory(lib, planned, { by: "storytree test run on CI", commit }, { root, platform: "linux", ...quiet, evidence, runTests: async () => ({ code: 0, results }) });
      return (await contractHealth(lib).health(contract.id)).verified;
    };
    for (const reports of [[], [{ ...mac, platform: "win32" }], [{ ...mac, platform: "linux" }], [{ ...mac, results: [{ ...test, status: "skipped" }] }], [{ ...mac, commit: "d".repeat(40) }]]) {
      const verified = await record(reports);
      assert.equal(verified.state, "not-checked", JSON.stringify(reports));
      assert.equal(verified.skip, "platform:darwin");
    }
    assert.equal((await record([mac], [{ ...skipped, message: "platform:win32: needs Windows" }])).state, "not-checked", "macOS evidence cannot credit a Windows skip");
    const verified = await record([mac]);
    assert.equal(verified.state, "passing");
    assert.match(verified.note, /2\/2 tests passed; macOS: /);
    assert.equal(verified.note.split("; macOS: ")[1], `${ciRun}, at commit ${commit}`, "names the actual macOS run");
    assert.equal((await record([])).state, "passing", "a run without macOS evidence cannot re-run it, so the macOS pass stands");
    assert.equal((await record([{ ...mac, platform: "win32", results: [{ ...test, status: "passed" }] }])).state, "passing", "Windows evidence alone does not take a macOS pass away");
    assert.equal((await record([{ ...mac, results: [{ ...test, status: "failed" }] }])).state, "not-checked", "macOS evidence that does not prove it takes the pass away");
  });
});

test("7.15 · a Windows run that skips a Linux-only test leaves the Mint box's Linux pass of it standing; a Linux run that skips it takes the pass away", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "own-health-linux-"));
  t.after(() => removeTemp(root));
  mkdirSync(path.join(root, "plugins", "runner", "src"), { recursive: true });
  let lines = [];
  await withLibrary(async (lib) => {
    const story = await lib.addStory({ title: "Mick's agent runner" });
    const capability = await lib.addCapability({ story: story.id, title: "11 · The box's git rides out a refusal" });
    const contract = await lib.addContract({ capability: capability.id, title: "11.2 · The box's setup makes the retry git's ssh" });
    const planned = (await lib.projectTree()).stories[0];
    const test = { name: "11.2 · the box's setup makes the wrapper git's ssh", suites: [], file: path.join(root, "plugins/runner/src/ssh-retry.test.mjs") };
    const record = async (platform, status) => {
      lines = [];
      await checkStory(lib, planned, { by: "factory test run", source: "local", commit: "e".repeat(40) }, {
        root, folders: ["plugins/runner"], platform, log: (line) => lines.push(line), error: () => {},
        runTests: async () => ({ code: 0, results: [{ ...test, status, ...(status === "skipped" ? { message: "platform:linux: the setup is the box's bash script" } : {}) }] }),
      });
      return (await contractHealth(lib).health(contract.id)).verified;
    };
    assert.equal((await record("linux", "passed")).state, "passing");
    assert.equal((await record("win32", "skipped")).state, "passing", "a Windows run cannot re-run a Linux-only test, so the box's pass stands");
    assert.ok(lines.some((line) => line.includes("stands: this win32 run cannot re-run a platform:linux test")), "its log says why the pass stands");
    const taken = await record("linux", "skipped");
    assert.equal(taken.state, "not-checked", "a Linux run that skips it did not reproduce the pass");
    assert.equal(taken.skip, "platform:linux");
    const said = lines.find((line) => line.includes("11.2 "));
    assert.ok(said.includes("is marked not re-run") && !said.includes("stands"), `its log says the pass is taken away: ${said}`);
  });
});

test("7.16 · a story's contract proved only by a named workflow job is recorded from that job's verdict, with its note; no job verdict leaves its earlier one standing", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "own-health-jobs-"));
  t.after(() => removeTemp(root));
  mkdirSync(path.join(root, "packages/app/src"), { recursive: true });
  await withLibrary(async (lib) => {
    const story = await lib.addStory({ title: "The app" });
    const capability = await lib.addCapability({ story: story.id, title: "4 · Updates" });
    const contract = await lib.addContract({ capability: capability.id, title: "4.43 · The installer closes only the app" });
    const planned = (await lib.projectTree()).stories[0];
    const record = async (jobProofs) => {
      await checkStory(lib, planned, { by: "storytree test run on CI", commit: "a".repeat(40) }, {
        root, platform: "linux", log: () => {}, error: () => {}, jobProofs, runTests: async () => ({ code: 0, results: [] }),
      });
      return (await contractHealth(lib).health(contract.id)).verified;
    };
    const passed = await record([{ package: "app", contract: "4.43", state: "passing", note: 'job "installer on Windows" passed, run https://github.com/storytree-ai/storytree/actions/runs/10' }]);
    assert.equal(passed.state, "passing");
    assert.match(passed.note ?? "", /installer on Windows/);
    assert.equal((await record([])).state, "passing", "a run whose installer job was skipped leaves the pass standing");
    assert.equal((await record([{ package: "app", contract: "4.43", state: "failing", note: 'job "installer on Windows" failed' }])).state, "failing");
  });
});

test("7.2 judge reads a skipped contract's skip kind from its skip reason's first word: owner, platform:<os>, or other", () => {
  const result = (name, status, extra = {}) => ({ name, suites: [], file: "a.test.ts", status, ...extra });
  const { verdicts } = judge({
    contracts: ["1.1", "1.2", "1.3", "1.4"],
    results: [
      result("1.1 live proof", "skipped", { message: "owner: the live proof needs the owner's machines" }),
      result("1.2 cmd.exe", "skipped", { message: "platform:win32: only Windows reads the .cmd again" }),
      result("1.3 later", "skipped", { message: "no server here" }),
      result("1.4 runs", "passed"),
    ],
    coverage: () => new Set(),
  });
  assert.deepEqual(["1.1", "1.2", "1.3", "1.4"].map((number) => verdicts.get(number).skip), ["owner", "platform:win32", "other", undefined]);
});

test("7.3, 7.11 on CI with HEALTH_PG_ADDRESS set, own health is recorded in the library at that address, by a test run on CI", () => {
  const address = "postgres://storytree-ci-health%40my-project.iam@library-box:5432/postgres";
  assert.deepEqual(recordingTarget({ env: { ...CI, HEALTH_PG_ADDRESS: address }, setting: { location: "local" } }), {
    record: true,
    library: { address },
    writer: { by: "storytree test run on CI", source: "ci", commit: CI.GITHUB_SHA },
  });
});

test("7.3 on CI with no HEALTH_PG_ADDRESS, nothing is recorded, and it says the variable is unset", () => {
  for (const env of [CI, { ...CI, HEALTH_PG_ADDRESS: "" }]) {
    const target = recordingTarget({ env, setting: { location: "local" } });
    assert.equal(target.record, false);
    assert.match(target.why, /HEALTH_PG_ADDRESS is unset/);
  }
});

test("7.3, 7.11 · run by hand, own health is recorded in the library the setting names: a Postgres address, or the app's own", () => {
  assert.deepEqual(recordingTarget({ env: {}, setting: { location: "local" } }), { record: true, library: "app", writer: { by: "storytree test run", source: "local" } });
  const address = "postgres://me@library-box:5432/postgres";
  assert.deepEqual(recordingTarget({ env: {}, setting: { location: "postgres", address } }), { record: true, library: { address }, writer: { by: "storytree test run", source: "local" } });
});

test("7.19 · own health records a failing test the passing CI run of the same commit ran without failing as failing, and names it flaky; a failing test that run did not reach, or with no such run's evidence, is named flaky by none", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "own-health-flaky-"));
  t.after(() => removeTemp(root));
  mkdirSync(path.join(root, "packages", "app-setup", "src"), { recursive: true });
  const commit = "a".repeat(40);
  const windowsRun = "https://github.com/storytree-ai/storytree/actions/runs/123/attempts/1";
  const quiet = { log: () => {}, error: () => {} };
  await withLibrary(async (lib) => {
    const story = await lib.addStory({ title: "The app setup" });
    const capability = await lib.addCapability({ story: story.id, title: "1 · Install and run" });
    const contracts = [];
    for (const number of ["1.1", "1.2", "1.3"]) contracts.push(await lib.addContract({ capability: capability.id, title: `${number} · a promise` }));
    const planned = (await lib.projectTree()).stories[0];
    const test = (number) => ({ name: `${number} a promise kept`, suites: ["install"], file: "packages/app-setup/src/install.test.ts" });
    const failed = (number) => ({ ...test(number), file: path.join(root, test(number).file), status: "failed", message: "timed out" });
    const directory = path.join(root, "evidence");
    mkdirSync(path.join(directory, "unit-1"), { recursive: true });
    writeFileSync(path.join(directory, "unit-1", "result.json"), JSON.stringify({
      platform: "win32", commit, run: windowsRun, unit: "app-setup", code: 0,
      results: [{ ...test("1.1"), status: "passed" }, { ...test("1.2"), status: "skipped", message: "platform:linux: needs Linux" }],
    }));
    const record = async (evidence) => {
      await checkStory(lib, planned, { by: "storytree test run on CI", commit }, {
        root, platform: "linux", ...quiet, evidence: [evidence], runTests: async () => ({ code: 1, results: ["1.1", "1.2", "1.3"].map(failed) }),
      });
      return Promise.all(contracts.map(async ({ id }) => (await contractHealth(lib).health(id)).verified));
    };
    const [one, two, three] = await record(readCiEvidence(directory, { commit, run: windowsRun, platform: "win32" }));
    for (const verified of [one, two, three]) assert.equal(verified.state, "failing", "a flake still records red");
    assert.deepEqual(one.flaky, ["install › 1.1 a promise kept"], "a test the passing run of the same commit passed is named flaky");
    assert.deepEqual(two.flaky, ["install › 1.2 a promise kept"], "so is one it reached and skipped as the Linux job's: that job passed it");
    assert.equal(three.flaky, undefined, "a test that run never reached is no flake it can show");
    const without = await record(undefined);
    for (const verified of without) assert.equal(verified.flaky, undefined, "with no passing run's evidence, no failure is named flaky");
  });
});
