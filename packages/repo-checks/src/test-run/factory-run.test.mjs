import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { contractHealth } from "@storytree/contract-health";
import { connect } from "@storytree/library";
import { dropTestDatabases } from "@storytree/local-postgres/testing";
import { removeTemp } from "@storytree/test-waits";
import { workRecords } from "@storytree/work-records";

import { factoryArgument, factoryCommit, factoryPlugins, recordFactory, runFactoryTests } from "./factory-run.mjs";
import { contractsOf } from "./test-run.mjs";

const tsx = fileURLToPath(new URL("../../node_modules/tsx", import.meta.url));
const browserPictures = fileURLToPath(new URL("../../node_modules/@storytree/browser-pictures", import.meta.url));

test("7.8, 7.11 · a story whose code is a factory plugin has that folder's tests run by the factory's own test command and recorded as its verified health at the factory's commit; no package's test counts for it", async (t) => {
  const factory = mkdtempSync(path.join(tmpdir(), "factory-health-"));
  t.after(() => removeTemp(factory));
  const write = (file, lines) => {
    mkdirSync(path.dirname(path.join(factory, file)), { recursive: true });
    writeFileSync(path.join(factory, file), lines.join("\n"));
  };
  mkdirSync(path.join(factory, "node_modules"));
  symlinkSync(tsx, path.join(factory, "node_modules", "tsx"), "junction");
  write("scripts/test.mjs", [
    'import { spawnSync } from "node:child_process";',
    'if (process.argv[2] === "plugins/kettle") process.kill(process.pid, "SIGKILL");',
    'import { readdirSync } from "node:fs";',
    'import path from "node:path";',
    "const files = process.argv.slice(2).flatMap((dir) => readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.test.mjs')).map((f) => path.join(dir, f)));",
    "process.exitCode = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' }).status ?? 1;",
  ]);
  write("plugins/cli/package.json", ['{ "name": "cli" }']);
  write("plugins/cli/src/kettle.test.mjs", [
    'import assert from "node:assert/strict";',
    'import { test } from "node:test";',
    'test("1.1 it does a", () => {});',
    'test("1.2 it does b", () => assert.fail("spilt"));',
  ]);
  write("plugins/teapot/package.json", ['{ "name": "teapot" }']);
  write("plugins/kettle/package.json", ['{ "name": "kettle" }']);
  write("plugins/kettle/src/boil.test.mjs", ['import { test } from "node:test";', 'test("1.1 it boils", () => {});']);
  write("plugins/whistle/package.json", ['{ "name": "whistle" }']);
  write("packages/door/src/door.test.mjs", ['import { test } from "node:test";', 'test("cli 1.3 it does c, through a door", () => {});']);
  execFileSync("git", ["init", "-q"], { cwd: factory });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "factory"], { cwd: factory });
  const commit = factoryCommit(factory);
  const linked = `${factory}-link`;
  symlinkSync(factory, linked, "junction");
  t.after(() => removeTemp(linked));

  await withLibrary(async (lib) => {
    const story = await lib.addStory({ title: "The cli" });
    const capability = await lib.addCapability({ story: story.id, title: "1 · Front door" });
    for (const [number, words] of [[1, "a"], [2, "b"], [3, "c"]]) await lib.addContract({ capability: capability.id, title: `1.${number} · It does ${words}` });
    const kettle = await lib.addStory({ title: "The kettle" });
    const boils = await lib.addContract({ capability: (await lib.addCapability({ story: kettle.id, title: "1 · Boiling" })).id, title: "1.1 · It boils" });
    await lib.addStory({ title: "The teacup" });
    await lib.importPluginPlan("whistle", { story: { title: "Hear the kettle whistle" }, capabilities: [] });
    const { stories } = await lib.projectTree();
    const quiet = { log: () => {}, error: () => {} };

    assert.deepEqual(factoryPlugins(stories, factory).map(({ story: { title }, folder }) => [title, folder]), [["The cli", "plugins/cli"], ["The kettle", "plugins/kettle"], ["Hear the kettle whistle", "plugins/whistle"]], "only a story whose package or plugin is a plugin folder");
    const planned = stories.find(({ title }) => title === "The cli");
    assert.equal(await recordFactory(lib, [planned], linked, { ...quiet }), 0);
    assert.equal(await recordFactory(lib, stories, linked, { ...quiet }), 1, "a plugin whose run left no report fails the recording");
    assert.deepEqual(await contractHealth(lib).healthHistory(boils.id), [], "and records nothing for its story");

    const { contractIds } = contractsOf(planned);
    const passed = (await contractHealth(lib).health(contractIds.get("1.1"))).verified;
    assert.equal(passed.state, "passing");
    assert.equal(passed.by, "factory test run");
    assert.equal(passed.source, "local", "verified locally");
    assert.ok(passed.note.includes(commit), "the factory's commit is in the note");
    assert.equal((await contractHealth(lib).health(contractIds.get("1.2"))).verified.state, "failing");
    assert.deepEqual(await contractHealth(lib).healthHistory(contractIds.get("1.3")), [], "a package's test titled with the story's package counts for nothing");
  });
});

