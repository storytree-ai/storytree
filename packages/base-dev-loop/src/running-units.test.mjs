import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { waitUntil } from "@storytree/test-waits";

import { fixture } from "./testing/unit-run-fixtures.mjs";

const runningUnits = () => import("./running-units.mjs");
const script = fileURLToPath(new URL("./running-units.mjs", import.meta.url));
const runner = pathToFileURL(fileURLToPath(new URL("./test.mjs", import.meta.url))).href;

const isIso = (time) => typeof time === "string" && !Number.isNaN(Date.parse(time)) && new Date(time).toISOString() === time;
const jsonLines = (file) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);

function replace(file, text) {
  writeFileSync(`${file}.next`, text);
  renameSync(`${file}.next`, file);
}

test("4.46 · the running units are written whole as ISO times, replacing the file rather than rewriting it in place", async (t) => {
  const { writeRunningUnits } = await runningUnits();
  const root = fixture(t, {});
  const file = path.join(root, "running-units.json");
  const logged = [];
  const log = (line) => logged.push(line);
  const first = Date.parse("2026-12-23T10:00:00.000Z");

  await writeRunningUnits(file, { shard: "2/3", running: new Set([{ unit: "packages/a", startedAt: first }, { unit: "packages/b", startedAt: first + 1_500 }]), now: () => first + 2_000, log });
  const written = readFileSync(file, "utf8");
  assert.deepEqual(JSON.parse(written), {
    shard: "2/3",
    at: "2026-12-23T10:00:02.000Z",
    running: [{ unit: "packages/a", startedAt: "2026-12-23T10:00:00.000Z" }, { unit: "packages/b", startedAt: "2026-12-23T10:00:01.500Z" }],
  });

  linkSync(file, path.join(root, "held"));
  await writeRunningUnits(file, { shard: "2/3", running: [], now: () => first + 9_000, log });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { shard: "2/3", at: "2026-12-23T10:00:09.000Z", running: [] });
  assert.equal(readFileSync(path.join(root, "held"), "utf8"), written, "a reader holding the old file still has it whole");
  assert.deepEqual(readdirSync(root).sort(), ["held", "running-units.json"]);
  assert.deepEqual(logged, []);
});

test("4.46 · a write of the running units that fails logs one line and does not throw", async (t) => {
  const { writeRunningUnits } = await runningUnits();
  const root = fixture(t, { "a-file": "" });
  const logged = [];
  await writeRunningUnits(path.join(root, "a-file", "running-units.json"), { shard: "1/3", running: [], now: () => 0, log: (line) => logged.push(line) });
  assert.equal(logged.length, 1, JSON.stringify(logged));
  assert.match(logged[0], /running-units\.json/);
  assert.doesNotMatch(logged[0], /\n/);
});

const refused = (code) => Object.assign(new Error(`${code}: the rename was refused`), { code });

function quickWaits(t, waited) {
  const { wait } = Atomics;
  t.mock.method(Atomics, "wait", (array, index, value, ms) => {
    const result = wait(array, index, value, ms > 0 ? 1 : 0);
    waited(ms > 0 && result === "timed-out" ? "pause" : `no pause: ${ms} ms, ${result}`);
    return result;
  });
}

test("4.46 · a write whose rename is briefly refused is tried again after a pause each time, writes the file and logs nothing", async (t) => {
  const { writeRunningUnits } = await runningUnits();
  const root = fixture(t, {});
  const file = path.join(root, "running-units.json");
  const done = [];
  quickWaits(t, (waited) => done.push(waited));
  const refusals = ["EPERM", "EACCES", "EPERM"];
  const rename = (from, to) => {
    done.push("rename");
    const code = refusals.shift();
    if (code !== undefined) throw refused(code);
    renameSync(from, to);
  };
  const logged = [];
  await writeRunningUnits(file, { shard: "1/3", running: [], now: () => 0, log: (line) => logged.push(line), rename });
  assert.deepEqual(done, ["rename", "pause", "rename", "pause", "rename", "pause", "rename"]);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { shard: "1/3", at: "1970-01-01T00:00:00.000Z", running: [] });
  assert.deepEqual(logged, []);
});

