import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp, waitUntil } from "@storytree/test-waits";

import { contributedHold, runGate } from "./gate.mjs";
import { git, workspace, write } from "./testing/test-scope-fixtures.mjs";

const command = () => ({ command: process.execPath, args: [], shell: false });
const composition = { parts: [{ name: "check:lint", command }, { name: "check:spelling", command }], owners: ["linter", "linter"], graph: { linter: [] } };
const noContributed = { parts: [], owners: [], graph: {} };
const noStandIns = () => ({ folder: undefined, plugins: {} });
const gate = (options) => runGate({ steps: async () => composition, partsOff: () => [], standIns: noStandIns, ...options });

function project(t) {
  const root = mkdtempSync(path.join(tmpdir(), "gate-"));
  t.after(() => removeTemp(root));
  return root;
}

const contributing = {
  parts: [{ name: "check:lint", command }, { name: "check:spelling", command }, { name: "check:quiet", when: () => ({ run: false, reason: "nothing to read" }), command }, { name: "check:links", command }],
  owners: ["linter", "speller", "linter", "linker"],
  graph: { linter: [], speller: [], linker: [] },
};

async function attempt(root, failing) {
  const calls = [];
  const output = [];
  const code = await runGate({ root, steps: async () => contributing, partsOff: () => ["speller"], standIns: noStandIns, log: (line) => output.push(line), run: async (step) => (calls.push(step), failing.includes(step) ? 1 : 0) });
  return { code, calls, table: output.at(-1) };
}

test("1.1 the gate runs each step a part contributes, then typecheck and test, and a switched-off or declined step is NOT RUN with why", async (t) => {
  const passing = await attempt(project(t), []);
  assert.deepEqual(passing.calls, ["check:lint", "check:links", "typecheck", "test"]);
  assert.equal(passing.code, 0);
  assert.match(passing.table, /NOT RUN\s+check:spelling — speller is switched off on this computer/);
  assert.match(passing.table, /NOT RUN\s+check:quiet — nothing to read/);
});

test("1.1 a failing contributed step turns the gate red, all contributed steps still run, and typecheck and test are never run and read NOT RUN naming the failed steps", async (t) => {
  const failing = await attempt(project(t), ["check:lint", "check:links"]);
  assert.deepEqual(failing.calls, ["check:lint", "check:links"]);
  assert.equal(failing.code, 1);
  assert.match(failing.table, /FAIL\s+check:lint — exit 1/);
  assert.match(failing.table, /FAIL\s+check:links — exit 1/);
  assert.match(failing.table, /NOT RUN\s+typecheck — .*check:lint.*check:links/);
  assert.match(failing.table, /NOT RUN\s+test — .*check:lint.*check:links/);
  assert.match(failing.table, /NOT RUN\s+check:spelling — speller is switched off on this computer/);
  assert.ok(failing.table.indexOf("typecheck") < failing.table.indexOf("check:lint"), "base rows stay first");
});

test("1.2 interruption leaves the current and remaining checks NOT RUN and exits nonzero", async (t) => {
  const root = project(t);
  const controller = new AbortController();
  const output = [];
  const calls = [];
  const code = await gate({ root, signal: controller.signal, log: (line) => output.push(line), run: async (step) => {
    calls.push(step);
    controller.abort();
    return 0;
  } });
  assert.equal(code, 130);
  assert.deepEqual(calls, ["check:lint"]);
  assert.match(output.at(-1), /NOT RUN\s+typecheck.*interrupted/);
  assert.match(output.at(-1), /NOT RUN\s+test.*interrupted/);
  assert.match(output.at(-1), /NOT RUN\s+check:lint.*interrupted/);
});

