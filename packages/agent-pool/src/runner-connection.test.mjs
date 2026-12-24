import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as latency } from "node:timers/promises";
import { promisify } from "node:util";

import { quietFor } from "@storytree/test-waits";

import { bothAnswer, main, refusals, runLane, storytreeCommand } from "./runner.mjs";
import { command, cutOffLane, force, lane, start } from "./testing/runner-lane.mjs";

const exec = promisify(execFile);

test("1.20 · A lane cut off by a lost connection is held until the library and GitHub answer, resumed in its own session, and else handed to a fresh lane briefed from its worktree; a quiet log while offline is a lost connection too", async (t) => {
  const { options, session, runs, report, told, recorded, script, scripted, quiet, calls, reset } = await cutOffLane(t);

  Object.assign(options.env, { FIRST: "cut", LATER: "report" });
  script.answers = [false, false, true];
  assert.equal(await runLane(options), 0, "held, then resumed, the lane finishes");
  const [, resumed] = await calls();
  assert.deepEqual(resumed.slice(0, 4), ["-p", resumed[1], "--resume", session]);
  assert.match(resumed[1], /ended your turn while your work was unfinished: continue/);
  assert.ok(options.lines.some((line) => /lane on increment_abc lost its connection.*holding until the library and GitHub answer/.test(line)), "the pool status says which lane it holds");
  assert.ok(options.lines.some((line) => /connection back after 2 min.*resuming session/.test(line)));
  assert.match(await readFile(options.log, "utf8"), /holding until the library and GitHub answer/, "and so does the lane's log");
  assert.deepEqual(recorded, [], "a lost connection is no failure");
  assert.ok(!told.some((args) => args[0] === "arc"), "and leaves no residue");

  await reset();
  Object.assign(options.env, { FIRST: "cut", LATER: "empty" });
  script.answers = [true];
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
  script.answers = Array(100).fill(false);
  assert.equal(await runLane(options), 75, "a network that does not return within the ceiling leaves the lane queued");
  assert.equal((await calls()).length, 1, "with no resume");
  assert.match(told.find((args) => args[0] === "arc")[5], /did not answer within 1 h/);
  assert.deepEqual(recorded, []);

  await reset();
  Object.assign(options.env, { FIRST: "quiet", LATER: "report" });
  quiet(400);
  script.answers = [true, false, true];
  assert.equal(await runLane(options), 0, "a log gone quiet while offline: stopped, held, resumed");
  assert.equal((await calls())[1][3], session);
  assert.ok(options.lines.some((line) => /log stopped growing while the library and GitHub did not answer/.test(line)));

  await reset();
  Object.assign(options.env, { FIRST: "chatty", LATER: "report" });
  script.answers = Array(100).fill(false);
  options.offline.clock = () => 100 * (readFileSync(options.log, "utf8").match(/^working /gm)?.length ?? 0);
  assert.equal(await runLane(options), 0, "a log that keeps growing for longer than the quiet time is not stopped, even offline");
  assert.equal((await calls()).length, 1);
  assert.equal(script.answers.length, 100, "the network was never asked about while the log kept growing");
  delete options.offline.clock;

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
  script.answers = [];
  assert.equal(await runLane(options), 0, "a resume cut off again is held and resumed again");
  const thrice = await calls();
  assert.equal(thrice.length, 3);
  assert.equal(thrice[2][3], session, "in the same session");
  delete options.env.THIRD;

  await reset();
  await force(options, "codex");
  script.answers = [false, true];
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

test("1.20 · a connection-loss residue edit the library refuses is said in the runner's log, never thrown: a lane held past the ceiling still ends 75, and a lane handed to a fresh one still finishes 0", async (t) => {
  const { options, told, script, reset } = await cutOffLane(t);
  options.storytree = async (args) => {
    told.push(args);
    if (args[0] === "arc" && args[1] === "increment" && args[2] === "edit") throw new Error("residue edit refused\nsecond line");
    return args[0] === "library" ? "The breakdown." : "";
  };
  const said = () => options.lines.filter((line) => line.includes("storytree arc increment edit refused: residue edit refused"));

  Object.assign(options.env, { FIRST: "cut", LATER: "report" });
  script.answers = Array(100).fill(false);
  assert.equal(await runLane(options), 75, "a network that does not return leaves the lane queued though its residue was refused");
  assert.equal(said().length, 1, "the refusal is said once, by its first line");
  assert.ok(!said()[0].includes("second line"));

  await reset();
  Object.assign(options.env, { FIRST: "cut", LATER: "empty" });
  script.answers = [true];
  assert.equal(await runLane(options), 0, "the fresh lane finishes though its residue was refused");
  assert.equal(said().length, 1);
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
  await writeFile(options.env.AGENT_POOL_CONFIG, JSON.stringify({ lanes: options.lanesDir, engines: { claude: { model: "claude-laptop" } } }));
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
  const running = new Set([server, job, bare, stubborn].filter(alive));
  t.after(() => { for (const pid of running) if (alive(pid)) process.kill(pid, "SIGKILL"); });
  assert.equal(running.has(server), false, "the detached server is stopped");
  assert.equal(running.has(job), false, "the shell's background job is stopped");
  assert.equal(running.has(bare), false, "a job that cleared its environment is stopped by its process group");
  assert.equal(running.has(stubborn), false, "a job that ignores SIGTERM is killed");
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
    const longGrace = await waitedAfterTheKill(6_000, 1_000);
    assert.ok(longGrace >= 700, `waited ${longGrace} ms after the kill: the wait after SIGKILL is on killWaitMs, 1000 ms`);
    assert.ok(longGrace < 3_500, `waited ${longGrace} ms after the kill: the wait after SIGKILL is not on graceMs, 6000 ms`);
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
  t.after(() => { try { process.kill(watcher, "SIGKILL"); } catch {} });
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
  assert.deepEqual(calls.map(({ args: [family, verb] }) => ({ family, verb })), [{ family: "library", verb: "read" }, { family: "question", verb: "new" }]);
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
  assert.deepEqual(calls.map(({ args: [family, verb] }) => ({ family, verb })), [{ family: "library", verb: "read" }, { family: "question", verb: "new" }], "the lane-token question, asked in the checkout's own library");
});