test("4.46 · a rename that fails for another reason is not tried again, a refusal that never ends is given up, and each logs one line", async (t) => {
  const { writeRunningUnits } = await runningUnits();
  const pauses = [];
  quickWaits(t, (waited) => pauses.push(waited));
  for (const [code, retried] of [["ENOSPC", false], ["EPERM", true]]) {
    const file = path.join(fixture(t, {}), "running-units.json");
    let tries = 0;
    pauses.length = 0;
    const rename = () => {
      tries += 1;
      if (tries <= 100) throw refused(code);
    };
    const logged = [];
    await writeRunningUnits(file, { shard: "1/3", running: [], now: () => 0, log: (line) => logged.push(line), rename });
    assert.equal(retried ? tries > 1 && tries <= 100 : tries === 1, true, `${code}: ${tries} tries`);
    assert.deepEqual(pauses, Array(tries - 1).fill("pause"), `${code}: a pause before each new try`);
    assert.equal(logged.length, 1, `${code}: ${JSON.stringify(logged)}`);
    assert.match(logged[0], /running-units\.json.*the rename was refused/);
  }
});

const looking = (root, unit) => `import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { waitUntil } from ${JSON.stringify(import.meta.resolve("@storytree/test-waits"))};
const read = () => { try { return JSON.parse(readFileSync(${JSON.stringify(path.join(root, ".pgtest", "running-units.json"))}, "utf8")); } catch { return null; } };
test("looks", async () => {
  const unit = ${JSON.stringify(unit)};
  const atStart = read();
  const names = atStart?.running.map((entry) => entry.unit).sort() ?? [];
  const bothRead = ${JSON.stringify(path.join(root, "BOTH-READ"))};
  let later = null;
  if (names.length === 2 && names[0] === unit) await waitUntil(() => existsSync(bothRead), 10_000, "the other unit to read the running units");
  if (names.length === 2 && names[1] === unit) {
    writeFileSync(bothRead, "");
    later = await waitUntil(() => {
      const held = read();
      return held !== null && held.running.length !== 2 && held;
    }, 10_000, "the other unit to leave the running units");
  }
  appendFileSync(${JSON.stringify(path.join(root, "SEEN"))}, JSON.stringify({ unit, atStart, later }) + "\\n");
});
`;

const waiting = (root, unit) => `import { writeFileSync } from "node:fs";
import { test } from "node:test";
test("waits", async () => {
  writeFileSync(${JSON.stringify(root)} + "/STARTED-" + ${JSON.stringify(path.basename(unit))}, "");
  await new Promise((resolve) => setTimeout(resolve, 30_000));
});
`;

function shardedCheckout(t, unitTest = looking) {
  const root = fixture(t, { "package.json": JSON.stringify({ name: "root", private: true }) });
  for (const name of ["a", "b", "c", "d"]) {
    mkdirSync(path.join(root, "packages", name, "src"), { recursive: true });
    writeFileSync(path.join(root, "packages", name, "package.json"), JSON.stringify({ name: `@w/${name}` }));
    writeFileSync(path.join(root, "packages", name, "src", "look.test.mjs"), unitTest(root, `packages/${name}`));
  }
  writeFileSync(path.join(root, "run.mjs"), `import childProcess from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const spawn = childProcess.spawn;
childProcess.spawn = (command, args, options) => {
  if (args?.includes("--test")) {
    let held = null;
    try { held = JSON.parse(readFileSync(${JSON.stringify(path.join(root, ".pgtest", "running-units.json"))}, "utf8")); } catch {}
    appendFileSync(${JSON.stringify(path.join(root, "SPAWNS"))}, JSON.stringify({ args, held }) + "\\n");
  }
  return spawn(command, args, options);
};
syncBuiltinESMExports();
const { testCommand } = await import(${JSON.stringify(runner)});
testCommand({ root: ${JSON.stringify(root)}, hold: async () => () => {} });
`);
  return root;
}

function runSharded(t, root, onStart = () => {}) {
  const env = { ...process.env, STORYTREE_TEST_PG_URL: "postgres://unused", STORYTREE_HOME: path.join(root, "home") };
  for (const name of ["STORYTREE_TEST_PG_ADMIN_URL", "STORYTREE_HEAVY_LOCK_HOLDER", "NODE_TEST_CONTEXT", "STORYTREE_TEST_DEADLINE", "STORYTREE_TEST_EVIDENCE", "STORYTREE_TEST_JOBS", "STORYTREE_TEST_SCOPE"]) delete env[name];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), "run.mjs", "--full", "--shard=2/2", "--jobs=2"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => (output += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (output += chunk));
    t.after(() => child.kill("SIGKILL"));
    child.once("close", (status) => resolve({ status, output }));
    onStart(child, () => output);
  });
}