test("1.2 cancelling the foreground gate stops the typecheck process and its compiler descendant", { timeout: 60_000 }, async (t) => {
  const root = project(t);
  const write = (file, text) => writeFileSync(path.join(root, file), text);
  write("manager.mjs", `
    import { spawn } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    writeFileSync('manager.pid', String(process.pid));
    spawn(process.execPath, ['compiler.mjs'], { stdio: 'ignore' });
    setInterval(() => {}, 1000);
  `);
  write("compiler.mjs", `
    import { writeFileSync } from 'node:fs';
    writeFileSync('compiler.pid', String(process.pid));
    setInterval(() => {}, 1000);
  `);
  const previous = process.env.npm_execpath;
  process.env.npm_execpath = path.join(root, "manager.mjs");
  const controller = new AbortController();
  const pids = [];
  t.after(() => {
    controller.abort();
    if (previous === undefined) delete process.env.npm_execpath;
    else process.env.npm_execpath = previous;
    for (const pid of pids) { try { process.kill(pid, "SIGKILL"); } catch {} }
  });
  const running = gate({ root, steps: async () => noContributed, signal: controller.signal, log: () => {} });
  const pidIn = (file) => existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;
  for (const file of ["manager.pid", "compiler.pid"].map((name) => path.join(root, name))) {
    pids.push(await waitUntil(() => pidIn(file) > 0 && pidIn(file), 10_000, `a real pid in ${path.basename(file)}`));
  }
  controller.abort();
  assert.equal(await running, 130);
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  await waitUntil(() => !pids.some(alive), 10_000, `the typecheck children (${pids.join(", ")}) to exit after the gate completed`);
  pids.length = 0;
});

test("1.2 cancelling the foreground gate's Windows path gives taskkill a three-second timeout", { timeout: 60_000 }, async (t) => {
  const root = project(t);
  writeFileSync(path.join(root, "manager.mjs"), `
    import { writeFileSync } from 'node:fs';
    writeFileSync('manager.pid', String(process.pid));
    setInterval(() => {}, 1000);
  `);
  const previous = process.env.npm_execpath;
  process.env.npm_execpath = path.join(root, "manager.mjs");
  const controller = new AbortController();
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: "win32" });
  const calls = [];
  const original = childProcess.execFileSync;
  const mock = t.mock.method(childProcess, "execFileSync", (command, args, options) => {
    if (command !== "taskkill") return original(command, args, options);
    calls.push({ command, args, options });
    process.kill(Number(args[1]), "SIGKILL");
    return Buffer.alloc(0);
  });
  syncBuiltinESMExports();
  t.after(() => {
    controller.abort();
    if (previous === undefined) delete process.env.npm_execpath;
    else process.env.npm_execpath = previous;
    Object.defineProperty(process, "platform", platform);
    mock.mock.restore();
    syncBuiltinESMExports();
  });

  const running = gate({ root, steps: async () => noContributed, signal: controller.signal, log: () => {} });
  const pidFile = path.join(root, "manager.pid");
  await waitUntil(() => existsSync(pidFile), 10_000, "the gate's child to start");
  const pid = Number(readFileSync(pidFile, "utf8"));
  controller.abort();

  assert.equal(await running, 130);
  assert.deepEqual(calls, [{ command: "taskkill", args: ["/pid", String(pid), "/t", "/f"], options: { stdio: "ignore", timeout: 3_000 } }]);
});