test("7.26 · in a factory run, a test file that fails to load fails every contract its titles name, with the file named in the note and a red FYI for each, and is logged as no known flake; a file that ends itself with a signal leaves its contract not checked", async (t) => {
  const factory = mkdtempSync(path.join(tmpdir(), "factory-unloaded-"));
  t.after(() => removeTemp(factory));
  const write = (file, lines) => {
    mkdirSync(path.dirname(path.join(factory, file)), { recursive: true });
    writeFileSync(path.join(factory, file), lines.join("\n"));
  };
  const commit = (message) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", message], { cwd: factory });
  const suite = (...titles) => ['import { test } from "node:test";', ...titles.map((title) => `test(${JSON.stringify(title)}, () => {});`)];
  mkdirSync(path.join(factory, "node_modules"));
  symlinkSync(tsx, path.join(factory, "node_modules", "tsx"), "junction");
  write("scripts/test.mjs", [
    'import { spawnSync } from "node:child_process";',
    'import { readdirSync } from "node:fs";',
    'import path from "node:path";',
    "const files = process.argv.slice(2).flatMap((dir) => readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.test.mjs')).map((f) => path.join(dir, f)));",
    "process.exitCode = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' }).status ?? 1;",
  ]);
  write("plugins/cli/package.json", ['{ "name": "cli" }']);
  write("plugins/cli/src/load.test.mjs", suite("1.1 it does a", "1.2 it does b"));
  write("plugins/cli/src/dies.test.mjs", suite("1.3 it does c"));
  execFileSync("git", ["init", "-q"], { cwd: factory });
  commit("factory");

  await withLibrary(async (lib) => {
    const story = await lib.addStory({ title: "The cli" });
    const capability = await lib.addCapability({ story: story.id, title: "1 · Front door" });
    for (const [number, words] of [[1, "a"], [2, "b"], [3, "c"]]) await lib.addContract({ capability: capability.id, title: `1.${number} · It does ${words}` });
    const { stories } = await lib.projectTree();
    const { contractIds } = contractsOf(stories[0]);
    const lines = [];
    const record = () => recordFactory(lib, stories, factory, { log: (line) => lines.push(line), error: (line) => lines.push(line) });
    const verified = async (number) => (await contractHealth(lib).health(contractIds.get(number))).verified;
    const redFyis = async () => (await workRecords(lib).unheardFyis()).filter(({ fields }) => fields.title.startsWith("Red: "));

    assert.equal(await record(), 0);
    for (const number of ["1.1", "1.2", "1.3"]) assert.equal((await verified(number)).state, "passing", `${number} before the break:\n${lines.join("\n")}`);
    assert.deepEqual(await redFyis(), []);

    write("plugins/cli/src/load.test.mjs", ['import "@storytree/no-such-package";', ...suite("1.1 it does a", "1.2 it does b")]);
    write("plugins/cli/src/dies.test.mjs", ['process.kill(process.pid, "SIGKILL");', ...suite("1.3 it does c")]);
    commit("the merge that breaks them");
    lines.length = 0;
    assert.equal(await record(), 0);

    for (const number of ["1.1", "1.2"]) {
      const { state, note } = await verified(number);
      assert.equal(state, "failing", `${number}, whose file could not load:\n${lines.join("\n")}`);
      assert.match(note, /load\.test\.mjs/, `${number}'s note names the file`);
    }
    const noSignals = process.platform === "win32";
    assert.equal((await verified("1.3")).state, noSignals ? "failing" : "not-checked", "a signal is no load failure; Windows has no signals, so a self-killed file exits with an error code there");
    const red = await redFyis();
    assert.deepEqual(red.map(({ fields }) => fields.title).sort(), ["Red: 1.1 · It does a", "Red: 1.2 · It does b", ...(noSignals ? ["Red: 1.3 · It does c"] : [])]);
    for (const { fields } of red.filter(({ fields }) => fields.about !== contractIds.get("1.3"))) assert.match(fields.what, /load\.test\.mjs/, `${fields.title} names the file`);
    assert.deepEqual(lines.filter((line) => line.includes("load.test.mjs") && line.includes("known flake")), [], "the file that could not load is logged as no known flake");
  });
});