test("4.46 · a sharded run lists each unit with its start time before its process starts, drops it as it ends, and lists none afterwards", { timeout: 120_000 }, async (t) => {
  const root = shardedCheckout(t);
  const before = Date.now();
  const run = await runSharded(t, root);
  const after = Date.now();
  assert.equal(run.status, 0, run.output);
  const units = /^this run is shard 2\/2: (.+)$/m.exec(run.output)?.[1].split(", ").sort();
  assert.equal(units?.length, 2, run.output);
  const listed = (held) => held?.running.map((entry) => entry.unit).sort();

  const spawns = jsonLines(path.join(root, "SPAWNS"));
  assert.equal(spawns.length, 2, run.output);
  const spawned = [];
  for (const { args, held } of spawns) {
    spawned.push(args.find((arg) => arg.startsWith("packages/")).split("/src/")[0]);
    assert.deepEqual(listed(held), [...spawned].sort(), `the file as ${spawned.at(-1)}'s process was started\n${run.output}`);
  }

  const seen = jsonLines(path.join(root, "SEEN")).sort((a, b) => a.unit.localeCompare(b.unit));
  assert.deepEqual(seen.map(({ unit }) => unit), units, run.output);
  const startTimes = new Map();
  for (const { unit, atStart } of seen) {
    assert.equal(atStart.shard, "2/2");
    assert.ok(isIso(atStart.at), atStart.at);
    assert.deepEqual(listed(atStart), units, `what ${unit}'s own test read`);
    for (const entry of atStart.running) {
      assert.ok(isIso(entry.startedAt), entry.startedAt);
      assert.ok(Date.parse(entry.startedAt) >= before && Date.parse(entry.startedAt) <= after, `${entry.unit} started during the run: ${entry.startedAt}`);
      startTimes.set(entry.unit, entry.startedAt);
    }
  }
  assert.deepEqual(seen[1].later?.running, [{ unit: units[1], startedAt: startTimes.get(units[1]) }], `what ${units[1]} read once ${units[0]} had ended`);

  const left = JSON.parse(readFileSync(path.join(root, ".pgtest", "running-units.json"), "utf8"));
  assert.equal(left.shard, "2/2");
  assert.deepEqual(left.running, []);
});

test("4.46 · a sharded run that cannot write the running units says so and still passes", { timeout: 120_000 }, async (t) => {
  const root = shardedCheckout(t);
  mkdirSync(path.join(root, ".pgtest", "running-units.json", "in-the-way"), { recursive: true });
  const run = await runSharded(t, root);
  assert.equal(run.status, 0, run.output);
  assert.equal(jsonLines(path.join(root, "SEEN")).length, 2, run.output);
  assert.match(run.output, /running-units\.json/);
});

test("4.46 · an interrupted sharded run leaves the units it cut listed, each with its start time", { skip: process.platform === "win32" && "platform:win32: a child cannot be sent SIGINT on Windows", timeout: 120_000 }, async (t) => {
  const root = shardedCheckout(t, waiting);
  let child;
  let output;
  const run = runSharded(t, root, (started, said) => {
    child = started;
    output = said;
  });
  const started = () => readdirSync(root).filter((name) => name.startsWith("STARTED-")).map((name) => name.replace("STARTED-", "packages/")).sort();
  await waitUntil(() => {
    assert.equal(child.exitCode, null, `the run ended:\n${output()}`);
    return started().length === 2;
  }, 60_000, "both units to be running");
  const listed = () => JSON.parse(readFileSync(path.join(root, ".pgtest", "running-units.json"), "utf8"));
  const before = listed().running.sort((a, b) => a.unit.localeCompare(b.unit));
  assert.deepEqual(before.map(({ unit }) => unit), started());
  for (const { startedAt } of before) assert.ok(isIso(startedAt), startedAt);

  child.kill("SIGINT");
  const ended = await run;
  assert.equal(ended.status, 130, ended.output);
  const left = listed();
  assert.equal(left.shard, "2/2");
  assert.deepEqual(left.running.sort((a, b) => a.unit.localeCompare(b.unit)), before, ended.output);
});

async function watched(t, { upload = () => {} } = {}) {
  const { watchRunningUnits } = await runningUnits();
  const file = path.join(fixture(t, {}), "running-units.json");
  const calls = [];
  let asked = 0;
  let stop = false;
  const done = watchRunningUnits({
    file,
    pollMs: 5,
    stopped: () => {
      asked += 1;
      return stop;
    },
    upload: async (slot) => {
      calls.push([slot, existsSync(file) ? readFileSync(file, "utf8") : null]);
      await upload(calls.length, file);
    },
  });
  t.after(() => {
    stop = true;
  });
  return {
    file,
    calls,
    uploads: (count) => waitUntil(() => calls.length >= count, 5_000, `upload ${count}`),
    polls: async (count) => {
      const from = asked;
      await waitUntil(() => asked >= from + count, 5_000, `${count} more polls`);
    },
    end: () => {
      stop = true;
      return done;
    },
  };
}

