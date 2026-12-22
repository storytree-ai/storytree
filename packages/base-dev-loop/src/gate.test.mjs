import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp, waitUntil } from "@storytree/test-waits";

import { contributedHold, runGate } from "./gate.mjs";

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