test("7.32 · In a factory run, a plugin's *.browser.test.ts files run on Browser pictures' runner and are never handed to the factory's own test command; their results are recorded with those of its other tests, and a browser test file that does not load fails only its own contracts", async (t) => {
  const { factory, linked } = browserFactory(t);

  await withLibrary(async (lib) => {
    const plan = { cli: ["1.1", "1.2", "1.3", "1.4", "1.5", "1.6"], kettle: ["1.1"], teapot: ["1.1"] };
    for (const [plugin, numbers] of Object.entries(plan)) {
      await lib.importPluginPlan(plugin, { story: { title: `The ${plugin}` }, capabilities: [{ title: "1 · Working", contracts: numbers.map((number) => ({ title: `${number} · It works` })) }] });
    }
    const { stories } = await lib.projectTree();
    const handedLog = path.join(factory, "handed.log");
    const runs = {};
    const lines = [];

    for (const plugin of Object.keys(plan)) {
      const before = existsSync(handedLog) ? readFileSync(handedLog, "utf8").length : 0;
      const code = await recordFactory(lib, stories.filter((story) => story.plugin === plugin), linked, {
        log: (line) => lines.push(line),
        error: (line) => lines.push(line),
        runTests: async (folder) => (runs[plugin] = await runFactoryTests(linked, folder, process.env)),
      });
      const added = existsSync(handedLog) ? readFileSync(handedLog, "utf8").slice(before) : "";
      runs[plugin] = { ...runs[plugin], recorded: code, handed: added.split("\n").filter(Boolean).map((line) => JSON.parse(line)) };
    }

    const said = () => lines.join("\n");
    const named = (plugin) => runs[plugin].handed.flat().map((each) => path.relative(factory, realpathSync(path.resolve(factory, each))).replaceAll("\\", "/")).sort();
    assert.deepEqual(named("cli"), ["plugins/cli/src/node.test.mjs", "plugins/cli/src/typed.test.ts"], "the factory's own command is named the plugin's other test files, and no browser test file");
    assert.deepEqual(runs.kettle.handed, [], "with only browser tests, the factory's own command is not started");
    assert.deepEqual(runs.teapot.handed, [["plugins/teapot"]], "with no browser test file, it is handed the folder as before");

    const verified = async (plugin, number) => {
      const { contractIds } = contractsOf(stories.find((story) => story.plugin === plugin));
      return (await contractHealth(lib).health(contractIds.get(number))).verified;
    };
    for (const [number, state] of [["1.1", "passing"], ["1.2", "passing"], ["1.3", "passing"], ["1.4", "failing"], ["1.5", "failing"], ["1.6", "failing"]]) {
      assert.equal((await verified("cli", number)).state, state, `cli ${number}:\n${said()}`);
    }
    for (const number of ["1.5", "1.6"]) assert.match((await verified("cli", number)).note, /broken\.browser\.test\.ts/, `${number}'s note names the file that did not load`);
    assert.equal((await verified("kettle", "1.1")).state, "passing", `a plugin with only browser tests is recorded:\n${said()}`);
    assert.equal((await verified("teapot", "1.1")).state, "passing", said());
    assert.deepEqual(Object.values(runs).map(({ recorded }) => recorded), [0, 0, 0], said());
    assert.notEqual(runs.cli.code, 0, "the other tests pass, so the failing exit code is a browser test's");
    assert.equal(runs.kettle.code, 0, said());
    assert.equal(runs.teapot.code, 0, said());
  });
});

test("7.8, 7.32 · a factory run whose own test command dies leaving no report fails with no results, though a browser test file beside it passes", async (t) => {
  const factory = reportingFactory(t, ['process.kill(process.pid, "SIGKILL");'], {
    "plugins/cli/src/node.test.mjs": ['import { test } from "node:test";', 'test("1.1 it does a", () => {});'],
    "plugins/cli/src/page.browser.test.ts": ['import { test } from "@storytree/browser-pictures/runner";', 'test("1.2 it does b", () => {});'],
  });
  const { code, results } = await runFactoryTests(factory, "plugins/cli", process.env);
  assert.equal(results, undefined, `a run missing a report has no results, not a part of them: ${JSON.stringify(results)}`);
  assert.notEqual(code, 0);
});