test("1.6 · the gate runs its contributed steps, then takes its hold, waits for it, runs typecheck and test, prints its one table, and lets the hold go and waits for that too", async (t) => {
  const root = project(t);
  const calls = [];
  const asked = Promise.withResolvers();
  const granted = Promise.withResolvers();
  const letting = Promise.withResolvers();
  const letGo = Promise.withResolvers();
  const hold = async () => {
    calls.push("take");
    asked.resolve();
    await granted.promise;
    calls.push("held");
    return async () => {
      calls.push("release started");
      letting.resolve();
      await letGo.promise;
      calls.push("release finished");
    };
  };
  const log = (line) => line.includes("results:") && calls.push("table");
  let completed = false;
  const running = gate({ root, hold, log, run: async (step) => (calls.push(step), 0) }).then((code) => ((completed = true), code));

  await Promise.race([asked.promise, running]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ["check:lint", "check:spelling", "take"], "the hold is asked for after the contributed steps, and typecheck waits for it");

  granted.resolve();
  await Promise.race([letting.promise, running]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(completed, false, "the gate stays incomplete while its release is pending");
  assert.deepEqual(calls.slice(3), ["held", "typecheck", "test", "table", "release started"]);
  letGo.resolve();
  assert.equal(await running, 0);
  assert.deepEqual(calls.slice(8), ["release finished"]);

  calls.length = 0;
  const code = await gate({ root, hold: async () => () => calls.push("release"), log, run: async (step) => (calls.push(step), step === "typecheck" ? 1 : 0) });
  assert.equal(code, 1);
  assert.deepEqual(calls, ["check:lint", "check:spelling", "typecheck", "test", "table", "release"], "a red base step still lets the hold go");
});

test("1.6 · the gate takes its hold once when a base step will run, and not at all after a failed contributed step, in an uninstalled worktree, or interrupted before typecheck", async (t) => {
  const root = project(t);
  let takes = 0;
  const hold = async () => ((takes += 1), () => {});
  const taken = async (options) => {
    takes = 0;
    const code = await gate({ root, hold, log: () => {}, run: async () => 0, ...options });
    return { code, takes };
  };

  assert.deepEqual(await taken({}), { code: 0, takes: 1 });
  assert.deepEqual(await taken({ run: async (step) => (step === "check:spelling" ? 1 : 0) }), { code: 1, takes: 0 }, "a failed contributed step");
  assert.deepEqual(await taken({ prepare: () => "worktree not installed" }), { code: 1, takes: 0 }, "an uninstalled worktree");
  const controller = new AbortController();
  const interrupted = await taken({ signal: controller.signal, run: async (step) => (step === "check:spelling" && controller.abort(), 0) });
  assert.deepEqual(interrupted, { code: 130, takes: 0 }, "interrupted in the last contributed step");
});

test("1.6 · a hold refused still prints the one table, with typecheck and test NOT RUN and the refusal's message, and exits 1", async (t) => {
  const root = project(t);
  const calls = [];
  const output = [];
  const hold = async () => {
    throw new Error("gave up waiting for the run hold");
  };

  const code = await gate({ root, hold, log: (line) => output.push(line), run: async (step) => (calls.push(step), 0) });

  assert.equal(code, 1);
  assert.deepEqual(calls, ["check:lint", "check:spelling"]);
  const tables = output.filter((line) => line.includes("results:"));
  assert.equal(tables.length, 1, `one table: ${output.join("\n")}`);
  assert.match(tables[0], /NOT RUN\s+typecheck — .*gave up waiting for the run hold/);
  assert.match(tables[0], /NOT RUN\s+test — .*gave up waiting for the run hold/);
  assert.match(tables[0], /PASS\s+check:lint/);
  assert.match(tables[0], /PASS\s+check:spelling/);
});

test("1.6 · an interruption while waiting for the hold exits 130 with typecheck and test NOT RUN, interrupted, whether the wait is then refused or granted, and a granted hold is let go", async (t) => {
  const root = project(t);
  const interrupted = async (waiting) => {
    const controller = new AbortController();
    const calls = [];
    const output = [];
    const code = await gate({ root, signal: controller.signal, hold: () => waiting(controller), log: (line) => output.push(line), run: async (step) => (calls.push(step), 0) });
    assert.equal(code, 130);
    assert.deepEqual(calls, ["check:lint", "check:spelling"]);
    const tables = output.filter((line) => line.includes("results:"));
    assert.equal(tables.length, 1, `one table: ${output.join("\n")}`);
    assert.match(tables[0], /NOT RUN\s+typecheck — interrupted/);
    assert.match(tables[0], /NOT RUN\s+test — interrupted/);
  };

  await interrupted((controller) => new Promise((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(new Error("stopped waiting")), { once: true });
    setImmediate(() => controller.abort());
  }));

  const released = [];
  await interrupted(async (controller) => (controller.abort(), () => released.push("release")));
  assert.deepEqual(released, ["release"]);
});

