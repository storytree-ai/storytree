import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdtemp, mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setTimeout as latency } from "node:timers/promises";
import { promisify } from "node:util";

import { PLUGIN_FOLDER } from "@storytree/claude-code-mod";
import { connect } from "@storytree/library";
import { planUsageStore, readingHistory } from "@storytree/plan-usage";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "@storytree/library/testing/pg";
import { markedProject } from "@storytree/project-and-caller/testing/pg";
import { claim, openActivityLog, readClaims, sessionsFrom } from "@storytree/session-management";
import { quietFor, removeTemp, waitUntil } from "@storytree/test-waits";
import { workRecords } from "@storytree/work-records";

import { bothAnswer, checkoutProject, CLAIM_REFUSED, endLane, installWorktree, laneScope, main, openLane, OUT_OF_MEMORY, refusals, runLane, sessionEnvironment, sessionName, SIGNALED, storytreeCommand } from "./runner.mjs";
import { force } from "./fixtures/force-engine.mjs";
import { APP, KEYS } from "./fixtures/github-app.mjs";
import { leaseOpener, newKey, queuedRuns, storytreeHomeOnTestLibrary, ticketsOf, unreachableLeases } from "./fixtures/leases.mjs";
import { NO_ROOM, NO_ROOM_TEXT, readingWith, ROOMY, ROOMY_TEXT, TWO_ROOM } from "./fixtures/readings.mjs";
import { GH_WRAPPER } from "./github-app.mjs";
import { openedBrief } from "./lane-session.mjs";
import { reserveCap } from "./command.mjs";
import { FACTORY } from "./pool-config.mjs";
import * as poolConfig from "./pool-config.mjs";
import { poolRules, runningLanes } from "./queue.mjs";
import { readTestLine } from "./test-line.mjs";

const exec = promisify(execFile);
const start = Date.parse("2026-10-06T00:00:00Z");
const command = (script) => [process.execPath, "-e", script, "--"];
const capOwnSwap = () => "{ const fs = require('node:fs'); fs.writeFileSync('/sys/fs/cgroup' + /^0::(.*)$/m.exec(fs.readFileSync('/proc/self/cgroup', 'utf8'))[1] + '/memory.swap.max', '256M'); }";
const receipt = `console.log(JSON.stringify({args:process.argv.slice(1),cwd:process.cwd(),token:process.env.CLAUDE_CODE_OAUTH_TOKEN,keys:['OPENAI_API_KEY','CODEX_API_KEY','CODEX_ACCESS_TOKEN','ANTHROPIC_API_KEY'].filter(k=>process.env[k]),stdin:require('node:fs').readFileSync(0,'utf8')})); console.error('engine stderr');`;

async function lane(t) {
  const home = await mkdtemp(join(tmpdir(), "lane-runner-"));
  t.after(() => removeTemp(home));
  const lanesDir = join(home, "lanes"), cwd = join(home, "worktree");
  await mkdir(lanesDir); await mkdir(cwd); await mkdir(join(home, ".storytree"));
  await writeFile(join(home, ".storytree", "secrets.json"), JSON.stringify({ CLAUDE_CODE_OAUTH_TOKEN: "test-login" }));
  await writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify({ engines: { codex: { model: "codex-model" }, claude: { model: "claude-model" }, kimi: { active: true } },
    identity: { name: "Lane Owner", email: "owner@example.com" }, machineOnly: true }));
  const brief = join(home, "brief.md"), log = join(lanesDir, "lane.log"), err = join(lanesDir, "lane.err");
  await writeFile(brief, "Build this increment. Preserve `literal` $text and \"quotes\".\n");
  const lines = [];
  const { CLAUDE_CODE_ENABLE_FUNCTION_HOOKS: _hooks, STORYTREE_SESSION_FILE: _file, INVOCATION_ID: _unit, STORYTREE_GITHUB_AS: _as, AGENT_POOL_CONFIG: _pool, KIMI_API_KEY: _kimi, ...shell } = process.env;
  const inherited = Object.fromEntries(Object.entries(shell)
    .filter(([name]) => !/^(GIT_CONFIG_(COUNT|PARAMETERS|KEY_\d+|VALUE_\d+)|GIT_AUTHOR_\w+|GIT_COMMITTER_\w+)$/.test(name))
    .map(([name, value]) => name.toUpperCase() === "PATH"
      ? [name, value.split(delimiter).filter((entry) => !/[\\/]micks-agent-runner[\\/]box[\\/]gh[\\/]?$/.test(entry)).join(delimiter)]
      : [name, value]));
  return { home, lanesDir, cwd, brief, log, err, addDirs: [join(home, "directory with spaces"), "another"],
    env: { ...inherited, LANES_DIR: lanesDir, CODEX_STOP_AT: "95", FAST_FAIL_S: "120", CLAUDE_CODE_OAUTH_TOKEN: "", OPENAI_API_KEY: "test-api", CODEX_API_KEY: "test-api", CODEX_ACCESS_TOKEN: "test-api", ANTHROPIC_API_KEY: "test-api" },
    commands: { codex: command(receipt), claude: command(receipt) }, now: () => start, say: (line) => lines.push(line), lines, failed: async () => [], exited: async () => {},
    fetch: async () => new Response("model list unavailable in test", { status: 503 }),
    count: async () => 0, reading: async () => ROOMY, leases: leaseOpener(t), slotKey: newKey(),
    pulls: async () => [], git: async () => "", handover: async () => {} };
}

function pastTextsParagraph(brief, folder) {
  const end = brief.indexOf("\n\n");
  assert.ok(end > 0 && brief.slice(0, end).includes(folder), `the brief opens with one paragraph naming ${folder}:\n${brief}`);
  return brief.slice(end + 2);
}

test("1.6 · foreground engines receive the exact brief, model, directories and login environment in the current folder", async (t) => {
  const options = await lane(t);
  for (const engine of ["codex", "claude"]) {
    await force(options, engine);
    assert.equal(await runLane(options), 0);
    const result = JSON.parse(await readFile(options.log, "utf8"));
    const adds = options.addDirs.flatMap((path) => ["--add-dir", path]);
    const brief = await readFile(options.brief, "utf8");
    const [verb, sent, ...rest] = result.args;
    assert.deepEqual([verb, pastTextsParagraph(sent, join(options.lanesDir, "lane.texts")), ...rest], engine === "codex"
      ? ["exec", brief, "--model", "codex-model", "--sandbox", "danger-full-access", "--dangerously-bypass-hook-trust", ...adds, "--json"]
      : ["-p", brief, "--model", "claude-model", "--permission-mode", "bypassPermissions", ...adds, "--plugin-dir", PLUGIN_FOLDER, "--output-format", "stream-json", "--verbose"]);
    assert.equal(await realpath(result.cwd), await realpath(options.cwd));
    assert.equal(result.token, "test-login");
    assert.deepEqual(result.keys, []); assert.equal(result.stdin, "");
    assert.equal(await readFile(options.err, "utf8"), "engine stderr\n");
    assert.match(options.lines.at(-2), new RegExp(`^2026-10-06T00:00:00Z engine ${engine} forced by `));
    assert.equal(options.lines.at(-1), `2026-10-06T00:00:00Z engine ${engine} exit 0`);
  }
  options.env.CLAUDE_CODE_OAUTH_TOKEN = "existing-login";
  await rm(join(options.home, ".storytree", "secrets.json"));
  assert.equal(await runLane(options), 0);
  const result = JSON.parse(await readFile(options.log, "utf8"));
  assert.equal(result.token, "existing-login");
  assert.equal(options.env.OPENAI_API_KEY, "test-api", "the caller's environment is not mutated");
});

test("1.14 · A Claude lane loads the Claude Code mod from its plugin folder with function hooks turned on; a Codex lane is given neither", async (t) => {
  const options = await lane(t);
  Object.assign(options.env, { CLAUDE_CODE_ENABLE_FUNCTION_HOOKS: "1", CLAUDE_CODE_PLUGIN_DIRS: "/parent/plugin", STORYTREE_SESSION_FILE: "/parent.session" });
  const told = `console.log(JSON.stringify({args:process.argv.slice(1),hooks:process.env.CLAUDE_CODE_ENABLE_FUNCTION_HOOKS??null,plugins:process.env.CLAUDE_CODE_PLUGIN_DIRS??null,file:process.env.STORYTREE_SESSION_FILE??null}));`;
  options.commands = { codex: command(told), claude: command(told) };
  const ran = {};
  for (const engine of ["codex", "claude"]) {
    await force(options, engine);
    assert.equal(await runLane(options), 0);
    ran[engine] = JSON.parse(await readFile(options.log, "utf8"));
  }
  const folder = ran.claude.args[ran.claude.args.indexOf("--plugin-dir") + 1];
  assert.equal(JSON.parse(await readFile(join(folder, ".claude-plugin", "plugin.json"), "utf8")).name, "storytree", "the folder is the mod's");
  assert.equal(ran.claude.hooks, "1");
  assert.equal(ran.codex.args.includes("--plugin-dir"), false);
  assert.equal(ran.codex.hooks, null);
  assert.equal(ran.codex.plugins, null);
  assert.equal(ran.codex.file, null);
});

test("1.7 · a Codex limit stop hands over once, preserving the original brief and separate logs", async (t) => {
  const options = await lane(t);
  options.env.FAST_FAIL_S = "0";
  options.commands.codex = command(`console.log(JSON.stringify({type:'turn.failed',error:{message:'usage limit'}}));process.exitCode=1;`);
  options.commands.claude = command(receipt + `console.error('usage limit');process.exitCode=9;`);
  assert.equal(await runLane(options), 9);
  const original = await readFile(options.brief, "utf8");
  const handover = await readFile(join(options.lanesDir, "lane.claude-brief.md"), "utf8");
  assert.ok(handover.endsWith(original));
  assert.match(handover, /git worktree list/); assert.match(handover, /gh pr list --head <branch> --state all/);
  assert.match(handover, /idle.*claiming it again/); assert.match(handover, /never build without the claim/);
  assert.equal(JSON.parse(await readFile(join(options.lanesDir, "lane.claude.log"), "utf8")).args[1], handover);
  assert.match(await readFile(join(options.lanesDir, "lane.claude.err"), "utf8"), /usage limit/);
  assert.equal(JSON.parse(await readFile(options.log, "utf8")).type, "turn.failed");
  assert.equal(Number(await readFile(join(options.lanesDir, "codex-exhausted-until"), "utf8")), start / 1000 + 3600);
  assert.equal(options.lines.filter((line) => line.includes("engine claude")).length, 2);
  assert.equal(options.lines.at(-1), "2026-10-06T00:00:00Z engine claude exit 9");
});

test("1.7 · a completed or externally stopped Codex turn is not handed over, even with a spent reading", async (t) => {
  const options = await lane(t);
  await force(options, "codex");
  const day = join(options.home, ".codex", "sessions", "2026", "10", "06");
  await mkdir(day, { recursive: true });
  await writeFile(join(day, "rollout-lane.jsonl"), JSON.stringify({ timestamp: new Date(start).toISOString(), payload: { type: "token_count", rate_limits: { primary: { used_percent: 100, resets_at: start / 1000 + 500 } } } }));
  for (const type of ["turn.completed", "turn.started"]) {
    options.commands.codex = command(`console.log(JSON.stringify({type:${JSON.stringify(type)}}));`);
    assert.equal(await runLane(options), 0);
    await assert.rejects(readFile(join(options.lanesDir, "lane.claude.log")), { code: "ENOENT" });
  }
});

test("1.8 · a lane stopped by a signal to its runner exits its own code, not 75, so its queue keeps it, and is not handed over", async (t) => {
  const options = await lane(t);
  options.env.FAST_FAIL_S = "0";
  await force(options, "codex");
  options.commands.codex = command("console.log('started'); setTimeout(() => {}, 60_000);");
  const running = runLane(options);
  await waitUntil(async () => (await readFile(options.log, "utf8").catch(() => "")).includes("started"), 10_000, "the engine to say it started");
  process.emit("SIGTERM", "SIGTERM");
  assert.equal(await running, SIGNALED);
  assert.notEqual(SIGNALED, 75, "75 means an engine failing at once");
  assert.match(options.lines.at(-1), new RegExp(`stopped by a signal: exit ${SIGNALED} so the runner keeps this lane queued$`));
  await assert.rejects(readFile(join(options.lanesDir, "lane.claude.log")), { code: "ENOENT" });
});

test("1.8 · the last engine's failure is 75 only before FAST_FAIL_S, defaulting to 120 seconds", async (t) => {
  const options = await lane(t);
  for (const [exit, seconds, threshold, expected] of [[0, 0, undefined, 0], [2, 119, undefined, 75], [2, 120, undefined, 2], [2, 4, "5", 75], [2, 5, "5", 2], [2, 0, "0", 2]]) {
    let clock = start;
    options.now = () => clock;
    options.say = (line) => { if (line.includes(" exit ")) clock += seconds * 1000; };
    if (threshold === undefined) delete options.env.FAST_FAIL_S;
    else options.env.FAST_FAIL_S = threshold;
    options.commands.codex = command(`process.exitCode=${exit};`);
    assert.equal(await runLane(options), expected);
  }
  options.env.FAST_FAIL_S = "120";
  options.commands.codex = [join(options.home, "missing-engine")];
  options.now = () => start;
  assert.equal(await runLane(options), 75);
  assert.match(await readFile(options.err, "utf8"), /ENOENT/);
});

test("1.8 · the fast-failure timer restarts for Claude after a long Codex run", async (t) => {
  const options = await lane(t);
  let clock = start;
  options.now = () => clock;
  options.say = (line) => {
    if (line.includes("engine codex exit")) clock += 600_000;
    if (line.includes("engine claude exit")) clock += 1_000;
  };
  options.commands.codex = command(`console.error('usage limit');process.exitCode=1;`);
  options.commands.claude = command("process.exitCode=2;");
  assert.equal(await runLane(options), 75);
});

test("1.9 · status shows both windows, reset, reached and credits, override and marker, and the next engine", async (t) => {
  const options = await lane(t);
  const day = join(options.home, ".codex", "sessions", "2026", "10", "06");
  await mkdir(day, { recursive: true });
  await writeFile(join(day, "rollout-test.jsonl"), JSON.stringify({ timestamp: new Date(start).toISOString(), payload: { type: "token_count", rate_limits: {
    primary: { used_percent: 40, window_minutes: 300, resets_at: start / 1000 + 300 },
    secondary: { used_percent: 95, window_minutes: 10080, resets_at: start / 1000 + 7200 },
    rate_limit_reached_type: "weekly", credits: { balance: 123, has_credits: true },
  } } }));
  assert.equal(await main(["status"], options), 0);
  const status = options.lines.join("\n");
  for (const fragment of ["override: none (automatic)", "exhausted marker: none", "primary 40%", "300 min", "secondary 95%", "10080 min", "2026-10-06T02:00Z", "weekly", "123", "next lane: claude", "switch at 95%"]) assert.ok(status.includes(fragment), fragment);
  await force(options, "codex");
  await writeFile(join(options.lanesDir, "codex-exhausted-until"), String(start / 1000 + 3600));
  options.lines.length = 0;
  await main(["status"], options);
  assert.match(options.lines.join("\n"), /exhausted marker: until 2026-10-06T01:00Z/);
  assert.match(options.lines.join("\n"), /next lane: codex \(forced by/);
});

test("22.8 · status names the override from the pool file and the pool file it comes from, a lane starts on it, and a bare engine-override file forces nothing", async (t) => {
  const options = await lane(t);
  const pool = join(options.home, ".storytree", "agent-pool.json");
  await writeFile(join(options.lanesDir, "engine-override"), "claude");
  assert.equal(await main(["status"], options), 0);
  assert.ok(options.lines.includes("override: none (automatic)"), options.lines.join("\n"));
  assert.ok(options.lines.every((line) => !line.includes("forced by")), options.lines.join("\n"));
  options.lines.length = 0;
  assert.equal(await runLane(options), 0);
  assert.equal(options.lines.at(-2), "2026-10-06T00:00:00Z engine codex no Codex allowance reading yet", "a bare file does not force the lane");

  await force(options, "claude");
  options.lines.length = 0;
  assert.equal(await main(["status"], options), 0);
  const line = options.lines.find((one) => one.startsWith("override:"));
  assert.match(line, /^override: claude\b/);
  assert.ok(line.includes(pool), `the line names the pool file ${pool}: ${line}`);
  assert.match(options.lines.join("\n"), /next lane: claude \(forced by engines\.override in /);
  options.lines.length = 0;
  assert.equal(await runLane(options), 0);
  assert.equal(options.lines.at(-2), `2026-10-06T00:00:00Z engine claude forced by engines.override in ${pool}`);
});

test("1.6 · the command front door runs a brief, refuses empty input and supports status without starting an engine", async (t) => {
  const options = await lane(t);
  assert.equal(await main(["run", options.brief, options.log, options.err, ...options.addDirs], options), 0);
  assert.equal(await main(["run"], options), 2);
  assert.equal(await main(["unknown"], options), 2);
  await writeFile(options.brief, "");
  assert.equal(await main(["run", options.brief, options.log, options.err], options), 75, "a lane that cannot start stays queued");
  const runner = fileURLToPath(new URL("./runner.mjs", import.meta.url));
  const result = await exec(process.execPath, [runner, "status"], { cwd: options.cwd, env: { ...options.env, HOME: options.home, USERPROFILE: options.home } });
  assert.match(result.stdout, /latest reading: none/);
  assert.match(result.stdout, /next lane: codex/);
});

test("30.1 · a lane started from the command line waits while the box's engines are at a hand pin, and picks and starts its engine only once one ends", async (t) => {
  const options = await lane(t);
  await writeFile(join(options.lanesDir, "night-max-lanes"), "2\n");
  await force(options, "codex");
  const running = [2, 2, 1];
  const slept = [];
  options.count = async () => running.shift();
  options.sleep = async (ms) => {
    slept.push(ms);
    await assert.rejects(readFile(options.log, "utf8"), { code: "ENOENT" }, "no engine starts while the hand pin is full");
  };
  assert.equal(await main(["run", options.brief, options.log, options.err], options), 0);
  assert.deepEqual(slept, [60_000, 60_000]);
  assert.deepEqual(running, []);
  assert.equal(options.lines.filter((line) => line.includes(`waiting for room (2 engines running; ${ROOMY_TEXT}) before starting an engine`)).length, 1, "said once");
  assert.equal(JSON.parse(await readFile(options.log, "utf8")).args[0], "exec", "the engine ran once a slot freed");
  assert.deepEqual(await ticketsOf(options.leases, options.slotKey), [], "no reservation is left once the lane ends");
});

test("26.3 · a lane started from the command line holds its reserved room only until its engine is up, while the process table counts it", async (t) => {
  const options = await lane(t);
  await force(options, "codex");
  const up = join(options.home, "engine-up"), checked = join(options.home, "slot-checked");
  options.commands.codex = command(`const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(up)},'');
    const until=Date.now()+8000;(function look(){if(!fs.existsSync(${JSON.stringify(checked)})&&Date.now()<until)return setTimeout(look,50);console.log(JSON.stringify({checked:fs.existsSync(${JSON.stringify(checked)})}));})();`);
  const ran = main(["run", options.brief, options.log, options.err], options);
  await waitUntil(() => existsSync(up), 10_000, "the engine running");
  await waitUntil(async () => (await ticketsOf(options.leases, options.slotKey)).length === 0, 10_000, "the slot released while the engine runs");
  await writeFile(checked, "");
  assert.equal(await ran, 0);
  assert.equal(JSON.parse(await readFile(options.log, "utf8")).checked, true, "the engine was still running when its slot was found released");
});

test("26.4 · a lane started from the command line with the library out of reach exits 75 saying so, and starts no engine", async (t) => {
  const options = await lane(t);
  await force(options, "codex");
  options.leases = unreachableLeases;
  assert.equal(await main(["run", options.brief, options.log, options.err], options), 75);
  assert.ok(options.lines.some((line) => /^lane runner: The library cannot be reached/.test(line)), options.lines.join("\n"));
  await assert.rejects(readFile(options.log, "utf8"), { code: "ENOENT" }, "no engine started");
});

test("26.5 · a lane started from the command line waiting at a hand pin starts when night-max-lanes is raised, though no engine ended", async (t) => {
  const options = await lane(t);
  await writeFile(join(options.lanesDir, "night-max-lanes"), "2\n");
  await force(options, "codex");
  options.count = async () => 2;
  let slept = 0;
  options.sleep = async () => {
    slept += 1;
    await assert.rejects(readFile(options.log, "utf8"), { code: "ENOENT" }, "no engine starts while the hand pin is full");
    if (slept === 2) await writeFile(join(options.lanesDir, "night-max-lanes"), "3\n");
  };
  assert.equal(await main(["run", options.brief, options.log, options.err], options), 0);
  assert.equal(slept, 2);
  assert.equal(JSON.parse(await readFile(options.log, "utf8")).args[0], "exec");
});

test("26.7 · a session manager run takes no engine slot: `run --manager` starts its engine at once while the box has no room, and takes no ticket", async (t) => {
  const options = await lane(t);
  await writeFile(join(options.lanesDir, "night-max-lanes"), "2\n");
  await writeFile(join(options.lanesDir, "engine-override"), "codex");
  options.count = async () => 2;
  options.reading = async () => NO_ROOM;
  options.sleep = async () => { assert.fail("a session manager run never waits for room"); };
  const up = join(options.home, "engine-up"), checked = join(options.home, "slot-checked");
  options.commands.codex = command(`const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(up)},'');
    const until=Date.now()+8000;(function look(){if(!fs.existsSync(${JSON.stringify(checked)})&&Date.now()<until)return setTimeout(look,50);console.log(JSON.stringify({args:process.argv.slice(1)}));})();`);
  const ran = main(["run", "--manager", options.brief, options.log, options.err], options);
  await waitUntil(() => existsSync(up), 10_000, "the engine running");
  assert.deepEqual(await ticketsOf(options.leases, options.slotKey), [], "no ticket is held while the manager's engine runs");
  await writeFile(checked, "");
  assert.equal(await ran, 0);
  assert.equal(JSON.parse(await readFile(options.log, "utf8")).args[0], "exec", "the engine ran");
  assert.equal(options.lines.filter((line) => /waiting for room/.test(line)).length, 0, "no waiting line");
});
test("26.5 · a lane started from the command line waiting for room starts when the box's headroom grows, though no engine ended", async (t) => {
  const options = await lane(t);
  await force(options, "codex");
  let reading = NO_ROOM, slept = 0;
  options.count = async () => 3;
  options.reading = async () => reading;
  options.sleep = async () => {
    slept += 1;
    await assert.rejects(readFile(options.log, "utf8"), { code: "ENOENT" }, "no engine starts while the box has no room");
    if (slept === 2) reading = TWO_ROOM;
  };
  assert.equal(await main(["run", options.brief, options.log, options.err], options), 0);
  assert.equal(slept, 2);
  assert.equal(JSON.parse(await readFile(options.log, "utf8")).args[0], "exec", "the room that opened started it, with its three engines still running");
});

test("30.1 · a lane started from the command line starts at once whatever the engines already running while headroom lasts: no count bounds it", async (t) => {
  const options = await lane(t);
  await force(options, "codex");
  options.count = async () => 1000;
  options.reading = async () => TWO_ROOM;
  options.sleep = async () => { assert.fail("the box has room for two more: it never waits"); };
  assert.equal(await main(["run", options.brief, options.log, options.err], options), 0, options.lines.join("\n"));
  assert.equal(JSON.parse(await readFile(options.log, "utf8")).args[0], "exec");
  assert.equal(options.lines.filter((line) => /waiting/.test(line)).length, 0);
});

test("30.2 · command-line starters are let in while the room, less one share for each starter let in and not yet counted, stays above zero; the reserve is the pool configuration's", async (t) => {
  const options = await lane(t);
  const lines = [];
  let engines = 0;
  const reading = async () => readingWith({ cores: 12, load: 5 + 2 * engines, freeGiB: 10 });
  const gates = [];
  const wake = () => gates.splice(0).forEach((go) => go());
  const reserve = (key, extra = {}) => reserveCap({ home: options.home, env: options.env, leases: options.leases, slotKey: key, brief: options.brief, count: async () => engines, reading, say: (line) => lines.push(line),
    sleep: () => assert.fail("let in at once"), ...extra });
  const waiting = (key) => reserve(key, { sleep: () => new Promise((go) => gates.push(go)) });

  const key = newKey();
  const first = await reserve(key), second = await reserve(key);
  let thirdIn;
  const third = waiting(key).then((slot) => { thirdIn = slot; return slot; });
  await waitUntil(() => gates.length === 1, 10_000, "the third starter waiting");
  assert.equal(thirdIn, undefined, "7 cores free less the reserve's 2 is room for two: two are in, the third waits");
  engines = 2;
  await first.release();
  await second.release();
  wake();
  await waitUntil(() => gates.length === 1, 10_000, "the third starter looked again and waited");
  assert.equal(thirdIn, undefined, "both engines are up and counted, and their load leaves no room");
  engines = 1;
  wake();
  await (await third).release();
  assert.equal(lines.filter((line) => /waiting/.test(line)).length, 1, `said once: ${lines.join(" | ")}`);

  const file = join(options.home, ".storytree", "agent-pool.json");
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), reserve: { cores: 5 } }));
  engines = 0;
  const wide = newKey();
  const only = await reserve(wide);
  let nextIn;
  const next = waiting(wide).then((slot) => { nextIn = slot; return slot; });
  await waitUntil(() => gates.length === 1, 10_000, "the second starter waiting");
  assert.equal(nextIn, undefined, "a reserve of 5 cores leaves 2 of the 7 free: room for one, which the first took");
  await only.release();
  wake();
  await (await next).release();
});

test("30.3 · a lane started from the command line held for headroom says once that it waits for room, naming the engines running and the box's reading, and nothing more until it starts", async (t) => {
  const options = await lane(t);
  await force(options, "codex");
  let reading = NO_ROOM, slept = 0;
  options.count = async () => 3;
  options.reading = async () => reading;
  options.sleep = async () => { slept += 1; if (slept === 3) reading = TWO_ROOM; };
  assert.equal(await main(["run", options.brief, options.log, options.err], options), 0);
  assert.equal(slept, 3, "it looked three times");
  const waiting = options.lines.filter((line) => /waiting/.test(line));
  assert.equal(waiting.length, 1, `said once: ${options.lines.join(" | ")}`);
  assert.ok(waiting[0].includes(`waiting for room (3 engines running; ${NO_ROOM_TEXT}) before starting an engine`), waiting[0]);
});

test("26.6 · a lane started from the command line waiting for room holds a slot ticket whose reason names the brief file it starts", async (t) => {
  const options = await lane(t);
  await writeFile(join(options.lanesDir, "night-max-lanes"), "2\n");
  await writeFile(join(options.lanesDir, "engine-override"), "codex");
  const brief = join(options.home, "prep-2026-12-03-20-1.brief.md");
  await writeFile(brief, "Build this increment.\n");
  options.count = async () => 2;
  const reasons = [];
  options.sleep = async () => {
    const { db, close } = await options.leases();
    try { reasons.push(...(await db.query("SELECT reason FROM lease_tickets WHERE key = $1 ORDER BY ticket", [options.slotKey])).rows.map((row) => row.reason)); }
    finally { await close(); }
    await writeFile(join(options.lanesDir, "night-max-lanes"), "3\n");
  };
  assert.equal(await main(["run", brief, options.log, options.err], options), 0);
  assert.deepEqual(reasons, ["a lane started from the command line: prep-2026-12-03-20-1.brief.md"]);
});

test("1.10 · a lane whose newest reading is stale and spent runs one Codex probe for a fresh reading, then picks from it", async (t) => {
  const options = await lane(t);
  const day = join(options.home, ".codex", "sessions", "2026", "10", "06");
  await mkdir(day, { recursive: true });
  const event = (at, used) => JSON.stringify({ timestamp: new Date(at).toISOString(), payload: { rate_limits: { secondary: { used_percent: used, window_minutes: 10080, resets_at: start / 1000 + 86400 } } } });
  await writeFile(join(day, "rollout-old.jsonl"), event(start - 3 * 3_600_000, 97));
  const fresh = join(day, "rollout-fresh.jsonl"), hooks = join(options.home, "probe-hooks");
  options.env.CLAUDE_CODE_ENABLE_FUNCTION_HOOKS = "1";
  options.commands.codex = command(`const fs=require('node:fs'); if (process.argv.some(a=>a.startsWith('Reply with the single word OK.'))) { fs.writeFileSync(${JSON.stringify(fresh)}, ${JSON.stringify(event(start, 1))}); fs.writeFileSync(${JSON.stringify(hooks)}, String(process.env.CLAUDE_CODE_ENABLE_FUNCTION_HOOKS ?? null)); } else console.log('lane ran');`);
  options.commands.claude = command("process.exit(9)");
  assert.equal(await runLane(options), 0);
  assert.match(options.lines[0], /engine codex Codex weekly allowance 1% used, resets .* \(refreshed a reading 3h old\)$/);
  assert.equal((await readFile(options.log, "utf8")).trim(), "lane ran");
  await assert.doesNotReject(readFile(options.log.replace(/\.log$/, ".probe.log")));
  assert.equal(await readFile(hooks, "utf8"), "null", "the probe is a Codex run, so it is given no Claude Code function hooks either");
  options.lines.length = 0;
  await main(["status"], options);
  assert.doesNotMatch(options.lines.join("\n"), /over an hour old/, "a fresh Codex reading needs no refresh");
  await writeFile(fresh, event(start - 2 * 3_600_000, 98));
  options.lines.length = 0;
  await main(["status"], options);
  assert.match(options.lines.at(-1), /next lane: claude .*the next lane takes a fresh one first$/);
});