test("7.32 · a factory run in which one browser test file's runner dies leaving no report fails with no results, though the other tests report, and records nothing for the story, so --unrecorded runs the commit again", async (t) => {
  const runner = 'import { test } from "@storytree/browser-pictures/runner";';
  const factory = reportingFactory(t, [
    'import { spawnSync } from "node:child_process";',
    "process.exitCode = spawnSync(process.execPath, ['--test', ...process.argv.slice(2)], { stdio: 'inherit' }).status ?? 1;",
  ], {
    "plugins/cli/src/node.test.mjs": ['import { test } from "node:test";', 'test("1.1 it does a", () => {});'],
    "plugins/cli/src/early.browser.test.ts": [runner, 'test("1.2 it does b", () => {});'],
    "plugins/cli/src/gone.browser.test.ts": [runner, 'test("1.3 it does c", () => { process.kill(process.ppid, "SIGKILL"); });'],
    "plugins/cli/src/late.browser.test.ts": [runner, 'test("1.4 it does d", () => {});'],
  });

  await withLibrary(async (lib) => {
    const numbers = ["1.1", "1.2", "1.3", "1.4"];
    await lib.importPluginPlan("cli", { story: { title: "The cli" }, capabilities: [{ title: "1 · Working", contracts: numbers.map((number) => ({ title: `${number} · It works` })) }] });
    const { stories } = await lib.projectTree();
    const { contractIds } = contractsOf(stories[0]);
    const lines = [];
    const runs = [];
    const record = () => recordFactory(lib, stories, factory, {
      unrecorded: true,
      log: (line) => lines.push(line),
      error: (line) => lines.push(line),
      runTests: async (folder) => (runs.push(await runFactoryTests(factory, folder, process.env)), runs.at(-1)),
    });

    const recorded = await record();
    assert.equal(runs[0].results, undefined, `a run missing a report has no results, not a part of them: ${JSON.stringify(runs[0].results)}`);
    assert.notEqual(runs[0].code, 0);
    assert.equal(recorded, 1, lines.join("\n"));
    for (const number of numbers) assert.deepEqual(await contractHealth(lib).healthHistory(contractIds.get(number)), [], `nothing is recorded for ${number}`);
    assert.equal(await record(), 1, lines.join("\n"));
    assert.equal(runs.length, 2, "the commit is not taken as recorded, so its tests are run again");
  });
});

test("7.32 · a factory run of a plugin whose Browser pictures is another copy, with its own Playwright, has its browser test pass", (t) => {
  const factory = factoryOnAnotherCopy(t);
  const [{ thrown, code, results }] = recordedInOneProcess(factory, ["plugins/cli"]);
  assert.equal(thrown, undefined);
  assert.deepEqual(results?.map(({ name, status }) => [name, status]), [["1.1 it shows a", "passed"]], JSON.stringify(results));
  assert.equal(code, 0);
});

test("7.32 · one factory run of two plugins linking different copies of Browser pictures has each plugin's browser test pass", (t) => {
  const factory = factoryOnAnotherCopy(t);
  const runs = recordedInOneProcess(factory, ["plugins/own", "plugins/cli"]);
  for (const [at, plugin] of ["own", "cli"].entries()) {
    const { thrown, code, results } = runs[at];
    assert.equal(thrown, undefined, `the run of ${plugin} throws nothing`);
    assert.deepEqual(results?.map(({ name, status }) => [name, status]), [["1.1 it shows a", "passed"]], `${plugin}: ${JSON.stringify(results)}`);
    assert.equal(code, 0, plugin);
  }
});

test("7.32 · a plugin that cannot resolve Browser pictures' runner has its browser test file recorded as one that did not load, and its other tests recorded as they ran", async (t) => {
  const factory = reportingFactory(t, [
    'import { spawnSync } from "node:child_process";',
    "process.exitCode = spawnSync(process.execPath, ['--test', ...process.argv.slice(2)], { stdio: 'inherit' }).status ?? 1;",
  ], {
    "plugins/cli/src/node.test.mjs": ['import { test } from "node:test";', 'test("1.1 it does a", () => {});'],
    "plugins/cli/src/page.browser.test.ts": ['import { test } from "@storytree/browser-pictures/runner";', 'test("1.2 it does b", () => {});'],
  }, { pictures: false });

  await withLibrary(async (lib) => {
    await lib.importPluginPlan("cli", { story: { title: "The cli" }, capabilities: [{ title: "1 · Working", contracts: ["1.1", "1.2"].map((number) => ({ title: `${number} · It works` })) }] });
    const { stories } = await lib.projectTree();
    const { contractIds } = contractsOf(stories[0]);
    const lines = [];
    assert.equal(await recordFactory(lib, stories, factory, { log: (line) => lines.push(line), error: (line) => lines.push(line) }), 0, lines.join("\n"));
    const verified = async (number) => (await contractHealth(lib).health(contractIds.get(number))).verified;
    assert.equal((await verified("1.1")).state, "passing", lines.join("\n"));
    const { state, note } = await verified("1.2");
    assert.equal(state, "failing", lines.join("\n"));
    assert.match(note, /page\.browser\.test\.ts/, "the note names the file that did not load");
  });
});

test("7.8 · a factory run that dies of a signal fails with no results, and `--factory` names the folder after it or else this computer's factory", async (t) => {
  const factory = mkdtempSync(path.join(tmpdir(), "factory-killed-"));
  t.after(() => removeTemp(factory));
  mkdirSync(path.join(factory, "scripts"));
  mkdirSync(path.join(factory, "node_modules"));
  symlinkSync(tsx, path.join(factory, "node_modules", "tsx"), "junction");
  writeFileSync(path.join(factory, "scripts", "test.mjs"), 'process.kill(process.pid, "SIGKILL");');
  assert.deepEqual(await runFactoryTests(factory, "plugins/kettle", process.env), { code: 1, results: undefined });

  const chosen = () => path.join(factory, "chosen");
  assert.equal(factoryArgument([], chosen), undefined, "without --factory, storytree's own stories");
  assert.deepEqual(factoryArgument(["--factory"], chosen), { folder: path.join(factory, "chosen"), unrecorded: false });
  assert.deepEqual(factoryArgument(["--factory", "elsewhere"], chosen), { folder: path.resolve("elsewhere"), unrecorded: false });
});