const tested = { "packages/a": { name: "@x/a", files: { "src/a.mjs": "export const a = 1;\n", "src/a.test.mjs": 'import "./a.mjs";\n' } } };
const untested = { "packages/tool": { name: "@x/tool", files: { "src/run.mjs": 'import "./held.mjs";\n', "src/held.mjs": "export const held = 1;\n" } } };
const dependedOn = { ...untested, "packages/user": { name: "@x/user", deps: ["@x/tool"], files: { "src/user.test.mjs": "" } } };
const changeTested = (root) => write(root, "packages/a/src/a.mjs", "export const a = 2;\n");
const changeUntested = (root) => write(root, "packages/tool/src/held.mjs", "export const held = 2;\n");
const NO_HOLD = /\bno (run )?hold\b/i;
const SURROUNDING = ["STORYTREE_TEST_SCOPE", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY"];

function branch(t, packages) {
  const before = SURROUNDING.map((name) => [name, process.env[name]]);
  for (const name of SURROUNDING) delete process.env[name];
  t.after(() => {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const root = workspace(t, { packages });
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "-c", "commit.gpgsign=false", "commit", "-q", "-m", "base");
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  return root;
}

async function scoped(root, { scope = () => ({}), failing = [], ...options } = {}) {
  const calls = [];
  const output = [];
  const code = await gate({
    root,
    scope: () => (calls.push("scope"), scope()),
    hold: async () => (calls.push("take"), () => calls.push("release")),
    log: (line) => {
      output.push(line);
      if (NO_HOLD.test(line)) calls.push("said no hold");
    },
    run: async (step) => (calls.push(step), failing.includes(step) ? 1 : 0),
    ...options,
  });
  return { code, calls, said: output.join("\n"), table: output.at(-1) };
}

const unheld = ["check:lint", "check:spelling", "scope", "said no hold", "typecheck", "test"];
const held = ["check:lint", "check:spelling", "scope", "take", "typecheck", "test", "release"];

test("1.6 · on a branch with no change against origin/main the gate asks for no hold, says so in one line, and still runs typecheck and test and judges them", async (t) => {
  const root = branch(t, tested);

  const green = await scoped(root);
  assert.deepEqual(green.calls, unheld, green.said);
  assert.equal(green.code, 0, green.said);
  assert.match(green.table, /PASS\s+typecheck/);
  assert.match(green.table, /PASS\s+test/);

  const red = await scoped(root, { failing: ["typecheck"] });
  assert.deepEqual(red.calls, unheld, red.said);
  assert.equal(red.code, 1, red.said);
  assert.match(red.table, /FAIL\s+typecheck — exit 1/);
  assert.match(red.table, /PASS\s+test/);

  const stopped = await scoped(root, { failing: ["check:lint"] });
  assert.equal(stopped.code, 1, stopped.said);
  assert.ok(!stopped.calls.some((call) => ["take", "typecheck", "test"].includes(call)), stopped.said);
  assert.match(stopped.table, /NOT RUN\s+typecheck — .*check:lint/);
  assert.match(stopped.table, /NOT RUN\s+test — .*check:lint/);
});

test("1.6 · a change that selects a unit takes the hold, after the contributed steps and the scope are done, and no line says none is taken", async (t) => {
  const root = branch(t, tested);
  changeTested(root);

  const run = await scoped(root);

  assert.deepEqual(run.calls, held, run.said);
  assert.equal(run.code, 0, run.said);
});

test("1.6 · a caller that gives no scope takes the hold, even on a clean checkout with no change against origin/main", async (t) => {
  const root = branch(t, tested);
  const calls = [];
  const output = [];

  const code = await gate({ root, hold: async () => (calls.push("take"), () => calls.push("release")), log: (line) => output.push(line), run: async (step) => (calls.push(step), 0) });

  assert.deepEqual(calls, ["check:lint", "check:spelling", "take", "typecheck", "test", "release"], output.join("\n"));
  assert.doesNotMatch(output.join("\n"), NO_HOLD);
  assert.equal(code, 0, output.join("\n"));
});

test("1.6 · a scope that runs everything, as with an unreadable origin/main, takes the hold even where it finds no unit", async (t) => {
  const root = branch(t, untested);
  const readable = await scoped(root);
  assert.deepEqual(readable.calls, unheld, readable.said);

  git(root, "update-ref", "-d", "refs/remotes/origin/main");
  const unreadable = await scoped(root);

  assert.deepEqual(unreadable.calls, held, unreadable.said);
  assert.equal(unreadable.code, 0, unreadable.said);
});

test("1.6 · a scope that cannot be read, thrown or rejected, is said with its message and takes the hold", async (t) => {
  const root = branch(t, tested);
  const failures = {
    thrown: () => {
      throw new Error("the test lists are gone");
    },
    rejected: async () => {
      throw new Error("the test lists are gone");
    },
  };
  for (const [how, scope] of Object.entries(failures)) {
    const run = await scoped(root, { scope });

    assert.deepEqual(run.calls, held, `${how}: ${run.said}`);
    assert.match(run.said, /the test lists are gone/, how);
    assert.equal(run.code, 0, `${how}: ${run.said}`);
  }
});

test("1.6 · the scope is read with the caller's lists, once they arrive: an always-run file is a unit and a change the harness imports runs everything, so each takes the hold", async (t) => {
  const unchanged = branch(t, tested);
  const carried = await scoped(unchanged, { scope: async () => ({ alwaysRun: ["packages/a/src/a.test.mjs"] }) });
  assert.deepEqual(carried.calls, held, carried.said);

  const root = branch(t, untested);
  changeUntested(root);
  const outside = await scoped(root);
  assert.deepEqual(outside.calls, unheld, `a change in a package with no test selects no unit: ${outside.said}`);
  const harnessed = await scoped(root, { scope: async () => ({ harness: "packages/tool/src/run.mjs" }) });
  assert.deepEqual(harnessed.calls, held, harnessed.said);
});

test("1.6 · the scope is read in the mode STORYTREE_TEST_SCOPE names, as the test run reads it: package scope takes the hold for a dependent the import graph does not reach", async (t) => {
  const root = branch(t, dependedOn);
  changeUntested(root);

  const graph = await scoped(root);
  assert.deepEqual(graph.calls, unheld, graph.said);

  process.env.STORYTREE_TEST_SCOPE = "package";
  const packaged = await scoped(root);
  assert.deepEqual(packaged.calls, held, packaged.said);
});

test("1.6 · an interruption while the scope is asked takes no hold, starts no base step and exits 130, with a change or without", async (t) => {
  const changes = { unchanged: () => {}, changed: changeTested };
  for (const [name, change] of Object.entries(changes)) {
    const root = branch(t, tested);
    change(root);
    const controller = new AbortController();

    const run = await scoped(root, { signal: controller.signal, scope: async () => (controller.abort(), {}) });

    assert.deepEqual(run.calls.filter((call) => call !== "said no hold"), ["check:lint", "check:spelling", "scope"], `${name}: ${run.said}`);
    assert.equal(run.code, 130, `${name}: ${run.said}`);
    assert.match(run.table, /NOT RUN\s+typecheck — interrupted/);
    assert.match(run.table, /NOT RUN\s+test — interrupted/);
  }
});

test("1.4 a factory plugin's gate steps run where this computer names it, in its part's place or as a part it adds, and one that cannot be loaded is NOT RUN with why", async (t) => {
  const root = project(t);
  const factory = project(t);
  const plugin = (name, body) => {
    const dir = path.join(factory, "plugins", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, storytree: { interface: 1, gateSteps: [{ from: "./steps", export: "gateSteps" }] }, exports: { "./steps": "./steps.cjs" } }));
    if (body) writeFileSync(path.join(dir, "steps.cjs"), body);
  };
  const step = (name) => `exports.gateSteps = [{ name: ${JSON.stringify(name)}, command: () => ({ command: process.execPath, args: [], shell: false }) }];`;
  plugin("my-speller", step("check:my-spelling"));
  plugin("my-extra", step("check:my-extra"));
  plugin("my-broken");
  const run = (standIns, partsOff) => {
    const calls = [];
    const output = [];
    return runGate({ root, steps: async () => composition, partsOff: () => partsOff, standIns: () => ({ folder: factory, plugins: standIns }), log: (line) => output.push(line), run: async (name) => (calls.push(name), 0) })
      .then((code) => ({ code, calls, table: output.at(-1) }));
  };

  const inPlace = await run({ linter: "my-speller", extra: "my-extra" }, ["linter", "extra"]);
  assert.deepEqual(inPlace.calls, ["check:my-spelling", "check:my-extra", "typecheck", "test"]);
  assert.equal(inPlace.code, 0);
  assert.match(inPlace.table, /NOT RUN\s+check:lint — linter is switched off on this computer/);

  const partOn = await run({ linter: "my-speller" }, []);
  assert.deepEqual(partOn.calls, ["check:lint", "check:spelling", "typecheck", "test"]);
  assert.doesNotMatch(partOn.table, /my-spelling/);

  const broken = await run({ extra: "my-broken" }, ["extra"]);
  assert.deepEqual(broken.calls, ["check:lint", "check:spelling", "typecheck", "test"]);
  assert.match(broken.table, /NOT RUN\s+my-broken — its stand-in my-broken could not be loaded/);
});