test("4.47 · the watcher waits for the file, then uploads each new content once, to two slots in turn", { timeout: 30_000 }, async (t) => {
  const watch = await watched(t);
  await watch.polls(3);
  assert.deepEqual(watch.calls, []);

  replace(watch.file, "one");
  await watch.uploads(1);
  replace(watch.file, "one");
  await watch.polls(3);
  assert.deepEqual(watch.calls, [["a", "one"]]);

  replace(watch.file, "two");
  await watch.uploads(2);
  replace(watch.file, "three");
  await watch.uploads(3);
  await watch.polls(3);
  await watch.end();
  assert.deepEqual(watch.calls, [["a", "one"], ["b", "two"], ["a", "three"]]);
});

test("4.47 · a failed upload is tried again into the same slot with the latest content, and the watch goes on", { timeout: 30_000 }, async (t) => {
  const watch = await watched(t, {
    upload: (call, file) => {
      if (call === 2) replace(file, "two, newer");
      if (call === 2 || call === 3) throw new Error("the upload failed");
    },
  });
  replace(watch.file, "one");
  await watch.uploads(1);
  replace(watch.file, "two");
  await watch.uploads(4);
  await watch.polls(3);
  replace(watch.file, "three");
  await watch.uploads(5);
  await watch.polls(3);
  await watch.end();
  assert.deepEqual(watch.calls, [["a", "one"], ["b", "two"], ["b", "two, newer"], ["b", "two, newer"], ["a", "three"]]);
});

test("4.47 · one upload runs at a time, and content changed during it is uploaded after it, the latest only", { timeout: 30_000 }, async (t) => {
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  t.after(() => release());
  const watch = await watched(t, { upload: (call) => (call === 1 ? held : undefined) });
  replace(watch.file, "one");
  await watch.uploads(1);
  const alongside = await watched(t);
  replace(watch.file, "two");
  await alongside.polls(3);
  replace(watch.file, "three");
  await alongside.polls(3);
  await alongside.end();
  assert.deepEqual(watch.calls, [["a", "one"]]);
  release();
  await watch.uploads(2);
  await watch.polls(3);
  await watch.end();
  assert.deepEqual(watch.calls, [["a", "one"], ["b", "three"]]);
});

const UPLOADER = `const fs = require("node:fs");
const inputs = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith("INPUT_")));
const content = process.env.INPUT_PATH && fs.existsSync(process.env.INPUT_PATH) ? fs.readFileSync(process.env.INPUT_PATH, "utf8") : null;
const commandFiles = ["GITHUB_OUTPUT", "GITHUB_ENV", "GITHUB_PATH", "GITHUB_STATE", "GITHUB_STEP_SUMMARY"].filter((name) => name in process.env);
fs.appendFileSync(process.env.RECORD, JSON.stringify({ node: process.execPath, script: __filename, marker: process.env.MARKER, token: process.env.ACTIONS_RUNTIME_TOKEN, inputs, commandFiles, content }) + "\\n");
if (process.env.UPLOADER === "fails") process.exit(1);
if (process.env.UPLOADER === "hangs") setInterval(() => {}, 1000);
`;

function runnerActions(t) {
  const dist = "actions/upload-artifact/0123456789abcdef0123456789abcdef01234567/dist/upload/index.js";
  const root = fixture(t, { [`_actions/${dist}`]: UPLOADER });
  const actions = path.join(root, "_actions");
  const env = { ...process.env, RECORD: path.join(root, "RECORD"), MARKER: "passed on", ACTIONS_RUNTIME_TOKEN: "runtime-token" };
  for (const name of Object.keys(env)) if (name.startsWith("INPUT_")) delete env[name];
  return { root, actions, env, script: path.join(actions, dist), recorded: () => jsonLines(env.RECORD) };
}