test("1.11 · a lane that exits 0 having left no report or push is resumed once, then its claims are released and residue written", async (t) => {
  const options = await lane(t);
  const session = "1aeed14e-4eef-44a7-a5a0-55f748d0a4b5";
  const runs = join(options.home, "runs");
  options.commands.claude = command(`const fs=require('node:fs'); fs.appendFileSync(${JSON.stringify(runs)}, JSON.stringify(process.argv.slice(1))+'\\n');`
    + ` console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)}}));`
    + ` if (process.env.WRITE_REPORT && process.argv.includes('--resume')) fs.writeFileSync(${JSON.stringify(join(options.lanesDir, "pool-increment_abc.report.md"))}, 'done');`);
  await force(options, "claude");
  const told = [];
  options.increment = "increment_abc";
  options.heads = async () => ({ "claude/increment-abc-old": "1111" });
  options.storytree = async (args) => {
    told.push(args);
    if (args[0] === "noticeboard") return `2 claims now:\n  - increment increment_abc  Claude Code ${session} (idle, on claude/increment-abc-x), since 2026-10-06T00:00:00Z: build\n  - capability capability_other  Claude Code someone-else (live), since 2026-10-06T00:00:00Z: other\n`;
    if (args[0] === "library") return "The breakdown.";
    return "";
  };
  const calls = async () => (await readFile(runs, "utf8")).trim().split("\n").map((line) => JSON.parse(line));

  assert.equal(await runLane(options), 1, "a lane that left nothing twice is not counted done");
  const [first, second] = await calls();
  assert.equal(pastTextsParagraph(first[1], join(options.lanesDir, "lane.texts")), await readFile(options.brief, "utf8"));
  assert.equal(second[0], "-p"); assert.match(second[1], /ended your turn while your work was unfinished: continue/);
  assert.deepEqual(second.slice(2, 4), ["--resume", session]);
  assert.deepEqual(told.find((args) => args[1] === "release"), ["workspace", "release", "increment_abc", "--holder", session, "--reason", told.find((args) => args[1] === "release")[6]]);
  assert.equal(told.filter((args) => args[1] === "release").length, 1, "only the lane's own claims are released");
  const edit = told.find((args) => args[0] === "arc");
  assert.deepEqual(edit.slice(0, 4), ["arc", "increment", "edit", "increment_abc"]);
  assert.match(edit[5], /^The breakdown\.\n\nResidue \(lane runner, 2026-10-06\): .*no report.*twice/s);
  assert.match(edit[5], new RegExp(options.log.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")));

  await rm(runs); told.length = 0;
  options.env.WRITE_REPORT = "1";
  assert.equal(await runLane(options), 0, "a resumed lane that then writes its report is done");
  assert.equal((await calls()).length, 2);
  assert.ok(!told.some((args) => args[0] === "arc"), "and leaves no residue");
  assert.deepEqual(told.filter((args) => args[1] === "release").map((args) => args.slice(0, 5)), [["workspace", "release", "increment_abc", "--holder", session]],
    "and releases its session's claims at its end (1.30)");

  await rm(runs);
  delete options.env.WRITE_REPORT;
  let pushed = false;
  options.heads = async () => (pushed = !pushed) ? { "claude/increment-abc-old": "1111" } : { "claude/increment-abc-old": "1111", "claude/increment-abc-new": "2222" };
  assert.equal(await runLane(options), 0, "a lane that pushed a branch for its increment is done at once");
  assert.equal((await calls()).length, 1);
  assert.ok(!told.some((args) => args[0] === "arc"), "and leaves no residue");
});

test("1.16 · A Claude lane is told a file beside its log to write its session id in; the runner resumes the session that file names, and searches the log only when the file is absent", async (t) => {
  const options = await lane(t);
  const runs = join(options.home, "runs");
  options.commands.claude = command(`const fs=require('node:fs'); fs.appendFileSync(${JSON.stringify(runs)}, JSON.stringify({args:process.argv.slice(1),file:process.env.STORYTREE_SESSION_FILE??null})+'\\n');`
    + ` if (process.env.STORYTREE_SESSION_FILE && !process.env.NO_FILE) fs.writeFileSync(process.env.STORYTREE_SESSION_FILE, 'from-the-mod\\n');`
    + ` console.log(JSON.stringify({type:'system',subtype:'init',session_id:'from-the-log'}));`);
  await force(options, "claude");
  options.increment = "increment_abc";
  options.heads = async () => ({});
  options.storytree = async () => "";
  const calls = async () => (await readFile(runs, "utf8")).trim().split("\n").map((line) => JSON.parse(line));

  assert.equal(await runLane(options), 1);
  const [first, second] = await calls();
  assert.equal(first.file, join(options.lanesDir, "lane.session"), "the file is the log's, beside it");
  assert.deepEqual(second.args.slice(2, 4), ["--resume", "from-the-mod"], "the mod's own word wins over the log");

  await rm(runs);
  await rm(join(options.lanesDir, "lane.session"));
  options.env.NO_FILE = "1";
  assert.equal(await runLane(options), 1);
  assert.deepEqual((await calls())[1].args.slice(2, 4), ["--resume", "from-the-log"], "without the file, the log's first session id");

  await rm(runs);
  await force(options, "codex");
  options.commands.codex = command(`require('node:fs').appendFileSync(${JSON.stringify(runs)}, JSON.stringify({file:process.env.STORYTREE_SESSION_FILE??null})+'\\n');`);
  await runLane(options);
  assert.equal((await calls())[0].file, null, "a Codex lane is told no file");
});

test("1.12 · each engine runs the model the pool's configuration names, and its own default when it names none", async (t) => {
  const options = await lane(t);
  const config = join(options.home, "agent-pool.json");
  options.env.AGENT_POOL_CONFIG = config;
  for (const [engines, models] of [[{ codex: { model: "codex-x" }, claude: { model: "claude-y" } }, { codex: ["--model", "codex-x"], claude: ["--model", "claude-y"] }],
    [{}, { codex: [], claude: [] }]]) {
    await writeFile(config, JSON.stringify({ lanes: options.lanesDir, engines, machineOnly: true }));
    for (const engine of ["codex", "claude"]) {
      await force(options, engine);
      assert.equal(await runLane(options), 0);
      const { args } = JSON.parse(await readFile(options.log, "utf8"));
      const at = args.indexOf("--model");
      assert.deepEqual(at < 0 ? [] : args.slice(at, at + 2), models[engine], `${engine}: ${args.join(" ")}`);
    }
  }
});

function fakeRecoveryGit(roots) {
  const calls = [];
  const git = async (args, folder) => {
    const key = args.join(" ");
    calls.push({ key, folder });
    if (key === "worktree list --porcelain") {
      const root = roots.find((one) => one.root === folder);
      assert.ok(root, `worktree discovery is rooted at ${folder}`);
      return `worktree ${root.root}\nHEAD ${"1".repeat(40)}\nbranch refs/heads/main\n\nworktree ${root.worktree}\nHEAD ${"2".repeat(40)}\nbranch refs/heads/${root.branch}\n\n`;
    }
    const worktree = roots.find((one) => one.worktree === folder);
    assert.ok(worktree, `git ${key} reads a discovered worktree, not ${folder}`);
    if (key === "status --porcelain") return worktree.status;
    if (["rev-list --count HEAD --not --remotes", `rev-list --count refs/heads/${worktree.branch} --not --remotes`].includes(key)) return `${worktree.unpushed}\n`;
    throw new Error(`unexpected git ${key} in ${folder}`);
  };
  return { calls, git };
}

function residueFor(residue, path, paths) {
  const at = residue.indexOf(path);
  assert.ok(at >= 0, `${path} is named exactly: ${residue}`);
  const later = paths.map((one) => residue.indexOf(one)).filter((index) => index > at);
  return residue.slice(at, later.length ? Math.min(...later) : undefined);
}

async function factoryCloneAt(folder) {
  await mkdir(join(folder, ".git"), { recursive: true });
  return folder;
}

const rootsListed = (git) => git.calls.filter((one) => one.key === "worktree list --porcelain").map((one) => one.folder);

test("1.17 · a lane that ends by its engine's own exit with no report or push is recorded failed; at the third, residue names each failure; a report, a push, a signal, a fast failure or a refused claim is no failure", async (t) => {
  const options = await lane(t);
  const session = "5b0c3c1e-0000-4000-8000-00000000abcd";
  options.commands.claude = command(`console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)}})); process.exitCode=Number(process.env.EXIT ?? 0);`);
  await force(options, "claude");
  options.increment = "increment_abc";
  let heads = {};
  options.heads = async () => heads;
  const told = [];
  options.storytree = async (args) => { told.push(args); return args[0] === "library" ? "The breakdown." : ""; };
  const recorded = [];
  let earlier = [];
  options.failed = async (failure, project) => { recorded.push({ ...failure, project }); return [...earlier, { ...failure, at: "2026-10-06T00:00:00.000Z" }]; };
  let clock = start;
  options.now = () => clock;
  options.say = (line) => { if (line.includes(" exit ")) clock += 600_000; };

  assert.equal(await runLane(options), 1);
  assert.equal(recorded.length, 1, "left nothing twice: recorded failed");
  assert.equal(recorded[0].increment, "increment_abc");
  assert.equal(recorded[0].project, "storytree", "a lane of no named project is counted in storytree's");
  assert.equal(recorded[0].lane, session);
  assert.equal(recorded[0].started, new Date(start).toISOString());
  assert.match(recorded[0].why, /exit 0.*no report.*no push.*twice/);
  assert.deepEqual(recorded[0].logs, [options.log, join(options.lanesDir, "lane.resume.log")]);
  const firstEdit = told.find((args) => args[0] === "arc" && args[2] === "edit" && /unbuilt behaviour/.test(args[5]));
  assert.ok(firstEdit, "the first failure writes recovery residue");
  assert.ok(!told.some((args) => args[0] === "arc" && /offers it no more/.test(args[5])), "no first-failure conversation edit says the pool offers it no more");

  recorded.length = 0; told.length = 0;
  options.env.EXIT = "3";
  assert.equal(await runLane(options), 3, "a slow non-zero exit keeps its code");
  assert.equal(recorded.length, 1, "and leaving nothing, is recorded failed");
  assert.match(recorded[0].why, /exit 3.*no report.*no push/);

  recorded.length = 0; told.length = 0;
  earlier = [{ at: "2026-10-04T00:00:00.000Z", why: "exit 0 with no report and no push, twice", logs: ["/lanes/one.log"] },
    { at: "2026-10-05T00:00:00.000Z", why: "exit 2 with no report and no push", logs: ["/lanes/two.log"] }];
  assert.equal(await runLane(options), 3);
  const edit = told.find((args) => args[0] === "arc" && args[2] === "edit");
  assert.ok(edit, "the third failure writes residue on the increment");
  assert.match(edit[5], /^The breakdown\.\n\nResidue \(lane runner, \d{4}-\d\d-\d\d\): this increment's pool lanes failed 3 times, so the pool offers it no more/);
  assert.match(edit[5], /: node --import tsx (?:[A-Za-z]:)?\/\S+\/feed\.mjs reoffer increment_\w+ --reason "what was fixed" \(2\.28\)\. Each failure: 1\. 2026-10-04T00:00:00.000Z: exit 0 with no report and no push, twice \(\/lanes\/one\.log\); 2\. /);
  assert.match(edit[5], /2026-10-05T00:00:00.000Z: exit 2/);
  assert.match(edit[5], /exit 3/);

  recorded.length = 0; told.length = 0;
  options.project = "storytree-website";
  assert.equal(await runLane(options), 3);
  assert.equal(recorded[0].project, "storytree-website");
  assert.match(told.find((args) => args[0] === "arc" && args[2] === "edit")[5], /reoffer increment_abc --project storytree-website --reason "what was fixed"/);
  delete options.project;
  earlier = [];

  for (const [what, set] of [["a report", () => { options.commands.claude = command(`require('node:fs').writeFileSync(${JSON.stringify(join(options.lanesDir, "pool-increment_abc.report.md"))}, 'r'); process.exitCode=3;`); }],
    ["a push", () => { options.commands.claude = command("process.exitCode=3;"); let n = 0; options.heads = async () => (n++ ? { "claude/increment-abc-x": "9" } : {}); }],
    ...(process.platform === "win32" ? [] : [["a signal", () => { options.commands.claude = command("process.kill(process.pid, 'SIGTERM');"); options.heads = async () => ({}); }]]),
    ["a fast failure", () => { options.commands.claude = command("process.exitCode=3;"); options.heads = async () => ({}); options.say = () => {}; }]]) {
    recorded.length = 0;
    set();
    await runLane(options);
    assert.equal(recorded.length, 0, `${what} is no failure`);
  }

  options.commands.claude = command("process.exitCode=3;");
  options.say = (line) => { if (line.includes(" exit ")) clock += 600_000; };
  options.failed = async (failure) => (recorded.push(failure), null);
  told.length = 0;
  assert.equal(await runLane(options), 3, "a lane refused a claim (the recorder writes nothing) keeps its code");
  assert.ok(!told.some((args) => args[0] === "arc"), "and leaves no residue");
});

test("1.17 · the first final failure names its full timestamp, engine diagnostics, initial and resume log and err paths, and the distinct partial git state of the worktrees of the checkout and of the machine's factory clone at <home>/.storytree/your-factory", async (t) => {
  const options = await lane(t);
  const session = "5b0c3c1e-0000-4000-8000-00000000abce";
  options.commands.claude = command(`console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)}})); console.log(JSON.stringify({type:'result',is_error:true,result:'recovery-json-factory-1.17'})); console.error('recovery-stderr-factory-1.17');`);
  await force(options, "claude");
  options.increment = "increment_abc";
  options.heads = async () => ({});
  delete options.env.STORYTREE_FACTORY;
  const clone = await factoryCloneAt(join(options.home, ".storytree", "your-factory"));
  const storytreeWorktree = join(options.home, "storytree-abc"), factoryWorktree = join(options.home, "factory-abc");
  await mkdir(storytreeWorktree); await mkdir(factoryWorktree);
  const storytreeBranch = "claude/increment-abc-storytree", factoryBranch = "claude/increment-abc-factory";
  const git = fakeRecoveryGit([
    { root: options.cwd, worktree: storytreeWorktree, branch: storytreeBranch, status: " M packages/agent-pool/src/runner.test.mjs\n", unpushed: 2 },
    { root: clone, worktree: factoryWorktree, branch: factoryBranch, status: " M plugins/micks-agent-runner/src/runner.test.mjs\n?? plugins/micks-agent-runner/src/recovery.tmp\n", unpushed: 3 },
  ]);
  options.git = git.git;
  const told = [];
  options.storytree = async (args) => { told.push(args); return args[0] === "library" ? "The breakdown." : ""; };
  options.failed = async (failure) => [{ ...failure, at: "2026-10-06T00:00:00.000Z" }];

  assert.equal(await runLane(options), 1);
  const edit = told.find((args) => args[0] === "arc" && args[2] === "edit" && /unbuilt behaviour/.test(args[5]));
  assert.ok(edit, `the first final failure appends recovery residue: ${told.map((args) => args.join(" ")).join("\n")}`);
  const residue = edit[5], paths = [storytreeWorktree, factoryWorktree];
  assert.match(residue, /^The breakdown\.\n\nResidue \(lane runner, 2026-10-06\):/);
  assert.ok(residue.includes("2026-10-06T00:00:00.000Z"), residue);
  assert.match(residue, /exit 0/);
  assert.match(residue, /recovery-json-factory-1\.17/);
  assert.match(residue, /recovery-stderr-factory-1\.17/);
  for (const path of [options.log, options.err, join(options.lanesDir, "lane.resume.log"), join(options.lanesDir, "lane.resume.err")]) assert.ok(residue.includes(path), `${path} is named exactly: ${residue}`);
  const storytreeState = residueFor(residue, storytreeWorktree, paths), factoryState = residueFor(residue, factoryWorktree, paths);
  assert.ok(storytreeState.includes(storytreeBranch), storytreeState);
  assert.match(storytreeState, /1 uncommitted change/);
  assert.match(storytreeState, /2 unpushed commits|2 commits not pushed/);
  assert.ok(factoryState.includes(factoryBranch), factoryState);
  assert.match(factoryState, /2 uncommitted changes/);
  assert.match(factoryState, /3 unpushed commits|3 commits not pushed/);
  assert.match(residue, /library records may describe unbuilt behaviour and must be checked against the branch/i);
  assert.doesNotMatch(residue, /offers it no more/);
  assert.deepEqual(rootsListed(git), [options.cwd, clone], "worktrees are discovered through git from the checkout and the factory clone, each once");
  for (const path of paths) assert.equal(residue.split(path).length - 1, 1, `${path} is named once: ${residue}`);
  assert.ok(git.calls.every((one) => one.key === "worktree list --porcelain" || one.key === "status --porcelain" || one.key.startsWith("rev-list --count ")), "recovery reads git state without committing, pushing or discarding it");
});

test("1.17 · an already clean first final failure names its exact log and err paths and diagnostic, with a worktree of the checkout and one of the factory clone STORYTREE_FACTORY names having no uncommitted or unpushed work", async (t) => {
  const options = await lane(t);
  const session = "5b0c3c1e-0000-4000-8000-00000000abcf";
  options.commands.claude = command(`console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)}})); console.log(JSON.stringify({type:'result',is_error:true,result:'clean-json-factory-1.17'})); console.error('clean-stderr-factory-1.17'); process.exitCode=3;`);
  await force(options, "claude");
  options.increment = "increment_abc";
  options.heads = async () => ({});
  await factoryCloneAt(join(options.home, ".storytree", "your-factory"));
  const clone = await factoryCloneAt(join(options.home, "named-factory"));
  options.env.STORYTREE_FACTORY = clone;
  const storytreeWorktree = join(options.home, "clean-storytree-abc"), factoryWorktree = join(options.home, "clean-factory-abc");
  await mkdir(storytreeWorktree); await mkdir(factoryWorktree);
  const storytreeBranch = "claude/increment-abc-storytree-clean", factoryBranch = "claude/increment-abc-factory-clean";
  const git = fakeRecoveryGit([
    { root: options.cwd, worktree: storytreeWorktree, branch: storytreeBranch, status: "", unpushed: 0 },
    { root: clone, worktree: factoryWorktree, branch: factoryBranch, status: "", unpushed: 0 },
  ]);
  options.git = git.git;
  const told = [];
  options.storytree = async (args) => { told.push(args); return args[0] === "library" ? "The breakdown." : ""; };
  let clock = start;
  options.now = () => clock;
  options.say = (line) => { options.lines.push(line); if (line.includes(" exit ")) clock += 600_000; };
  options.failed = async (failure) => [{ ...failure, at: new Date(clock).toISOString() }];

  assert.equal(await runLane(options), 3);
  const edit = told.find((args) => args[0] === "arc" && args[2] === "edit" && /unbuilt behaviour/.test(args[5]));
  assert.ok(edit, "an already clean first failure still appends recovery residue");
  const residue = edit[5], paths = [storytreeWorktree, factoryWorktree];
  assert.deepEqual(rootsListed(git), [options.cwd, clone], "the clone STORYTREE_FACTORY names is read, not the one under the home");
  for (const path of paths) assert.equal(residue.split(path).length - 1, 1, `${path} is named once: ${residue}`);
  assert.ok(residue.includes("2026-10-06T00:10:00.000Z"), residue);
  assert.match(residue, /exit 3/);
  assert.match(residue, /clean-json-factory-1\.17/);
  assert.match(residue, /clean-stderr-factory-1\.17/);
  for (const path of [options.log, options.err]) assert.ok(residue.includes(path), `${path} is named exactly: ${residue}`);
  assert.doesNotMatch(residue, /lane\.resume\.(?:log|err)/);
  for (const [path, branch] of [[storytreeWorktree, storytreeBranch], [factoryWorktree, factoryBranch]]) {
    const state = residueFor(residue, path, paths);
    assert.ok(state.includes(branch), state);
    assert.match(state, /no uncommitted changes|0 uncommitted changes|uncommitted changes: none/i);
    assert.match(state, /no unpushed commits|0 unpushed commits|0 commits not pushed|unpushed commits: none/i);
  }
  assert.doesNotMatch(residue, /offers it no more/);
});

test("1.17 · with no factory clone on the machine, a first final failure's residue names the checkout's worktree alone, once, with no error", async (t) => {
  const options = await lane(t);
  options.commands.claude = command("console.error('no-clone-stderr-1.17'); process.exitCode=3;");
  await force(options, "claude");
  options.increment = "increment_abc";
  options.heads = async () => ({});
  delete options.env.STORYTREE_FACTORY;
  const worktree = join(options.home, "lone-storytree-abc");
  await mkdir(worktree);
  const branch = "claude/increment-abc-lone";
  const sameRepository = { worktree, branch, status: " M packages/agent-pool/src/runner.mjs\n", unpushed: 2 };
  options.git = fakeRecoveryGit([{ root: options.cwd, ...sameRepository }, { root: FACTORY, ...sameRepository }]).git;
  const told = [];
  options.storytree = async (args) => { told.push(args); return args[0] === "library" ? "The breakdown." : ""; };
  let clock = start;
  options.now = () => clock;
  options.say = (line) => { options.lines.push(line); if (line.includes(" exit ")) clock += 600_000; };
  options.failed = async (failure) => [{ ...failure, at: new Date(clock).toISOString() }];

  assert.equal(await runLane(options), 3);
  const edit = told.find((args) => args[0] === "arc" && args[2] === "edit" && /unbuilt behaviour/.test(args[5]));
  assert.ok(edit, `the first final failure appends recovery residue: ${told.map((args) => args.join(" ")).join("\n")}`);
  const named = edit[5].slice(edit[5].indexOf("\nWorktrees:\n") + "\nWorktrees:\n".length, edit[5].indexOf("\nWarning:"));
  assert.equal(named, `storytree repository: worktree ${worktree}; branch ${branch}; 1 uncommitted change; 2 unpushed commits`, edit[5]);
});

test("1.28 · a lane the runner records failed releases every claim its session still holds, whatever the recorder answers; a lane it requeues releases none", async (t) => {
  const options = await lane(t);
  const session = "7c1d2e3f-0000-4000-8000-0000000000aa";
  options.commands.claude = command(`console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)}})); process.exitCode=3;`);
  await force(options, "claude");
  options.increment = "increment_abc";
  options.heads = async () => ({});
  const told = [];
  options.storytree = async (args) => {
    told.push(args);
    if (args[0] === "noticeboard") return `3 claims now:\n  - increment increment_abc  Claude Code ${session} (gone, on claude/increment-abc-x), since 2026-10-06T00:00:00Z: build\n`
      + `  - capability capability_mine  Claude Code ${session} (gone), since 2026-10-06T00:00:00Z: build\n  - capability capability_other  Claude Code someone-else (live), since 2026-10-06T00:00:00Z: other\n`;
    return "";
  };
  let clock = start;
  options.now = () => clock;
  options.say = (line) => { if (line.includes(" exit ")) clock += 600_000; };
  const released = () => told.filter((args) => args[1] === "release").map((args) => args.slice(0, 5));

  for (const answer of [[{ at: "2026-10-06T00:00:00.000Z" }], null]) {
    told.length = 0;
    options.failed = async () => answer;
    assert.equal(await runLane(options), 3, "a slow failing exit that left nothing keeps its code");
    assert.deepEqual(released(), [["workspace", "release", "increment_abc", "--holder", session], ["workspace", "release", "capability_mine", "--holder", session]],
      `the dead session's claims are released, and only its own (recorder answered ${JSON.stringify(answer)})`);
  }

  told.length = 0;
  options.say = () => {};
  assert.equal(await runLane(options), 75, "a fast failure is requeued");
  assert.deepEqual(released(), [], "and a requeued lane releases nothing");
});

test("1.30 · a Claude or Codex lane that finishes for good releases every claim its session still holds, leaving its handed-over pull request's claims held", async (t) => {
  const options = await lane(t);
  options.increment = "increment_abc";
  const sessions = { claude: "7c1d2e3f-0000-4000-8000-0000000000cc", codex: "thread-30" };
  options.commands.claude = command(`console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(sessions.claude)}}));`);
  options.commands.codex = command(`console.log(JSON.stringify({type:'thread.started',thread_id:${JSON.stringify(sessions.codex)}}));`);
  for (const engine of ["claude", "codex"]) {
    const session = sessions[engine];
    await force(options, engine);
    let pushed = false;
    options.heads = async () => (pushed = !pushed) ? {} : { "claude/increment-abc-x": "2222" };
    const told = [];
    options.storytree = async (args) => {
      told.push(args);
      return args[0] === "noticeboard" ? `3 claims now:\n  - increment increment_abc  watcher pull-request-12 (live, on claude/increment-abc-x), since 2026-10-06T00:00:00Z: handed over by ${session} at its end\n`
        + `  - capability capability_mine  ${engine === "claude" ? "Claude Code" : "Codex"} ${session} (idle), since 2026-10-06T00:00:00Z: build\n  - capability capability_other  Claude Code someone-else (live), since 2026-10-06T00:00:00Z: other\n` : "";
    };
    assert.equal(await runLane(options), 0, `${engine}: a lane that pushed its branch is done`);
    assert.deepEqual(told.filter((args) => args[1] === "release").map((args) => args.slice(0, 5)), [["workspace", "release", "capability_mine", "--holder", session]],
      `${engine}: only its own claim is released, the pull request's held claim stands`);
  }
});

test("1.29 · after every engine run, a signal's kill included, the runner records the lane's session as exited, so it reads ended at once; a run whose log names no session records nothing, and a refused record is said, never thrown", async (t) => {
  const options = await lane(t);
  const session = "7c1d2e3f-0000-4000-8000-0000000000bb";
  const recorded = [];
  options.exited = async (line) => { recorded.push(line); };
  await force(options, "claude");
  options.commands.claude = command(`console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)}})); process.kill(process.pid, 'SIGKILL');`);
  await runLane(options);
  assert.deepEqual(recorded, [{ session, harness: "claude-code", source: "tool", kind: "turn-ended", background: 0, exits: true }], "a killed Claude lane");
  const at = (seq) => ({ seq, at: new Date(start + seq * 1_000).toISOString(), project: "storytree" });
  const fold = [{ ...at(1), session, harness: "claude-code", source: "hook", kind: "prompt-submitted" }, { ...at(2), ...recorded[0] }];
  assert.equal(sessionsFrom(fold, { now: new Date(start + 3_000) })[0].state, "ended", "Session management reads its line as the session ended");

  recorded.length = 0;
  await force(options, "codex");
  options.commands.codex = command(`console.log(JSON.stringify({type:'thread.started',thread_id:'thread-9'}));`);
  await runLane(options);
  assert.deepEqual(recorded.map(({ session: id, harness }) => [id, harness]), [["thread-9", "codex"]], "a Codex lane that ended as usual");

  recorded.length = 0;
  options.commands.codex = command(receipt);
  await runLane(options);
  assert.deepEqual(recorded, [], "no session id in its log: nothing recorded");

  options.commands.codex = command(`console.log(JSON.stringify({type:'thread.started',thread_id:'thread-9'}));`);
  options.exited = async () => { throw new Error("library unreachable\nmore"); };
  options.lines.length = 0;
  assert.equal(await runLane(options), 0, "a refused record leaves the lane's exit as it was");
  assert.ok(options.lines.some((line) => line.endsWith("session thread-9's exit not recorded: library unreachable")), options.lines.join("\n"));
});

test("1.18 · A lane with no lane token of its own does not start: no engine runs and it stays queued; an engine that starts is told to load no claude.ai tool servers", async (t) => {
  const options = await lane(t);
  const told = `console.log(JSON.stringify({token:process.env.CLAUDE_CODE_OAUTH_TOKEN,connectors:process.env.ENABLE_CLAUDEAI_MCP_SERVERS??null}));`;
  options.commands = { codex: command(told), claude: command(told) };
  for (const engine of ["codex", "claude"]) {
    await force(options, engine);
    assert.equal(await runLane(options), 0);
    assert.deepEqual(JSON.parse(await readFile(options.log, "utf8")), { token: "test-login", connectors: "false" }, engine);
  }
  options.storytree = async () => "";
  for (const secrets of [{}, { CLAUDE_CODE_OAUTH_TOKEN: "" }, { CLAUDE_CODE_OAUTH_TOKEN: "  " }]) {
    await writeFile(join(options.home, ".storytree", "secrets.json"), JSON.stringify(secrets));
    await rm(options.log, { force: true });
    await assert.rejects(runLane(options), /lane token/);
    assert.equal(await main(["run", options.brief, options.log, options.err], options), 75, JSON.stringify(secrets));
    await assert.rejects(readFile(options.log, "utf8"), { code: "ENOENT" }, "no engine ran");
  }
});

test("1.19 · A lane refused for want of its token asks the owner once, on its increment's arc, to make a new one; it asks again only once that question is settled", async (t) => {
  const options = await lane(t);
  await writeFile(join(options.home, ".storytree", "secrets.json"), "{}");
  const told = [];
  let settled = false;
  options.increment = "increment_abc";
  options.storytree = async (args) => {
    told.push(args);
    if (args[0] === "library") return "arc_lanes\n";
    if (args[0] === "question" && args[1] === "new") return `Raised question_${told.length} on arc_lanes.\n`;
    if (args[0] === "question" && args[1] === "show") return `${args[2]}  Lanes need a new lane token\n  question, ${settled ? "settled" : "open"}\n`;
    return "";
  };
  const asked = () => told.filter((args) => args[0] === "question" && args[1] === "new");
  for (let n = 0; n < 3; n++) assert.equal(await main(["run", options.brief, options.log, options.err], options), 75);
  assert.equal(asked().length, 1, "asked once, not once per retry");
  const question = asked()[0];
  assert.equal(question[question.indexOf("--arc") + 1], "arc_lanes");
  assert.match(question[question.indexOf("--title") + 1], /lane token/);
  assert.ok(question[question.indexOf("--title") + 1].endsWith(` for ${hostname()}`), "it names the machine that lacks the token");
  assert.ok(!question.includes("--hold"), "no work is held on it");
  settled = true;
  assert.equal(await main(["run", options.brief, options.log, options.err], options), 75);
  assert.equal(asked().length, 2, "a settled question with the token still missing is asked again");
  settled = false;
  assert.equal(await main(["run", options.brief, options.log, options.err], options), 75);
  assert.equal(asked().length, 2);
});

test("1.20 · A lane cut off by a lost connection is held until the library and GitHub answer, resumed in its own session, and else handed to a fresh lane briefed from its worktree; a quiet log while offline is a lost connection too", async (t) => {
  const options = await lane(t);
  const session = "7e1c0a55-0000-4000-8000-0000000c0ffe";
  const runs = join(options.home, "runs"), report = join(options.lanesDir, "pool-increment_abc.report.md");
  const cutOff = `console.log(JSON.stringify({type:'result',subtype:'success',is_error:true,terminal_reason:'api_error',api_error_status:null,result:"API Error: Can't reach the API server \\u2014 check your internet or DNS (ENOTFOUND)",session_id:${JSON.stringify(session)}})); process.exitCode=1;`;
  options.commands.claude = command(`const fs=require('node:fs'); fs.appendFileSync(${JSON.stringify(runs)}, JSON.stringify(process.argv.slice(1))+'\\n');`
    + ` const n=fs.readFileSync(${JSON.stringify(runs)},'utf8').trim().split('\\n').length; const what=n===1?process.env.FIRST:n===2?process.env.LATER:n===3&&process.env.THIRD||'report';`
    + ` if (n===1 || process.argv.includes('--resume')) console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)}}));`
    + ` if (what==='cut') { ${cutOff} } else if (what==='quiet') setTimeout(()=>{}, 60_000); else if (what==='chatty') { let k=0; const t=setInterval(()=>{ console.log('working '+k); if (++k===7) { clearInterval(t); fs.writeFileSync(${JSON.stringify(report)}, 'done'); } }, 100); } else if (what==='linger') setTimeout(()=>fs.writeFileSync(${JSON.stringify(report)}, 'done'), 600); else if (what==='report') fs.writeFileSync(${JSON.stringify(report)}, 'done');`);
  await force(options, "claude");
  options.increment = "increment_abc";
  options.heads = async () => ({});
  const told = [];
  let board = "";
  options.storytree = async (args) => { told.push(args); return args[0] === "library" ? "The breakdown." : args[0] === "noticeboard" ? board : ""; };
  const recorded = [];
  options.failed = async (failure) => (recorded.push(failure), [failure]);
  let clock = start, answers = [];
  options.now = () => clock;
  options.sleep = async (ms) => { clock += ms; };
  const spoke = () => readFile(options.log, "utf8").then((text) => text.length > 0, () => false);
  const scripted = async () => (await spoke()) ? answers.shift() ?? true : true;
  options.reachable = scripted;
  const quiet = (quietMs) => { options.offline = { ceilingMs: 3_600_000, pollMs: 60_000, quietMs, everyMs: 20 }; };
  quiet(3_600_000);
  const calls = async () => (await readFile(runs, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  const reset = async () => { await rm(runs, { force: true }); await rm(report, { force: true }); told.length = 0; recorded.length = 0; options.lines.length = 0; board = ""; };

  Object.assign(options.env, { FIRST: "cut", LATER: "report" });
  answers = [false, false, true];
  board = `1 claim now:\n  - increment increment_abc  Claude Code ${session} (idle), since 2026-10-06T00:00:00Z: build\n`;
  assert.equal(await runLane(options), 0, "held, then resumed, the lane finishes");
  const [, resumed] = await calls();
  assert.deepEqual(resumed.slice(0, 4), ["-p", resumed[1], "--resume", session]);
  assert.match(resumed[1], /ended your turn while your work was unfinished: continue/);
  assert.ok(options.lines.some((line) => /lane on increment_abc lost its connection.*holding until the library and GitHub answer/.test(line)), "the pool status says which lane it holds");
  assert.ok(options.lines.some((line) => /connection back after 2 min.*resuming session/.test(line)));
  assert.match(await readFile(options.log, "utf8"), /holding until the library and GitHub answer/, "and so does the lane's log");
  assert.deepEqual(recorded, [], "a lost connection is no failure");
  assert.ok(!told.some((args) => args[0] === "arc"), "and leaves no residue");
  assert.deepEqual(told.filter((args) => args[1] === "release").map((args) => args.slice(0, 5)), [["workspace", "release", "increment_abc", "--holder", session]],
    "and the resumed lane's end releases its session's claims (1.30)");

  await reset();
  Object.assign(options.env, { FIRST: "cut", LATER: "empty" });
  answers = [true];
  assert.equal(await runLane(options), 0, "the fresh lane finishes it");
  const [first, again, fresh] = await calls();
  assert.equal(again[3], session);
  assert.ok(!fresh.includes("--resume"), "a resume that left nothing hands the lane to a fresh one");
  assert.match(fresh[1], /lost its connection/); assert.match(fresh[1], /git worktree list/); assert.match(fresh[1], /idle.*claiming it again/);
  assert.ok(fresh[1].endsWith(first[1]), "carrying the original brief");
  const residue = told.find((args) => args[0] === "arc");
  assert.match(residue[5], /^The breakdown\.\n\nResidue \(lane runner, \d{4}-\d\d-\d\d\): .*lost its connection.*resumed.*fresh lane/s);
  assert.ok(!told.some((args) => args[1] === "release"), "the fresh lane takes over the idle claim, so none is released");

  await reset();
  Object.assign(options.env, { FIRST: "cut", LATER: "report" });
  answers = Array(100).fill(false);
  assert.equal(await runLane(options), 75, "a network that does not return within the ceiling leaves the lane queued");
  assert.equal((await calls()).length, 1, "with no resume");
  assert.match(told.find((args) => args[0] === "arc")[5], /did not answer within 1 h/);
  assert.deepEqual(recorded, []);

  await reset();
  Object.assign(options.env, { FIRST: "quiet", LATER: "report" });
  quiet(400);
  answers = [true, false, true];
  assert.equal(await runLane(options), 0, "a log gone quiet while offline: stopped, held, resumed");
  assert.equal((await calls())[1][3], session);
  assert.ok(options.lines.some((line) => /log stopped growing while the library and GitHub did not answer/.test(line)));

  await reset();
  Object.assign(options.env, { FIRST: "chatty", LATER: "report" });
  answers = Array(100).fill(false);
  assert.equal(await runLane(options), 0, "a log that keeps growing for longer than the quiet time is not stopped, even offline");
  assert.equal((await calls()).length, 1);

  await reset();
  Object.assign(options.env, { FIRST: "linger" });
  let probes = 0;
  options.reachable = async () => { probes++; await latency(400); return true; };
  assert.equal(await runLane(options), 0);
  const seen = probes;
  await quietFor(() => probes !== seen, 900, "a reachability look after the engine ended");
  options.reachable = scripted;
  quiet(3_600_000);

  await reset();
  Object.assign(options.env, { FIRST: "cut", LATER: "cut", THIRD: "report" });
  answers = [];
  assert.equal(await runLane(options), 0, "a resume cut off again is held and resumed again");
  const thrice = await calls();
  assert.equal(thrice.length, 3);
  assert.equal(thrice[2][3], session, "in the same session");
  delete options.env.THIRD;

  await reset();
  await force(options, "codex");
  options.commands.codex = command(`const fs=require('node:fs'); fs.appendFileSync(${JSON.stringify(runs)}, JSON.stringify(process.argv.slice(1))+'\\n');`
    + ` if (process.argv.includes('resume')) fs.writeFileSync(${JSON.stringify(report)}, 'done');`
    + ` else { console.log(JSON.stringify({type:'thread.started',thread_id:'codex-thread'})); console.log(JSON.stringify({type:'error',message:'stream disconnected before completion: error sending request for url (https://chatgpt.com/backend-api/codex/responses)'})); process.exitCode=1; }`);
  answers = [false, true];
  assert.equal(await runLane(options), 0, "a Codex lane cut off is held and resumed too");
  assert.deepEqual((await calls())[1].slice(0, 3), ["exec", "resume", "codex-thread"]);
  await force(options, "claude");

  await reset();
  Object.assign(options.env, { FIRST: "fail" });
  options.commands.claude = command("console.error('Error: something else broke'); process.exitCode=3;");
  let slow = start;
  options.now = () => (slow += 600_000);
  assert.equal(await runLane(options), 3, "any other failure is not held");
  assert.ok(!options.lines.some((line) => /holding/.test(line)));
  assert.equal(recorded.length, 1);
});

test("17.1 · a resumed engine's command line, after a lost connection and after an exit 0 that left nothing, is one runningLanes lists for the lane's increment", async (t) => {
  const options = await lane(t);
  const runs = join(options.home, "runs");
  options.commands.claude = command(`const fs=require('node:fs'); fs.appendFileSync(${JSON.stringify(runs)}, JSON.stringify(process.argv.slice(1))+'\\n');`
    + ` console.log(JSON.stringify({type:'system',subtype:'init',session_id:'resumed-session'}));`
    + ` if (fs.readFileSync(${JSON.stringify(runs)},'utf8').trim().split('\\n').length===1) { console.log(JSON.stringify({type:'result',is_error:true,terminal_reason:'api_error',result:"API Error: Can't reach the API server (ENOTFOUND)"})); process.exitCode=1; }`);
  await force(options, "claude");
  Object.assign(options, { increment: "increment_abc", heads: async () => ({}), storytree: async () => "", reachable: async () => true });

  assert.equal(await runLane(options), 1);
  const resumes = (await readFile(runs, "utf8")).trim().split("\n").map((line) => JSON.parse(line)).filter((args) => args.includes("--resume"));
  assert.deepEqual(resumes.map((args) => runningLanes(`100 1 claude ${args.join(" ").replace(/\s+/g, " ")}`)), [["increment_abc"], ["increment_abc"]]);
});

test("1.20 · the network is back only when both the library and GitHub answer", async () => {
  for (const [down, expected] of [[[], true], [["pnpm"], false], [["gh"], false]]) {
    const asked = [];
    const probe = async (file, args) => { asked.push([file, ...args].join(" ")); if (down.includes(file)) throw new Error("no answer"); };
    assert.equal(await bothAnswer({ probe, platform: "linux" }), expected, `down: ${down.join(", ") || "none"}`);
    assert.deepEqual(asked.map((line) => line.split(" ").slice(0, 4).join(" ")).sort(), ["gh api rate_limit", "pnpm -s storytree library"]);
  }
});

test("1.20 · each of the library and GitHub that does not answer is named with the first line it said, the library's from its error output", async () => {
  const probe = async (file) => {
    if (file === "pnpm") throw Object.assign(new Error("Command failed: pnpm -s storytree library read"), { stderr: "\nstorytree allows one folder per project per machine: work in a git worktree of it\nmore\n" });
    if (file === "gh") throw new Error("gh: not logged in\nrun gh auth login");
  };
  assert.deepEqual(await refusals({ probe, platform: "linux" }), ["the library (storytree library read): storytree allows one folder per project per machine: work in a git worktree of it",
    "GitHub (gh api rate_limit): gh: not logged in"]);
  assert.deepEqual(await refusals({ probe: async () => {}, platform: "linux" }), []);
});

test("1.21 · A lane whose worktree has no git identity configured still commits, as the identity its machine's pool configuration names, on either engine; an identity the runner's environment sets is kept", async (t) => {
  const options = await lane(t);
  const empty = join(options.home, "empty.gitconfig");
  await writeFile(empty, "");
  for (const name of ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "EMAIL"]) delete options.env[name];
  Object.assign(options.env, { GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: "1" });
  const commits = `const git=(...a)=>require('node:child_process').execFileSync('git',a,{encoding:'utf8'});git('init','-q');git('commit','-q','--allow-empty','-m','lane');console.log(git('log','-1','--format=%an <%ae> / %cn <%ce>').trim());`;
  options.commands = { codex: command(commits), claude: command(commits) };
  const owner = "Lane Owner <owner@example.com>";
  for (const engine of ["codex", "claude"]) {
    await rm(join(options.cwd, ".git"), { recursive: true, force: true });
    await force(options, engine);
    assert.equal(await runLane(options), 0, await readFile(options.err, "utf8"));
    assert.equal((await readFile(options.log, "utf8")).trim(), `${owner} / ${owner}`, engine);
  }
  Object.assign(options.env, { GIT_AUTHOR_NAME: "Someone", GIT_AUTHOR_EMAIL: "someone@example.com", GIT_COMMITTER_NAME: "Someone", GIT_COMMITTER_EMAIL: "someone@example.com" });
  await rm(join(options.cwd, ".git"), { recursive: true, force: true });
  assert.equal(await runLane(options), 0);
  assert.equal((await readFile(options.log, "utf8")).trim(), "Someone <someone@example.com> / Someone <someone@example.com>");
});

test("1.22 · on Windows the runner reaches storytree through node, not pnpm's .cmd, and its engine is not handed the dispatcher's pool configuration", async (t) => {
  const node = [process.execPath, ["--import", "tsx", "packages/cli/src/bins/storytree.ts", "arc", "list"]];
  assert.deepEqual(storytreeCommand(["arc", "list"], "win32"), node);
  assert.deepEqual(storytreeCommand(["arc", "list"], "linux"), ["pnpm", ["-s", "storytree", "arc", "list"]]);
  const probed = [];
  assert.equal(await bothAnswer({ cwd: ".", env: {}, platform: "win32", probe: async (file, args) => { probed.push([file, ...args]); } }), true);
  assert.deepEqual(probed.map((call) => call[0]).sort(), ["gh", process.execPath].sort());

  const options = await lane(t);
  options.env.AGENT_POOL_CONFIG = join(options.home, "laptop-pool.json");
  await writeFile(options.env.AGENT_POOL_CONFIG, JSON.stringify({ lanes: options.lanesDir, engines: { claude: { model: "claude-laptop" } }, machineOnly: true }));
  await force(options, "claude");
  options.commands.claude = command("console.log(JSON.stringify({args:process.argv.slice(1),config:process.env.AGENT_POOL_CONFIG??null}));");
  assert.equal(await runLane(options), 0);
  const result = JSON.parse(await readFile(options.log, "utf8"));
  assert.equal(result.config, null, "the lane's own tools (its hand-over) read the repository's configuration");
  assert.ok(result.args.includes("claude-laptop"), "the runner itself read the dispatcher's configuration");
});

test("1.23 · when its engine exits, the runner stops what the engine left running, a detached child or a shell's background job, and names each; one that ends on its own within the settling time is left be", { skip: process.platform !== "linux" && "platform:linux: the runner reads what is left running from /proc" }, async (t) => {
  const options = await lane(t);
  await force(options, "claude");
  const pids = join(options.home, "pids");
  options.commands.claude = command(`const { spawn, execFileSync } = require("node:child_process"); const fs = require("node:fs");
    const server = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "lane-server"], { detached: true, stdio: "ignore" }); server.unref();
    const hook = spawn(process.execPath, ["-e", "setTimeout(() => {}, 300)", "lane-hook"], { detached: true, stdio: "ignore" }); hook.unref();
    const background = (script) => Number(execFileSync("sh", ["-c", script + " >/dev/null 2>&1 & echo $!"], { encoding: "utf8" }).trim());
    // A plain job; one that cleared its environment, found by its process group alone; one that ignores SIGTERM.
    const job = background("sleep 300"), bare = background("exec env -i sleep 301"), stubborn = background("trap '' TERM; exec sleep 302");
    fs.writeFileSync(${JSON.stringify(pids)}, JSON.stringify({ server: server.pid, hook: hook.pid, job, bare, stubborn }));`);
  options.reap = { settleMs: 1_500, graceMs: 2_000, everyMs: 100 };
  assert.equal(await runLane(options), 0, await readFile(options.err, "utf8"));
  const { server, hook, job, bare, stubborn } = JSON.parse(await readFile(pids, "utf8"));
  const alive = (pid) => { try { const stat = readFileSync(`/proc/${pid}/stat`, "utf8"); return stat.slice(stat.lastIndexOf(")") + 2)[0] !== "Z"; } catch { return false; } };
  t.after(() => { for (const pid of [server, job, bare, stubborn]) if (alive(pid)) process.kill(pid, "SIGKILL"); });
  assert.equal(alive(server), false, "the detached server is stopped");
  assert.equal(alive(job), false, "the shell's background job is stopped");
  assert.equal(alive(bare), false, "a job that cleared its environment is stopped by its process group");
  assert.equal(alive(stubborn), false, "a job that ignores SIGTERM is killed");
  const said = options.lines.join("\n");
  assert.match(said, new RegExp(`left running by the engine, stopped: pid ${server} \\(.*lane-server\\)`));
  assert.match(said, new RegExp(`left running by the engine, stopped: pid ${job} \\(sleep 300\\)`));
  assert.match(said, new RegExp(`left running by the engine, stopped: pid ${bare} \\(sleep 301\\)`));
  assert.match(said, new RegExp(`left running by the engine, stopped by SIGKILL: pid ${stubborn} \\(sleep 302\\)`));
  assert.doesNotMatch(said, new RegExp(`pid ${hook} `), "a hand-off that ended on its own is not named");
  assert.equal(options.lines.at(-1), "2026-10-06T00:00:00Z engine claude exit 0");
});

test("1.33 · after it SIGKILLs a leftover that ignored SIGTERM, the runner waits about killWaitMs of its own polling for it, not graceMs, whichever of the two is longer, and then gives up on one that is still running", { skip: process.platform !== "linux" && "platform:linux: the runner reads what is left running from /proc" }, async (t) => {
  const options = await lane(t);
  await force(options, "claude");
  const pids = join(options.home, "pids");
  options.commands.claude = command(`const { execFileSync } = require("node:child_process"); const fs = require("node:fs");
    const stubborn = execFileSync("sh", ["-c", "trap '' TERM; exec sleep 303 >/dev/null 2>&1 & echo $!"], { encoding: "utf8" }).trim();
    fs.writeFileSync(${JSON.stringify(pids)}, stubborn);`);
  const alive = (pid) => { try { const stat = readFileSync(`/proc/${pid}/stat`, "utf8"); return stat.slice(stat.lastIndexOf(")") + 2)[0] !== "Z"; } catch { return false; } };
  const leftover = () => { try { return Number(readFileSync(pids, "utf8")); } catch { return 0; } };
  const kill = process.kill.bind(process), later = globalThis.setTimeout, everyMs = 499;
  let virtual = 0, killedAt, reportedAt;
  t.mock.method(performance, "now", () => virtual);
  t.mock.method(globalThis, "setTimeout", (done, ms, ...rest) => ms !== everyMs ? later(done, ms, ...rest) : later(() => {
    virtual += ms;
    if (virtual - killedAt > 60_000 && alive(leftover())) kill(leftover(), "SIGKILL");
    done();
  }, 1));
  t.mock.method(process, "kill", (pid, signal) => {
    if (signal !== "SIGKILL" || pid !== leftover()) return kill(pid, signal);
    killedAt = virtual;
    return true;
  });
  options.say = (line) => {
    if (line.includes("left running by the engine")) reportedAt = virtual;
    options.lines.push(line);
  };
  const waitedAfterTheKill = async (graceMs, killWaitMs) => {
    await rm(pids, { force: true });
    options.lines.length = 0;
    options.reap = { settleMs: 300, graceMs, killWaitMs, everyMs };
    [killedAt, reportedAt] = [];
    try {
      assert.equal(await runLane(options), 0, await readFile(options.err, "utf8"));
      assert.match(options.lines.join("\n"), new RegExp(`left running by the engine, stopped by SIGKILL: pid ${leftover()} `));
      assert.notEqual(killedAt, undefined, "the runner's SIGKILL of the leftover was held back");
      return reportedAt - killedAt;
    } finally {
      if (alive(leftover())) kill(leftover(), "SIGKILL");
    }
  };
  try {
    const waited = await waitedAfterTheKill(6_000, 1_000);
    assert.ok(waited >= 700, `waited ${waited} ms after the kill: the wait after SIGKILL is on killWaitMs, 1000 ms`);
    assert.ok(waited < 3_500, `waited ${waited} ms after the kill: the wait after SIGKILL is not on graceMs, 6000 ms`);
    const shortGrace = await waitedAfterTheKill(1_000, 6_000);
    assert.ok(shortGrace >= 5_700, `waited ${shortGrace} ms after the kill: the wait after SIGKILL is on killWaitMs, 6000 ms, not on graceMs, 1000 ms`);
    assert.ok(shortGrace < 8_500, `waited ${shortGrace} ms after the kill: the wait after SIGKILL is on killWaitMs, 6000 ms`);
  } finally {
    t.mock.restoreAll();
  }
});

test("4.43 · a watcher a lane starts by its hand-over outlives the lane: the runner does not stop it", { skip: process.platform !== "linux" && "platform:linux: the runner reads what is left running from /proc" }, async (t) => {
  const options = await lane(t);
  await force(options, "claude");
  const pid = join(options.home, "watcher.pid");
  const watch = new URL("./watch.mjs", import.meta.url).href;
  options.commands.claude = command(`import(${JSON.stringify(watch)}).then(({ freeOf }) => {
    const watcher = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "lane-watcher"], { env: freeOf(process.env), detached: true, stdio: "ignore" });
    watcher.unref(); require("node:fs").writeFileSync(${JSON.stringify(pid)}, String(watcher.pid)); });`);
  options.reap = { settleMs: 300, graceMs: 1_000, everyMs: 100 };
  assert.equal(await runLane(options), 0, await readFile(options.err, "utf8"));
  const watcher = Number(await readFile(pid, "utf8"));
  t.after(() => { try { process.kill(watcher, "SIGKILL"); } catch { } });
  assert.doesNotThrow(() => process.kill(watcher, 0), "the watcher is still running");
  assert.doesNotMatch(options.lines.join("\n"), /left running by the engine/);
});

test("1.25 · a lane of a project other than storytree reaches the library through the installed storytree command, run in its checkout, on every platform, and probes the library with a read any project answers", async (t) => {
  for (const platform of ["linux", "win32"]) assert.deepEqual(storytreeCommand(["arc", "list"], platform, "storytree-website"), ["storytree", ["arc", "list"]], platform);
  assert.deepEqual(storytreeCommand(["arc", "list"], "linux", "storytree-website", ["/bin/st", "--quiet"]), ["/bin/st", ["--quiet", "arc", "list"]]);
  const probed = [];
  assert.deepEqual(await refusals({ project: "storytree-website", platform: "linux", probe: async (file, args) => { probed.push([file, ...args]); } }), []);
  assert.deepEqual(probed.find((call) => call[0] !== "gh"), ["storytree", "arc", "list"], "no storytree record, which another project's library lacks");

  const options = await lane(t);
  await writeFile(join(options.home, ".storytree", "secrets.json"), "{}");
  const record = join(options.home, "storytree-calls.jsonl");
  options.commands.storytree = command(`const fs=require('node:fs');const a=process.argv.slice(1);fs.appendFileSync(${JSON.stringify(record)},JSON.stringify({args:a,cwd:process.cwd()})+'\\n');`
    + `console.log(a[0]==='library'?'arc_site':'Raised question_9 on arc_site.');`);
  Object.assign(options, { increment: "increment_site", project: "storytree-website" });
  assert.equal(await main(["run", options.brief, options.log, options.err], options), 75);
  const calls = (await readFile(record, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(calls.map((call) => call.args.slice(0, 2)), ["library read", "question new"].map((said) => said.split(" ")));
  assert.equal(calls[1].args[calls[1].args.indexOf("--arc") + 1], "arc_site", "asked on its increment's arc, read from its own project");
  for (const call of calls) assert.equal(await realpath(call.cwd), await realpath(options.cwd));
});

test("1.26 · a lane started from the command line in another project's checkout runs as that project: it reaches storytree through the installed command there", async (t) => {
  const options = await lane(t);
  await writeFile(join(options.home, ".storytree", "secrets.json"), "{}");
  await mkdir(join(options.cwd, ".storytree"));
  await writeFile(join(options.cwd, ".storytree", "project.json"), JSON.stringify({ project: "storytree-website" }));
  const record = join(options.home, "storytree-calls.jsonl");
  options.commands.storytree = command(`const fs=require('node:fs');const a=process.argv.slice(1);fs.appendFileSync(${JSON.stringify(record)},JSON.stringify({args:a,cwd:process.cwd()})+'\\n');`
    + `console.log(a[0]==='library'?'arc_site':'Raised question_9 on arc_site.');`);
  options.increment = "increment_site";
  options.cwd = join(options.cwd, "packages");
  await mkdir(options.cwd);
  assert.equal(await main(["run", options.brief, options.log, options.err], options), 75);
  const calls = (await readFile(record, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(calls.map((call) => call.args.slice(0, 2)), ["library read", "question new"].map((said) => said.split(" ")), "the lane-token question, asked in the checkout's own library");
});

test("1.26 · a folder whose nearest project file names no project runs as storytree: none up to the root, one that does not parse, or one with an empty project", async (t) => {
  const top = await mkdtemp(join(tmpdir(), "checkout-project-"));
  t.after(() => removeTemp(top));
  const inner = join(top, "a", "b");
  await mkdir(inner, { recursive: true });
  assert.equal(await checkoutProject(inner), "storytree", "no project file up to the root");
  await mkdir(join(top, ".storytree"));
  await writeFile(join(top, ".storytree", "project.json"), "{ not json");
  assert.equal(await checkoutProject(inner), "storytree", "a file that does not parse");
  await writeFile(join(top, ".storytree", "project.json"), JSON.stringify({ project: "" }));
  assert.equal(await checkoutProject(inner), "storytree", "an empty project");
  await writeFile(join(top, ".storytree", "project.json"), JSON.stringify({ project: "storytree-website" }));
  assert.equal(await checkoutProject(inner), "storytree-website", "the nearest one that names a project");
});

test("1.27 · under systemd on Linux a lane's engine runs in a memory-limited scope of its own; elsewhere, or with no limit, as it is", () => {
  const engine = ["claude", "-p", "brief"];
  assert.deepEqual(laneScope(engine, { unit: "storytree-lane-1.scope", memoryMax: "17179869184", env: { INVOCATION_ID: "x" }, platform: "linux" }),
    { unit: "storytree-lane-1.scope", command: ["systemd-run", "--user", "--scope", "--quiet", "--unit=storytree-lane-1.scope", "-p", "MemoryMax=17179869184", "-p", "OOMPolicy=stop", ...engine] });
  assert.deepEqual(laneScope(engine, { unit: "u", memoryMax: "1", env: {}, platform: "linux" }), { command: engine }, "not under systemd");
  assert.deepEqual(laneScope(engine, { unit: "u", memoryMax: "1", env: { INVOCATION_ID: "x" }, platform: "win32" }), { command: engine });
  assert.deepEqual(laneScope(engine, { unit: "u", env: { INVOCATION_ID: "x" }, platform: "linux" }), { command: engine }, "no limit");
});

test("29.1 · a scope's CPUQuota is 100 times its allowed cores beside MemoryMax and OOMPolicy; a CPU limit alone scopes, and elsewhere or with neither limit the command is unchanged", () => {
  const engine = ["claude", "-p", "brief"];
  const scoped = { unit: "u", memoryMax: "1", cpu: 3, env: { INVOCATION_ID: "x" }, platform: "linux" };
  assert.deepEqual(laneScope(engine, scoped), { unit: "u", command: ["systemd-run", "--user", "--scope", "--quiet", "--unit=u",
    "-p", "MemoryMax=1", "-p", "CPUQuota=300%", "-p", "OOMPolicy=stop", ...engine] });
  assert.deepEqual(laneScope(engine, { ...scoped, memoryMax: undefined }), { unit: "u", command: ["systemd-run", "--user", "--scope", "--quiet", "--unit=u",
    "-p", "CPUQuota=300%", "-p", "OOMPolicy=stop", ...engine] });
  for (const [label, options] of [
    ["off Linux", { ...scoped, platform: "win32" }],
    ["outside a service", { ...scoped, env: {} }],
    ["with neither limit", { unit: "u", env: { INVOCATION_ID: "x" }, platform: "linux" }],
  ]) assert.deepEqual(laneScope(engine, options), { command: engine }, label);
});

test("29.1 · allowed cores default to the box's cores less one lane's share, never below that share, and laneCpu overrides them", async () => {
  const laneCpu = poolConfig.laneCpu ?? (() => undefined);
  assert.equal(await laneCpu({ box: { cores: 12 } }), 10);
  assert.equal(await laneCpu({ box: { cores: 1 } }), 2);
  assert.equal(await laneCpu({ laneCpu: 5, box: { cores: 12 } }), 5);
});

async function fakeScope(options) {
  options.env.INVOCATION_ID = "test-service";
  const bin = join(options.home, "bin");
  await mkdir(bin);
  const fake = join(bin, "systemd-run");
  await writeFile(fake, `#!/usr/bin/env node
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
fs.writeFileSync(process.env.SCOPE_ARGS, JSON.stringify(args));
const at = args.indexOf(process.execPath);
if (at < 0) process.exit(98);
const result = spawnSync(args[at], args.slice(at + 1), { stdio: "inherit" });
process.exit(result.status ?? 99);
`);
  await chmod(fake, 0o755);
  options.env.PATH = [bin, options.env.PATH].join(delimiter);
  options.env.SCOPE_ARGS = join(options.home, "scope-args.json");
  return async () => {
    const scoped = JSON.parse(await readFile(options.env.SCOPE_ARGS, "utf8").catch(() => "[]"));
    return { scoped, properties: scoped.slice(0, scoped.indexOf(process.execPath)).flatMap((argument, index) => argument === "-p" ? [scoped[index + 1]] : []) };
  };
}

test("29.1 · the runner passes the configured CPU limit into its engine's systemd scope", { skip: process.platform !== "linux" && "platform:linux: the lane's scope is a systemd user scope, and the stand-in systemd-run runs by its shebang line" }, async (t) => {
  const options = await lane(t);
  const scopeOf = await fakeScope(options);
  await writeFile(join(options.home, ".storytree", "agent-pool.json"), JSON.stringify({ laneCpu: 3, laneMemory: "64M", machineOnly: true }));
  await force(options, "claude");
  assert.equal(await runLane(options), 0, await readFile(options.err, "utf8"));
  const { scoped, properties } = await scopeOf();
  assert.deepEqual(properties, ["MemoryMax=64M", "CPUQuota=300%", "CPUWeight=20", "OOMPolicy=stop"], scoped.join(" "));
});

test("30.6 · a scope given a weight carries CPUWeight beside its other properties, and one given none carries none", () => {
  const engine = ["claude", "-p", "brief"];
  const scoped = { unit: "u", memoryMax: "1", cpu: 3, env: { INVOCATION_ID: "x" }, platform: "linux" };
  assert.deepEqual(laneScope(engine, { ...scoped, weight: 20 }), { unit: "u", command: ["systemd-run", "--user", "--scope", "--quiet", "--unit=u",
    "-p", "MemoryMax=1", "-p", "CPUQuota=300%", "-p", "CPUWeight=20", "-p", "OOMPolicy=stop", ...engine] });
  assert.deepEqual(laneScope(engine, scoped).command.filter((word) => /^CPUWeight/.test(word)), [], "no weight, no property");
});

test("30.6 · a lane's engine scope runs at CPUWeight=20, below the default weight a session manager run's scope keeps: `run --manager` sets none", { skip: process.platform !== "linux" && "platform:linux: the lane's scope is a systemd user scope, and the stand-in systemd-run runs by its shebang line" }, async (t) => {
  const options = await lane(t);
  const scopeOf = await fakeScope(options);
  await writeFile(join(options.home, ".storytree", "agent-pool.json"), JSON.stringify({ laneCpu: 3, laneMemory: "64M", machineOnly: true }));
  await force(options, "claude");
  assert.equal(await main(["run", options.brief, options.log, options.err], options), 0, options.lines.join("\n"));
  assert.deepEqual((await scopeOf()).properties, ["MemoryMax=64M", "CPUQuota=300%", "CPUWeight=20", "OOMPolicy=stop"], "a lane runs at weight 20");
  assert.equal(await main(["run", "--manager", options.brief, options.log, options.err], options), 0, options.lines.join("\n"));
  assert.deepEqual((await scopeOf()).properties, ["MemoryMax=64M", "CPUQuota=300%", "OOMPolicy=stop"], "a session manager run keeps systemd's default weight");
});

test("1.27 · a lane whose engine runs out of its scope's memory is killed alone, recorded failed and ends OUT_OF_MEMORY, never as signalled or failing at once; one within its limit ends as usual", { skip: (process.platform !== "linux" || !process.env.INVOCATION_ID) && "platform:linux under systemd: the lane's scope is a systemd user scope" }, async (t) => {
  const options = await lane(t);
  options.env.INVOCATION_ID = process.env.INVOCATION_ID;
  await writeFile(join(options.home, ".storytree", "agent-pool.json"), JSON.stringify({ laneMemory: "64M", machineOnly: true }));
  await force(options, "claude");
  options.increment = "increment_abc";
  options.heads = async () => ({});
  options.storytree = async () => "";
  const recorded = [];
  options.failed = async (failure) => { recorded.push(failure); return [failure]; };

  options.commands.claude = command("console.log(require('node:fs').readFileSync('/proc/self/cgroup', 'utf8').trim()); require('node:fs').writeFileSync(process.env.LANES_DIR + '/report.md', 'done');");
  options.increment = undefined;
  assert.equal(await runLane(options), 0, "within its limit the engine ends as usual");
  assert.match(await readFile(options.log, "utf8"), /\/storytree-lane-[\w-]+\.scope$/m, "in a scope of its own");
  assert.equal(recorded.length, 0);

  options.increment = "increment_abc";
  const session = "8d2e3f40-0000-4000-8000-0000000000bb";
  const told = [];
  options.storytree = async (args) => (told.push(args), args[0] === "noticeboard"
    ? `1 claim now:\n  - increment increment_abc  Claude Code ${session} (gone, on claude/increment-abc-x), since 2026-10-06T00:00:00Z: build\n` : "");
  options.commands.claude = command(`${capOwnSwap()} process.title = 'oom-probe-1.27'; console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)}})); const held = []; for (;;) held.push(Buffer.alloc(1e6, 1));`);
  const code = await runLane(options);
  assert.equal(code, OUT_OF_MEMORY);
  assert.ok(![SIGNALED, 75, 0].includes(OUT_OF_MEMORY));
  assert.equal(recorded.length, 1, "recorded failed, so the pool offers a runaway no more after its third");
  assert.equal(recorded[0].increment, "increment_abc");
  assert.match(recorded[0].why, /killed out of memory/);
  assert.deepEqual(recorded[0].logs, [options.log]);
  assert.ok(options.lines.some((line) => /lane killed out of memory .*exit 77, recorded failed$/.test(line)), options.lines.join("\n"));
  assert.deepEqual(told.filter((args) => args[1] === "release").map((args) => args.slice(0, 5)), [["workspace", "release", "increment_abc", "--holder", session]],
    "its dead session's claim is released (1.28)");
});

test("1.31 · a lane killed out of memory leaves residue naming its scope's largest processes at the kill, by pid, command line and memory (resident and swapped), the grower among them though the kill lands elsewhere", { skip: (process.platform !== "linux" || !process.env.INVOCATION_ID) && "platform:linux under systemd: the lane's scope is a systemd user scope" }, async (t) => {
  const options = await lane(t);
  options.env.INVOCATION_ID = process.env.INVOCATION_ID;
  await writeFile(join(options.home, ".storytree", "agent-pool.json"), JSON.stringify({ laneMemory: "160M", machineOnly: true }));
  await force(options, "claude");
  options.increment = "increment_abc";
  options.heads = async () => ({});
  options.failed = async (failure) => [failure];
  options.holdersEveryMs = 50;
  const edits = [];
  options.storytree = async (args) => {
    if (args[0] === "library" && args[1] === "read") return "The increment's body.";
    if (args[0] === "arc" && args[1] === "increment" && args[2] === "edit") edits.push(args[args.indexOf("--body") + 1]);
    return "";
  };
  const grower = "/* holder-grows-1.31 */ const held = []; for (let n = 0; n < 20; n++) held.push(Buffer.alloc(5e6, 1)); process.send('held'); setInterval(() => {}, 1000);";
  options.commands.claude = command(`${capOwnSwap()}
    process.title = 'oom-probe-1.31';
    const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grower)}], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    child.once('message', () => setTimeout(() => { const held = []; setInterval(() => held.push(Buffer.alloc(1e6, 1)), 5); }, 20 * ${options.holdersEveryMs}));`);
  assert.equal(await runLane(options), OUT_OF_MEMORY);
  const residue = edits.find((body) => /killed out of memory/.test(body));
  assert.ok(residue, `residue written: ${edits.join("\n---\n")}`);
  assert.ok(residue.startsWith("The increment's body.\n\nResidue (lane runner, 2026-10-06): "), residue);
  const named = /pid (\d+), (\d+) MB resident(?: and (\d+) MB swapped)?: [^;]*holder-grows-1\.31/.exec(residue);
  assert.ok(named, `the grower is named with its pid and memory: ${residue}`);
  assert.ok(Number(named[2]) + Number(named[3] ?? 0) >= 90, `its memory is what it held, resident or swapped out near the limit: ${named[0]}`);
});

function startingLibrary({ refuse } = {}) {
  const calls = [];
  let holder;
  const storytree = async (args, as) => {
    calls.push({ args, as: as?.as, harness: as?.harness, cwd: as?.cwd });
    if (args[0] === "workspace" && args[1] === "increment_abc") {
      if (refuse) throw Object.assign(new Error("Command failed"), { stderr: `${refuse}\n` });
      holder = as?.as;
      return "Made workspace /checkout/.claude/worktrees/abc\nBranch: claude/increment-abc-1, from freshly fetched origin/main.\n";
    }
    if (args[0] === "workspace" && args[1] === "claim" && args[2] === "increment_abc") holder = as?.as;
    if (args[0] === "workspace" && args[1] === "release" && args[2] === "increment_abc" && holder === as?.as) holder = undefined;
    if (args[0] === "noticeboard") {
      if (!holder) return "0 claims now.\n";
      return `2 claims now:\n  - increment increment_abc  storytree ${holder} (live), since then: Build the thing\n  - capability capability_1  storytree ${holder} (live), since then: Build the thing\n`;
    }
    return "";
  };
  return { calls, storytree };
}
const told = `const fs=require('node:fs');console.log(JSON.stringify({type:'thread.started',thread_id:'thread-codex'}));fs.appendFileSync(process.env.LANE_ARGS,JSON.stringify({args:process.argv.slice(1),cwd:process.cwd()})+'\\n');setTimeout(()=>{},300);`;

test("14.1 · a pool lane's engine starts as the session that holds its increment and listed capabilities, with its worktree made: Claude as the id claimed for it, Codex once its first event names its own", async (t) => {
  const options = await lane(t);
  options.env.LANE_ARGS = join(options.home, "args.jsonl");
  options.commands = { claude: command(told), codex: command(told) };
  options.lane = { name: "Build the thing", increment: "increment_abc" };
  const exits = [];
  options.exited = async (line) => { exits.push(line.session); };

  await force(options, "claude");
  let library = startingLibrary();
  assert.equal(await runLane({ ...options, storytree: library.storytree }), 0);
  let ran = JSON.parse((await readFile(options.env.LANE_ARGS, "utf8")).trim());
  const [made] = library.calls;
  assert.deepEqual(made.args, ["workspace", "increment_abc", "--reason", "Build the thing"]);
  assert.equal(made.harness, "claude-code");
  assert.equal(made.cwd, options.cwd, "the workspace is made from the main checkout");
  assert.deepEqual(ran.args.slice(2, 4), ["--session-id", made.as], "the engine runs as the session that claimed");
  assert.equal(await realpath(ran.cwd), await realpath(options.cwd), "and starts in the main checkout (ADR-1229)");
  assert.match(pastTextsParagraph(ran.args[1], join(options.lanesDir, "lane.texts")), /^## Started for you by the lane runner\n\n.*holds increment_abc and every capability in its queue-time prediction \(a Codex session from its first event\)\. The taking session still claims what it actually needs, including capabilities discovered mid-work\. .*\/checkout\/\.claude\/worktrees\/abc, on branch claude\/increment-abc-1/);
  assert.ok(!ran.args[1].includes("every capability on its list"), ran.args[1]);
  assert.ok(ran.args[1].endsWith(await readFile(options.brief, "utf8")), "followed by the brief it was given");
  assert.ok(!options.lines.some((line) => /not recorded|claims moved/.test(line)), "a Claude engine's id is never heard for: it was chosen");

  await rm(options.env.LANE_ARGS);
  await force(options, "codex");
  library = startingLibrary();
  assert.equal(await runLane({ ...options, storytree: library.storytree }), 0);
  ran = JSON.parse((await readFile(options.env.LANE_ARGS, "utf8")).trim());
  const stand = library.calls[0];
  assert.equal(stand.harness, undefined, "the runner's stand-in claims for Codex, which has not said its id");
  assert.ok(!ran.args.includes("--session-id"));
  const moved = library.calls.slice(1).map(({ args, as, harness, cwd }) => ({ args: args.join(" "), as, harness, cwd }));
  const worktree = "/checkout/.claude/worktrees/abc";
  assert.deepEqual(moved.filter((call) => call.args !== "noticeboard" && !call.args.startsWith("session name Build") && !/^(processes|session close-out)/.test(call.args) && !call.args.includes("--holder thread-codex")), [
    { args: "workspace release increment_abc", as: stand.as, harness: undefined, cwd: worktree },
    { args: "workspace release capability_1", as: stand.as, harness: undefined, cwd: worktree },
    { args: "workspace claim increment_abc --reason Build the thing", as: "thread-codex", harness: "codex", cwd: worktree },
    { args: "workspace claim capability_1 --reason Build the thing", as: "thread-codex", harness: "codex", cwd: worktree },
  ], "moved to Codex's own session once its log names it");
  assert.ok(exits.includes(stand.as), "the stand-in reads ended once it has let them go");
});

test("14.2 · a capability refused at a pool lane's start starts no engine, leaves its increment waiting on that capability, and ends CLAIM_REFUSED", async (t) => {
  const options = await lane(t);
  options.env.LANE_ARGS = join(options.home, "args.jsonl");
  options.commands = { claude: command(told), codex: command(told) };
  options.lane = { name: "Build the thing", increment: "increment_abc" };
  for (const engine of ["claude", "codex"]) {
    await force(options, engine);
    const library = startingLibrary({ refuse: "capability_9, on increment_abc's capabilities list, is held by Claude Code session other for increment_z: theirs. Pick other work." });
    assert.equal(await runLane({ ...options, storytree: library.storytree }), CLAIM_REFUSED);
    await assert.rejects(readFile(options.env.LANE_ARGS), { code: "ENOENT" }, "no engine ran");
    assert.equal(library.calls[1].args.slice(0, 6).join(" "), "arc increment wait increment_abc --on capability_9");
    assert.ok(!library.calls.some((call) => call.args[0] === "session"), "nothing named for a lane that never ran");
    assert.match(options.lines.at(-1), /not starting increment_abc: .*it waits on capability_9: exit 78$/);
  }
  assert.notEqual(CLAIM_REFUSED, 75);
});

test("14.3 · a pool lane's session, and a fix session the watcher starts with --name, is named before its engine starts; a name is cut to 40 characters", async (t) => {
  const options = await lane(t);
  options.env.LANE_ARGS = join(options.home, "args.jsonl");
  options.commands = { claude: command(told), codex: command(told) };
  await force(options, "claude");
  const pool = startingLibrary();
  options.lane = { name: "Build the thing", increment: "increment_abc" };
  assert.equal(await runLane({ ...options, storytree: pool.storytree }), 0);
  const named = pool.calls.find((call) => call.args[0] === "session");
  assert.deepEqual(named.args, ["session", "name", "Build the thing"]);
  assert.equal(named.as, pool.calls[0].as);

  await rm(options.env.LANE_ARGS);
  delete options.lane;
  const fix = startingLibrary();
  assert.equal(await main(["run", "--name", "Fix PR #5, session 1", options.brief, options.log, options.err], { ...options, storytree: fix.storytree }), 0);
  const ran = JSON.parse((await readFile(options.env.LANE_ARGS, "utf8")).trim());
  assert.deepEqual(fix.calls.filter(({ args }) => args[0] !== "noticeboard").map(({ args, harness }) => ({ args, harness })), [{ args: ["session", "name", "Fix PR #5, session 1"], harness: "claude-code" }], "named, claiming nothing");
  assert.deepEqual(ran.args.slice(2, 4), ["--session-id", fix.calls[0].as]);

  assert.equal(sessionName("A pool lane starts claimed, in its worktree, named and briefed"), "A pool lane starts claimed, in its work…");
  assert.equal([...sessionName("x".repeat(80))].length, 40);
  assert.equal(sessionName("Short"), "Short");
});

test("14.11 · a runner started with --fix <pr>:<increment>:<key> records `workspace fix-started` once per lane as the engine's session, Claude's chosen before it starts and Codex's once its first event names it; one started without --fix records none; a malformed --fix is refused with the usage line, exit 2", async (t) => {
  const options = await lane(t);
  options.env.LANE_ARGS = join(options.home, "args.jsonl");
  options.commands = { claude: command(told), codex: command(told) };
  const started = (library) => library.calls.filter(({ args }) => args[0] === "workspace" && args[1] === "fix-started");
  const fix = ["--name", "Fix PR #5, session 1", "--fix", "5:increment_abc:fix-5-1"];
  const expected = ["workspace", "fix-started", "5", "--increment", "increment_abc", "--fix", "fix-5-1"];

  await force(options, "claude");
  const claude = startingLibrary();
  assert.equal(await main(["run", ...fix, options.brief, options.log, options.err], { ...options, storytree: claude.storytree }), 0);
  const ran = JSON.parse((await readFile(options.env.LANE_ARGS, "utf8")).trim());
  assert.deepEqual(started(claude).map(({ args, as, harness, cwd }) => ({ args, as, harness, cwd })), [{ args: expected, as: ran.args[3], harness: "claude-code", cwd: options.cwd }], "recorded as the session the engine runs as");

  await rm(options.env.LANE_ARGS);
  const reversed = startingLibrary();
  assert.equal(await main(["run", "--fix", "5:increment_abc:fix-5-1", "--name", "Fix PR #5, session 1", options.brief, options.log, options.err], { ...options, storytree: reversed.storytree }), 0);
  assert.deepEqual(started(reversed).map(({ args }) => args), [expected], "beside --name in either order");

  await rm(options.env.LANE_ARGS);
  await force(options, "codex");
  const codex = startingLibrary();
  assert.equal(await main(["run", ...fix, options.brief, options.log, options.err], { ...options, storytree: codex.storytree }), 0);
  assert.deepEqual(started(codex).map(({ args, as, harness }) => ({ args, as, harness })), [{ args: expected, as: "thread-codex", harness: "codex" }], "Codex's own session, once its first event names it");

  await rm(options.env.LANE_ARGS);
  options.env.FAST_FAIL_S = "0";
  options.commands.codex = command(`console.log(JSON.stringify({type:'thread.started',thread_id:'thread-codex'}));setTimeout(()=>{console.log(JSON.stringify({type:'turn.failed',error:{message:'usage limit'}}));process.exitCode=1;},300);`);
  const handover = startingLibrary();
  assert.equal(await main(["run", ...fix, options.brief, options.log, options.err], { ...options, storytree: handover.storytree }), 0);
  assert.equal(started(handover).length, 1, "once per lane though Codex then Claude ran its engine");

  await rm(options.env.LANE_ARGS);
  await force(options, "claude");
  const plain = startingLibrary();
  assert.equal(await main(["run", "--name", "Fix PR #5, session 1", options.brief, options.log, options.err], { ...options, storytree: plain.storytree }), 0);
  assert.deepEqual(started(plain), [], "a runner started without --fix records none");

  await rm(options.env.LANE_ARGS);
  for (const bad of ["5:increment_abc", "five:increment_abc:fix-5-1", "5:increment_abc:fix-5-1:extra", ""]) {
    const lines = [], refused = startingLibrary();
    assert.equal(await main(["run", "--name", "Fix PR #5, session 1", "--fix", bad, options.brief, options.log, options.err], { ...options, say: (line) => lines.push(line), storytree: refused.storytree }), 2, bad);
    assert.match(lines.join("\n"), /^usage: runner\.mjs run /, bad);
    assert.deepEqual(refused.calls, [], `${bad}: nothing recorded`);
    await assert.rejects(readFile(options.env.LANE_ARGS), { code: "ENOENT" }, `${bad}: no engine ran`);
  }
});

test("14.1 · a session carrying a pool lane on (Codex handed to Claude at its limit) has the claims and the name moved to it before it starts, and a Codex run that never says its id leaves the stand-in letting them go", async (t) => {
  const options = await lane(t);
  options.env.FAST_FAIL_S = "0";
  options.env.LANE_ARGS = join(options.home, "args.jsonl");
  options.lane = { name: "Build the thing", increment: "increment_abc" };
  options.commands.codex = command(`console.log(JSON.stringify({type:'thread.started',thread_id:'thread-codex'}));setTimeout(()=>{console.log(JSON.stringify({type:'turn.failed',error:{message:'usage limit'}}));process.exitCode=1;},300);`);
  options.commands.claude = command(told);
  let library = startingLibrary();
  assert.equal(await runLane({ ...options, storytree: library.storytree }), 0);
  const ran = JSON.parse((await readFile(options.env.LANE_ARGS, "utf8")).trim());
  const claude = ran.args[3];
  const by = (session) => library.calls.filter((call) => call.as === session).map((call) => call.args.slice(0, 3).join(" "));
  assert.deepEqual(by("thread-codex").filter((one) => one.startsWith("workspace release")), ["workspace release increment_abc", "workspace release capability_1"]);
  assert.deepEqual(by(claude).slice(0, 3), ["workspace claim increment_abc", "workspace claim capability_1", "session name Build the thing"], "Claude's chosen session takes the claims and the name before it starts");
  assert.equal(ran.args[2], "--session-id", "and Claude runs as the session that took them");

  await rm(options.env.LANE_ARGS);
  await force(options, "codex");
  options.commands.codex = command("process.exitCode=0;");
  library = startingLibrary();
  await runLane({ ...options, storytree: library.storytree });
  const stand = library.calls[0].as;
  assert.deepEqual(by(stand).filter((one) => one.startsWith("workspace release")), ["workspace release increment_abc", "workspace release capability_1"], "the stand-in lets them go");
});

test("14.1 · a workspace refused for the work's own reason (its open pull request) claims the increment where the lane starts and says why no worktree was made; refused again, it starts nothing", async () => {
  const calls = [];
  let again = false;
  const storytree = async (args, as) => {
    calls.push({ args: args.join(" "), as: as.as });
    if (args[1] === "increment_abc") throw Object.assign(new Error("failed"), { stderr: "PR #12 is already open for increment_abc on claude/increment-abc-1: carry on there.\n" });
    if (args[1] === "claim" && again) throw Object.assign(new Error("failed"), { stderr: "increment_abc is held by Claude Code session other: theirs.\n" });
    return "";
  };
  const opened = await openLane({ increment: "increment_abc", name: "Build", as: "s-1", cwd: "/checkout", storytree, dated: () => {} });
  assert.deepEqual(opened, { session: "s-1", note: "PR #12 is already open for increment_abc on claude/increment-abc-1: carry on there." });
  assert.deepEqual(calls.map((call) => call.args), ["workspace increment_abc --reason Build", "workspace claim increment_abc --reason Build", "session name Build"]);
  again = true;
  assert.match((await openLane({ increment: "increment_abc", name: "Build", as: "s-1", cwd: "/checkout", storytree, dated: () => {} })).refused, /is held by Claude Code session other/);
});

const STRANDED = "/checkout/.claude/worktrees/increment-abc-f45959";
const stranded = `Workspace setup refused: increment_abc already has local work main does not: claude/increment-abc-f45959, 2 commits ahead of origin/main, checked out at ${STRANDED}. Carry it on (claim increment_abc from inside its worktree, or check the branch out into one with git worktree add and attach that folder) or delete the branch, or make a workspace despite it\n`;

test("14.13 · a workspace refused because the increment's own worktree holds local work claims it from that worktree, on its branch, and the brief says the lane resumes it", async () => {
  const calls = [];
  const storytree = async (args, as) => {
    calls.push({ args: args.join(" "), cwd: as.cwd });
    if (args[1] === "increment_abc") throw Object.assign(new Error("failed"), { stderr: stranded });
    return "";
  };
  const opened = await openLane({ increment: "increment_abc", name: "Build", as: "s-1", cwd: "/checkout", storytree, dated: () => {} });
  assert.equal(opened.refused, undefined, "the start was not refused");
  assert.deepEqual(calls, [
    { args: "workspace increment_abc --reason Build", cwd: "/checkout" },
    { args: "workspace claim increment_abc --reason Build", cwd: STRANDED },
    { args: "session name Build", cwd: STRANDED },
  ], "the claim runs from the checked-out folder, and nothing after the refusal runs on the main checkout");
  assert.equal(opened.folder, STRANDED);
  assert.equal(opened.branch, "claude/increment-abc-f45959");
  const brief = openedBrief({ opened, name: "Build", increment: "increment_abc" });
  assert.match(brief, new RegExp(`${STRANDED}.*claude/increment-abc-f45959`), "the brief names the worktree and its branch");
  assert.match(brief, /resum/i, "the brief says the lane resumes earlier work");
  assert.doesNotMatch(brief, /cut from freshly fetched origin\/main/);
});

test("14.13 · an increment held by another session, claimed from its own worktree, is refused and nothing is claimed on the main checkout", async () => {
  const calls = [];
  const storytree = async (args, as) => {
    calls.push({ args: args.join(" "), cwd: as.cwd });
    if (args[1] === "increment_abc") throw Object.assign(new Error("failed"), { stderr: stranded });
    if (args[1] === "claim") throw Object.assign(new Error("failed"), { stderr: "increment_abc is held by Claude Code session other: theirs.\n" });
    return "";
  };
  const opened = await openLane({ increment: "increment_abc", name: "Build", as: "s-1", cwd: "/checkout", storytree, dated: () => {} });
  assert.match(opened.refused, /^increment_abc is held by Claude Code session other: theirs\./);
  assert.deepEqual(calls.filter((call) => call.args.startsWith("workspace claim")), [{ args: "workspace claim increment_abc --reason Build", cwd: STRANDED }], "the only claim attempted ran from the checked-out folder");
  assert.ok(!calls.some((call) => call.cwd === "/checkout" && call.args !== "workspace increment_abc --reason Build"), "nothing but the workspace request ran on the main checkout");
});

test("14.2 · a refusal naming a held capability without its list still sets the increment waiting on that capability", async () => {
  const calls = [];
  const said = "Workspace setup refused: capability_4f3986b4a731 is held by Claude Code session other for increment_z: theirs. Pick other work.";
  const storytree = async (args) => {
    calls.push(args.slice(0, 6));
    if (args[1] === "increment_abc") throw Object.assign(new Error("failed"), { stderr: `${said}\n` });
    return "";
  };
  const opened = await openLane({ increment: "increment_abc", name: "Build", as: "s-1", cwd: "/checkout", storytree, dated: () => {} });
  assert.deepEqual(opened, { refused: said, capability: "capability_4f3986b4a731" });
  assert.deepEqual(calls, [["workspace", "increment_abc", "--reason", "Build"], ["arc", "increment", "wait", "increment_abc", "--on", "capability_4f3986b4a731"]]);
});

test("14.13 · local work one commit ahead, its folder followed by another branch or by nothing, is claimed from that folder on that branch", async () => {
  for (const rest of ["; claude/increment-abc-2, 3 commits ahead of origin/main, checked out at /work/two. Carry it on", ""]) {
    const said = `Workspace setup refused: increment_abc already has local work main does not: claude/increment-abc-1, 1 commit ahead of origin/main, checked out at /work/one${rest}`;
    const storytree = async (args) => {
      if (args[1] === "increment_abc") throw Object.assign(new Error("failed"), { stderr: said });
      return "";
    };
    const opened = await openLane({ increment: "increment_abc", name: "Build", as: "s-1", cwd: "/checkout", storytree, dated: () => {} });
    assert.deepEqual([opened.folder, opened.branch, opened.resumed], ["/work/one", "claude/increment-abc-1", true], JSON.stringify(rest));
  }
});

test("14.5 · a read-only or blind pool lane's engine starts as the session holding its increment, claimed without a worktree and named; a refused claim starts no engine", async (t) => {
  const options = await lane(t);
  options.env.LANE_ARGS = join(options.home, "args.jsonl");
  options.commands = { claude: command(told), codex: command(told) };
  options.lane = { name: "Look at the thing", increment: "increment_abc", worktree: false };
  await force(options, "claude");
  const library = startingLibrary();
  assert.equal(await runLane({ ...options, storytree: library.storytree }), 0);
  const ran = JSON.parse((await readFile(options.env.LANE_ARGS, "utf8")).trim());
  assert.deepEqual(library.calls.slice(0, 2).map(({ args, as, harness, cwd }) => ({ args: args.join(" "), as, harness, cwd })), [
    { args: "workspace claim increment_abc --reason Look at the thing", as: ran.args[3], harness: "claude-code", cwd: options.cwd },
    { args: "session name Look at the thing", as: ran.args[3], harness: "claude-code", cwd: options.cwd },
  ], "claimed where it starts, never a worktree, and named as the engine's session");
  assert.equal(ran.args[2], "--session-id");
  assert.match(pastTextsParagraph(ran.args[1], join(options.lanesDir, "lane.texts")), /^## Started for you by the lane runner\n\n.*"Look at the thing" and holds increment_abc \(.*No worktree was made: this lane writes no code/);

  await rm(options.env.LANE_ARGS);
  await force(options, "codex");
  const codex = startingLibrary();
  assert.equal(await runLane({ ...options, storytree: codex.storytree }), 0);
  const stand = codex.calls[0];
  assert.deepEqual([stand.args.join(" "), stand.harness], ["workspace claim increment_abc --reason Look at the thing", undefined], "Codex's stand-in claims, with no worktree");
  assert.deepEqual(codex.calls.filter((call) => call.as === "thread-codex").map(({ args, cwd }) => ({ args: args.join(" "), cwd })), [
    { args: "workspace claim increment_abc --reason Look at the thing", cwd: options.cwd },
    { args: "workspace claim capability_1 --reason Look at the thing", cwd: options.cwd },
    { args: "session name Look at the thing", cwd: options.cwd },
  ], "moved to Codex's own session where it started, once its log names it");

  const refused = async (args, as) => {
    if (args[1] === "claim") throw Object.assign(new Error("failed"), { stderr: "increment_abc is held by Claude Code session other: theirs.\n" });
    return library.storytree(args, as);
  };
  await rm(options.env.LANE_ARGS);
  assert.equal(await runLane({ ...options, storytree: refused }), CLAIM_REFUSED);
  await assert.rejects(readFile(options.env.LANE_ARGS), { code: "ENOENT" }, "no engine ran");
});

test("14.5 · a planning lane's session is named after its arc before its engine starts, claiming nothing", async (t) => {
  const options = await lane(t);
  options.env.LANE_ARGS = join(options.home, "args.jsonl");
  options.commands = { claude: command(told), codex: command(told) };
  options.lane = { name: "Plan The arc" };
  for (const engine of ["claude", "codex"]) {
    await force(options, engine);
    const library = startingLibrary();
    assert.equal(await runLane({ ...options, storytree: library.storytree }), 0);
    const named = library.calls.filter((call) => call.args[0] === "session");
    assert.deepEqual(named.map((call) => call.args), [["session", "name", "Plan The arc"]], engine);
    assert.equal(named[0].as, engine === "claude" ? JSON.parse((await readFile(options.env.LANE_ARGS, "utf8")).trim()).args[3] : "thread-codex", `${engine}'s own session`);
    assert.ok(!library.calls.some((call) => call.args[0] === "workspace" && call.args[1] !== "release"), "nothing claimed");
    await rm(options.env.LANE_ARGS);
  }
});

test("14.6 · a build lane's worktree is installed before its engine starts; a failed install is said in its brief, and the lane still starts", async (t) => {
  const options = await lane(t);
  options.env.LANE_ARGS = join(options.home, "args.jsonl");
  options.commands = { claude: command(told), codex: command(told) };
  options.lane = { name: "Build the thing", increment: "increment_abc" };
  await force(options, "claude");
  const installs = [];
  const install = async (folder) => { installs.push({ folder, engineRan: await readFile(options.env.LANE_ARGS).then(() => true, () => false) }); return { installed: true }; };
  assert.equal(await runLane({ ...options, storytree: startingLibrary().storytree, install }), 0);
  assert.deepEqual(installs, [{ folder: "/checkout/.claude/worktrees/abc", engineRan: false }], "the worktree it made is installed, before the engine ran");
  let ran = JSON.parse((await readFile(options.env.LANE_ARGS, "utf8")).trim());
  assert.match(ran.args[1], /cut from freshly fetched origin\/main\. Its packages are installed \(pnpm install --frozen-lockfile\)\./);

  await rm(options.env.LANE_ARGS);
  const failing = async () => ({ failed: "ERR_PNPM_OUTDATED_LOCKFILE  Cannot install with \"frozen-lockfile\"" });
  assert.equal(await runLane({ ...options, storytree: startingLibrary().storytree, install: failing }), 0, "the lane still starts");
  ran = JSON.parse((await readFile(options.env.LANE_ARGS, "utf8")).trim());
  assert.match(ran.args[1], /Its install failed \(pnpm install --frozen-lockfile: ERR_PNPM_OUTDATED_LOCKFILE .*\): run `pnpm install` in it before your first test, typecheck or push\./);
  assert.ok(options.lines.some((line) => /\/checkout\/\.claude\/worktrees\/abc not installed: ERR_PNPM_OUTDATED_LOCKFILE/.test(line)));

  await rm(options.env.LANE_ARGS);
  installs.length = 0;
  options.lane = { name: "Read the thing", increment: "increment_abc", worktree: false };
  assert.equal(await runLane({ ...options, storytree: startingLibrary().storytree, install }), 0);
  assert.deepEqual(installs, [], "a lane with no worktree installs nothing");
});

test("14.6 · installWorktree runs pnpm install --frozen-lockfile in a folder holding a pnpm lockfile, says what a failed one said, and leaves any other folder alone", { skip: process.platform === "win32" && "platform:posix: the fake pnpm is a shell script" }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "lane-install-"));
  t.after(() => removeTemp(home));
  const bin = join(home, "bin"), folder = join(home, "worktree");
  await mkdir(bin); await mkdir(folder);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, INSTALL_ARGS: join(home, "args") };
  await writeFile(join(bin, "pnpm"), '#!/bin/sh\necho "$PWD $*" > "$INSTALL_ARGS"\n[ -f fail ] && { echo " ERR_PNPM_OUTDATED_LOCKFILE  Cannot install"; echo done; exit 1; }\nexit 0\n', { mode: 0o755 });
  assert.deepEqual(await installWorktree(folder, env), {}, "no lockfile, no install");
  await assert.rejects(readFile(env.INSTALL_ARGS), { code: "ENOENT" });
  await writeFile(join(folder, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  assert.deepEqual(await installWorktree(folder, env), { installed: true });
  assert.equal((await readFile(env.INSTALL_ARGS, "utf8")).trim(), `${await realpath(folder)} install --frozen-lockfile`);
  await writeFile(join(folder, "fail"), "");
  assert.deepEqual(await installWorktree(folder, env), { failed: "ERR_PNPM_OUTDATED_LOCKFILE  Cannot install" });
});

test("14.1 · storytree is run as the lane's session: its harness's own variable, else STORYTREE_SESSION_ID, every other caller variable dropped", () => {
  const env = { CLAUDE_CODE_SESSION_ID: "parent", CODEX_THREAD_ID: "parent-thread", STORYTREE_SESSION_ID: "old", PATH: "/bin" };
  assert.deepEqual(sessionEnvironment(env, "s-1", "claude-code"), { CLAUDE_CODE_SESSION_ID: "s-1", PATH: "/bin" });
  assert.deepEqual(sessionEnvironment(env, "t-1", "codex"), { CODEX_THREAD_ID: "t-1", PATH: "/bin" });
  assert.deepEqual(sessionEnvironment(env, "stand-in"), { STORYTREE_SESSION_ID: "stand-in", PATH: "/bin" });
  assert.equal(env.CLAUDE_CODE_SESSION_ID, "parent", "the runner's own environment is not changed");
});

test("14.8 · every engine a lane for an increment runs (Claude, Codex, the Claude a Codex lane hands over to, a resumed one) has STORYTREE_LANE_INCREMENT set to it, replacing an inherited one; a run with no increment has none", async (t) => {
  const options = await lane(t);
  options.env.FAST_FAIL_S = "0";
  options.env.STORYTREE_LANE_INCREMENT = "increment_inherited";
  const runs = join(options.home, "runs.jsonl"), report = join(options.lanesDir, "pool-increment_abc.report.md");
  const record = `const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(runs)},JSON.stringify({resume:process.argv.includes('--resume'),increment:process.env.STORYTREE_LANE_INCREMENT??null})+'\\n');`;
  const reporting = `${record}fs.writeFileSync(${JSON.stringify(report)},'done');`;
  const carried = async () => (await readFile(runs, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  const fresh = async () => { await rm(runs, { force: true }); await rm(report, { force: true }); };
  options.heads = async () => ({});

  options.commands = { claude: command(reporting), codex: command(`console.log(JSON.stringify({type:'thread.started',thread_id:'thread-codex'}));${reporting}`) };
  for (const engine of ["claude", "codex"]) {
    await fresh();
    await force(options, engine);
    assert.equal(await runLane({ ...options, increment: "increment_abc", lane: { name: "Build the thing", increment: "increment_abc" }, storytree: startingLibrary().storytree }), 0);
    assert.deepEqual(await carried(), [{ resume: false, increment: "increment_abc" }], `a ${engine} pool lane`);
  }

  await fresh();
  await force(options, undefined);
  options.commands.codex = command(`${record}console.log(JSON.stringify({type:'thread.started',thread_id:'thread-codex'}));console.log(JSON.stringify({type:'turn.failed',error:{message:'usage limit'}}));process.exitCode=1;`);
  assert.equal(await runLane({ ...options, increment: "increment_abc", lane: { name: "Build the thing", increment: "increment_abc" }, storytree: startingLibrary().storytree }), 0);
  assert.deepEqual(await carried(), [{ resume: false, increment: "increment_abc" }, { resume: false, increment: "increment_abc" }], "the Codex run and the Claude it handed over to");
  assert.match(options.lines.join("\n"), /engine claude \(Codex stopped on its usage limit; handing over/);

  await fresh();
  await force(options, "claude");
  options.commands.claude = command(`${record}console.log(JSON.stringify({type:'system',subtype:'init',session_id:'1aeed14e-4eef-44a7-a5a0-55f748d0a4b5'}));if(process.argv.includes('--resume'))fs.writeFileSync(${JSON.stringify(report)},'done');`);
  assert.equal(await runLane({ ...options, increment: "increment_abc", storytree: async () => "" }), 0);
  assert.deepEqual(await carried(), [{ resume: false, increment: "increment_abc" }, { resume: true, increment: "increment_abc" }], "a lane resumed for leaving nothing");

  options.commands = { claude: command(record), codex: command(record) };
  for (const engine of ["claude", "codex"]) {
    for (const named of [undefined, { name: "Plan the arc" }]) {
      await fresh();
      await force(options, engine);
      assert.equal(await runLane({ ...options, ...(named ? { lane: named } : {}), storytree: startingLibrary().storytree }), 0);
      assert.deepEqual(await carried(), [{ resume: false, increment: null }], `a ${engine} run ${named ? "named for its arc" : "with no lane"} drops the inherited one`);
    }
  }
});

function endingLibrary({ waits = [], runs = "", worktree = "/checkout/.claude/worktrees/abc" } = {}) {
  const calls = [];
  const claims = new Map();
  const storytree = async (args, as) => {
    calls.push({ args, as: as?.as, harness: as?.harness, cwd: as?.cwd });
    const [verb, what, id] = args;
    if (verb === "workspace" && what === "increment_abc") {
      claims.set("increment_abc", as?.as); claims.set("capability_1", as?.as);
      return `Made workspace ${worktree}\nBranch: claude/increment-abc-1, from freshly fetched origin/main.\n`;
    }
    if (verb === "workspace" && what === "claim") for (const one of args.slice(2, args.indexOf("--reason"))) claims.set(one, as?.as);
    if (verb === "workspace" && what === "release" && claims.get(id) === (args.includes("--holder") ? args[args.indexOf("--holder") + 1] : as?.as)) claims.delete(id);
    if (verb === "workspace" && what === "hold") for (const [one, holder] of claims) if (holder === args[args.indexOf("--holder") + 1]) claims.set(one, `pr-${id}`);
    if (verb === "noticeboard") return `${claims.size} claims now:\n${[...claims].map(([one, holder]) => `  - ${one.split("_")[0]} ${one}  storytree ${holder} (live), since then: Build the thing\n`).join("")}`;
    if (verb === "library" && args.includes("waitsFor")) return `${JSON.stringify(waits)}\n`;
    if (verb === "processes" && what === undefined) return `Work on "box" — session "${as?.as}".\nReading complete within the stated coverage.\n${runs || "No recorded runs in this scope.\n"}`;
    if (verb === "session" && what === "close-out") for (const [one, holder] of claims) if (holder === as?.as) claims.delete(one);
    return "";
  };
  return { calls, claims, storytree };
}

async function endLaneRun(t, { pulls = [], waits, runs, dirty = "", unpushed = "0", code = 0, refuseHandover, diagnostic, follow = false, residueFailure } = {}) {
  const options = await lane(t);
  const said = diagnostic ? `console.log(JSON.stringify({type:'result',is_error:true,result:${JSON.stringify(diagnostic)}}));console.error(${JSON.stringify(`${diagnostic}-stderr`)});` : "";
  const engine = command(`const a=process.argv;console.log(JSON.stringify({type:'system',session_id:a[a.indexOf('--session-id')+1]}));${said}process.exitCode=${code};`);
  options.commands = { claude: engine, codex: engine };
  options.env.FAST_FAIL_S = "0";
  options.heads = async () => ({});
  options.failed = async (failure) => [{ ...failure, at: new Date(options.now()).toISOString() }];
  if (follow) options.increment = "increment_abc";
  options.lane = { name: "Build the thing", increment: "increment_abc" };
  await force(options, "claude");
  const worktree = await mkdtemp(join(tmpdir(), "lane-worktree-"));
  t.after(() => removeTemp(worktree));
  const library = endingLibrary({ waits, runs, worktree });
  const handed = [], gits = [];
  const storytree = async (args, as) => {
    if (residueFailure === "read" && args[0] === "library" && args[1] === "read" && args[2] === "increment_abc" && args[4] === "body") throw new Error("residue read failed");
    if (residueFailure === "edit" && args[0] === "arc" && args[1] === "increment" && args[2] === "edit") throw new Error("residue edit failed");
    return library.storytree(args, as);
  };
  let result, thrown;
  try {
    result = await runLane({ ...options, storytree,
      pulls: async (branch) => { assert.equal(branch, "claude/increment-abc-1"); return pulls; },
      git: async (args, folder) => { gits.push({ args: args.join(" "), folder }); return args[0] === "status" ? dirty : `${unpushed}\n`; },
      handover: async (pr, as) => {
        handed.push({ pr, ...as });
        if (refuseHandover) throw new Error(refuseHandover);
        await library.storytree(["workspace", "hold", String(pr), "--holder", as.as, "--branch", "claude/increment-abc-1", "--increment", "increment_abc"], as);
      } });
  } catch (error) {
    if (!residueFailure) throw error;
    thrown = error;
  }
  const session = library.calls[0].as;
  const closed = library.calls.filter((call) => call.args[0] === "session" && call.args[1] === "close-out");
  return { result, thrown, library, handed, gits, session, closed, lines: options.lines, worktree };
}

const pull = (number, more = {}) => ({ number, state: "OPEN", isDraft: false, labels: [], isCrossRepository: false, ...more });

test("15.1 · at a pool lane's final exit its runner records the close-out as the lane's session, yes from its own reading when its pull request is with the watcher, its worktree clean and pushed and no run of its own recorded", async (t) => {
  const handed = [{ releaser: "event", note: "PR #12 is open and green and handed to the pool's watcher, which closes this on its merge or starts a fix session on a red." }];
  const end = await endLaneRun(t, { pulls: [pull(12), pull(9, { state: "MERGED" })], waits: handed });
  assert.equal(end.result, 0);
  assert.equal(end.closed.length, 1, "closed out once");
  const [close] = end.closed;
  assert.equal(close.as, end.session, "as the lane's own session");
  assert.equal(close.harness, "claude-code");
  assert.deepEqual(close.args.slice(2, 4), ["--safe", "yes"]);
  assert.match(close.args[5], /PR #9 merged; PR #12 is with the watcher; its worktree is clean and pushed; no run of its own is recorded/);
  assert.deepEqual(end.gits.map((one) => one.folder), [end.worktree, end.worktree], "the worktree is what git reads");
  const cleared = end.library.calls.findIndex((call) => call.args.join(" ") === "processes clear" && call.as === end.session);
  assert.ok(cleared >= 0 && cleared < end.library.calls.indexOf(close), "its gone runs are cleared before it reads them");
  assert.deepEqual(end.handed, [], "a pull request already with the watcher is not handed twice");
  assert.equal(end.library.claims.size, 0, "the close-out leaves the session holding nothing");
});

test("15.1 · the runner's close-out says no, with why, for a draft or held pull request, a dirty or unpushed worktree or a run still recorded; a lane that failed slowly is closed out, one requeued for failing at once is not", async (t) => {
  const draft = await endLaneRun(t, { pulls: [pull(12, { isDraft: true }), pull(13, { labels: [{ name: "hold" }] })], dirty: " M a.mjs\n?? b.mjs\n", unpushed: "2", runs: "- run gate-1  running  pnpm gate\n" });
  const [close] = draft.closed;
  assert.deepEqual(close.args.slice(2, 4), ["--safe", "no"]);
  assert.match(close.args[5], /PR #12 is a draft/);
  assert.match(close.args[5], /PR #13 is held \(hold label\)/);
  assert.match(close.args[5], /2 uncommitted changes in its worktree/);
  assert.match(close.args[5], /2 commits not pushed/);
  assert.match(close.args[5], /runs of its own are still recorded/);

  const refused = await endLaneRun(t, { pulls: [pull(14)], refuseHandover: "ssh: connect to host mint: no route" });
  assert.deepEqual(refused.closed[0].args.slice(2, 4), ["--safe", "no"]);
  assert.match(refused.closed[0].args[5], /PR #14 is not with the watcher: its hand-over failed \(ssh: connect to host mint: no route\)/);

  const slow = await endLaneRun(t, { pulls: [pull(15)], code: 1 });
  assert.equal(slow.result, 1);
  assert.equal(slow.closed.length, 1, "a lane that failed slowly ends for good: closed out");
  const fast = await (async () => {
    const options = await lane(t);
    options.commands = { claude: command("process.exitCode=1;"), codex: command("process.exitCode=1;") };
    options.lane = { name: "Build the thing", increment: "increment_abc" };
    await force(options, "claude");
    const library = endingLibrary();
    return { code: await runLane({ ...options, storytree: library.storytree, pulls: async () => [pull(16)], git: async () => "", handover: async () => assert.fail("no hand-over for a requeued lane") }), library };
  })();
  assert.equal(fast.code, 75, "a fast failure is requeued");
  assert.ok(!fast.library.calls.some((call) => call.args[1] === "close-out"), "and not closed out: the next lane carries it on");
});

test("15.1 · a pool lane's first final no-report, no-push failure appends timestamped diagnostic recovery residue before its session close-out", async (t) => {
  const diagnostic = "closeout-ordering-factory-15.1";
  const end = await endLaneRun(t, { code: 1, diagnostic, follow: true });
  assert.equal(end.result, 1);
  const editIndex = end.library.calls.findIndex((call) => call.args[0] === "arc" && call.args[2] === "edit" && /unbuilt behaviour/.test(call.args[5]));
  assert.ok(editIndex >= 0, "a build lane's first final failure appends recovery residue");
  const residue = end.library.calls[editIndex].args[5];
  assert.ok(residue.includes("2026-10-06T00:00:00.000Z"), residue);
  assert.match(residue, /closeout-ordering-factory-15\.1/);
  assert.match(residue, /closeout-ordering-factory-15\.1-stderr/);
  const closeIndex = end.library.calls.findIndex((call) => call.args[0] === "session" && call.args[1] === "close-out");
  assert.ok(closeIndex > editIndex, `residue precedes close-out: ${end.library.calls.map((call) => call.args.slice(0, 3).join(" ")).join("\n")}`);
});

test("15.1 · a recovery residue read or edit failure reaches the caller, with claims still released (1.28) and no close-out (1.17)", async (t) => {
  for (const operation of ["read", "edit"]) await t.test(`${operation} failure`, async () => {
    const end = await endLaneRun(t, { code: 1, diagnostic: `residue-${operation}-diagnostic`, follow: true, residueFailure: operation });
    assert.ok(end.thrown, `the residue ${operation} failure reaches runLane's caller`);
    assert.equal(end.thrown.message, `residue ${operation} failed`);
    assert.ok(end.library.calls.some((call) => call.args[0] === "workspace" && call.args[1] === "release" && call.args[2] === "increment_abc" && call.args[4] === end.session), "the failed session's increment claim is released whatever the residue write answered (1.28)");
    assert.equal(end.library.claims.size, 0, "the dead session holds nothing");
    assert.equal(end.closed.length, 0, "no close-out follows a residue write that did not happen");
    assert.ok(!end.lines.some((line) => line.includes("residue written on increment_abc")), "the runner does not report residue written");
  });
});

test("1.28 · a lane recorded failed whose recovery residue edit is refused still releases its session's claims, and the refusal still reaches the caller", async (t) => {
  const end = await endLaneRun(t, { code: 1, diagnostic: "release-despite-residue-diagnostic", follow: true, residueFailure: "edit" });
  assert.ok(end.thrown, "the residue edit failure reaches runLane's caller");
  assert.equal(end.thrown.message, "residue edit failed");
  const released = end.library.calls.filter((call) => call.args[0] === "workspace" && call.args[1] === "release").map((call) => call.args.slice(0, 5));
  assert.deepEqual(released, [["workspace", "release", "increment_abc", "--holder", end.session], ["workspace", "release", "capability_1", "--holder", end.session]]);
  assert.equal(end.library.claims.size, 0, "the dead session holds nothing");
});

test("15.2 · a non-draft pull request the lane left open and un-handed is handed to the watcher as the lane's session, before its close-out; a draft, a held one, a fork's or one already handed over is not", async (t) => {
  const end = await endLaneRun(t, { pulls: [pull(12), pull(13, { isDraft: true }), pull(14, { labels: [{ name: "hold" }] }), pull(15, { isCrossRepository: true }), pull(16)],
    waits: [{ releaser: "event", note: "PR #16 is open and green and handed to the pool's watcher through the library by session s, to keep this open, when it merges." }] });
  assert.deepEqual(end.handed.map(({ pr, as, harness }) => ({ pr, as, harness })), [{ pr: 12, as: end.session, harness: "claude-code" }]);
  assert.deepEqual(end.closed[0].args.slice(2, 4), ["--safe", "no"], "the draft and the held one still stand against a yes");
  assert.match(end.closed[0].args[5], /PR #12 was left un-handed, so the runner handed it to the watcher/);
  assert.ok(!/PR #15/.test(end.closed[0].args[5]), "a fork's pull request on a branch of the same name is never the lane's");
  assert.ok(end.lines.some((line) => /handed PR #12 to the watcher for increment_abc/.test(line)));
});

test("15.3 · claims a hand-over moved to the pull request stay held through the runner's close-out; only what the lane's session itself still holds is released", async (t) => {
  const end = await endLaneRun(t, { pulls: [pull(12)] });
  assert.deepEqual([...end.library.claims], [["increment_abc", "pr-12"], ["capability_1", "pr-12"]], "held for PR #12 until it merges (ADR-1037 D1)");
  assert.ok(!end.library.calls.some((call) => call.args[0] === "workspace" && call.args[1] === "release"), "the runner releases nothing itself");
  assert.deepEqual(end.closed[0].args.slice(2, 4), ["--safe", "yes"]);
});

test("15.2 · waits that cannot be read hand no pull request over and stand against a yes; storytree runs from the lane's worktree while it is there, else from the main checkout", async (t) => {
  const worktree = await mkdtemp(join(tmpdir(), "lane-end-"));
  t.after(() => removeTemp(worktree));
  const calls = [], handed = [];
  const end = (folder, refuse) => endLane({ increment: "increment_abc", session: "s-1", harness: "codex", branch: "claude/increment-abc-1", folder, cwd: "/checkout",
    storytree: async (args, as) => {
      calls.push({ args: args.join(" "), cwd: as.cwd });
      if (refuse === "malformed" && args.includes("waitsFor")) return "null\n";
      if (refuse && args.includes("waitsFor")) throw Object.assign(new Error("Command failed"), { stderr: "the library did not answer\n" });
      return args[0] === "processes" ? "No recorded runs in this scope.\n" : "[]";
    },
    pulls: async () => [pull(12)], git: async (args, folder) => { if (folder !== "/checkout") await readdir(folder); return args[0] === "branch" || args[0] === "status" ? "" : "0"; }, handover: async (pr) => { handed.push(pr); }, dated: () => {} });

  const unread = await end(worktree, true);
  assert.deepEqual(handed, [], "a pull request that may already be with the watcher is not handed over again");
  assert.equal(unread.safe, false);
  assert.match(unread.why, /increment_abc's waits could not be read \(the library did not answer\), so no pull request was handed over/);
  assert.ok(calls.every((call) => call.cwd === worktree), "run from the lane's worktree");

  const malformed = await end(worktree, "malformed");
  assert.deepEqual(handed, [], "nor when what was read is not a list of waits");
  assert.match(malformed.why, /increment_abc's waits could not be read \(not a list of waits: null\)/);

  calls.length = 0;
  const gone = await end(join(worktree, "removed"), false);
  assert.deepEqual(handed, [12]);
  assert.ok(calls.every((call) => call.cwd === "/checkout"), "a worktree that is gone is not a folder to run from");
  assert.ok(!/could not be read/.test(gone.why), gone.why);
  assert.match(gone.why, /worktree folder does not exist/);
  assert.equal(gone.safe, true);
});

test("15.1 · a lane whose worktree folder is gone is read from its branch in the main checkout: no local branch closes out yes, saying the folder does not exist; a local branch with commits on no remote closes out no, naming them", async (t) => {
  const worktree = await mkdtemp(join(tmpdir(), "lane-end-"));
  t.after(() => removeTemp(worktree));
  const missing = join(worktree, "removed");
  const end = async ({ listed, unpushed }) => {
    const gits = [], closes = [];
    const result = await endLane({ increment: "increment_abc", session: "s-1", harness: "codex", branch: "claude/increment-abc-1", folder: missing, cwd: "/checkout",
      storytree: async (args) => {
        if (args[0] === "session" && args[1] === "close-out") closes.push(args.slice(2));
        return args[0] === "processes" ? "No recorded runs in this scope.\n" : "[]";
      },
      pulls: async () => [pull(9, { state: "MERGED" })],
      git: async (args, folder) => {
        gits.push({ args: args.join(" "), folder });
        if (folder !== "/checkout") await readdir(folder);
        if (args.join(" ") === "branch --list claude/increment-abc-1") return listed;
        if (args.join(" ") === "rev-list --count refs/heads/claude/increment-abc-1 --not --remotes") return `${unpushed}\n`;
        throw new Error(`git ${args.join(" ")} is not a reading of the lane's branch`);
      },
      handover: async () => assert.fail("a merged pull request is not handed over"), dated: () => {} });
    return { ...result, gits, closes };
  };

  const clean = await end({ listed: "", unpushed: "0" });
  assert.ok(clean.gits.length > 0, "the lane's branch is read");
  assert.ok(clean.gits.every((one) => one.folder === "/checkout"), "no git call runs in the folder that is gone");
  assert.ok(!/could not be read/.test(clean.why), clean.why);
  assert.match(clean.why, /PR #9 merged/);
  assert.match(clean.why, /worktree folder does not exist/);
  assert.equal(clean.safe, true);
  assert.deepEqual(clean.closes.map((args) => args.slice(0, 2)), [["--safe", "yes"]]);

  const unpushed = await end({ listed: "  claude/increment-abc-1\n", unpushed: "3" });
  assert.ok(unpushed.gits.every((one) => one.folder === "/checkout"), "no git call runs in the folder that is gone");
  assert.ok(unpushed.gits.some((one) => one.args === "rev-list --count refs/heads/claude/increment-abc-1 --not --remotes"), "its branch's commits are counted, not the checkout's");
  assert.equal(unpushed.safe, false);
  assert.match(unpushed.why, /3 commits not pushed/);
  assert.deepEqual(unpushed.closes.map((args) => args.slice(0, 2)), [["--safe", "no"]]);
});

test("15.2 · an increment with no waitsFor field, which the library reads as an error naming the missing field, has no waits: its open non-draft pull request is handed over and the close-out reads safe", async (t) => {
  const handed = [];
  const end = await endLane({ increment: "increment_abc", session: "s-1", harness: "codex", branch: "claude/increment-abc-1", cwd: "/checkout",
    storytree: async (args) => {
      if (args.includes("waitsFor")) throw Object.assign(new Error("Command failed: storytree library read increment_abc --field waitsFor"), { stderr: 'increment_abc has no field "waitsFor"; its fields are arc, body, title\n' });
      return args[0] === "processes" ? "No recorded runs in this scope.\n" : "";
    },
    pulls: async () => [pull(12)], git: async () => "", handover: async (pr) => { handed.push(pr); }, dated: () => {} });
  assert.deepEqual(handed, [12], "no waits means nothing has handed it over yet");
  assert.ok(!/waits could not be read/.test(end.why), end.why);
  assert.match(end.why, /PR #12 was left un-handed, so the runner handed it to the watcher/);
  assert.equal(end.safe, true);
});

async function appFilesIn(home) {
  const folder = join(home, ".storytree", "github-app");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "automation.json"), JSON.stringify(APP));
  await writeFile(join(folder, "automation.pem"), KEYS.privateKey);
  await chmod(join(folder, "automation.pem"), 0o600);
  await writeFile(join(folder, "automation.token.json"), JSON.stringify({ token: ["ghs", "16C7e42F292c6912E7710c838347Ae178B4a"].join("_"), expiresAt: new Date(Date.now() + 50 * 60_000).toISOString() }));
  await chmod(join(folder, "automation.token.json"), 0o600);
  await chmod(folder, 0o700);
}

function fakeGitHubUsers(t) {
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    asked.push(decodeURIComponent(String(url)));
    if (decodeURIComponent(String(url)) === `https://api.github.com/users/${APP.name}[bot]`) return new Response(JSON.stringify({ login: `${APP.name}[bot]`, id: 251234567, type: "Bot" }), { status: 200 });
    return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
  });
  return asked;
}

const gitAndPath = `console.log(JSON.stringify({first:process.env.PATH.split(require('node:path').delimiter)[0],as:process.env.STORYTREE_GITHUB_AS,author:[process.env.GIT_AUTHOR_NAME,process.env.GIT_AUTHOR_EMAIL],committer:[process.env.GIT_COMMITTER_NAME,process.env.GIT_COMMITTER_EMAIL]}));`;
const appSkip = process.platform === "win32" && "platform:posix: the App's 0600 key and 0700 folder are the Mint box's file modes";

const sharedPool = (options, fields) => writeFile(join(options.home, ".storytree", "agent-pool.json"), JSON.stringify({ engines: { codex: { model: "codex-model" }, claude: { model: "claude-model" }, override: "codex" },
  identity: { name: "Lane Owner", email: "owner@example.com" }, ...fields }));

test("30.1 · a lane started from the command line is not held by the test line: on a shared pool with the set number of whole runs waiting on the heavy-run lock it starts its engine at once", { skip: appSkip }, async (t) => {
  const options = await lane(t);
  await force(options, "codex");
  fakeGitHubUsers(t);
  await appFilesIn(options.home);
  const home = join(options.home, ".storytree", "0.3");
  await mkdir(home);
  storytreeHomeOnTestLibrary(t, home);
  await queuedRuns(t, home, 2);
  options.env.STORYTREE_HOME = home;
  await sharedPool(options, { testLine: 2 });
  assert.deepEqual(await readTestLine({ limit: 2, env: options.env, leases: options.leases }), { waiting: 2, limit: 2, holds: true }, "the line is at the set length");
  options.sleep = async () => { assert.fail("a command-line starter never waits for the test line"); };
  assert.equal(await main(["run", options.brief, options.log, options.err], options), 0, options.lines.join("\n"));
  assert.equal(JSON.parse(await readFile(options.log, "utf8")).args[0], "exec");
});

test("20.3 · for a pool that is not machine-only a lane's engine starts with box/gh first on PATH and the App's bot as git author and committer over the configured identity, whatever the github field or STORYTREE_GITHUB_AS says; with no App files it starts no engine and says why", { skip: appSkip }, async (t) => {
  const options = await lane(t);
  await force(options, "codex");
  options.commands.codex = command(gitAndPath);
  const asked = fakeGitHubUsers(t);
  await appFilesIn(options.home);
  const bot = ["storytree-automation[bot]", "251234567+storytree-automation[bot]@users.noreply.github.com"];

  for (const [fields, as] of [[{ github: "owner" }, undefined], [{}, "owner"], [{ github: "app" }, "app"]]) {
    await sharedPool(options, fields);
    if (as === undefined) delete options.env.STORYTREE_GITHUB_AS; else options.env.STORYTREE_GITHUB_AS = as;
    asked.length = 0;
    assert.equal(await runLane(options), 0);
    const { as: _as, ...seen } = JSON.parse(await readFile(options.log, "utf8"));
    assert.deepEqual(seen, { first: GH_WRAPPER, author: bot, committer: bot }, `${JSON.stringify(fields)}, STORYTREE_GITHUB_AS ${as ?? "unset"}`);
    assert.deepEqual(asked, ["https://api.github.com/users/storytree-automation[bot]"]);
  }

  await sharedPool(options, { github: "owner" });
  delete options.env.STORYTREE_GITHUB_AS;
  await rm(join(options.home, ".storytree", "github-app"), { recursive: true });
  await rm(options.log);
  options.lines.length = 0;
  assert.equal(await main(["run", options.brief, options.log, options.err], options), 75, "a lane that cannot act as the App stays queued");
  await assert.rejects(readFile(options.log, "utf8"), { code: "ENOENT" }, "no engine started");
  assert.match(options.lines.join("\n"), /^2026-10-06T00:00:00Z not starting\b.*automation's App/m);
});

test("20.3 · for a pool that is not machine-only the runner started from its command line acts through box/gh and the App's credential helper itself, whatever the github field or STORYTREE_GITHUB_AS says; for a machine-only pool its environment is left as it was", { skip: appSkip }, async (t) => {
  const options = await lane(t);
  await force(options, "codex");
  options.commands.codex = command(gitAndPath);
  await appFilesIn(options.home);
  fakeGitHubUsers(t);
  const saved = { ...process.env };
  const become = (target) => {
    for (const name of Object.keys(process.env)) if (!(name in target)) delete process.env[name];
    Object.assign(process.env, target);
  };
  t.after(() => become(saved));
  const { env, ...withoutEnv } = options;

  become({ ...env, STORYTREE_GITHUB_AS: "app" });
  assert.equal(await main(["run", options.brief, options.log, options.err], withoutEnv), 0);
  assert.deepEqual({ ...process.env }, { ...env, STORYTREE_GITHUB_AS: "app" }, "a machine-only pool's runner keeps its own environment");

  for (const [fields, as] of [[{ github: "owner" }, undefined], [{}, "owner"]]) {
    await sharedPool(options, fields);
    become(as === undefined ? { ...env } : { ...env, STORYTREE_GITHUB_AS: as });
    assert.equal(await main(["run", options.brief, options.log, options.err], withoutEnv), 0);
    const what = `${JSON.stringify(fields)}, STORYTREE_GITHUB_AS ${as ?? "unset"}`;
    assert.equal(process.env.PATH.split(delimiter)[0], GH_WRAPPER, `${what}: the runner's own gh calls go through the wrapper`);
    assert.deepEqual([process.env.GIT_CONFIG_COUNT, process.env.GIT_CONFIG_KEY_0, process.env.GIT_CONFIG_VALUE_0, process.env.GIT_CONFIG_KEY_1],
      ["2", "credential.https://github.com.helper", "", "credential.https://github.com.helper"], what);
    assert.ok(process.env.GIT_CONFIG_VALUE_1.startsWith("!") && process.env.GIT_CONFIG_VALUE_1.includes("git-credential"), `${what}: ${process.env.GIT_CONFIG_VALUE_1}`);
  }
});

const KIMI_VARIABLES = ["ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_FABLE_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL", "CLAUDE_CODE_SUBAGENT_MODEL", "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
  "CLAUDE_CODE_MAX_CONTEXT_TOKENS", "CLAUDE_CODE_EFFORT_LEVEL", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "CLAUDE_CODE_ENABLE_FUNCTION_HOOKS", "STORYTREE_SESSION_FILE"];
const kimiSession = "6d1e2f3a-0000-4000-8000-00000000c0de";
const envReceipt = (names, file) => {
  const result = `JSON.stringify({type:'system',session_id:${JSON.stringify(kimiSession)},args:process.argv.slice(1),env:Object.fromEntries(${JSON.stringify(names)}.map((n)=>[n,process.env[n]??null]))})`;
  return file ? `require('node:fs').writeFileSync(${JSON.stringify(file)},${result});console.log(JSON.stringify({type:'system',session_id:${JSON.stringify(kimiSession)}}));` : `console.log(${result});`;
};
const secrets = (options, values) => writeFile(join(options.home, ".storytree", "secrets.json"), JSON.stringify(values));
const kimiRefusal = (limit) => `API Error: 429 ${JSON.stringify({ error: { message: `You've reached your ${limit} usage limit` } })}`;
async function assertKimiKeyHidden(options) {
  const output = [options.lines.join("\n")];
  for (const file of [options.log, options.err]) output.push(await readFile(file, "utf8").catch(() => ""));
  for (const text of output) assert.ok(!text.includes("kimi-test-key"), text);
}

test("22.1 · status names kimi as the next lane's engine under the kimi override, and the end of a standing Kimi back-off", async (t) => {
  const options = await lane(t);
  await force(options, "kimi\n");
  await writeFile(join(options.lanesDir, "kimi-backoff-until"), String(start / 1000 + 3600));
  assert.equal(await main(["status"], options), 0);
  assert.ok(options.lines.some((line) => /^next lane: kimi \(/.test(line)), options.lines.join("\n"));
  assert.ok(options.lines.some((line) => /kimi/i.test(line) && line.includes("2026-10-06T01:00")), options.lines.join("\n"));
});

test("22.1 · a kimi lane whose engine stops on usage-limit words is not handed to Claude and writes no Codex exhausted marker", async (t) => {
  const options = await lane(t);
  options.env.FAST_FAIL_S = "0";
  await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
  await force(options, "kimi");
  options.commands.kimi = command("console.log('kimi ran'); console.error(\"You've hit your usage limit\"); process.exitCode=1;");
  options.commands.claude = command("console.log('claude ran');");
  await runLane(options);
  assert.equal((await readFile(options.log, "utf8")).trim(), "kimi ran");
  await assert.rejects(readFile(join(options.lanesDir, "lane.claude.log")), { code: "ENOENT" });
  await assert.rejects(readFile(join(options.lanesDir, "codex-exhausted-until")), { code: "ENOENT" });
});

test("22.2 · a kimi lane validates the advertised model before commands.kimi runs with Claude's exact arguments, the original configured model and Kimi environment, without logging the key", async (t) => {
  const options = await lane(t);
  await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
  Object.assign(options.env, { CLAUDE_CODE_OAUTH_TOKEN: "inherited-oauth", ANTHROPIC_AUTH_TOKEN: "inherited-auth", ANTHROPIC_BASE_URL: "https://api.anthropic.com", ANTHROPIC_MODEL: "inherited-model" });
  const receipt = join(options.home, "kimi-receipt.json");
  options.commands.kimi = command(envReceipt([...KIMI_VARIABLES, "KIMI_API_KEY"], receipt));
  const exits = [];
  options.exited = async (line) => { exits.push(line); };
  const brief = await readFile(options.brief, "utf8");
  const adds = options.addDirs.flatMap((path) => ["--add-dir", path]);
  const expected = (baseUrl, model, window) => ({
    ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_API_KEY: "kimi-test-key", ANTHROPIC_AUTH_TOKEN: null, CLAUDE_CODE_OAUTH_TOKEN: null, KIMI_API_KEY: null,
    ANTHROPIC_MODEL: model, ANTHROPIC_DEFAULT_FABLE_MODEL: model, ANTHROPIC_DEFAULT_OPUS_MODEL: model, ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model, CLAUDE_CODE_SUBAGENT_MODEL: model, CLAUDE_CODE_AUTO_COMPACT_WINDOW: window, CLAUDE_CODE_MAX_CONTEXT_TOKENS: window,
    CLAUDE_CODE_EFFORT_LEVEL: "high", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", CLAUDE_CODE_ENABLE_FUNCTION_HOOKS: "1",
    STORYTREE_SESSION_FILE: join(options.lanesDir, "lane.session"),
  });
  const events = [], requests = [], observedEvents = [], observedRequests = [], timeouts = [], timeoutSignals = [];
  t.mock.method(AbortSignal, "timeout", (ms) => {
    timeouts.push(ms);
    const signal = new AbortController().signal;
    timeoutSignals.push(signal);
    return signal;
  });
  options.onSpawn = () => events.push("spawn");
  const cases = [[undefined, expected("https://api.kimi.ai/coding/", "k3.1-pro", "262144"), "k3.1-pro", "k3.1-pro", "https://api.kimi.ai/coding/v1/models"],
    [{ model: "kimi-k3[1m]", baseUrl: "https://api.moonshot.ai/anthropic" }, expected("https://api.moonshot.ai/anthropic", "kimi-k3[1m]", "1048576"), "kimi-k3[1m]", "kimi-k3", "https://api.moonshot.ai/anthropic/v1/models"]];
  for (const [kimi, env, model, advertised] of cases) {
    await writeFile(join(options.home, ".storytree", "agent-pool.json"), JSON.stringify({ engines: { codex: { model: "codex-model" }, claude: { model: "claude-model" }, override: "kimi", kimi: kimi ?? { active: true } },
      identity: { name: "Lane Owner", email: "owner@example.com" }, machineOnly: true }));
    exits.length = 0; events.length = 0; requests.length = 0;
    options.fetch = async (url, init = {}) => {
      events.push("fetch");
      requests.push({ url: String(url), method: init.method ?? "GET", headers: Object.fromEntries(new Headers(init.headers).entries()), body: init.body ?? null, signal: init.signal });
      return new Response(JSON.stringify({ data: [{ id: advertised }] }), { status: 200, headers: { "content-type": "application/json" } });
    };
    assert.equal(await runLane(options), 0);
    const result = JSON.parse(await readFile(receipt, "utf8"));
    const at = result.args.indexOf("--model");
    assert.notEqual(at, -1, "the engine receives the configured model");
    assert.equal(result.args[at + 1], model, "a kimi lane never asks for the Claude engine's model or strips its configured suffix");
    const args = [...result.args.slice(0, at), ...result.args.slice(at + 2)];
    args[1] = pastTextsParagraph(args[1], join(options.lanesDir, "lane.texts"));
    assert.deepEqual(args, ["-p", brief, "--permission-mode", "bypassPermissions", ...adds, "--plugin-dir", PLUGIN_FOLDER, "--output-format", "stream-json", "--verbose"]);
    assert.deepEqual(result.env, env);
    assert.deepEqual(exits.map((line) => [line.session, line.harness]), [[kimiSession, "claude-code"]]);
    await assertKimiKeyHidden(options);
    observedEvents.push([...events]); observedRequests.push([...requests]);
  }
  assert.deepEqual(observedEvents, [["fetch", "spawn"], ["fetch", "spawn"]], "the model list is fetched before each initial engine spawn");
  assert.deepEqual(timeouts, [10_000, 10_000]);
  for (const [index, [, , , , modelsUrl]] of cases.entries()) {
    assert.equal(observedRequests[index].length, 1);
    const request = observedRequests[index][0];
    assert.equal(request.method, "GET");
    assert.equal(request.signal, timeoutSignals[index]);
    assert.equal(request.signal.aborted, false);
    const url = new URL(request.url);
    assert.equal(`${url.origin}${url.pathname}`, modelsUrl);
    assert.deepEqual([...url.searchParams], [["limit", "1000"]]);
    assert.ok(!request.url.includes("kimi-test-key"));
    assert.equal(request.body, null);
    assert.equal(request.headers["x-api-key"], "kimi-test-key");
    assert.equal(request.headers.authorization, undefined);
  }
});

test("22.2 · a well-formed model list that omits the configured model refuses the kimi override with configuration exit 78 before any spawn, without a 429 back-off or key in output", async (t) => {
  const options = await lane(t);
  await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
  await force(options, "kimi");
  options.commands.kimi = command("console.log('kimi ran');");
  let fetches = 0, spawns = 0;
  const told = [];
  options.storytree = async (args) => { told.push(args); return ""; };
  options.fetch = async () => {
    fetches++;
    return new Response(JSON.stringify({ data: [{ id: "another-advertised-model" }] }), { status: 200, headers: { "content-type": "application/json" } });
  };
  options.onSpawn = () => { spawns++; };
  assert.equal(await runLane(options), 78);
  assert.equal(fetches, 1);
  assert.equal(spawns, 0);
  await assert.rejects(readFile(options.log, "utf8"), { code: "ENOENT" });
  const configuration = options.lines.find((line) => /configuration error/i.test(line));
  assert.ok(configuration, options.lines.join("\n"));
  assert.match(configuration, /^2026-10-06T00:00:00Z configuration error:/);
  assert.match(configuration, /\bengine kimi\b/i);
  assert.ok(configuration.includes("k3.1-pro"), configuration);
  assert.deepEqual(told.filter((args) => args[0] === "question" && args[1] === "new"), []);
  await assert.rejects(readFile(join(options.lanesDir, "kimi-backoff-until"), "utf8"), { code: "ENOENT" });
  assert.doesNotMatch(options.lines.join("\n"), /Kimi Code refused.*usage or rate limit/);
  await assertKimiKeyHidden(options);
});

test("22.2 · an unavailable or unreadable model list gives a dated generic warning and launches kimi without exposing request details or the key", async (t) => {
  const failures = [
    ["request failure", async () => { throw new Error("socket closed"); }, "socket closed"],
    ["non-OK response", async () => new Response("temporarily unavailable", { status: 503 }), "temporarily unavailable"],
    ["malformed body", async () => new Response("{not-json", { status: 200 }), "{not-json"],
    ["parseable invalid schema", async () => new Response(JSON.stringify({ data: "not-a-list" }), { status: 200 }), "not-a-list"],
  ];
  for (const [kind, fetch, raw] of failures) await t.test(kind, async (t) => {
    const options = await lane(t);
    await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
    await force(options, "kimi");
    options.fetch = fetch;
    options.commands.kimi = command("console.log('kimi ran');");
    assert.equal(await runLane(options), 0);
    assert.equal((await readFile(options.log, "utf8")).trim(), "kimi ran");
    const warning = options.lines.find((line) => /model validation could not run/i.test(line));
    assert.ok(warning, options.lines.join("\n"));
    assert.match(warning, /^2026-10-06T00:00:00Z engine kimi model validation could not run/);
    assert.doesNotMatch(options.lines.join("\n"), /configuration error/i);
    const output = [options.lines.join("\n"), await readFile(options.log, "utf8"), await readFile(options.err, "utf8")].join("\n");
    assert.ok(!output.includes(raw), output);
    await assertKimiKeyHidden(options);
  });
});

test("22.2 · a standing Kimi back-off suppresses model validation and startup; otherwise validation precedes workspace claim, install and spawn", async (t) => {
  const options = await lane(t);
  await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
  await force(options, "kimi");
  const backoff = join(options.lanesDir, "kimi-backoff-until");
  await writeFile(backoff, String(start / 1000 + 3600));
  options.lane = { increment: "increment_abc", name: "Preflight ordering" };
  options.commands.kimi = command("console.log('kimi ran');");
  const events = [];
  options.fetch = async () => {
    events.push("fetch");
    return new Response(JSON.stringify({ data: [{ id: "k3.1-pro" }] }), { status: 200 });
  };
  options.storytree = async (args) => {
    if (args[0] === "workspace" && args[1] === "increment_abc") {
      events.push("claim");
      return `Made workspace ${options.cwd}\nBranch: claude/preflight, from freshly fetched origin/main\n`;
    }
    return "";
  };
  options.install = async (folder) => {
    assert.equal(folder, options.cwd);
    events.push("install");
    return { installed: true };
  };
  options.onSpawn = () => events.push("spawn");
  assert.equal(await runLane(options), 79);
  assert.deepEqual(events, []);
  await writeFile(backoff, String(start / 1000));
  assert.equal(await runLane(options), 0);
  assert.deepEqual(events, ["fetch", "claim", "install", "spawn"]);
});

test("22.2 · a claude or codex lane makes no model-list request and is given no KIMI_API_KEY or kimi variables from the environment or secrets.json", async (t) => {
  const options = await lane(t);
  const modelLists = [];
  options.fetch = async (...args) => { modelLists.push(args); throw new Error("unexpected model-list request"); };
  await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
  options.env.KIMI_API_KEY = "kimi-test-key";
  for (const name of KIMI_VARIABLES) if (name !== "CLAUDE_CODE_OAUTH_TOKEN") delete options.env[name];
  const names = ["KIMI_API_KEY", ...KIMI_VARIABLES.slice(0, 14)];
  options.commands = { codex: command(envReceipt(names)), claude: command(envReceipt(names)) };
  for (const engine of ["codex", "claude"]) {
    await force(options, engine);
    assert.equal(await runLane(options), 0);
    const { env } = JSON.parse(await readFile(options.log, "utf8"));
    assert.deepEqual(env, { ...Object.fromEntries(names.map((name) => [name, null])), CLAUDE_CODE_OAUTH_TOKEN: "test-login" }, engine);
  }
  assert.deepEqual(modelLists, []);
});

test("22.3 · under the kimi override a lane with no Claude lane token starts once KIMI_API_KEY is in secrets.json or its environment", async (t) => {
  const options = await lane(t);
  await force(options, "kimi");
  options.commands.kimi = command("console.log('kimi ran');");
  delete options.env.KIMI_API_KEY;
  for (const [stored, given] of [[{ KIMI_API_KEY: "kimi-test-key" }, undefined], [{}, "kimi-test-key"]]) {
    await secrets(options, stored);
    if (given) options.env.KIMI_API_KEY = given;
    await rm(options.log, { force: true });
    assert.equal(await runLane(options), 0, JSON.stringify(stored));
    assert.equal((await readFile(options.log, "utf8")).trim(), "kimi ran");
  }
});

test("22.3 · under the kimi override a lane with no KIMI_API_KEY, or an empty one, starts no engine, exits 75 and asks the owner once for the Kimi key, never the Claude token", async (t) => {
  const options = await lane(t);
  await force(options, "kimi");
  options.commands.kimi = command("console.log('kimi ran');");
  delete options.env.KIMI_API_KEY;
  options.increment = "increment_abc";
  const told = [];
  options.storytree = async (args) => {
    told.push(args);
    if (args[0] === "library") return "arc_lanes\n";
    if (args[0] === "question" && args[1] === "new") return `Raised question_${told.length} on arc_lanes.\n`;
    if (args[0] === "question" && args[1] === "show") return `${args[2]}  Lanes need a key\n  question, open\n`;
    return "";
  };
  for (const stored of [{ CLAUDE_CODE_OAUTH_TOKEN: "test-login" }, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "" }]) {
    await secrets(options, stored);
    for (let n = 0; n < 2; n++) {
      assert.equal(await main(["run", options.brief, options.log, options.err], options), 75, JSON.stringify(stored));
      await assert.rejects(readFile(options.log, "utf8"), { code: "ENOENT" }, "no engine ran");
    }
  }
  const asked = told.filter((args) => args[0] === "question" && args[1] === "new");
  assert.equal(asked.length, 1, "asked once, not once per retry");
  const text = asked[0].join("\n");
  assert.match(text, /KIMI_API_KEY/);
  assert.match(text, /Kimi Code/);
  assert.match(text, /console/i);
  assert.doesNotMatch(text, /CLAUDE_CODE_OAUTH_TOKEN|setup-token/);
  assert.equal((await readFile(join(options.lanesDir, "lane-token.question"), "utf8")).trim(), `question_${told.indexOf(asked[0]) + 1}`);
});

test("22.4 · a kimi lane Kimi refuses with a 429 usage limit, in its log or its err, writes kimi-backoff-until at now plus the configured back-off, releases its claims and exits 79, never recorded failed; another failure is not a back-off", async (t) => {
  const options = await lane(t);
  options.env.FAST_FAIL_S = "0";
  await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
  options.increment = "increment_abc";
  options.heads = async () => ({});
  const told = [], recorded = [];
  options.storytree = async (args) => {
    told.push(args);
    if (args[0] === "noticeboard") return `1 claim now:\n  - increment increment_abc  Claude Code ${kimiSession} (gone), since 2026-10-06T00:00:00Z: build\n`;
    return "";
  };
  options.failed = async (failure) => { recorded.push(failure); return [{ ...failure, at: "2026-10-06T00:00:00.000Z" }]; };
  const marker = join(options.lanesDir, "kimi-backoff-until");
  const said = `console.log(${JSON.stringify(JSON.stringify({ type: "system", subtype: "init", session_id: kimiSession }))});`;
  const pool = (kimi) => writeFile(join(options.home, ".storytree", "agent-pool.json"), JSON.stringify({ engines: { kimi, override: "kimi" }, machineOnly: true }));

  for (const [engine, backoff, until] of [
    [command(`${said}console.log(${JSON.stringify(JSON.stringify({ type: "result", is_error: true, result: kimiRefusal("5-hour") }))});process.exitCode=1;`), undefined, start / 1000 + 3600],
    [command(`${said}console.error(${JSON.stringify(kimiRefusal("weekly"))});process.exitCode=1;`), 30, start / 1000 + 1800],
  ]) {
    await rm(marker, { force: true });
    await pool(backoff ? { backoffMinutes: backoff } : {});
    options.commands.kimi = engine;
    told.length = 0; recorded.length = 0; options.lines.length = 0;
    assert.equal(await runLane(options), 79);
    assert.equal((await readFile(marker, "utf8")).trim(), String(until));
    assert.deepEqual(recorded, [], "a rate-limited lane is never recorded failed");
    assert.deepEqual(told.filter((args) => args[1] === "release").map((args) => args.slice(0, 5)), [["workspace", "release", "increment_abc", "--holder", kimiSession]]);
    assert.ok(options.lines.some((line) => /exit 79\b/.test(line)), options.lines.join("\n"));
    await assert.rejects(readFile(join(options.lanesDir, "codex-exhausted-until")), { code: "ENOENT" });
  }

  await rm(marker, { force: true });
  await pool({});
  options.commands.kimi = command(`${said}console.error('API Error: 500 {"error":{"message":"internal server error"}}');process.exitCode=3;`);
  recorded.length = 0;
  assert.equal(await runLane(options), 3);
  assert.equal(recorded.length, 1, "a failure that is no Kimi refusal is recorded failed");
  await assert.rejects(readFile(marker), { code: "ENOENT" });
});

test("22.4 · a kimi lane cut off by a lost connection whose resumed run Kimi refuses with a 429 writes kimi-backoff-until and exits 79, never recorded failed", async (t) => {
  const options = await lane(t);
  options.env.FAST_FAIL_S = "0";
  await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
  await force(options, "kimi");
  const runs = join(options.home, "runs");
  const cutOff = JSON.stringify({ type: "result", is_error: true, result: "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)", session_id: kimiSession });
  const refused = JSON.stringify({ type: "result", is_error: true, result: kimiRefusal("5-hour"), session_id: kimiSession });
  options.commands.kimi = command(`const fs=require('node:fs'); fs.appendFileSync(${JSON.stringify(runs)}, JSON.stringify(process.argv.slice(1))+'\\n');`
    + ` const n=fs.readFileSync(${JSON.stringify(runs)},'utf8').trim().split('\\n').length;`
    + ` console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(kimiSession)}}));`
    + ` console.log(n===1 ? ${JSON.stringify(cutOff)} : ${JSON.stringify(refused)}); process.exitCode=1;`);
  options.increment = "increment_abc";
  options.heads = async () => ({});
  options.storytree = async (args) => (args[0] === "library" ? "The breakdown." : "");
  const recorded = [];
  options.failed = async (failure) => (recorded.push(failure), [failure]);
  options.reachable = async () => true;
  options.sleep = async () => {};
  options.offline = { ceilingMs: 3_600_000, pollMs: 60_000, quietMs: 3_600_000, everyMs: 60_000 };
  assert.equal(await runLane(options), 79);
  const [, resumed] = (await readFile(runs, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  assert.ok(resumed.includes("--resume"), "the refusal came from the resumed run");
  assert.equal((await readFile(join(options.lanesDir, "kimi-backoff-until"), "utf8")).trim(), String(start / 1000 + 3600));
  assert.deepEqual(recorded, [], "a rate-limited lane is never recorded failed");
});

test("22.4 · a kimi lane that exits 0 having left nothing, whose resume Kimi refuses with a 429, writes kimi-backoff-until and exits 79, never recorded failed", async (t) => {
  const options = await lane(t);
  options.env.FAST_FAIL_S = "0";
  await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
  await force(options, "kimi");
  const runs = join(options.home, "runs");
  const refused = JSON.stringify({ type: "result", is_error: true, result: kimiRefusal("5-hour"), session_id: kimiSession });
  options.commands.kimi = command(`const fs=require('node:fs'); fs.appendFileSync(${JSON.stringify(runs)}, JSON.stringify(process.argv.slice(1))+'\\n');`
    + ` const n=fs.readFileSync(${JSON.stringify(runs)},'utf8').trim().split('\\n').length;`
    + ` console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(kimiSession)}}));`
    + ` if (n>1) { console.log(${JSON.stringify(refused)}); process.exitCode=1; }`);
  options.increment = "increment_abc";
  options.heads = async () => ({});
  options.storytree = async (args) => (args[0] === "library" ? "The breakdown." : "");
  const recorded = [];
  options.failed = async (failure) => (recorded.push(failure), [failure]);
  assert.equal(await runLane(options), 79);
  const [, resumed] = (await readFile(runs, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  assert.ok(resumed.includes("--resume"), "the refusal came from the resumed run");
  assert.equal((await readFile(join(options.lanesDir, "kimi-backoff-until"), "utf8")).trim(), String(start / 1000 + 3600));
  assert.deepEqual(recorded, [], "a rate-limited lane is never recorded failed");
});

test("22.4 · while kimi-backoff-until is in the future a kimi lane starts no engine and exits 79; once it is not, the lane starts", async (t) => {
  const options = await lane(t);
  await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
  await force(options, "kimi");
  options.commands.kimi = command("console.log('kimi ran');");
  await writeFile(join(options.lanesDir, "kimi-backoff-until"), String(start / 1000 + 1));
  assert.equal(await runLane(options), 79);
  await assert.rejects(readFile(options.log, "utf8"), { code: "ENOENT" }, "no engine ran");
  await writeFile(join(options.lanesDir, "kimi-backoff-until"), String(start / 1000));
  assert.equal(await runLane(options), 0);
  assert.equal((await readFile(options.log, "utf8")).trim(), "kimi ran");
});

test("22.5 · before a kimi engine starts, its lane log says which of the kimi engine's keys ~/.claude/settings.json's env holds, by name only, or that it holds none", async (t) => {
  const options = await lane(t);
  await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
  await force(options, "kimi");
  options.commands.kimi = command("console.log('kimi ran');");
  await mkdir(join(options.home, ".claude"));
  const settings = (env) => writeFile(join(options.home, ".claude", "settings.json"), JSON.stringify({ env }));
  const settingsLine = () => {
    const at = options.lines.findIndex((line) => line.includes("settings.json"));
    assert.ok(at >= 0, options.lines.join("\n"));
    assert.ok(at < options.lines.findIndex((line) => / engine kimi exit /.test(line)), "said before the engine started");
    assert.match(options.lines[at], /^2026-10-06T00:00:00Z /);
    return options.lines[at];
  };

  await settings({ ANTHROPIC_BASE_URL: "https://settings.example/anthropic", CLAUDE_CODE_EFFORT_LEVEL: "effort-from-settings", MY_OWN_SETTING: "kept-value" });
  assert.equal(await runLane(options), 0);
  const holds = settingsLine();
  assert.match(holds, /ANTHROPIC_BASE_URL/);
  assert.match(holds, /CLAUDE_CODE_EFFORT_LEVEL/);
  for (const absent of ["MY_OWN_SETTING", "settings.example", "effort-from-settings", "kept-value"]) assert.ok(!holds.includes(absent), `${absent} in: ${holds}`);

  options.lines.length = 0;
  await settings({ MY_OWN_SETTING: "kept-value" });
  assert.equal(await runLane(options), 0);
  const none = settingsLine();
  for (const absent of ["ANTHROPIC_BASE_URL", "CLAUDE_CODE_EFFORT_LEVEL", "MY_OWN_SETTING", "kept-value"]) assert.ok(!none.includes(absent), `${absent} in: ${none}`);
  assert.match(none, /kimi engine: .*settings\.json's env overrides none of its variables/, none);
  assert.doesNotMatch(none, /holds none/, none);
});

test("22.7 · under kimi-first with no back-off standing a lane runs commands.kimi and needs KIMI_API_KEY, not the Claude lane token, asking for the Kimi key when it has none", async (t) => {
  const options = await lane(t);
  await force(options, "kimi-first");
  options.commands.kimi = command("console.log('kimi ran');");
  options.commands.claude = command("console.log('claude ran');");
  delete options.env.KIMI_API_KEY;
  options.fetch = async () => new Response(JSON.stringify({ data: [{ id: "k3.1-pro" }] }), { status: 200 });
  options.increment = "increment_abc";
  const told = [];
  options.storytree = async (args) => {
    told.push(args);
    if (args[0] === "library") return "arc_lanes\n";
    if (args[0] === "question" && args[1] === "new") return `Raised question_${told.length} on arc_lanes.\n`;
    return "";
  };
  await secrets(options, { KIMI_API_KEY: "kimi-test-key" });
  assert.equal(await runLane(options), 0);
  assert.equal((await readFile(options.log, "utf8")).trim(), "kimi ran");
  await rm(options.log);
  await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login" });
  assert.equal(await main(["run", options.brief, options.log, options.err], options), 75);
  await assert.rejects(readFile(options.log, "utf8"), { code: "ENOENT" }, "no engine ran");
  const text = told.filter((args) => args[0] === "question" && args[1] === "new").map((args) => args.join("\n")).join("\n");
  assert.match(text, /KIMI_API_KEY/);
  assert.doesNotMatch(text, /CLAUDE_CODE_OAUTH_TOKEN|setup-token/);
});

test("22.7 · under kimi-first while a back-off stands a lane runs commands.claude with the Claude lane token and no KIMI_API_KEY, and with no token starts no engine, exits 75 and asks for the Claude token, never the Kimi key", async (t) => {
  const options = await lane(t);
  await force(options, "kimi-first");
  await writeFile(join(options.lanesDir, "kimi-backoff-until"), String(start / 1000 + 3600));
  options.commands.kimi = command("console.log('kimi ran');");
  options.commands.claude = command(envReceipt(["KIMI_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"]));
  options.env.KIMI_API_KEY = "kimi-test-key";
  options.increment = "increment_abc";
  const told = [];
  options.storytree = async (args) => {
    told.push(args);
    if (args[0] === "library") return "arc_lanes\n";
    if (args[0] === "question" && args[1] === "new") return `Raised question_${told.length} on arc_lanes.\n`;
    return "";
  };
  await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
  assert.equal(await runLane(options), 0);
  assert.deepEqual(JSON.parse(await readFile(options.log, "utf8")).env, { KIMI_API_KEY: null, CLAUDE_CODE_OAUTH_TOKEN: "test-login" });
  await rm(options.log);
  await secrets(options, { KIMI_API_KEY: "kimi-test-key" });
  assert.equal(await main(["run", options.brief, options.log, options.err], options), 75);
  await assert.rejects(readFile(options.log, "utf8"), { code: "ENOENT" }, "no engine ran");
  const text = told.filter((args) => args[0] === "question" && args[1] === "new").map((args) => args.join("\n")).join("\n");
  assert.match(text, /CLAUDE_CODE_OAUTH_TOKEN/);
  assert.doesNotMatch(text, /KIMI_API_KEY/);
});

const KIMI_FIRST_FALLBACKS = [
  ["a list omitting the configured model", async () => new Response(JSON.stringify({ data: [{ id: "another-advertised-model" }] }), { status: 200 }), /not advertised/i, "another-advertised-model"],
  ["a request failure", async () => { throw new Error("socket closed"); }, /could not run/i, "socket closed"],
  ["a non-OK response", async () => new Response("temporarily unavailable", { status: 503 }), /could not run/i, "temporarily unavailable"],
  ["a malformed body", async () => new Response("{not-json", { status: 200 }), /could not run/i, "{not-json"],
  ["a parseable invalid schema", async () => new Response(JSON.stringify({ data: "not-a-list" }), { status: 200 }), /could not run/i, "not-a-list"],
];

test("22.7 · under kimi-first a lane whose Kimi model validation rejects the model or cannot run starts no kimi engine and runs commands.claude once with Claude's model, the Claude token and no Kimi variable, and says why", async (t) => {
  for (const [kind, fetch, reason, raw] of KIMI_FIRST_FALLBACKS) await t.test(kind, async (t) => {
    const options = await lane(t);
    await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
    await force(options, "kimi-first");
    const names = ["KIMI_API_KEY", ...KIMI_VARIABLES.slice(0, 14)];
    for (const name of KIMI_VARIABLES) if (name !== "CLAUDE_CODE_OAUTH_TOKEN") delete options.env[name];
    const kimiRan = join(options.home, "kimi-ran");
    options.commands.kimi = command(`require('node:fs').writeFileSync(${JSON.stringify(kimiRan)},'1');`);
    options.commands.claude = command(envReceipt(names));
    options.fetch = fetch;
    let spawns = 0;
    options.onSpawn = () => { spawns++; };
    assert.equal(await runLane(options), 0);
    assert.equal(spawns, 1);
    await assert.rejects(readFile(kimiRan), { code: "ENOENT" }, "no kimi engine started");
    const result = JSON.parse(await readFile(options.log, "utf8"));
    const brief = await readFile(options.brief, "utf8");
    const adds = options.addDirs.flatMap((path) => ["--add-dir", path]);
    result.args[1] = pastTextsParagraph(result.args[1], join(options.lanesDir, "lane.texts"));
    assert.deepEqual(result.args, ["-p", brief, "--model", "claude-model", "--permission-mode", "bypassPermissions", ...adds, "--plugin-dir", PLUGIN_FOLDER, "--output-format", "stream-json", "--verbose"]);
    assert.deepEqual(result.env, { ...Object.fromEntries(names.map((name) => [name, null])), CLAUDE_CODE_OAUTH_TOKEN: "test-login" });
    await assert.rejects(readFile(join(options.lanesDir, "kimi-backoff-until"), "utf8"), { code: "ENOENT" });
    const said = options.lines.find((line) => line.includes("kimi-first") && line.includes("k3.1-pro"));
    assert.ok(said, options.lines.join("\n"));
    assert.match(said, /^2026-10-06T00:00:00Z /);
    assert.match(said, /\bengine claude\b/);
    assert.match(said, reason);
    assert.ok(said.includes(`kimi-first by engines.override in ${join(options.home, ".storytree", "agent-pool.json")}`), said);
    assert.doesNotMatch(options.lines.join("\n"), /configuration error/i);
    const output = [options.lines.join("\n"), await readFile(options.log, "utf8"), await readFile(options.err, "utf8")].join("\n");
    assert.ok(!output.includes(raw), output);
    await assertKimiKeyHidden(options);
    if (kind === "a list omitting the configured model") {
      options.env.FAST_FAIL_S = "0";
      options.commands.claude = command("process.exitCode=3;");
      assert.equal(await runLane(options), 3, "the lane exits as the Claude run does");
    }
  });
});

test("22.7 · under kimi-first a fallback to claude with no Claude lane token starts no engine, exits 75 and asks for CLAUDE_CODE_OAUTH_TOKEN, never KIMI_API_KEY", async (t) => {
  for (const [kind, fetch] of KIMI_FIRST_FALLBACKS.slice(0, 2)) await t.test(kind, async (t) => {
    const options = await lane(t);
    await force(options, "kimi-first");
    options.commands.kimi = command("console.log('kimi ran');");
    options.commands.claude = command("console.log('claude ran');");
    options.fetch = fetch;
    options.increment = "increment_abc";
    let spawns = 0;
    options.onSpawn = () => { spawns++; };
    const told = [];
    options.storytree = async (args) => {
      told.push(args);
      if (args[0] === "library") return "arc_lanes\n";
      if (args[0] === "question" && args[1] === "new") return `Raised question_${told.length} on arc_lanes.\n`;
      return "";
    };
    await secrets(options, { KIMI_API_KEY: "kimi-test-key" });
    assert.equal(await main(["run", options.brief, options.log, options.err], options), 75);
    assert.equal(spawns, 0);
    await assert.rejects(readFile(options.log, "utf8"), { code: "ENOENT" }, "no engine ran");
    const text = told.filter((args) => args[0] === "question" && args[1] === "new").map((args) => args.join("\n")).join("\n");
    assert.match(text, /CLAUDE_CODE_OAUTH_TOKEN/);
    assert.doesNotMatch(text, /KIMI_API_KEY/);
  });
});

test("22.7 · under kimi-first a supported model runs commands.kimi, and Claude Code's unrecognized_model warning in a kimi run that exits 0 does not run claude", async (t) => {
  const options = await lane(t);
  await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
  await force(options, "kimi-first");
  const claudeRan = join(options.home, "claude-ran");
  options.commands.kimi = command("console.log('kimi ran');console.error('warning: unrecognized_model k3.1-pro');");
  options.commands.claude = command(`require('node:fs').writeFileSync(${JSON.stringify(claudeRan)},'1');`);
  options.fetch = async () => new Response(JSON.stringify({ data: [{ id: "k3.1-pro" }] }), { status: 200 });
  let spawns = 0;
  options.onSpawn = () => { spawns++; };
  assert.equal(await runLane(options), 0);
  assert.equal(spawns, 1);
  assert.equal((await readFile(options.log, "utf8")).trim(), "kimi ran");
  assert.match(await readFile(options.err, "utf8"), /unrecognized_model/);
  await assert.rejects(readFile(claudeRan), { code: "ENOENT" });
});

test("22.7 · status names kimi as the next lane's engine under kimi-first with no back-off, and claude, naming the back-off's end, while one stands", async (t) => {
  const options = await lane(t);
  await force(options, "kimi-first\n");
  assert.equal(await main(["status"], options), 0);
  assert.ok(options.lines.some((line) => /^next lane: kimi \(/.test(line)), options.lines.join("\n"));
  options.lines.length = 0;
  await writeFile(join(options.lanesDir, "kimi-backoff-until"), String(start / 1000 + 3600));
  assert.equal(await main(["status"], options), 0);
  assert.ok(options.lines.some((line) => /^next lane: claude \(.*2026-10-06T01:00/.test(line)), options.lines.join("\n"));
});

test("14.1 · a pool lane under kimi-first that falls back to claude at model validation claims its increment after the fetch and before the spawn, and its claude engine starts as the session that claimed", async (t) => {
  const options = await lane(t);
  options.env.LANE_ARGS = join(options.home, "args.jsonl");
  await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
  await force(options, "kimi-first");
  options.commands = { claude: command(told), codex: command(told), kimi: command(told) };
  options.lane = { name: "Build the thing", increment: "increment_abc" };
  const events = [];
  options.fetch = async () => { events.push("fetch"); return new Response(JSON.stringify({ data: [{ id: "another-advertised-model" }] }), { status: 200 }); };
  options.onSpawn = () => events.push("spawn");
  const library = startingLibrary();
  options.storytree = async (args, as) => {
    if (args[0] === "workspace" && args[1] === "increment_abc") events.push("claim");
    return library.storytree(args, as);
  };
  assert.equal(await runLane(options), 0);
  assert.deepEqual(events, ["fetch", "claim", "spawn"]);
  const runs = (await readFile(options.env.LANE_ARGS, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(runs.length, 1);
  const [made] = library.calls;
  assert.deepEqual(made.args, ["workspace", "increment_abc", "--reason", "Build the thing"]);
  assert.equal(made.harness, "claude-code");
  assert.deepEqual(runs[0].args.slice(2, 4), ["--session-id", made.as]);
  assert.equal(runs[0].args[runs[0].args.indexOf("--model") + 1], "claude-model");
});

const engineSet = (options, engines) => writeFile(join(options.home, ".storytree", "agent-pool.json"), JSON.stringify({ engines: { codex: { model: "codex-model" }, claude: { model: "claude-model" }, kimi: { active: true }, ...engines },
  identity: { name: "Lane Owner", email: "owner@example.com" }, machineOnly: true }));
const kimiModels = async () => new Response(JSON.stringify({ data: [{ id: "k3.1-pro" }] }), { status: 200 });
const staleSpentReading = async (options) => {
  const day = join(options.home, ".codex", "sessions", "2026", "10", "06");
  await mkdir(day, { recursive: true });
  await writeFile(join(day, "rollout-lane.jsonl"), JSON.stringify({ timestamp: new Date(start - 2 * 3600_000).toISOString(),
    payload: { type: "token_count", rate_limits: { secondary: { used_percent: 96, window_minutes: 10080, resets_at: start / 1000 + 86400 } } } }));
};
const askedFor = (told) => told.filter((args) => args[0] === "question" && args[1] === "new").map((args) => args.join("\n")).join("\n");
const questionTaker = (told) => async (args) => {
  told.push(args);
  if (args[0] === "library") return "arc_lanes\n";
  if (args[0] === "question" && args[1] === "new") return `Raised question_${told.length} on arc_lanes.\n`;
  return "";
};

test("22.9 · status names the engine set's inactive engines, its always-on lanes and fallback order, and how many lanes run now on each engine, a claude engine run with Kimi's model counted as kimi", async (t) => {
  const options = await lane(t);
  await engineSet(options, { codex: { model: "codex-model", active: false }, alwaysOn: { engine: "kimi", lanes: 1 }, fallback: ["claude", "kimi"] });
  options.table = async () => [
    "  100   99 node /home/m/.nvm/bin/codex exec # Pool lane: increment_a",
    "  101  100 /home/m/vendor/bin/codex exec # Pool lane: increment_a",
    "  200  199 /home/m/.local/bin/claude -p # Pool lane: increment_b --model claude-model --permission-mode bypassPermissions",
    "  300  299 /home/m/.local/bin/claude -p # Pool lane: increment_c --model k3.1-pro --permission-mode bypassPermissions",
    "  400  399 /home/m/.local/bin/claude -p # Pool lane: increment_d --model k3.1-pro --permission-mode bypassPermissions",
    "  500  499 grep claude -p --model k3.1-pro",
  ].join("\n");
  assert.equal(await main(["status"], options), 0);
  const set = options.lines.filter((line) => line.startsWith("engine set:"));
  assert.equal(set.length, 1, options.lines.join("\n"));
  assert.ok(set[0].includes("always-on 1 lane on kimi"), set[0]);
  assert.ok(set[0].includes("codex"), `names codex as inactive: ${set[0]}`);
  assert.match(set[0].replace("always-on 1 lane on kimi", ""), /claude\W+kimi/, `names the fallback order: ${set[0]}`);
  assert.deepEqual(options.lines.filter((line) => line.startsWith("lanes running:")), ["lanes running: codex 1, claude 1, kimi 2"]);
  assert.ok(options.lines.includes("override: none (automatic)"), "the existing lines stay");
  assert.ok(options.lines.some((line) => line.startsWith("next lane: ")), options.lines.join("\n"));
});

test("22.9 · a lane given the always-on engine kimi runs on it under Kimi's token gate, needing the Kimi key and no Claude token, and takes no Codex reading or probe", async (t) => {
  const options = await lane(t);
  await engineSet(options, {});
  await secrets(options, { KIMI_API_KEY: "kimi-test-key" });
  await staleSpentReading(options);
  const codexRan = join(options.home, "codex-ran");
  options.commands.codex = command(`require('node:fs').writeFileSync(${JSON.stringify(codexRan)},'1');`);
  const kimiReceipt = join(options.home, "kimi-receipt.json");
  options.commands.kimi = command(envReceipt([...KIMI_VARIABLES, "KIMI_API_KEY"], kimiReceipt));
  options.fetch = kimiModels;
  options.engine = "kimi";
  assert.equal(await runLane(options), 0);
  const { args, env } = JSON.parse(await readFile(kimiReceipt, "utf8"));
  assert.equal(args[args.indexOf("--model") + 1], "k3.1-pro");
  assert.deepEqual([env.ANTHROPIC_API_KEY, env.ANTHROPIC_BASE_URL, env.CLAUDE_CODE_OAUTH_TOKEN, env.KIMI_API_KEY], ["kimi-test-key", "https://api.kimi.ai/coding/", null, null]);
  await assert.rejects(readFile(codexRan), { code: "ENOENT" }, "no Codex run, probe included");
  assert.ok(!(await readdir(options.lanesDir)).some((name) => name.includes("probe")), "no probe log");
  assert.ok(options.lines.some((line) => /^2026-10-06T00:00:00Z engine kimi /.test(line)), options.lines.join("\n"));
  assert.ok(!options.lines.some((line) => /Codex weekly allowance|no Codex allowance reading/.test(line)), options.lines.join("\n"));
  await assertKimiKeyHidden(options);
});

test("22.9 · a lane given the always-on engine claude runs on it under Claude's token gate, needing the Claude token and no Kimi key, and takes no Codex reading or probe", async (t) => {
  const options = await lane(t);
  await engineSet(options, {});
  await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login" });
  await staleSpentReading(options);
  const codexRan = join(options.home, "codex-ran");
  options.commands.codex = command(`require('node:fs').writeFileSync(${JSON.stringify(codexRan)},'1');`);
  options.commands.claude = command(envReceipt(["CLAUDE_CODE_OAUTH_TOKEN", "KIMI_API_KEY", "ANTHROPIC_BASE_URL"]));
  options.engine = "claude";
  assert.equal(await runLane(options), 0);
  const { args, env } = JSON.parse(await readFile(options.log, "utf8"));
  assert.equal(args[args.indexOf("--model") + 1], "claude-model");
  assert.deepEqual(env, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: null, ANTHROPIC_BASE_URL: null });
  await assert.rejects(readFile(codexRan), { code: "ENOENT" }, "no Codex run, probe included");
  assert.ok(!(await readdir(options.lanesDir)).some((name) => name.includes("probe")), "no probe log");
  assert.ok(options.lines.some((line) => /^2026-10-06T00:00:00Z engine claude /.test(line)), options.lines.join("\n"));
});

test("22.9 · a lane given an always-on engine whose token is missing starts no engine, exits 75 and asks for that engine's token only", async (t) => {
  for (const [engine, stored, wanted, other] of [["kimi", { CLAUDE_CODE_OAUTH_TOKEN: "test-login" }, /KIMI_API_KEY/, /CLAUDE_CODE_OAUTH_TOKEN/], ["claude", { KIMI_API_KEY: "kimi-test-key" }, /CLAUDE_CODE_OAUTH_TOKEN/, /KIMI_API_KEY/]]) {
    const options = await lane(t);
    await engineSet(options, {});
    await secrets(options, stored);
    options.commands.kimi = command("console.log('kimi ran');");
    options.commands.claude = command("console.log('claude ran');");
    options.commands.codex = command("console.log('codex ran');");
    options.fetch = kimiModels;
    options.engine = engine;
    options.increment = "increment_abc";
    const told = [];
    options.storytree = questionTaker(told);
    assert.equal(await main(["run", options.brief, options.log, options.err], options), 75, engine);
    await assert.rejects(readFile(options.log, "utf8"), { code: "ENOENT" }, `no ${engine} engine ran`);
    const text = askedFor(told);
    assert.match(text, wanted, engine);
    assert.doesNotMatch(text, other, engine);
  }
});

test("22.12 · a lane given an always-on engine that is inactive runs the usual pick instead: Codex by its reading, never the inactive engine", async (t) => {
  const options = await lane(t);
  await engineSet(options, { kimi: { active: false }, claude: { model: "claude-model", active: true } });
  await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
  const kimiRan = join(options.home, "kimi-ran");
  options.commands.kimi = command(`require('node:fs').writeFileSync(${JSON.stringify(kimiRan)},'1');`);
  options.commands.codex = command("console.log('codex ran');");
  options.fetch = kimiModels;
  options.engine = "kimi";
  assert.equal(await runLane(options), 0);
  assert.equal((await readFile(options.log, "utf8")).trim(), "codex ran");
  await assert.rejects(readFile(kimiRan), { code: "ENOENT" });
  assert.ok(options.lines.some((line) => /^2026-10-06T00:00:00Z engine codex no Codex allowance reading yet$/.test(line)), options.lines.join("\n"));
});

test("22.12 · with codex inactive a lane runs on claude by the allowance's pick, naming codex inactive, without a Codex reading or probe; an override naming an inactive engine forces nothing", async (t) => {
  const options = await lane(t);
  await engineSet(options, { codex: { model: "codex-model", active: false } });
  await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
  await staleSpentReading(options);
  const ran = join(options.home, "codex-ran");
  options.commands.codex = command(`require('node:fs').writeFileSync(${JSON.stringify(ran)},'1');`);
  options.commands.claude = command("console.log('claude ran');");
  assert.equal(await runLane(options), 0);
  assert.equal((await readFile(options.log, "utf8")).trim(), "claude ran");
  await assert.rejects(readFile(ran), { code: "ENOENT" }, "no Codex run, probe included");
  assert.match(options.lines.find((line) => / engine claude /.test(line)) ?? "", /^2026-10-06T00:00:00Z engine claude .*(codex.*inactive|inactive.*codex)/i);

  await force(options, "codex");
  options.lines.length = 0;
  assert.equal(await runLane(options), 0);
  assert.equal((await readFile(options.log, "utf8")).trim(), "claude ran", "an override naming inactive codex forces nothing");
  await assert.rejects(readFile(ran), { code: "ENOENT" });
});

const KIMI_FALLBACK_REASONS = [
  ["a standing Kimi back-off", async (options) => { await writeFile(join(options.lanesDir, "kimi-backoff-until"), String(start / 1000 + 3600)); }, /2026-10-06T01:00/],
  ["a model list omitting the configured model", async (options) => { options.fetch = async () => new Response(JSON.stringify({ data: [{ id: "another-advertised-model" }] }), { status: 200 }); }, undefined],
  ["a model validation that cannot run", async (options) => { options.fetch = async () => new Response("temporarily unavailable", { status: 503 }); }, undefined],
];

test("22.10 · a lane picked for kimi that Kimi cannot take (a back-off standing, the model not advertised, the validation unable to run) runs on claude under Claude's token gate when the fallback names both, saying why", async (t) => {
  for (const [kind, arrange, why] of KIMI_FALLBACK_REASONS) for (const [how, choose] of [["always-on", (options) => { options.engine = "kimi"; }], ["override", (options) => force(options, "kimi")]]) await t.test(`${kind}, by ${how}`, async (t) => {
    const options = await lane(t);
    await engineSet(options, { fallback: ["kimi", "claude"] });
    await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
    const names = ["KIMI_API_KEY", ...KIMI_VARIABLES.slice(0, 14)];
    for (const name of KIMI_VARIABLES) if (name !== "CLAUDE_CODE_OAUTH_TOKEN") delete options.env[name];
    const kimiRan = join(options.home, "kimi-ran");
    options.commands.kimi = command(`require('node:fs').writeFileSync(${JSON.stringify(kimiRan)},'1');`);
    options.commands.claude = command(envReceipt(names));
    options.fetch = kimiModels;
    await choose(options);
    await arrange(options);
    assert.equal(await runLane(options), 0);
    await assert.rejects(readFile(kimiRan), { code: "ENOENT" }, "no kimi engine started");
    const result = JSON.parse(await readFile(options.log, "utf8"));
    assert.equal(result.args[result.args.indexOf("--model") + 1], "claude-model");
    assert.deepEqual(result.env, { ...Object.fromEntries(names.map((name) => [name, null])), CLAUDE_CODE_OAUTH_TOKEN: "test-login" });
    const said = options.lines.find((line) => /engine claude falls back from kimi: /.test(line));
    assert.ok(said, options.lines.join("\n"));
    assert.match(said, /^2026-10-06T00:00:00Z engine claude falls back from kimi: \S/);
    if (why) assert.match(said, why);
    assert.doesNotMatch(options.lines.join("\n"), /configuration error/i);
    await assertKimiKeyHidden(options);
  });
});

test("22.10 · a fallback from kimi to claude with no Claude token starts no engine, exits 75 and asks for CLAUDE_CODE_OAUTH_TOKEN, never KIMI_API_KEY", async (t) => {
  const options = await lane(t);
  await engineSet(options, { fallback: ["kimi", "claude"] });
  await secrets(options, { KIMI_API_KEY: "kimi-test-key" });
  await writeFile(join(options.lanesDir, "kimi-backoff-until"), String(start / 1000 + 3600));
  options.commands.kimi = command("console.log('kimi ran');");
  options.commands.claude = command("console.log('claude ran');");
  options.engine = "kimi";
  options.increment = "increment_abc";
  const told = [];
  options.storytree = questionTaker(told);
  assert.equal(await main(["run", options.brief, options.log, options.err], options), 75);
  await assert.rejects(readFile(options.log, "utf8"), { code: "ENOENT" }, "no engine ran");
  assert.match(askedFor(told), /CLAUDE_CODE_OAUTH_TOKEN/);
  assert.doesNotMatch(askedFor(told), /KIMI_API_KEY/);
});

test("22.10 · a lane Kimi cannot take stays held back as before when the fallback does not name both engines or claude is inactive: a standing back-off exits 79 with no engine run", async (t) => {
  for (const [kind, engines] of [["no fallback", {}], ["a fallback naming only kimi", { fallback: ["kimi"] }], ["claude inactive", { fallback: ["kimi", "claude"], claude: { model: "claude-model", active: false } }]]) await t.test(kind, async (t) => {
    const options = await lane(t);
    await engineSet(options, engines);
    await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
    await writeFile(join(options.lanesDir, "kimi-backoff-until"), String(start / 1000 + 3600));
    const ran = join(options.home, "ran");
    options.commands.kimi = command(`require('node:fs').writeFileSync(${JSON.stringify(ran)},'kimi');`);
    options.commands.claude = command(`require('node:fs').writeFileSync(${JSON.stringify(ran)},'claude');`);
    options.fetch = kimiModels;
    options.engine = "kimi";
    assert.equal(await runLane(options), 79);
    await assert.rejects(readFile(ran), { code: "ENOENT" }, "no engine ran");
    assert.doesNotMatch(options.lines.join("\n"), /falls back/);
  });
});

const CLAUDE_LIMIT_WORDS = [
  ["its result event", "Claude AI usage limit reached|1760000000", "log"],
  ["its error output: usage limit reached", "Claude AI usage limit reached|1760000000", "err"],
  ["its error output: you've hit your limit", "You've hit your limit · resets 3pm (Australia/Sydney)", "err"],
  ["its error output: you've hit your usage limit", "You've hit your usage limit", "err"],
  ["its error output, in capitals", "YOU'VE HIT YOUR LIMIT", "err"],
];
const claudeSaying = (words, where, code) => command(where === "log"
  ? `console.log(JSON.stringify({type:'result',is_error:true,result:${JSON.stringify(words)}}));process.exitCode=${code};`
  : `console.error(${JSON.stringify(words)});process.exitCode=${code};`);

test("22.11 · a Claude run that exits non-zero on Claude's usage-limit words is carried on once by kimi with the hand-over brief, in its own logs, under Kimi's token gate, saying why", async (t) => {
  for (const [kind, words, where] of CLAUDE_LIMIT_WORDS) for (const how of ["override", "always-on"]) await t.test(`${kind}, claude by ${how}`, async (t) => {
    const options = await lane(t);
    options.env.FAST_FAIL_S = "0";
    await engineSet(options, { fallback: ["claude", "kimi"] });
    await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
    if (how === "override") await force(options, "claude"); else options.engine = "claude";
    options.commands.claude = claudeSaying(words, where, 1);
    options.commands.kimi = command(`${envReceipt([...KIMI_VARIABLES, "KIMI_API_KEY"])}console.error('kimi-stderr-marker');`);
    options.fetch = kimiModels;
    assert.equal(await runLane(options), 0, options.lines.join("\n"));
    const base = join(options.lanesDir, "lane");
    const ran = JSON.parse(await readFile(`${base}.kimi.log`, "utf8"));
    const original = await readFile(options.brief, "utf8");
    assert.ok(ran.args[1].endsWith(original), "the original brief follows the hand-over");
    assert.ok(ran.args[1].length > original.length);
    assert.match(ran.args[1], /git worktree list/);
    assert.match(ran.args[1], /never build without the claim/);
    assert.equal(ran.args[ran.args.indexOf("--model") + 1], "k3.1-pro");
    assert.deepEqual([ran.env.ANTHROPIC_API_KEY, ran.env.ANTHROPIC_BASE_URL, ran.env.CLAUDE_CODE_OAUTH_TOKEN, ran.env.KIMI_API_KEY], ["kimi-test-key", "https://api.kimi.ai/coding/", null, null]);
    assert.equal(await readFile(`${base}.kimi.err`, "utf8"), "kimi-stderr-marker\n", "kimi's own stderr, and only it, is in its err file");
    assert.ok(options.lines.includes(`2026-10-06T00:00:00Z engine kimi (Claude stopped on its usage limit; handing over, log ${base}.kimi.log)`), options.lines.join("\n"));
    assert.equal(options.lines.filter((line) => /engine kimi \(/.test(line)).length, 1, "handed over once");
    if (where === "log") assert.equal(JSON.parse(await readFile(options.log, "utf8")).type, "result", "Claude's own log stays Claude's");
    await assertKimiKeyHidden(options);
  });
});

test("22.11 · Claude's other failures and a zero exit are not handed to kimi, whatever the fallback", async (t) => {
  for (const [kind, exit, words, where] of [
    ["an API error", 3, "API Error: 500 internal server error", "log"],
    ["a context limit", 3, "prompt is too long: context limit exceeded", "err"],
    ["usage-limit words in a run that exited 0", 0, "Claude AI usage limit reached|1760000000", "log"],
  ]) await t.test(kind, async (t) => {
    const options = await lane(t);
    options.env.FAST_FAIL_S = "0";
    await engineSet(options, { fallback: ["claude", "kimi"] });
    await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
    await force(options, "claude");
    const kimiRan = join(options.home, "kimi-ran");
    options.commands.claude = claudeSaying(words, where, exit);
    options.commands.kimi = command(`require('node:fs').writeFileSync(${JSON.stringify(kimiRan)},'1');`);
    options.fetch = kimiModels;
    assert.equal(await runLane(options), exit);
    await assert.rejects(readFile(kimiRan), { code: "ENOENT" }, "no kimi run");
    assert.ok(!options.lines.some((line) => /engine kimi \(/.test(line)), options.lines.join("\n"));
  });
});

test("22.11 · a Claude usage-limit stop fails closed with no Kimi run when there is no Kimi key, a Kimi back-off stands, the model is not advertised, kimi is inactive or the fallback does not name both", async (t) => {
  const none = async () => {};
  const cases = [
    ["no Kimi key", { fallback: ["claude", "kimi"] }, async (options) => { await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login" }); }, "no Kimi key"],
    ["a standing Kimi back-off", { fallback: ["claude", "kimi"] }, async (options) => { await writeFile(join(options.lanesDir, "kimi-backoff-until"), String(start / 1000 + 3600)); }, "Kimi Code's back-off stands until 2026-10-06T01:00Z"],
    ["a model list omitting the configured model", { fallback: ["claude", "kimi"] }, async (options) => { options.fetch = async () => new Response(JSON.stringify({ data: [{ id: "another-advertised-model" }] }), { status: 200 }); }, "Kimi model k3.1-pro is not advertised by its endpoint"],
    ["kimi inactive", { fallback: ["claude", "kimi"], kimi: { active: false } }, none],
    ["no fallback", {}, none],
    ["a fallback naming only claude", { fallback: ["claude"] }, none],
  ];
  for (const [kind, engines, arrange, why] of cases) await t.test(kind, async (t) => {
    const options = await lane(t);
    options.env.FAST_FAIL_S = "0";
    await engineSet(options, engines);
    await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
    await force(options, "claude");
    const kimiRan = join(options.home, "kimi-ran");
    options.commands.claude = claudeSaying("Claude AI usage limit reached|1760000000", "log", 9);
    options.commands.kimi = command(`require('node:fs').writeFileSync(${JSON.stringify(kimiRan)},'1');`);
    options.fetch = kimiModels;
    await arrange(options);
    assert.equal(await runLane(options), 9, "the lane ends as Claude's run did");
    await assert.rejects(readFile(kimiRan), { code: "ENOENT" }, "no kimi run");
    assert.ok(!options.lines.some((line) => /engine kimi \(/.test(line)), options.lines.join("\n"));
    assert.ok(!(await readdir(options.lanesDir)).some((name) => name.includes(".kimi.")), "no kimi logs");
    if (why) assert.ok(options.lines.some((line) => line.endsWith(`Claude stopped on its usage limit; no hand-over to Kimi: ${why}`)), options.lines.join("\n"));
  });
});

async function claudeLimitLane(t) {
  const options = await lane(t);
  options.env.FAST_FAIL_S = "0";
  await engineSet(options, { fallback: ["claude", "kimi"] });
  await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
  await force(options, "claude");
  options.fetch = kimiModels;
  return options;
}

test("22.11 · the hand-over brief kimi is given points at the Claude run's own log", async (t) => {
  const options = await claudeLimitLane(t);
  options.commands.claude = claudeSaying("Claude AI usage limit reached|1760000000", "log", 1);
  options.commands.kimi = command(receipt);
  assert.equal(await runLane(options), 0, options.lines.join("\n"));
  const ran = JSON.parse(await readFile(join(options.lanesDir, "lane.kimi.log"), "utf8"));
  assert.match(ran.args[1], /\(its log: [^)]+\)/);
  assert.equal(ran.args[1].match(/\(its log: ([^)]+)\)/)[1], options.log);
});

test("22.11 · a Claude run ended by a signal is not handed to kimi, though it said the usage-limit words", { skip: process.platform === "win32" && "platform:posix: Windows reports no signal for a process that ends itself" }, async (t) => {
  const options = await claudeLimitLane(t);
  const kimiRan = join(options.home, "kimi-ran");
  options.commands.claude = command("require('node:fs').writeSync(2,'Claude AI usage limit reached|1760000000\\n');process.kill(process.pid,'SIGKILL');");
  options.commands.kimi = command(`require('node:fs').writeFileSync(${JSON.stringify(kimiRan)},'1');`);
  assert.equal(await runLane(options), 137, options.lines.join("\n"));
  await assert.rejects(readFile(kimiRan), { code: "ENOENT" }, `no kimi run: ${options.lines.join("\n")}`);
  assert.equal(await readFile(options.err, "utf8"), "Claude AI usage limit reached|1760000000\n");
});

const modelRecorder = (name, runs) => `const fs=require('node:fs');const a=process.argv;fs.appendFileSync(${JSON.stringify(runs)},JSON.stringify({engine:${JSON.stringify(name)},resume:a.includes('--resume'),flag:a.includes('--model')?a[a.indexOf('--model')+1]:null,model:process.env.STORYTREE_MODEL??null})+'\\n');`;
const modelsTold = async (runs) => (await readFile(runs, "utf8")).trim().split("\n").map((line) => JSON.parse(line)).map(({ engine, resume, flag, model }) => [engine, resume, flag, model]);
const poolModels = (options, { claude, codex, ...engines } = {}) => engineSet(options, { codex: codex ? { model: codex } : {}, claude: claude ? { model: claude } : {}, ...engines });
const advertisingKimi = async () => new Response(JSON.stringify({ data: [{ id: "k3.1-pro" }, { id: "kimi-k3" }] }), { status: 200 });

test("14.12 · the first run of a claude, codex or kimi lane is told its configured model in STORYTREE_MODEL, the one --model gives it; an engine whose configuration names none gets neither, an inherited STORYTREE_MODEL dropped", async (t) => {
  const cases = [
    ["claude", { claude: "claude-y" }, "claude-y"], ["claude", {}, null],
    ["codex", { codex: "codex-x" }, "codex-x"], ["codex", {}, null],
    ["kimi", {}, "k3.1-pro"], ["kimi", { kimi: { active: true, model: "kimi-k3[1m]" } }, "kimi-k3[1m]"],
  ];
  for (const [engine, models, expected] of cases) await t.test(`${engine} with ${expected ?? "no model"}`, async (t) => {
    const options = await lane(t);
    const runs = join(options.home, "runs.jsonl");
    options.env.STORYTREE_MODEL = "inherited-model";
    await poolModels(options, models);
    await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
    await force(options, engine);
    options.fetch = advertisingKimi;
    options.commands[engine] = command(modelRecorder(engine, runs));
    assert.equal(await runLane(options), 0, options.lines.join("\n"));
    assert.deepEqual(await modelsTold(runs), [[engine, false, expected, expected]]);
  });
});

test("14.12 · the Claude a Codex lane hands over to and the Kimi a Claude lane hands over to are each told their configured model in STORYTREE_MODEL, none when it names none, an inherited one dropped", async (t) => {
  const handovers = [
    ["Codex to Claude", ["codex", "claude"], { codex: "codex-x", claude: "claude-y" }, ["codex-x", "claude-y"], {}, ["codex-x", "claude-y"]],
    ["Codex to Claude with no models", ["codex", "claude"], {}, [null, null], {}, [null, null]],
    ["Claude to Kimi", ["claude", "kimi"], { claude: "claude-y", fallback: ["claude", "kimi"] }, ["claude-y", "k3.1-pro"]],
    ["Claude to Kimi with no Claude model", ["claude", "kimi"], { fallback: ["claude", "kimi"] }, [null, "k3.1-pro"]],
  ];
  for (const [kind, [from, to], models, expected] of handovers) await t.test(kind, async (t) => {
    const options = await lane(t);
    const runs = join(options.home, "runs.jsonl");
    options.env.FAST_FAIL_S = "0";
    options.env.STORYTREE_MODEL = "inherited-model";
    await poolModels(options, models);
    await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
    await force(options, from === "codex" ? undefined : from);
    options.fetch = advertisingKimi;
    options.commands[from] = command(from === "codex"
      ? `${modelRecorder(from, runs)}console.log(JSON.stringify({type:'thread.started',thread_id:'thread-codex'}));console.log(JSON.stringify({type:'turn.failed',error:{message:'usage limit'}}));process.exitCode=1;`
      : `${modelRecorder(from, runs)}console.error("You've hit your usage limit");process.exitCode=1;`);
    options.commands[to] = command(modelRecorder(to, runs));
    assert.equal(await runLane(options), 0, options.lines.join("\n"));
    assert.deepEqual(await modelsTold(runs), [[from, false, expected[0], expected[0]], [to, false, expected[1], expected[1]]]);
  });
});

test("14.12 · a resumed run and a fresh restart of a lane are told their engine's configured model in STORYTREE_MODEL, none when it names none, an inherited one dropped", async (t) => {
  const session = "7e1c0a55-0000-4000-8000-0000000c0ffe";
  const cutOff = JSON.stringify({ type: "result", is_error: true, result: "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)", session_id: session });
  const scenarios = [
    ["resumed after a lost connection", "cut,report", [false, true]],
    ["resumed after exiting 0 having left nothing", "empty,report", [false, true]],
    ["fresh after a resume that left nothing", "cut,empty,report", [false, true, false]],
  ];
  for (const [engine, models, expected] of [["claude", { claude: "claude-y" }, "claude-y"], ["claude", {}, null], ["kimi", {}, "k3.1-pro"]]) for (const [kind, sequence, resumes] of scenarios) await t.test(`${engine} with ${expected ?? "no model"}, ${kind}`, async (t) => {
    const options = await lane(t);
    const runs = join(options.home, "runs.jsonl"), report = join(options.lanesDir, "pool-increment_abc.report.md");
    options.env.FAST_FAIL_S = "0";
    options.env.STORYTREE_MODEL = "inherited-model";
    await poolModels(options, models);
    await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
    await force(options, engine);
    options.fetch = advertisingKimi;
    options.commands[engine] = command(`${modelRecorder(engine, runs)}const n=fs.readFileSync(${JSON.stringify(runs)},'utf8').trim().split('\\n').length;const what=${JSON.stringify(sequence)}.split(',')[n-1]??'report';`
      + `console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)}}));`
      + `if(what==='cut'){console.log(${JSON.stringify(cutOff)});process.exitCode=1;}else if(what==='report')fs.writeFileSync(${JSON.stringify(report)},'done');`);
    options.increment = "increment_abc";
    options.heads = async () => ({});
    options.storytree = async (args) => (args[0] === "library" ? "The breakdown." : "");
    options.reachable = async () => true;
    options.sleep = async () => {};
    options.offline = { ceilingMs: 3_600_000, pollMs: 60_000, quietMs: 3_600_000, everyMs: 60_000 };
    assert.equal(await runLane(options), 0, options.lines.join("\n"));
    assert.deepEqual(await modelsTold(runs), resumes.map((resume) => [engine, resume, expected, expected]));
  });
});

test("14.17 · every claude and kimi engine a lane runs has BASH_MAX_TIMEOUT_MS=43200000, over a smaller value the runner inherits, and the build lane's brief gives that figure for a run started in the background", async (t) => {
  const told = {};
  for (const engine of ["claude", "kimi"]) for (const inherited of [undefined, "7200000"]) {
    const options = await lane(t);
    if (inherited === undefined) delete options.env.BASH_MAX_TIMEOUT_MS;
    else options.env.BASH_MAX_TIMEOUT_MS = inherited;
    await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
    await force(options, engine);
    options.fetch = advertisingKimi;
    options.commands[engine] = command("console.log(JSON.stringify({limit:process.env.BASH_MAX_TIMEOUT_MS??null}));");
    assert.equal(await runLane(options), 0, options.lines.join("\n"));
    told[`${engine}, ${inherited ?? "none"} inherited`] = JSON.parse(await readFile(options.log, "utf8")).limit;
  }
  const bullet = (await poolRules("")).split("\n").find((line) => line.includes("started in the background"));
  assert.ok(bullet, "the build lane's brief has a bullet on starting a long run in the background");
  assert.deepEqual({ told, briefFigure: bullet.match(/\b43200000\b/)?.[0] ?? null }, {
    told: { "claude, none inherited": "43200000", "claude, 7200000 inherited": "43200000", "kimi, none inherited": "43200000", "kimi, 7200000 inherited": "43200000" },
    briefFigure: "43200000",
  });
});

const rateLimitEvent = (sevenDay, uuid) => ({ type: "rate_limit_event", rate_limit_info: { status: "allowed", resetsAt: 1797037200, rateLimitType: "seven_day", overageStatus: "rejected", overageDisabledReason: "out_of_credits", isUsingOverage: false,
  unifiedWindows: sevenDay === null ? { five_hour: { utilization: 0.12, resetsAt: 1796950000 } } : { seven_day: { utilization: sevenDay, resetsAt: 1797037200 } } }, uuid, session_id: "3111dcfe-b" });
const sayingLines = (...lines) => command(`${lines.map((line) => `console.log(${JSON.stringify(JSON.stringify(line))});`).join("")}`);

test("32.1 · a Claude lane's end hands the recorder the newest rate_limit_event in its log that carries a seven-day window, with this machine, once, and the lane ends as the engine did", async (t) => {
  for (const [engine, exit] of [["claude", 0], ["claude", 3], ["kimi", 0]]) await t.test(`${engine} exiting ${exit}`, async (t) => {
    const options = await lane(t);
    options.env.FAST_FAIL_S = "0";
    await secrets(options, { CLAUDE_CODE_OAUTH_TOKEN: "test-login", KIMI_API_KEY: "kimi-test-key" });
    await force(options, engine);
    const newest = rateLimitEvent(0.66, "db3dbe26-a");
    options.commands[engine] = command(`${[rateLimitEvent(0.4, "old-one"), { type: "assistant", message: "between" }, newest, rateLimitEvent(null, "no-seven-day-window")]
      .map((line) => `console.log(${JSON.stringify(JSON.stringify(line))});`).join("")}process.exitCode=${exit};`);
    const recorded = [];
    options.recordRateLimit = async (event, { machine }) => { recorded.push({ event, machine }); };
    assert.equal(await runLane(options), exit, options.lines.join("\n"));
    assert.deepEqual(recorded, [{ event: newest, machine: hostname() }]);
  });
});

test("32.1 · a Codex run records nothing though its log holds a rate_limit_event, and a Claude run whose log holds no seven-day event, or none at all, records nothing, while the same lane's later Claude run with one records it", async (t) => {
  for (const [kind, engine, lines] of [
    ["codex with a seven-day event in its log", "codex", [rateLimitEvent(0.66, "in-codex-log")]],
    ["claude with only a five-hour event", "claude", [rateLimitEvent(null, "five-hours-only"), { type: "result", result: "done" }]],
    ["claude with no event", "claude", [{ type: "result", result: "done" }]],
  ]) await t.test(kind, async (t) => {
    const options = await lane(t);
    await force(options, engine);
    options.commands[engine] = sayingLines(...lines);
    const recorded = [];
    options.recordRateLimit = async (event, { machine }) => { recorded.push({ event, machine }); };
    assert.equal(await runLane(options), 0, options.lines.join("\n"));
    assert.deepEqual(recorded, []);
    const control = rateLimitEvent(0.66, "control");
    await force(options, "claude");
    options.commands.claude = sayingLines(control);
    assert.equal(await runLane(options), 0, options.lines.join("\n"));
    assert.deepEqual(recorded, [{ event: control, machine: hostname() }], "the same recorder takes a Claude run's seven-day event, so the empty list above is the run's own");
  });
});

test("32.1 · with no recorder given, a Claude lane's seven-day reading reaches plan usage's recorder in the library this computer's setting names, as Claude's week on this machine", async (t) => {
  const options = await lane(t);
  await force(options, "claude");
  const session = `default-recorder-${newKey()}`;
  options.commands.claude = sayingLines({ ...rateLimitEvent(0.66, "default-recorder"), session_id: session });
  const home = join(options.home, ".storytree", "0.3");
  await mkdir(home);
  storytreeHomeOnTestLibrary(t, home);
  options.env.STORYTREE_HOME = home;
  assert.equal(await runLane(options), 0, options.lines.join("\n"));
  const server = await connect({ url: process.env.STORYTREE_TEST_PG_URL });
  t.after(() => server.close());
  const recorded = (await readingHistory(await planUsageStore(server), { engine: "claude" })).filter((reading) => reading.session === session);
  assert.deepEqual(recorded.map(({ seenAt: _seen, ...reading }) => reading), [{ engine: "claude", window: "week", percent: 66, resetsAt: "2026-12-12T01:00:00.000Z",
    source: "Claude Code rate_limit_event", machine: hostname(), session }], options.lines.join("\n"));
});

test("32.1 · a recorder that fails is said in the runner's output with its message, and the lane's outcome is the engine's, for a clean exit and a failing one", async (t) => {
  for (const exit of [0, 3]) await t.test(`engine exit ${exit}`, async (t) => {
    const options = await lane(t);
    options.env.FAST_FAIL_S = "0";
    await force(options, "claude");
    options.commands.claude = command(`console.log(${JSON.stringify(JSON.stringify(rateLimitEvent(0.66, "db3dbe26-a")))});process.exitCode=${exit};`);
    options.recordRateLimit = async () => { throw new Error("plan usage database unreachable"); };
    assert.equal(await runLane(options), exit, options.lines.join("\n"));
    assert.ok(options.lines.some((line) => line.includes("plan usage database unreachable")), options.lines.join("\n"));
    assert.ok(options.lines.includes(`2026-10-06T00:00:00Z engine claude exit ${exit}`), "the engine's own exit line is still said");
  });
});

const STORYTREE = fileURLToPath(new URL("../../../../packages/cli/src/bins/storytree.ts", import.meta.url));
const CALLERS = ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "CURSOR_CONVERSATION_ID", "PI_SESSION_ID", "STORYTREE_SESSION_ID", "CLAUDECODE"];

for (const [title, callers] of [
  ["1.38 · The lane runner's release of an ended lane's claims is accepted by storytree's own command, though the runner itself runs in no agent session", {}],
  ["1.38 · The lane runner releases an ended lane's claims as its own session, \"pool\", whatever caller its own environment names", { CLAUDE_CODE_SESSION_ID: "the-shell-that-started-the-runner" }],
]) test(title, async (t) => {
  const options = await lane(t);
  const project = uniqueProjectName();
  const home = join(options.home, ".storytree", "0.3");
  await mkdir(home);
  storytreeHomeOnTestLibrary(t, home);
  Object.assign(options.env, { STORYTREE_HOME: home, PGPASSWORD: process.env.PGPASSWORD });
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  t.after(async () => {
    await log.close();
    await storytree.close();
    await dropTestDatabases([`storytree_${project}`]);
  });
  const library = await storytree.openProject(project);
  const arc = await workRecords(library).createArc({ title: "Lanes", intent: "An intent", endState: "An end state" });
  const story = await library.addStory({ title: "A lane ends" });
  const mine = await library.addCapability({ title: "The ended lane's part", story: story.id });
  const theirs = await library.addCapability({ title: "Another lane's part", story: story.id });
  const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "The lane's work", objective: "Do it", body: "The steps." });
  const ended = "9a1d0000-0000-4000-8000-0000000e4ded", other = "9a1d0000-0000-4000-8000-000000000b0b";
  for (const [session, id] of [[ended, increment.id], [ended, mine.id], [other, theirs.id]]) {
    const answer = await claim({ log, library, project, session, harness: "claude-code" }, id, "building");
    assert.equal(answer.ok, true, JSON.stringify(answer));
  }
  await markedProject(storytree, options.cwd, project, home);
  options.commands = { ...options.commands, claude: command(`console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(ended)}}));`),
    storytree: [process.execPath, "--import", import.meta.resolve("tsx"), STORYTREE] };
  await force(options, "claude");
  delete options.exited;
  let pushed = false;
  Object.assign(options, { project, increment: increment.id, heads: async () => (pushed = !pushed) ? {} : { "claude/increment-x": "2222" } });
  for (const name of CALLERS) delete options.env[name];
  Object.assign(options.env, callers);

  assert.equal(await runLane(options), 0, options.lines.join("\n"));

  const held = await readClaims(log, project);
  assert.deepEqual(held.map((one) => [one.session, one.increment ?? one.capability]), [[other, theirs.id]], options.lines.join("\n"));
  const releases = await log.lines(project, { kinds: ["released"] });
  assert.deepEqual([...new Set(releases.map((one) => `${one.session} for ${one.holder}`))], [`pool for ${ended}`], options.lines.join("\n"));
  assert.deepEqual(options.lines.filter((line) => /refused/i.test(line)), []);
  const [summary = ""] = options.lines.filter((line) => line.includes(`released ${ended}'s claims at the lane's end: `));
  assert.deepEqual(summary.split(": ").at(-1).split(", ").sort(), [increment.id, mine.id].sort(), options.lines.join("\n"));
});

const seenAtStart = (folder, receipts) => `const fs=require('node:fs');let made=false;try{made=fs.statSync(${JSON.stringify(folder)}).isDirectory();}catch{}
  fs.appendFileSync(${JSON.stringify(receipts)},JSON.stringify({args:process.argv.slice(1),made})+'\\n');`;
const startsOf = async (receipts) => (await readFile(receipts, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
function assertPublishingPlace(paragraph, folder) {
  assert.ok(paragraph.includes(folder), `names ${folder}:\n${paragraph}`);
  assert.match(paragraph, /pull request's body/i, paragraph);
  assert.match(paragraph, /library text/i, paragraph);
  assert.match(paragraph, /\bwrite\b/i, paragraph);
  assert.match(paragraph, /\bnever\b[^.]*\bshared \/tmp\b/i, paragraph);
}

test("14.25 · a run with no name has a folder beside its log, made before its engine starts and named at the head of its brief, a handed-over one included, for a pull request's body or library text and never the shared /tmp", async (t) => {
  const options = await lane(t);
  options.env.FAST_FAIL_S = "0";
  options.log = join(options.lanesDir, "night.log.review.log");
  const folder = join(options.lanesDir, "night.log.review.texts"), receipts = join(options.home, "starts.jsonl");
  options.commands.codex = command(seenAtStart(folder, receipts) + `console.log(JSON.stringify({type:'turn.failed',error:{message:'usage limit'}}));process.exitCode=1;`);
  options.commands.claude = command(seenAtStart(folder, receipts));
  assert.equal(await runLane(options), 0, options.lines.join("\n"));
  const [first, handed, ...more] = await startsOf(receipts);
  assert.deepEqual([first.args[0], handed.args[0], more.length], ["exec", "-p", 0], "Codex ran, then Claude took its hand-over");
  assert.deepEqual([first.made, handed.made], [true, true], `${folder} stood when each engine started`);
  const given = await readFile(options.brief, "utf8");
  assert.ok(first.args[1].endsWith(`\n\n${given}`), `the brief it was given follows the paragraph:\n${first.args[1]}`);
  const paragraph = first.args[1].slice(0, -given.length - 2);
  assertPublishingPlace(paragraph, folder);
  assert.ok(!paragraph.includes("\n\n"), `one paragraph:\n${paragraph}`);
  assert.ok(handed.args[1].includes(paragraph), `the handed-over brief names the same folder:\n${handed.args[1]}`);
  assert.ok(!handed.args[1].includes(join(options.lanesDir, "night.log.review.claude.texts")), handed.args[1]);
});

test("14.25 · a run that opens an increment has the folder, made before its engine starts and named at the head of its brief, before what the runner did for it; one whose claim is refused makes none", async (t) => {
  const options = await lane(t);
  const folder = join(options.lanesDir, "lane.texts"), receipts = join(options.home, "starts.jsonl");
  options.commands.claude = command(seenAtStart(folder, receipts));
  options.lane = { name: "Build the thing", increment: "increment_abc" };
  await force(options, "claude");
  const refused = startingLibrary({ refuse: "increment_abc is held by Claude Code session other: theirs." });
  assert.equal(await runLane({ ...options, storytree: refused.storytree }), CLAIM_REFUSED, options.lines.join("\n"));
  assert.equal(existsSync(folder), false, "a lane whose claim is refused makes no folder");

  assert.equal(await runLane({ ...options, storytree: startingLibrary().storytree }), 0, options.lines.join("\n"));
  const [ran] = await startsOf(receipts);
  assert.equal(ran.made, true, `${folder} stood when the engine started`);
  const brief = ran.args[1], opened = brief.indexOf("## Started for you by the lane runner");
  assert.ok(opened > 0, `the paragraph comes before what the runner did:\n${brief}`);
  assertPublishingPlace(brief.slice(0, opened), folder);
  assert.ok(brief.endsWith(await readFile(options.brief, "utf8")), `followed by the brief it was given:\n${brief}`);
});