test("1.5 a run takes every run hold placed on this computer, in order, and its release lets them go in reverse; a switched-off part's, or a plugin that cannot be loaded, holds nothing", async (t) => {
  const root = project(t);
  const factory = project(t);
  const log = path.join(factory, "events");
  const events = () => readFileSync(log, "utf8").trim().split("\n");
  const hold = (name) => ({ name, take: async ({ what }) => (appendFileSync(log, `take ${name} for ${what}\n`), () => appendFileSync(log, `release ${name}\n`)) });
  const composition = { parts: [hold("base lock"), hold("quiet lock")], owners: ["locker", "quiet"], graph: { locker: [], quiet: [] } };
  const plugin = (name, body) => {
    const dir = path.join(factory, "plugins", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, storytree: { interface: 1, runHolds: [{ from: "./holds", export: "runHolds" }] }, exports: { "./holds": "./holds.cjs" } }));
    if (body) writeFileSync(path.join(dir, "holds.cjs"), body);
  };
  plugin("my-lock", `const { appendFileSync } = require("node:fs"); const log = ${JSON.stringify(log)};
exports.runHolds = [{ name: "my lock", take: async ({ what }) => (appendFileSync(log, "take my lock for " + what + "\\n"), () => appendFileSync(log, "release my lock\\n")) }];`);
  plugin("my-broken");
  const said = [];
  const take = contributedHold({ root, compose: async () => composition, partsOff: () => ["quiet", "extra", "broken"], standIns: () => ({ folder: factory, plugins: { extra: "my-lock", broken: "my-broken" } }), log: (line) => said.push(line) });

  const release = await take({ root, what: "pnpm test" });
  assert.deepEqual(events(), ["take base lock for pnpm test", "take my lock for pnpm test"], "the switched-off part's hold is not taken; the plugin's is, after the parts'");
  assert.match(said.join("\n"), /my-broken holds nothing: its stand-in my-broken could not be loaded/);
  await release();
  await release();
  assert.deepEqual(events().slice(2), ["release my lock", "release base lock"], "released once each, in reverse");

  writeFileSync(log, "");
  const none = await contributedHold({ root, compose: async () => composition, partsOff: () => ["locker", "quiet"], standIns: noStandIns, log: () => {} })({ root, what: "pnpm gate" });
  await none();
  assert.equal(readFileSync(log, "utf8"), "", "with every part switched off and no plugin named, nothing is taken");
});

