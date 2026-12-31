import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { PLUGIN_FOLDER } from "@storytree/claude-code-mod";
import { connect } from "@storytree/library";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "@storytree/library/testing/pg";
import { markedProject } from "@storytree/project-and-caller/testing/pg";
import { claim, openActivityLog, readClaims, sessionsFrom } from "@storytree/session-management";
import { waitUntil } from "@storytree/test-waits";
import { workRecords } from "@storytree/work-records";

import { main, runLane, SIGNALED } from "./runner.mjs";
import { command, force, lane, receipt, start } from "./testing/runner-lane.mjs";

const exec = promisify(execFile);

test("1.6 · foreground engines receive the exact brief, model, directories and login environment in the current folder", async (t) => {
  const options = await lane(t);
  for (const engine of ["codex", "claude"]) {
    await force(options, engine);
    assert.equal(await runLane(options), 0);
    const result = JSON.parse(await readFile(options.log, "utf8"));
    const adds = options.addDirs.flatMap((path) => ["--add-dir", path]);
    const brief = await readFile(options.brief, "utf8");
    assert.deepEqual(result.args, engine === "codex"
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

test("1.35 · status names the override from the pool file and the pool file it comes from, and a bare engine-override file shows none", async (t) => {
  const options = await lane(t);
  const pool = join(options.home, ".storytree", "agent-pool.json");
  await writeFile(join(options.lanesDir, "engine-override"), "claude");
  assert.equal(await main(["status"], options), 0);
  assert.ok(options.lines.includes("override: none (automatic)"), "a bare file in the lanes folder is not an override");
  assert.ok(options.lines.every((line) => !line.includes("forced by")));

  await force(options, "claude");
  options.lines.length = 0;
  assert.equal(await main(["status"], options), 0);
  const line = options.lines.find((one) => one.startsWith("override:"));
  assert.match(line, /^override: claude\b/);
  assert.ok(line.includes(pool), `the line names the pool file ${pool}: ${line}`);
  assert.match(options.lines.join("\n"), /next lane: claude \(forced by/);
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

test("1.24 · a lane started from the command line waits while the box's engines are at its cap, and picks and starts its engine only once one ends", async (t) => {
  const options = await lane(t);
  await writeFile(join(options.lanesDir, "night-max-lanes"), "2\n");
  await force(options, "codex");
  const running = [2, 2, 1];
  const slept = [];
  options.count = async () => running.shift();
  options.sleep = async (ms) => {
    slept.push(ms);
    await assert.rejects(readFile(options.log, "utf8"), { code: "ENOENT" }, "no engine starts while the cap is full");
  };
  assert.equal(await main(["run", options.brief, options.log, options.err], options), 0);
  assert.deepEqual(slept, [60_000, 60_000]);
  assert.deepEqual(running, []);
  assert.equal(options.lines.filter((line) => /waiting for a slot \(2 engines running\)/.test(line)).length, 1, "said once");
  assert.equal(JSON.parse(await readFile(options.log, "utf8")).args[0], "exec", "the engine ran once a slot freed");
  assert.deepEqual(await readdir(join(options.lanesDir, "engine-slots")), [], "no reservation is left once the lane ends");
});

test("3.32 · a lane started from the command line holds its reserved slot only until its engine is up, while the process table counts it", async (t) => {
  const options = await lane(t);
  await force(options, "codex");
  options.commands.codex = command(`const fs=require('node:fs'),slots=require('node:path').join(process.env.LANES_DIR,'engine-slots');const left=()=>fs.readdirSync(slots).filter((n)=>n.endsWith('.slot')).length;
    const until=Date.now()+5000;(function look(){if(left()&&Date.now()<until)return setTimeout(look,50);console.log(JSON.stringify({reserved:left()}));})();`);
  assert.equal(await main(["run", options.brief, options.log, options.err], options), 0);
  assert.equal(JSON.parse(await readFile(options.log, "utf8")).reserved, 0, "the slot was released while the engine ran");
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
  options.git = async () => "";
  options.storytree = async (args) => {
    told.push(args);
    if (args[0] === "noticeboard") return `2 claims now:\n  - increment increment_abc  Claude Code ${session} (idle, on claude/increment-abc-x), since 2026-10-06T00:00:00Z: build\n  - capability capability_other  Claude Code someone-else (live), since 2026-10-06T00:00:00Z: other\n`;
    if (args[0] === "library") return "The breakdown.";
    return "";
  };
  const calls = async () => (await readFile(runs, "utf8")).trim().split("\n").map((line) => JSON.parse(line));

  assert.equal(await runLane(options), 1, "a lane that left nothing twice is not counted done");
  const [first, second] = await calls();
  assert.equal(first[1], await readFile(options.brief, "utf8"));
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

  await rm(runs);
  delete options.env.WRITE_REPORT;
  let pushed = false;
  options.heads = async () => (pushed = !pushed) ? { "claude/increment-abc-old": "1111" } : { "claude/increment-abc-old": "1111", "claude/increment-abc-new": "2222" };
  assert.equal(await runLane(options), 0, "a lane that pushed a branch for its increment is done at once");
  assert.equal((await calls()).length, 1);
  assert.ok(!told.some((args) => args[0] === "arc"), "and leaves no residue");
});

test("1.11 · a resume the engine's signal stops leaves residue on the increment and releases the lane's own claims, recording no failure", { skip: process.platform === "win32" && "platform:posix: the engine stops itself with SIGTERM" }, async (t) => {
  const options = await lane(t);
  const session = "1aeed14e-4eef-44a7-a5a0-55f748d0a4b6";
  options.commands.claude = command(`console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)}})); if (process.argv.includes('--resume')) process.kill(process.pid, 'SIGTERM');`);
  await force(options, "claude");
  const told = [];
  const recorded = [];
  options.failed = async (failure) => (recorded.push(failure), [failure]);
  options.increment = "increment_abc";
  options.heads = async () => ({});
  options.git = async () => "";
  options.storytree = async (args) => {
    told.push(args);
    if (args[0] === "noticeboard") return `1 claim now:\n  - increment increment_abc  Claude Code ${session} (idle, on claude/increment-abc-x), since 2026-10-06T00:00:00Z: build\n`;
    return args[0] === "library" ? "The breakdown." : "";
  };

  assert.equal(await runLane(options), 1);
  assert.deepEqual(told.filter((args) => args[1] === "release").map((args) => args.slice(0, 5)), [["workspace", "release", "increment_abc", "--holder", session]]);
  const edits = told.filter((args) => args[0] === "arc" && args[2] === "edit");
  assert.equal(edits.length, 1);
  assert.deepEqual(edits[0].slice(0, 5), ["arc", "increment", "edit", "increment_abc", "--body"]);
  assert.match(edits[0][5], /^The breakdown\.\n\nResidue \(lane runner, 2026-10-06\): .*left no report and pushed no branch.*twice/s);
  assert.match(edits[0][5], new RegExp(`Released its session ${session}'s claims \\(increment_abc\\)`));
  assert.equal(recorded.length, 0);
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
  options.git = async () => "";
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

test("1.12 · each engine runs the model the pool's configuration names and is told it in STORYTREE_MODEL, and runs its own default with no STORYTREE_MODEL when it names none", async (t) => {
  const options = await lane(t);
  const config = join(options.home, "agent-pool.json");
  options.env.AGENT_POOL_CONFIG = config;
  options.env.STORYTREE_MODEL = "the-runners-own";
  const told = command(`console.log(JSON.stringify({args:process.argv.slice(1),model:process.env.STORYTREE_MODEL??null}));`);
  options.commands = { codex: told, claude: told };
  for (const [engines, models, said] of [[{ codex: { model: "codex-x" }, claude: { model: "claude-y" } }, { codex: ["--model", "codex-x"], claude: ["--model", "claude-y"] }, { codex: "codex-x", claude: "claude-y" }],
    [{}, { codex: [], claude: [] }, { codex: null, claude: null }]]) {
    await writeFile(config, JSON.stringify({ lanes: options.lanesDir, engines }));
    for (const engine of ["codex", "claude"]) {
      await force(options, engine);
      assert.equal(await runLane(options), 0);
      const { args, model } = JSON.parse(await readFile(options.log, "utf8"));
      const at = args.indexOf("--model");
      assert.deepEqual(at < 0 ? [] : args.slice(at, at + 2), models[engine], `${engine}: ${args.join(" ")}`);
      assert.equal(model, said[engine], `${engine}: STORYTREE_MODEL`);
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

test("1.17 · a lane that ends by its engine's own exit with no report or push is recorded failed; at the third, residue names each failure; a report, a push, a signal, a fast failure or a refused claim is no failure", async (t) => {
  const options = await lane(t);
  const session = "5b0c3c1e-0000-4000-8000-00000000abcd";
  options.commands.claude = command(`console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)}})); process.exitCode=Number(process.env.EXIT ?? 0);`);
  await force(options, "claude");
  options.increment = "increment_abc";
  let heads = {};
  options.heads = async () => heads;
  options.git = fakeRecoveryGit([{ root: options.cwd, worktree: join(options.home, "existing-worktree"), branch: "claude/increment-abc-existing", status: "", unpushed: 0 }]).git;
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
  assert.match(edit[5], /reoffer increment_\w+ --reason "what was fixed" \(2\.28\)\. Each failure: 1\. 2026-10-04T00:00:00.000Z: exit 0 with no report and no push, twice \(\/lanes\/one\.log\); 2\. /);
  assert.match(edit[5], /2026-10-05T00:00:00.000Z: exit 2/);
  assert.match(edit[5], /exit 3/);
  assert.equal(told.filter((args) => args[0] === "arc" && args[2] === "edit").length, 1, "the third failure writes its no-more residue once");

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

test("1.17 · the first final failure names its full timestamp, engine diagnostics, initial and resume log and err paths, and the discovered storytree worktree's uncommitted and unpushed state", async (t) => {
  const options = await lane(t);
  const session = "5b0c3c1e-0000-4000-8000-00000000abce";
  options.commands.claude = command(`console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)}})); console.log(JSON.stringify({type:'result',is_error:true,result:'recovery-json-base-1.17'})); console.error('recovery-stderr-base-1.17');`);
  await force(options, "claude");
  options.increment = "increment_abc";
  options.heads = async () => ({});
  const worktree = join(options.home, "storytree-abc");
  await mkdir(worktree);
  const branch = "claude/increment-abc-storytree";
  const git = fakeRecoveryGit([{ root: options.cwd, worktree, branch,
    status: " M packages/agent-pool/src/runner.test.mjs\n?? packages/agent-pool/src/recovery.tmp\n", unpushed: 2 }]);
  options.git = git.git;
  const told = [];
  options.storytree = async (args) => { told.push(args); return args[0] === "library" ? "The breakdown." : ""; };
  options.failed = async ({ logs: _logs, ...failure }) => [{ ...failure, at: "2026-10-06T00:00:00.000Z" }];

  assert.equal(await runLane(options), 1);
  const edit = told.find((args) => args[0] === "arc" && args[2] === "edit" && /unbuilt behaviour/.test(args[5]));
  assert.ok(edit, `the first final failure appends recovery residue: ${told.map((args) => args.join(" ")).join("\n")}`);
  const residue = edit[5];
  assert.match(residue, /^The breakdown\.\n\nResidue \(lane runner, 2026-10-06\):/);
  assert.ok(residue.includes("2026-10-06T00:00:00.000Z"), residue);
  assert.match(residue, /exit 0/);
  assert.match(residue, /recovery-json-base-1\.17/);
  assert.match(residue, /recovery-stderr-base-1\.17/);
  for (const path of [options.log, options.err, join(options.lanesDir, "lane.resume.log"), join(options.lanesDir, "lane.resume.err")]) assert.ok(residue.includes(path), `${path} is named exactly: ${residue}`);
  assert.ok(residue.includes(worktree), residue);
  assert.ok(residue.includes(branch), residue);
  assert.match(residue, /2 uncommitted changes/);
  assert.match(residue, /2 unpushed commits|2 commits not pushed/);
  assert.match(residue, /library records may describe unbuilt behaviour and must be checked against the branch/i);
  assert.doesNotMatch(residue, /offers it no more/);
  assert.ok(git.calls.some((one) => one.key === "worktree list --porcelain" && one.folder === options.cwd), "the storytree worktree is discovered through git from the lane's cwd");
  assert.ok(git.calls.every((one) => one.key === "worktree list --porcelain" || one.key === "status --porcelain" || one.key.startsWith("rev-list --count ")), "recovery reads git state without committing, pushing or discarding it");
});

test("1.17 · recovery residue names an unreadable worktree status by its first error line", async (t) => {
  const options = await lane(t);
  const session = "5b0c3c1e-0000-4000-8000-00000000abe1";
  options.commands.claude = command(`console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)}})); process.exitCode=3;`);
  await force(options, "claude");
  options.env.FAST_FAIL_S = "0";
  options.increment = "increment_abc";
  options.heads = async () => ({});
  const worktree = join(options.home, "unreadable-storytree-abc");
  await mkdir(worktree);
  const git = fakeRecoveryGit([{ root: options.cwd, worktree, branch: "claude/increment-abc-unreadable", status: "", unpushed: 0 }]);
  options.git = async (args, folder) => {
    if (args[0] === "status") throw new Error("status refused\nsecond line");
    return git.git(args, folder);
  };
  const told = [];
  options.storytree = async (args) => { told.push(args); return args[0] === "library" ? "The breakdown." : ""; };
  options.failed = async (failure) => [{ ...failure, at: "2026-10-06T00:00:00.000Z" }];

  assert.equal(await runLane(options), 3);
  const edit = told.find((args) => args[0] === "arc" && args[2] === "edit" && /unbuilt behaviour/.test(args[5]));
  assert.ok(edit, "an unreadable status still leaves recovery residue");
  assert.match(edit[5], /uncommitted changes unreadable \(status refused\); 0 unpushed commits/);
  assert.doesNotMatch(edit[5], /second line/);
});

test("1.17 · an already clean first final failure names its exact log and err paths, diagnostic and discovered storytree worktree as having no uncommitted or unpushed work", async (t) => {
  const options = await lane(t);
  const session = "5b0c3c1e-0000-4000-8000-00000000abcf";
  options.commands.claude = command(`console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)}})); console.log(JSON.stringify({type:'result',is_error:true,result:'clean-json-base-1.17'})); console.error('clean-stderr-base-1.17'); process.exitCode=3;`);
  await force(options, "claude");
  options.increment = "increment_abc";
  options.heads = async () => ({});
  const worktree = join(options.home, "clean-storytree-abc");
  await mkdir(worktree);
  const branch = "claude/increment-abc-clean";
  const git = fakeRecoveryGit([{ root: options.cwd, worktree, branch, status: "", unpushed: 0 }]);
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
  const residue = edit[5];
  assert.ok(residue.includes("2026-10-06T00:10:00.000Z"), residue);
  assert.match(residue, /exit 3/);
  assert.match(residue, /clean-json-base-1\.17/);
  assert.match(residue, /clean-stderr-base-1\.17/);
  for (const path of [options.log, options.err]) assert.ok(residue.includes(path), `${path} is named exactly: ${residue}`);
  assert.doesNotMatch(residue, /lane\.resume\.(?:log|err)/);
  assert.ok(residue.includes(worktree), residue);
  assert.ok(residue.includes(branch), residue);
  assert.match(residue, /no uncommitted changes|0 uncommitted changes|uncommitted changes: none/i);
  assert.match(residue, /no unpushed commits|0 unpushed commits|0 commits not pushed|unpushed commits: none/i);
  assert.doesNotMatch(residue, /offers it no more/);
});

test("1.17 · the first failure's recovery residue is appended before the failed session's increment claim is released", async (t) => {
  const options = await lane(t);
  const session = "5b0c3c1e-0000-4000-8000-00000000abd0";
  options.commands.claude = command(`console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)}})); console.log(JSON.stringify({type:'result',is_error:true,result:'ordering-json-base-1.17'})); console.error('ordering-stderr-base-1.17'); process.exitCode=3;`);
  await force(options, "claude");
  options.increment = "increment_abc";
  options.heads = async () => ({});
  options.git = fakeRecoveryGit([{ root: options.cwd, worktree: join(options.home, "ordering-worktree"), branch: "claude/increment-abc-ordering", status: "", unpushed: 0 }]).git;
  const told = [];
  options.storytree = async (args) => {
    told.push(args);
    if (args[0] === "noticeboard") return `2 claims now:\n  - increment increment_abc  Claude Code ${session} (gone, on claude/increment-abc-ordering), since 2026-10-06T00:00:00Z: build\n  - capability capability_other  Claude Code someone-else (live), since 2026-10-06T00:00:00Z: other\n`;
    return args[0] === "library" ? "The breakdown." : "";
  };
  let clock = start;
  options.now = () => clock;
  options.say = (line) => { options.lines.push(line); if (line.includes(" exit ")) clock += 600_000; };
  options.failed = async (failure) => [{ ...failure, at: new Date(clock).toISOString() }];

  assert.equal(await runLane(options), 3);
  const editIndex = told.findIndex((args) => args[0] === "arc" && args[2] === "edit" && /unbuilt behaviour/.test(args[5]));
  const releaseIndex = told.findIndex((args) => args[0] === "workspace" && args[1] === "release" && args[2] === "increment_abc");
  assert.ok(editIndex >= 0, "the first failure appends recovery residue");
  assert.ok(releaseIndex > editIndex, `residue precedes claim release: ${told.map((args) => args.slice(0, 3).join(" ")).join("\n")}`);
});

test("1.17 · a recovery residue read or edit failure reaches the caller, with the increment claim still released (1.28) and no close-out", async (t) => {
  for (const operation of ["read", "edit"]) await t.test(`${operation} failure`, async () => {
    const options = await lane(t);
    const session = `5b0c3c1e-0000-4000-8000-00000000abe${operation === "read" ? "2" : "3"}`;
    options.commands.claude = command(`console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)}})); process.exitCode=3;`);
    await force(options, "claude");
    options.env.FAST_FAIL_S = "0";
    options.increment = "increment_abc";
    options.heads = async () => ({});
    options.git = fakeRecoveryGit([{ root: options.cwd, worktree: join(options.home, `failed-residue-${operation}`), branch: `claude/increment-abc-residue-${operation}`, status: "", unpushed: 0 }]).git;
    const message = `residue ${operation} failed`;
    const told = [];
    options.storytree = async (args) => {
      told.push(args);
      if (operation === "read" && args[0] === "library" && args[1] === "read" && args[2] === "increment_abc" && args[4] === "body") throw new Error(message);
      if (operation === "edit" && args[0] === "arc" && args[1] === "increment" && args[2] === "edit") throw new Error(message);
      if (args[0] === "library") return "The breakdown.";
      if (args[0] === "noticeboard") return `1 claim now:\n  - increment increment_abc  Claude Code ${session} (gone), since 2026-10-06T00:00:00Z: build\n`;
      return "";
    };
    options.failed = async (failure) => [{ ...failure, at: "2026-10-06T00:00:00.000Z" }];

    await assert.rejects(runLane(options), (error) => {
      assert.equal(error.message, message);
      return true;
    });
    assert.ok(told.some((args) => args[0] === "workspace" && args[1] === "release" && args[2] === "increment_abc" && args[4] === session), "the failed session's increment claim is released whatever the residue write answered (1.28)");
    assert.ok(!told.some((args) => args[0] === "session" && args[1] === "close-out"), "no close-out follows a residue write that did not happen");
    assert.ok(!options.lines.some((line) => line.includes("residue written on increment_abc")), "the runner does not report residue written");
  });
});

test("1.28 · a lane recorded failed whose recovery residue edit is refused still releases its session's claims, and the refusal still reaches the caller", async (t) => {
  const options = await lane(t);
  const session = "5b0c3c1e-0000-4000-8000-00000000abf1";
  options.commands.claude = command(`console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)}})); process.exitCode=3;`);
  await force(options, "claude");
  options.env.FAST_FAIL_S = "0";
  options.increment = "increment_abc";
  options.heads = async () => ({});
  options.git = fakeRecoveryGit([{ root: options.cwd, worktree: join(options.home, "release-despite-residue"), branch: "claude/increment-abc-release", status: "", unpushed: 0 }]).git;
  const told = [];
  options.storytree = async (args) => {
    told.push(args);
    if (args[0] === "arc" && args[1] === "increment" && args[2] === "edit") throw new Error("residue edit failed");
    if (args[0] === "library") return "The breakdown.";
    if (args[0] === "noticeboard") return `2 claims now:\n  - increment increment_abc  Claude Code ${session} (gone), since 2026-10-06T00:00:00Z: build\n  - capability capability_mine  Claude Code ${session} (gone), since 2026-10-06T00:00:00Z: build\n`;
    return "";
  };
  options.failed = async (failure) => [{ ...failure, at: "2026-10-06T00:00:00.000Z" }];

  await assert.rejects(runLane(options), (error) => {
    assert.equal(error.message, "residue edit failed");
    return true;
  });
  assert.deepEqual(told.filter((args) => args[1] === "release").map((args) => args.slice(0, 5)),
    [["workspace", "release", "increment_abc", "--holder", session], ["workspace", "release", "capability_mine", "--holder", session]]);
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

test("1.34 · a runner started with --fix <pr>:<increment>:<key> records one fix-started line as the engine's session while the engine still runs, once per lane though a Claude hand-over follows; one started without --fix records none; a malformed --fix is refused with the usage line, exit 2", async (t) => {
  const options = await lane(t);
  const session = "5e55105e-0000-4000-8000-0000000000f1";
  const seen = join(options.home, "fix-started.seen");
  const recorded = [];
  options.sessionEveryMs = 20;
  options.exited = async (line) => {
    recorded.push(line);
    if (line.kind === "fix-started") await writeFile(seen, "yes");
  };
  const fix = ["--fix", "5:increment_abc:fix-5-1"];
  const started = (id, harness) => ({ session: id, harness, source: "tool", kind: "fix-started", pr: 5, increment: "increment_abc", fix: "fix-5-1" });
  const turnEnded = (id, harness) => ({ session: id, harness, source: "tool", kind: "turn-ended", background: 0, exits: true });

  await force(options, "claude");
  options.commands.claude = command(`const fs=require('node:fs');console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)}}));`
    + `const until=Date.now()+8000;(function look(){if(fs.existsSync(${JSON.stringify(seen)})){console.log(JSON.stringify({type:'result',sawFixStarted:true}));return;}if(Date.now()<until)setTimeout(look,20);})();`);
  assert.equal(await main(["run", ...fix, options.brief, options.log, options.err, ...options.addDirs], options), 0);
  assert.deepEqual(recorded, [started(session, "claude-code"), turnEnded(session, "claude-code")], "recorded as the engine's session, before it exited");
  assert.match(await readFile(options.log, "utf8"), /"sawFixStarted":true/, "the line was already recorded while the engine ran");

  recorded.length = 0;
  await rm(seen, { force: true });
  await force(options, "codex");
  options.env.FAST_FAIL_S = "0";
  options.commands.codex = command(`console.log(JSON.stringify({type:'thread.started',thread_id:'thread-9'}));setTimeout(()=>{console.log(JSON.stringify({type:'turn.failed',error:{message:'usage limit'}}));process.exitCode=1;},300);`);
  options.commands.claude = command(`console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)}}));`);
  assert.equal(await main(["run", ...fix, options.brief, options.log, options.err], options), 0);
  assert.deepEqual(recorded.filter((line) => line.kind === "fix-started"), [started("thread-9", "codex")], "once per lane though Claude's run follows Codex's");
  assert.ok(recorded.some((line) => line.kind === "turn-ended" && line.session === session), "Claude's run did run");

  recorded.length = 0;
  await force(options, "claude");
  options.commands.claude = command(`console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)}}));`);
  assert.equal(await main(["run", options.brief, options.log, options.err], options), 0);
  assert.deepEqual(recorded, [turnEnded(session, "claude-code")], "a runner started without --fix records no fix-started line");

  recorded.length = 0;
  await rm(options.log, { force: true });
  for (const bad of ["5:increment_abc", "five:increment_abc:fix-5-1", "5:increment_abc:fix-5-1:extra", ""]) {
    options.lines.length = 0;
    assert.equal(await main(["run", "--fix", bad, options.brief, options.log, options.err], options), 2, bad);
    assert.deepEqual(options.lines, ["usage: runner.mjs run [--fix <pr>:<increment>:<key>] <brief-file> <log> <err> [add-dir ...] | status"], bad);
    assert.deepEqual(recorded, [], `${bad}: nothing recorded`);
    await assert.rejects(readFile(options.log, "utf8"), { code: "ENOENT" }, `${bad}: no engine ran`);
  }
});

test("1.34 · a fix session's runner records fix-started when its engine ends before the first poll of its log, and a runner whose engine never names a session records none and leaves no poll timer running", async (t) => {
  const options = await lane(t);
  const session = "5e55105e-0000-4000-8000-0000000000f2";
  const recorded = [];
  const pollEveryMs = 61_234;
  options.sessionEveryMs = pollEveryMs;
  options.exited = async (line) => { recorded.push(line); };
  const fix = ["--fix", "5:increment_abc:fix-5-1"];
  await force(options, "claude");

  options.commands.claude = command(`console.log(JSON.stringify({type:'system',subtype:'init',session_id:${JSON.stringify(session)}}));`);
  assert.equal(await main(["run", ...fix, options.brief, options.log, options.err], options), 0);
  assert.deepEqual(recorded.map(({ kind, session: id, fix: key }) => [kind, id, key]), [["fix-started", session, "fix-5-1"], ["turn-ended", session, undefined]], "recorded when the run ended, though no poll came");

  recorded.length = 0;
  options.commands.claude = command(receipt);
  const inThisRun = new AsyncLocalStorage();
  const timers = [];
  const startTimer = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (...args) => {
    const timer = startTimer(...args);
    if (inThisRun.getStore()) timers.push({ timer, delay: args[1] });
    return timer;
  });
  t.after(() => timers.forEach(({ timer }) => clearTimeout(timer)));
  assert.equal(await inThisRun.run(true, () => main(["run", ...fix, options.brief, options.log, options.err], options)), 0);
  assert.deepEqual(recorded, [], "no session id in its log: nothing recorded");
  assert.ok(timers.some(({ delay }) => delay === pollEveryMs), "the run started a poll of its log for the session id");
  assert.deepEqual(timers.filter(({ timer }) => !timer._destroyed).map(({ delay }) => delay), [], "delays of the timers the run left running");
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

const STORYTREE = fileURLToPath(new URL("../../cli/src/bins/storytree.ts", import.meta.url));
const CALLERS = ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "CURSOR_CONVERSATION_ID", "PI_SESSION_ID", "STORYTREE_SESSION_ID", "CLAUDECODE"];

for (const [title, callers] of [
  ["1.38 · The lane runner's release of an ended lane's claims is accepted by storytree's own command, though the runner itself runs in no agent session", {}],
  ["1.38 · The lane runner releases an ended lane's claims as its own session, \"pool\", whatever caller its own environment names", { CLAUDE_CODE_SESSION_ID: "the-shell-that-started-the-runner" }],
]) test(title, async (t) => {
  const options = await lane(t);
  const project = uniqueProjectName();
  const home = join(options.home, ".storytree", "0.3");
  await mkdir(home);
  const address = new URL(testServerUrl());
  const password = decodeURIComponent(address.password);
  address.password = "";
  await writeFile(join(home, "settings.json"), JSON.stringify({ library: { location: "postgres", address: address.href } }));
  await writeFile(join(home, "auth.json"), JSON.stringify({ postgres: { key: password } }));
  const previous = process.env.STORYTREE_HOME;
  t.after(() => {
    if (previous === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = previous;
  });
  process.env.STORYTREE_HOME = home;
  options.env.STORYTREE_HOME = home;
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