test("7.9 · a factory run with --unrecorded skips each plugin whose story already holds a factory test run's entry at the factory's commit, and records the rest; a new factory commit, or a new commit of the storytree it links, is recorded again", async (t) => {
  const factory = mkdtempSync(path.join(tmpdir(), "factory-unrecorded-"));
  t.after(() => removeTemp(factory));
  const storytree = mkdtempSync(path.join(tmpdir(), "factory-storytree-"));
  t.after(() => removeTemp(storytree));
  const write = (file, lines) => {
    mkdirSync(path.dirname(path.join(factory, file)), { recursive: true });
    writeFileSync(path.join(factory, file), lines.join("\n"));
  };
  mkdirSync(path.join(factory, "node_modules"));
  symlinkSync(tsx, path.join(factory, "node_modules", "tsx"), "junction");
  write("scripts/test.mjs", [
    'import { spawnSync } from "node:child_process";',
    'import { readdirSync } from "node:fs";',
    'import path from "node:path";',
    "const files = process.argv.slice(2).flatMap((dir) => readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.test.mjs')).map((f) => path.join(dir, f)));",
    "process.exitCode = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' }).status ?? 1;",
  ]);
  for (const name of ["cli", "kettle"]) {
    write(`plugins/${name}/package.json`, [`{ "name": "${name}" }`]);
    write(`plugins/${name}/src/${name}.test.mjs`, ['import { test } from "node:test";', 'test("1.1 it works", () => {});']);
  }
  const commit = (cwd = factory) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", path.basename(cwd)], { cwd });
  execFileSync("git", ["init", "-q"], { cwd: factory });
  commit();
  execFileSync("git", ["init", "-q"], { cwd: storytree });
  commit(storytree);
  symlinkSync(storytree, path.join(factory, "storytree"), "junction");
  const storytreeAt = execFileSync("git", ["rev-parse", "HEAD"], { cwd: storytree, encoding: "utf8" }).trim();
  assert.equal(factoryCommit(factory), `${execFileSync("git", ["rev-parse", "HEAD"], { cwd: factory, encoding: "utf8" }).trim()} with storytree ${storytreeAt}`, "the run's commit names both");

  assert.deepEqual(factoryArgument(["--factory", "--unrecorded"], () => factory), { folder: factory, unrecorded: true }, "the timer's command line");
  assert.deepEqual(factoryArgument(["--factory", factory, "--unrecorded"], () => "chosen"), { folder: factory, unrecorded: true });

  await withLibrary(async (lib) => {
    for (const title of ["The cli", "The kettle"]) {
      const story = await lib.addStory({ title });
      await lib.addContract({ capability: (await lib.addCapability({ story: story.id, title: "1 · Working" })).id, title: "1.1 · It works" });
    }
    const runs = [];
    const record = async (only, unrecorded = true) => {
      const { stories } = await contractHealth(lib).projectTree();
      runs.length = 0;
      const chosen = only === undefined ? stories : stories.filter(({ title }) => title === only);
      const code = await recordFactory(lib, chosen, factory, {
        ...(unrecorded ? { unrecorded } : {}),
        log: () => {},
        error: () => {},
        runTests: (folder) => (runs.push(folder), runFactoryTests(factory, folder, process.env)),
      });
      return { code, runs: [...runs] };
    };

    assert.deepEqual(await record("The cli"), { code: 0, runs: ["plugins/cli"] });
    assert.deepEqual(await record(), { code: 0, runs: ["plugins/kettle"] }, "the cli is already recorded at this commit");
    assert.deepEqual(await record(), { code: 0, runs: [] }, "nothing is run while the factory stays at a recorded commit");
    assert.deepEqual(await record("The cli", false), { code: 0, runs: ["plugins/cli"] }, "without --unrecorded, a recorded commit is run again");
    commit();
    assert.deepEqual(await record(), { code: 0, runs: ["plugins/cli", "plugins/kettle"] }, "a new factory commit is recorded again");
    assert.deepEqual(await record(), { code: 0, runs: [] });
    commit(storytree);
    assert.deepEqual(await record(), { code: 0, runs: ["plugins/cli", "plugins/kettle"] }, "a new commit of the linked storytree is recorded again");
  });
});