test("4.47 · an upload runs the runner's upload-artifact script with this node, the environment and every input, and none of the starting step's inputs or command files", { timeout: 30_000 }, async (t) => {
  const { uploadRunningUnits } = await runningUnits();
  const { root, actions, env, script: uploader, recorded } = runnerActions(t);
  const file = path.join(root, "running-units.json");
  writeFileSync(file, "the units");

  const gone = path.join(root, "gone", "command-file");
  const startingStep = {
    INPUT_SCRIPT: "the step's script",
    "INPUT_GITHUB-TOKEN": "step-token",
    GITHUB_OUTPUT: gone,
    GITHUB_ENV: gone,
    GITHUB_PATH: gone,
    GITHUB_STATE: gone,
    GITHUB_STEP_SUMMARY: gone,
  };

  await uploadRunningUnits({ file, name: "running-units-Windows-1-shard-2-a", actions, env: { ...env, ...startingStep }, limitMs: 20_000 });

  const [ran, ...more] = recorded();
  assert.deepEqual(more, []);
  assert.equal(realpathSync(ran.script), realpathSync(uploader));
  assert.equal(realpathSync(ran.node), realpathSync(process.execPath));
  assert.equal(ran.marker, "passed on");
  assert.equal(ran.token, "runtime-token");
  assert.equal(ran.content, "the units");
  assert.deepEqual(ran.commandFiles, []);
  assert.deepEqual(ran.inputs, {
    INPUT_NAME: "running-units-Windows-1-shard-2-a",
    INPUT_PATH: file,
    "INPUT_IF-NO-FILES-FOUND": "warn",
    "INPUT_RETENTION-DAYS": "1",
    "INPUT_COMPRESSION-LEVEL": "6",
    INPUT_OVERWRITE: "true",
    "INPUT_INCLUDE-HIDDEN-FILES": "true",
    INPUT_ARCHIVE: "true",
  });
});

test("4.47 · an upload whose script exits with a failure is refused", { timeout: 30_000 }, async (t) => {
  const { uploadRunningUnits } = await runningUnits();
  const { root, actions, env, recorded } = runnerActions(t);
  await assert.rejects(Promise.resolve(uploadRunningUnits({ file: path.join(root, "f"), name: "n", actions, env: { ...env, UPLOADER: "fails" }, limitMs: 20_000 })));
  assert.equal(recorded().length, 1, "the script ran");
});

test("4.47 · an upload that overruns its bound is refused and its process killed", { timeout: 30_000 }, async (t) => {
  const { uploadRunningUnits } = await runningUnits();
  const { root, actions, env } = runnerActions(t);
  let child;
  t.after(() => child?.kill("SIGKILL"));
  const spawned = (...args) => (child = spawn(...args));
  await assert.rejects(Promise.resolve(uploadRunningUnits({ file: path.join(root, "f"), name: "n", actions, env: { ...env, UPLOADER: "hangs" }, spawn: spawned, limitMs: 300 })));
  assert.ok(child, "the script was started through the spawn given");
  await waitUntil(() => child.exitCode !== null || child.signalCode !== null, 5_000, "the overrunning upload to be killed");
});

test("4.47 · an upload given no limit is still bounded", { timeout: 30_000 }, async (t) => {
  const { uploadRunningUnits } = await runningUnits();
  const { root, actions, env, recorded } = runnerActions(t);
  let limit;
  const spawned = (command, args, options) => {
    limit = options.timeout;
    return spawn(command, args, options);
  };
  await uploadRunningUnits({ file: path.join(root, "f"), name: "n", actions, env, spawn: spawned });
  assert.equal(recorded().length, 1, "the script ran");
  assert.ok(limit > 0 && limit <= 5 * 60_000, `the upload was spawned with a timeout of ${limit} ms`);
});

test("4.47 · run as a script, the watcher uploads the file its environment names as the artifacts <name>-a and then <name>-b", { timeout: 60_000 }, async (t) => {
  const { root, actions, env, recorded } = runnerActions(t);
  const file = path.join(root, "running-units.json");
  const child = spawn(process.execPath, [script], {
    env: { ...env, RUNNING_UNITS_FILE: file, RUNNING_UNITS_NAME: "running-units-Windows-2-shard-3", RUNNING_UNITS_ACTIONS: actions },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const closed = new Promise((resolve) => child.once("close", resolve));
  t.after(() => {
    child.kill("SIGKILL");
    return closed;
  });
  const uploaded = (count) => waitUntil(() => {
    assert.equal(child.exitCode, null, `the watcher ended:\n${output}`);
    return recorded().length >= count;
  }, 20_000, `upload ${count}`);

  replace(file, "one");
  await uploaded(1);
  replace(file, "two");
  await uploaded(2);
  assert.deepEqual(recorded().map(({ inputs, content }) => [inputs.INPUT_NAME, inputs.INPUT_PATH, content]), [
    ["running-units-Windows-2-shard-3-a", file, "one"],
    ["running-units-Windows-2-shard-3-b", file, "two"],
  ]);
});