test("1.5 run holds that cannot be read are said and hold nothing, and a hold refused part-way awaits letting go of those already taken", async (t) => {
  const root = project(t);
  const said = [];
  const unreadable = await contributedHold({ root, compose: async () => { throw new Error("no manifest"); }, partsOff: () => [], standIns: noStandIns, log: (line) => said.push(line) })({ root, what: "pnpm test" });
  await unreadable();
  assert.match(said.join("\n"), /none taken, since the parts' run holds could not be read: no manifest/);

  const events = [];
  let releaseStarted;
  const started = new Promise((resolve) => { releaseStarted = resolve; });
  let finishRelease;
  const finishing = new Promise((resolve) => { finishRelease = resolve; });
  const composition = {
    parts: [{ name: "first", take: async () => (events.push("take first"), async () => { events.push("release first started"); releaseStarted(); await finishing; events.push("release first"); }) }, { name: "second", take: async () => { throw new Error("gave up waiting"); } }],
    owners: ["locker", "locker"],
    graph: { locker: [] },
  };
  const refused = contributedHold({ root, compose: async () => composition, partsOff: () => [], standIns: noStandIns, log: () => {} });
  const refusing = assert.rejects(refused({ root, what: "pnpm gate" }), /gave up waiting/).then(() => events.push("refused"));
  await started;
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, ["take first", "release first started"], "the refusal waits for the asynchronous cleanup");
  finishRelease();
  await refusing;
  assert.deepEqual(events, ["take first", "release first started", "release first", "refused"]);
});