test("7.10 · a factory run that finds no story whose plugin folder is in the factory records nothing and fails, saying why", async (t) => {
  const factory = mkdtempSync(path.join(tmpdir(), "factory-stray-"));
  t.after(() => removeTemp(factory));
  mkdirSync(path.join(factory, "plugins", "stray"), { recursive: true });
  writeFileSync(path.join(factory, "plugins", "stray", "package.json"), '{ "name": "stray" }');
  execFileSync("git", ["init", "-q"], { cwd: factory });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "factory"], { cwd: factory });

  await withLibrary(async (lib) => {
    await lib.addStory({ title: "The cli" });
    const { stories } = await lib.projectTree();
    const errors = [];
    const runs = [];
    const code = await recordFactory(lib, stories, factory, { log: () => {}, error: (line) => errors.push(line), runTests: async (folder) => (runs.push(folder), { code: 0, results: [] }) });
    assert.equal(code, 1, "a commit with no plugin story is not recorded");
    assert.deepEqual(runs, [], "and nothing is run");
    assert.match(errors.join("\n"), /no plugin is a story's package/, "the failure says why");
  });
});

test("7.20 · a factory run names each story whose own plugin field names a plugin the factory has no plugins/<plugin>/package.json for, and records the rest without failing for it; a story with no plugin field whose package is no plugin folder is not named", async (t) => {
  const factory = mkdtempSync(path.join(tmpdir(), "factory-gone-"));
  t.after(() => removeTemp(factory));
  const write = (file, lines) => {
    mkdirSync(path.dirname(path.join(factory, file)), { recursive: true });
    writeFileSync(path.join(factory, file), lines.join("\n"));
  };
  mkdirSync(path.join(factory, "node_modules"));
  symlinkSync(tsx, path.join(factory, "node_modules", "tsx"), "junction");
  write("scripts/test.mjs", [
    'import { spawnSync } from "node:child_process";',
    'import { readdirSync } from "node:fs";',
    'import path from "node:path";',
    "const files = process.argv.slice(2).flatMap((dir) => readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.test.mjs')).map((f) => path.join(dir, f)));",
    "process.exitCode = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' }).status ?? 1;",
  ]);
  write("plugins/a/package.json", ['{ "name": "a" }']);
  write("plugins/a/src/pour.test.mjs", ['import { test } from "node:test";', 'test("1.1 it pours", () => {});']);
  execFileSync("git", ["init", "-q"], { cwd: factory });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "factory"], { cwd: factory });

  await withLibrary(async (lib) => {
    await lib.importPluginPlan("a", { story: { title: "Pour the tea" }, capabilities: [{ title: "1 · Pouring", contracts: [{ title: "1.1 · It pours" }] }] });
    await lib.importPluginPlan("gone", { story: { title: "Ring the bell" }, capabilities: [] });
    await lib.addStory({ title: "The teacup" });
    const { stories } = await lib.projectTree();
    const lines = [];
    const runs = [];
    const code = await recordFactory(lib, stories, factory, {
      log: (line) => lines.push(line),
      error: (line) => lines.push(line),
      runTests: (folder) => (runs.push(folder), runFactoryTests(factory, folder, process.env)),
    });

    assert.equal(code, 0, "the recorded plugin passed, so the missing one fails nothing");
    assert.deepEqual(runs, ["plugins/a"], "only the plugin the factory holds is run");
    const { contractIds } = contractsOf(stories.find(({ title }) => title === "Pour the tea"));
    assert.equal((await contractHealth(lib).health(contractIds.get("1.1"))).verified.state, "passing", "the rest is recorded");
    assert.ok(lines.some((line) => line.includes("Ring the bell") && line.includes("plugins/gone")), `a line names the story and its missing folder: ${JSON.stringify(lines)}`);
    assert.deepEqual(lines.filter((line) => /teacup/i.test(line)), [], "a story with no plugin field is named by no line");
  });
});

