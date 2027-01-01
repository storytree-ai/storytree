import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { closeSync, constants, existsSync, openSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { waitUntil } from "@storytree/test-waits";

import { runLane, SIGNALED } from "./runner.mjs";
import { within } from "./fixtures/leaving-box.mjs";
import { command, force, lane, start } from "./fixtures/leaving-lane.mjs";

const SESSION = "7e1c0a55-0000-4000-8000-000000001eaf";

const INIT = `console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(SESSION)}}));`;

const CUT = `console.log(JSON.stringify({type:'result',is_error:true,result:"API Error: Connection refused"}));process.exitCode=1;`;

const counted = (file) => `require('node:fs').appendFileSync(${JSON.stringify(file)},'run\\n');`;

const onFirst = (file, script) => `if(require('node:fs').readFileSync(${JSON.stringify(file)},'utf8').trim().split('\\n').length===1){${script}}`;

const runsIn = (file) => readFile(file, "utf8").then((text) => text.trim().split("\n").length, () => 0);

function leaving(options, onRun) {
  const controller = new AbortController();
  let spawned = 0;
  options.leaving = controller.signal;
  if (onRun) options.onSpawn = () => { if (++spawned === onRun) controller.abort(); };
  return controller;
}

async function building(t, { engine = "claude", engines } = {}) {
  const options = await lane(t, engines);
  await force(options, engine);
  const told = [], failed = [];
  const runs = join(options.home, "runs");
  Object.assign(options, { increment: "increment_abc", heads: async () => ({}),
    storytree: async (args) => { told.push(args); return args[0] === "library" ? "The breakdown." : ""; },
    failed: async (failure) => (failed.push(failure), [failure]) });
  const residue = () => told.filter((args) => args[0] === "arc");
  return { options, told, failed, residue, runs, ran: () => runsIn(runs) };
}

async function cutOff(t, after = "") {
  const session = await building(t);
  const { options, runs } = session;
  options.commands.claude = command(counted(runs) + onFirst(runs, INIT + CUT) + after);
  const clock = { at: start };
  options.now = () => clock.at;
  options.sleep = async (ms) => { clock.at += ms; };
  options.reachable = async () => true;
  options.offline = { ceilingMs: 3_600_000, pollMs: 60_000, quietMs: 3_600_000, everyMs: 20 };
  return { ...session, clock };
}

const absent = (path) => assert.equal(existsSync(path), false, `${path} was written`);

test("3.70 · once the dispatcher is leaving, a lane that exits 0 having left nothing is not resumed and returns SIGNALED, with no failure or residue (1.11's exception); a resume already running is still ended as before", async (t) => {
  const due = await building(t);
  due.options.commands.claude = command(counted(due.runs) + INIT);
  leaving(due.options, 1);
  assert.equal(await runLane(due.options), SIGNALED);
  assert.equal(await due.ran(), 1);
  assert.deepEqual(due.failed, []);
  assert.deepEqual(due.residue(), []);

  const resumed = await building(t);
  resumed.options.commands.claude = command(counted(resumed.runs) + INIT);
  leaving(resumed.options, 2);
  assert.equal(await runLane(resumed.options), 1);
  assert.equal(await resumed.ran(), 2);
  assert.deepEqual(resumed.failed.map((failure) => failure.increment), ["increment_abc"]);
});

test("3.70 · once the dispatcher is leaving, a Codex lane stopped on its usage limit is not handed to Claude and returns SIGNALED, with no failure or residue (1.7's exception)", async (t) => {
  const { options, failed, residue, runs, ran } = await building(t, { engine: "codex" });
  options.env.FAST_FAIL_S = "0";
  options.commands.codex = command(counted(runs) + `console.log(JSON.stringify({type:'turn.failed',error:{message:'usage limit'}}));process.exitCode=1;`);
  options.commands.claude = command(counted(runs));
  leaving(options, 1);
  const code = await runLane(options);
  assert.equal(await ran(), 1, "no other engine started");
  assert.equal(code, SIGNALED);
  absent(join(options.lanesDir, "lane.claude.log"));
  assert.deepEqual(failed, []);
  assert.deepEqual(residue(), []);
});

test("3.70 · once the dispatcher is leaving, a Claude lane stopped on its usage limit is not handed to Kimi and returns SIGNALED, with no failure or residue (1.7's exception)", async (t) => {
  const { options, failed, residue, runs, ran } = await building(t, { engines: { fallback: ["claude", "kimi"] } });
  options.env.FAST_FAIL_S = "0";
  options.commands.claude = command(counted(runs) + `console.log(JSON.stringify({type:'result',is_error:true,result:"Claude AI usage limit reached"}));process.exitCode=1;`);
  options.commands.kimi = command(counted(runs));
  leaving(options, 1);
  const code = await runLane(options);
  assert.equal(await ran(), 1, "no other engine started");
  assert.equal(code, SIGNALED);
  absent(join(options.lanesDir, "lane.kimi.log"));
  assert.deepEqual(failed, []);
  assert.deepEqual(residue(), []);
});

test("3.70 · a lane holding for a lost connection stops holding when the dispatcher leaves, and returns SIGNALED with no resume, failure or residue (1.20's exception)", async (t) => {
  const { options, failed, residue, ran, clock } = await cutOff(t);
  const controller = leaving(options);
  let polls = 0;
  options.reachable = async () => false;
  options.sleep = async (ms) => { polls += 1; clock.at += ms; controller.abort(); };
  assert.equal(await runLane(options), SIGNALED);
  assert.ok(polls <= 1, `held on for ${polls} polls`);
  assert.equal(await ran(), 1);
  assert.deepEqual(failed, []);
  assert.deepEqual(residue(), []);
});

test("3.70 · once the dispatcher is leaving, a lane cut off by a lost connection is neither resumed nor replaced by a fresh lane when the network answers (1.20's exception)", async (t) => {
  const session = await cutOff(t);
  leaving(session.options, 1);
  assert.equal(await runLane(session.options), SIGNALED);
  assert.equal(await session.ran(), 1);
  assert.deepEqual(session.failed, []);
  assert.deepEqual(session.residue(), []);

  const none = await building(t);
  none.options.commands.claude = command(counted(none.runs) + CUT);
  none.options.reachable = async () => true;
  leaving(none.options, 1);
  assert.equal(await runLane(none.options), SIGNALED);
  assert.equal(await none.ran(), 1);
  assert.deepEqual(none.failed, []);
  assert.deepEqual(none.residue(), []);
});

test("3.70 · when the dispatcher leaves during a lost lane's resume that then ends unfinished, no fresh lane follows and no residue is written (1.20's exception)", async (t) => {
  const { options, failed, residue, ran } = await cutOff(t);
  leaving(options, 2);
  assert.equal(await runLane(options), SIGNALED);
  assert.equal(await ran(), 2);
  absent(join(options.lanesDir, "lane.fresh.log"));
  assert.deepEqual(failed, []);
  assert.deepEqual(residue(), []);
});

function tracking(options, go) {
  const tracked = [];
  let starts = 0;
  options.track = (facts) => {
    tracked.push({ ...facts });
    if (facts.pid && go) writeFileSync(`${go}.go-${++starts}`, "");
  };
  return tracked;
}

test("3.70 · the runner tracks each engine it runs, with its pid and log while it runs and no pid once it has exited", async (t) => {
  const { options, runs } = await building(t);
  const report = join(options.lanesDir, "pool-increment_abc.report.md");
  options.commands.claude = command(`const fs=require('node:fs'); fs.appendFileSync(${JSON.stringify(runs)},process.pid+'\\n');
const n=fs.readFileSync(${JSON.stringify(runs)},'utf8').trim().split('\\n').length; ${INIT}
const go=${JSON.stringify(runs)}+'.go-'+n, until=Date.now()+3000;
(function look(){ if(!fs.existsSync(go)&&Date.now()<until) return setTimeout(look,10); if(n===2) fs.writeFileSync(${JSON.stringify(report)},'done'); })();`);
  const tracked = tracking(options, runs);
  assert.equal(await runLane(options), 0);
  const [first, second] = (await readFile(runs, "utf8")).trim().split("\n").map(Number);
  assert.deepEqual(tracked.filter((facts) => "pid" in facts), [
    { pid: first, log: options.log }, { pid: undefined },
    { pid: second, log: options.log.replace(/\.log$/, ".resume.log") }, { pid: undefined },
  ]);
});

test("3.70 · the runner tracks every session its claims are taken by or moved to: the one it claimed for, then Codex's own, then the Claude it hands over to", async (t) => {
  const { options, runs } = await building(t, { engine: "codex" });
  options.env.FAST_FAIL_S = "0";
  const report = join(options.lanesDir, "pool-increment_abc.report.md");
  const claudeArgs = join(options.home, "claude-args");
  options.commands.codex = command(counted(runs) + `console.log(JSON.stringify({type:'thread.started',thread_id:'thread-codex'}));console.log(JSON.stringify({type:'turn.failed',error:{message:'usage limit'}}));process.exitCode=1;`);
  options.commands.claude = command(`const fs=require('node:fs'); fs.writeFileSync(${JSON.stringify(claudeArgs)},JSON.stringify(process.argv.slice(1))); fs.writeFileSync(${JSON.stringify(report)},'done');`);
  options.lane = { name: "Build the thing", increment: "increment_abc" };
  let holder, claimedAs;
  options.storytree = async (args, as) => {
    if (args[0] === "workspace" && args[1] === "increment_abc") {
      holder = claimedAs = as?.as;
      return "Made workspace /checkout/.claude/worktrees/abc\nBranch: claude/increment-abc-1, from freshly fetched origin/main.\n";
    }
    if (args[0] === "workspace" && args[1] === "claim") holder = as?.as;
    if (args[0] === "noticeboard") return holder ? `  - increment increment_abc  storytree ${holder} (live), since then: Build the thing\n` : "";
    return "";
  };
  options.install = async () => ({});
  const tracked = tracking(options);
  assert.equal(await runLane(options), 0, options.lines.join("\n"));
  const args = JSON.parse(await readFile(claudeArgs, "utf8"));
  const claude = args[args.indexOf("--session-id") + 1];
  const sessions = tracked.filter((facts) => facts.session).map((facts) => facts.session);
  assert.deepEqual([...new Set(sessions)], [claimedAs, "thread-codex", claude]);
  assert.ok(tracked.findIndex((facts) => facts.session === claimedAs) < tracked.findIndex((facts) => facts.pid), "the claiming session is tracked before its engine starts");
});

test("3.70 · with no sleep of its caller's, a lane holding for a lost connection ends its hold as soon as the dispatcher leaves, not at its next poll", async (t) => {
  const { options, failed, residue, ran } = await cutOff(t);
  delete options.sleep;
  options.offline = { ...options.offline, pollMs: 30_000 };
  const controller = leaving(options);
  options.reachable = async () => { setImmediate(() => controller.abort()); return false; };
  assert.equal(await within(runLane(options), 8_000, "the hold went on to its next poll"), SIGNALED);
  assert.equal(await ran(), 1);
  assert.deepEqual(failed, []);
  assert.deepEqual(residue(), []);
});

const posix = { skip: process.platform === "win32" && "platform:posix: Windows has no named pipe file to hold the runner's open with" };

test("3.70 · a stop that arrives while the runner is still opening the engine's files, its last wait before the spawn, starts no engine", posix, async (t) => {
  const { options, failed, residue, runs, ran } = await building(t);
  options.commands.claude = command(counted(runs));
  const controller = leaving(options);
  execFileSync("mkfifo", [options.err]);
  let reader, running;
  try {
    running = runLane(options);
    await waitUntil(() => existsSync(options.log), 5_000, "the runner to open the engine's log");
  } finally {
    controller.abort();
    reader = openSync(options.err, constants.O_RDONLY | constants.O_NONBLOCK);
  }
  const code = await running;
  closeSync(reader);
  assert.equal(await ran(), 0, "the engine started");
  assert.equal(code, SIGNALED);
  assert.deepEqual(failed, []);
  assert.deepEqual(residue(), []);
});

function claiming(session, controller) {
  const { options } = session;
  const claims = { holder: undefined, first: undefined };
  options.lane = { name: "Build the thing", increment: "increment_abc" };
  options.install = async () => ({});
  options.storytree = async (args, as) => {
    session.told.push(args);
    if (args[0] === "workspace" && args[1] === "increment_abc") {
      claims.holder = claims.first = as?.as;
      return "Made workspace /checkout/.claude/worktrees/abc\nBranch: claude/increment-abc-1, from freshly fetched origin/main.\n";
    }
    if (args[0] === "workspace" && args[1] === "claim") {
      claims.holder = as?.as;
      if (as?.harness === "claude-code" && as.as !== claims.first) controller.abort();
    }
    if (args[0] === "workspace" && args[1] === "release" && claims.holder === as?.as) claims.holder = undefined;
    if (args[0] === "noticeboard") return claims.holder ? `  - increment increment_abc  storytree ${claims.holder} (live), since then: Build the thing\n` : "";
    return args[0] === "library" ? "The breakdown." : "";
  };
  return claims;
}

async function stoppedInTheClaimMove(session) {
  const { options } = session;
  const controller = leaving(options);
  const claims = claiming(session, controller);
  const tracked = tracking(options);
  const code = await runLane(options);
  const sessions = tracked.filter((facts) => facts.session).map((facts) => facts.session);
  assert.ok(controller.signal.aborted, "the claims were moved to a new Claude session");
  return { code, claims, sessions };
}

function movedToTheTrackedSession({ claims, sessions }) {
  assert.ok(claims.holder && claims.holder !== claims.first && claims.holder !== "thread-codex", `claims held by ${claims.holder}`);
  assert.equal(sessions.at(-1), claims.holder);
}

for (const [handover, engine, engines, limit] of [
  ["Codex hands over to Claude", "codex", {}, "console.log(JSON.stringify({type:'thread.started',thread_id:'thread-codex'}));console.log(JSON.stringify({type:'turn.failed',error:{message:'usage limit'}}));process.exitCode=1;"],
  ["Claude hands over to Kimi", "claude", { fallback: ["claude", "kimi"] }, "console.log(JSON.stringify({type:'result',is_error:true,result:'Claude AI usage limit reached'}));process.exitCode=1;"],
]) {
  test(`3.70 · a stop that arrives while the claims are being moved as ${handover} starts no further engine: SIGNALED, with the claims on the session tracked`, async (t) => {
    const session = await building(t, { engine, engines });
    const { options, runs, ran, failed } = session;
    options.env.FAST_FAIL_S = "0";
    for (const name of ["codex", "claude", "kimi"]) options.commands[name] = command(counted(runs));
    options.commands[engine] = command(counted(runs) + limit);
    const stopped = await stoppedInTheClaimMove(session);
    assert.equal(await ran(), 1, "another engine started");
    assert.equal(stopped.code, SIGNALED);
    movedToTheTrackedSession(stopped);
    assert.deepEqual(failed, []);
  });
}

test("3.70 · a stop that arrives while the claims are being moved to a fresh lane starts no further engine: SIGNALED, with the claims on the session tracked", async (t) => {
  const session = await cutOff(t);
  const { ran, failed } = session;
  const stopped = await stoppedInTheClaimMove(session);
  assert.equal(await ran(), 2, "the fresh lane's engine started");
  assert.equal(stopped.code, SIGNALED);
  movedToTheTrackedSession(stopped);
  assert.deepEqual(failed, []);
});