test("1.5 awaiting a run's release waits for an asynchronous release before letting the next hold go in reverse", async (t) => {
  const root = project(t);
  const events = [];
  let releaseStarted;
  const started = new Promise((resolve) => { releaseStarted = resolve; });
  let finishRelease;
  const finishing = new Promise((resolve) => { finishRelease = resolve; });
  const composition = {
    parts: [
      { name: "first", take: async () => async () => events.push("release first") },
      { name: "second", take: async () => async () => { events.push("release second started"); releaseStarted(); await finishing; events.push("release second finished"); } },
    ],
    owners: ["locker", "locker"],
    graph: { locker: [] },
  };
  const release = await contributedHold({ root, compose: async () => composition, partsOff: () => [], standIns: noStandIns, log: () => {} })({ root, what: "pnpm test" });
  const releasing = release();
  await started;
  assert.deepEqual(events, ["release second started"], "the first hold stays taken while the second's release is pending");
  finishRelease();
  await releasing;
  assert.deepEqual(events, ["release second started", "release second finished", "release first"]);
});

test("plugin-loader 5.19 · a factory plugin named as the part it stands in for runs its gate steps alone in that part's place, and the part's alone once it is on", async (t) => {
  const root = project(t);
  const factory = project(t);
  const dir = path.join(factory, "plugins", "linter");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "linter", storytree: { interface: 1, gateSteps: [{ from: "./steps", export: "gateSteps" }] }, exports: { "./steps": "./steps.cjs" } }));
  writeFileSync(path.join(dir, "steps.cjs"), `exports.gateSteps = [{ name: "check:my-lint", command: () => ({ command: process.execPath, args: [], shell: false }) }];`);
  const run = async (partsOff) => {
    const calls = [];
    const output = [];
    const code = await runGate({ root, steps: async () => composition, partsOff: () => partsOff, standIns: () => ({ folder: factory, plugins: { linter: "linter" } }), log: (line) => output.push(line), run: async (name) => (calls.push(name), 0) });
    return { code, calls, table: output.at(-1) };
  };
  const off = await run(["linter"]);
  assert.deepEqual(off.calls, ["check:my-lint", "typecheck", "test"]);
  assert.match(off.table, /NOT RUN\s+check:lint — linter is switched off/);
  assert.doesNotMatch(off.table, /check:my-lint — /, "the plugin's own step is not said off");
  assert.deepEqual((await run([])).calls, ["check:lint", "check:spelling", "typecheck", "test"]);
});