test("7.29 · recording a factory folder leaves out, naming its folder and the one it is taken from, each plugin the loader takes from another folder, and ends well, running and recording nothing, when that leaves none", async (t) => {
  const made = (prefix) => {
    const folder = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
    t.after(() => removeTemp(folder));
    return folder;
  };
  const factory = made("factory-taken-");
  const elsewhere = made("factory-checkout-");
  for (const name of ["kettle", "whistle"]) {
    mkdirSync(path.join(factory, "plugins", name), { recursive: true });
    writeFileSync(path.join(factory, "plugins", name, "package.json"), JSON.stringify({ name }));
  }
  execFileSync("git", ["init", "-q"], { cwd: factory });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "factory"], { cwd: factory });
  const linked = `${factory}-link`;
  symlinkSync(factory, linked, "junction");
  t.after(() => removeTemp(linked));

  await withLibrary(async (lib) => {
    for (const [plugin, title] of [["kettle", "Boil the water"], ["whistle", "Hear the kettle whistle"]]) {
      await lib.importPluginPlan(plugin, { story: { title }, capabilities: [{ title: "1 · Working", contracts: [{ title: "1.1 · It works" }] }] });
    }
    await lib.addStory({ title: "The teacup" });
    const { stories } = await lib.projectTree();
    const health = (plugin) => contractHealth(lib).healthHistory(contractsOf(stories.find((story) => story.plugin === plugin)).contractIds.get("1.1"));
    const lines = [];
    const runs = [];
    const record = async (loadedFrom, only = stories) => {
      lines.length = 0;
      runs.length = 0;
      return recordFactory(lib, only, factory, {
        loadedFrom,
        log: (line) => lines.push(line),
        error: (line) => lines.push(line),
        runTests: async (folder) => (runs.push(folder), { code: 0, results: [{ name: "1.1 it works", suites: [], file: path.join(factory, folder, "src", "works.test.mjs"), status: "passed" }] }),
      });
    };
    const leftOut = (plugin) => lines.some((line) => line.includes(`plugins/${plugin}`) && line.includes(elsewhere));
    const none = (plugin) => (plugin === "kettle" || plugin === "whistle" ? elsewhere : linked);

    assert.equal(await record(none), 0, lines.join("\n"));
    assert.deepEqual(runs, []);
    assert.ok(leftOut("kettle") && leftOut("whistle"), lines.join("\n"));
    assert.deepEqual(await health("kettle"), []);
    assert.deepEqual(await health("whistle"), []);

    for (const plugin of ["kettle", "whistle"]) mkdirSync(path.join(factory, "plugins", plugin, "src"), { recursive: true });
    assert.equal(await record((plugin) => (plugin === "whistle" ? elsewhere : linked)), 0, lines.join("\n"));
    assert.deepEqual(runs, ["plugins/kettle"]);
    assert.ok(leftOut("whistle"), lines.join("\n"));
    assert.ok(!leftOut("kettle"), lines.join("\n"));
    assert.equal((await health("kettle")).length, 1);
    assert.deepEqual(await health("whistle"), []);

    const teacup = stories.filter(({ title }) => title === "The teacup");
    assert.equal(await record(() => elsewhere, teacup), 1, "a factory holding no story's plugin at all still fails");
    assert.deepEqual(runs, []);
  });
});

function browserFactory(t) {
  const factory = realpathSync(mkdtempSync(path.join(tmpdir(), "factory-browser-")));
  t.after(() => removeTemp(factory));
  const write = (file, lines) => {
    mkdirSync(path.dirname(path.join(factory, file)), { recursive: true });
    writeFileSync(path.join(factory, file), lines.join("\n"));
  };
  mkdirSync(path.join(factory, "node_modules", "@storytree"), { recursive: true });
  symlinkSync(tsx, path.join(factory, "node_modules", "tsx"), "junction");
  symlinkSync(browserPictures, path.join(factory, "node_modules", "@storytree", "browser-pictures"), "junction");
  write("scripts/test.mjs", [
    'import { spawnSync } from "node:child_process";',
    'import { appendFileSync, readdirSync, statSync } from "node:fs";',
    'import path from "node:path";',
    "const handed = process.argv.slice(2);",
    'appendFileSync("handed.log", JSON.stringify(handed) + "\\n");',
    "const under = (dir) => readdirSync(dir, { recursive: true }).map(String).filter((f) => /\\.test\\.(mjs|ts)$/.test(f) && !f.split(path.sep).includes('node_modules')).map((f) => path.join(dir, f));",
    "const files = handed.flatMap((each) => (statSync(each).isDirectory() ? under(each) : [each]));",
    "process.exitCode = spawnSync(process.execPath, ['--import', 'tsx', '--test', ...files], { stdio: 'inherit' }).status ?? 1;",
  ]);
  const nodeSuite = (...titles) => ['import { test } from "node:test";', ...titles.map((title) => `test(${JSON.stringify(title)}, () => {});`)];
  const onPage = (title, shown, wanted) => [
    `test(${JSON.stringify(title)}, async ({ page }) => {`,
    `  await page.setContent(${JSON.stringify(`<p>${shown}</p>`)});`,
    `  expect(await page.locator("p").textContent()).toBe(${JSON.stringify(wanted)});`,
    "});",
  ];
  const runner = 'import { expect, test } from "@storytree/browser-pictures/runner";';
  for (const name of ["cli", "kettle", "teapot"]) write(`plugins/${name}/package.json`, [`{ "name": "${name}", "type": "module" }`]);
  write("plugins/cli/src/node.test.mjs", nodeSuite("1.1 it does a"));
  write("plugins/cli/src/typed.test.ts", nodeSuite("1.2 it does b"));
  write("plugins/cli/src/page.browser.test.ts", [runner, ...onPage("1.3 it shows c", "c", "c"), ...onPage("1.4 it shows d", "spilt", "d")]);
  write("plugins/cli/src/broken.browser.test.ts", ['import "@storytree/no-such-package";', runner, ...onPage("1.5 it shows e", "e", "e"), ...onPage("1.6 it shows f", "f", "f")]);
  write("plugins/cli/node_modules/dep/dep.test.mjs", ['import { test } from "node:test";', 'test("1.1 it is a dependency\'s test", () => { throw new Error("a dependency\'s test ran"); });']);
  write("plugins/cli/node_modules/dep/dep.browser.test.ts", [runner, ...onPage("1.3 it is a dependency's browser test", "spilt", "c")]);
  write("plugins/kettle/src/deep/boil.browser.test.ts", [runner, ...onPage("1.1 it boils", "boiling", "boiling")]);
  write("plugins/teapot/src/pour.test.mjs", nodeSuite("1.1 it pours"));
  execFileSync("git", ["init", "-q"], { cwd: factory });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "factory"], { cwd: factory });
  const linked = `${factory}-link`;
  symlinkSync(factory, linked, "junction");
  t.after(() => removeTemp(linked));

  return { factory, linked };
}

function reportingFactory(t, command, files, { pictures = true } = {}) {
  const factory = realpathSync(mkdtempSync(path.join(tmpdir(), "factory-no-report-")));
  t.after(() => removeTemp(factory));
  mkdirSync(path.join(factory, "node_modules", "@storytree"), { recursive: true });
  symlinkSync(tsx, path.join(factory, "node_modules", "tsx"), "junction");
  if (pictures) symlinkSync(browserPictures, path.join(factory, "node_modules", "@storytree", "browser-pictures"), "junction");
  const written = { "scripts/test.mjs": command, "plugins/cli/package.json": ['{ "name": "cli", "type": "module" }'], ...files };
  for (const [file, lines] of Object.entries(written)) {
    mkdirSync(path.dirname(path.join(factory, file)), { recursive: true });
    writeFileSync(path.join(factory, file), lines.join("\n"));
  }
  execFileSync("git", ["init", "-q"], { cwd: factory });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "factory"], { cwd: factory });
  return factory;
}

function factoryOnAnotherCopy(t) {
  const made = (prefix) => {
    const folder = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
    t.after(() => removeTemp(folder));
    return folder;
  };
  const factory = made("factory-other-copy-");
  const checkout = made("factory-other-checkout-");
  const pictures = path.join(checkout, "packages", "browser-pictures");
  for (const part of ["package.json", "src"]) cpSync(path.join(realpathSync(browserPictures), part), path.join(pictures, part), { recursive: true });
  let from = path.join(realpathSync(browserPictures), "package.json");
  for (const name of ["@playwright/test", "playwright", "playwright-core"]) {
    from = createRequire(from).resolve(`${name}/package.json`);
    cpSync(path.dirname(from), path.join(checkout, "node_modules", name), { recursive: true, dereference: true });
  }
  for (const [name, linked] of [["cli", pictures], ["own", browserPictures]]) {
    const plugin = path.join(factory, "plugins", name);
    mkdirSync(path.join(plugin, "src"), { recursive: true });
    mkdirSync(path.join(plugin, "node_modules", "@storytree"), { recursive: true });
    symlinkSync(linked, path.join(plugin, "node_modules", "@storytree", "browser-pictures"), "junction");
    writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ name, type: "module" }));
    writeFileSync(path.join(plugin, "src", "page.browser.test.ts"), [
      'import { expect, test } from "@storytree/browser-pictures/runner";',
      'test("1.1 it shows a", async ({ page }) => {',
      '  await page.setContent("<p>a</p>");',
      '  expect(await page.locator("p").textContent()).toBe("a");',
      "});",
    ].join("\n"));
  }
  return factory;
}

function recordedInOneProcess(factory, folders) {
  const out = path.join(factory, "runs.json");
  const record = `import { writeFileSync } from "node:fs";
import { runFactoryTests } from ${JSON.stringify(new URL("./factory-run.mjs", import.meta.url).href)};
const [out, factory, ...folders] = process.argv.slice(1);
const runs = [];
for (const folder of folders) runs.push(await runFactoryTests(factory, folder, process.env).catch((error) => ({ thrown: String(error?.stack ?? error) })));
writeFileSync(out, JSON.stringify(runs));`;
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", record, out, factory, ...folders], { cwd: fileURLToPath(new URL("../..", import.meta.url)), env, stdio: "inherit", timeout: 120_000 });
  return JSON.parse(readFileSync(out, "utf8"));
}

async function withLibrary(body) {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run these tests through `pnpm test`, which starts a local Postgres");
  const name = `t-${randomBytes(4).toString("hex")}`;
  const storytree = await connect({ url });
  try {
    const lib = await storytree.openProject(name);
    try {
      await body(lib);
    } finally {
      await lib.close();
    }
  } finally {
    await storytree.close();
    await dropTestDatabases([`storytree_${name}`]);
  }
}
