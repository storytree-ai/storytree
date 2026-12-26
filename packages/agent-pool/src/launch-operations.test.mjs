import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

import { waitUntil } from "@storytree/test-waits";

import { LIVE_CONFIG, main, runPool } from "./launch.mjs";
import { codeVersion } from "./queue.mjs";
import { SIGNALED } from "./runner.mjs";
import { box, folder, now, poolWork } from "./testing/launch-box.mjs";

const run = promisify(execFile);
test("3.39 · an edit to the machine file's projects or sessions reaches the running dispatcher at its next survey, with no restart; an edit to any other field still restarts it", async (t) => {
  const website = await folder(t);
  const b = await box(t, { count: async () => 0,
    survey: async (project) => poolWork(project === "storytree" ? ["increment_a", "increment_b", "increment_c"] : ["increment_site"]) });
  b.home = b.lanesDir;
  b.env = { AGENT_POOL_CONFIG: join(b.lanesDir, "agent-pool.json") };
  const configure = (fields) => writeFile(b.env.AGENT_POOL_CONFIG, JSON.stringify({ checkout: "/srv/storytree03", lanes: b.lanesDir, ...fields }));
  await configure({ sessions: 1, projects: [{ name: "storytree" }] });
  delete b.briefPaths; delete b.projects; delete b.maxLanes;
  const started = [];
  let running = 0, most = 0;
  b.runLane = async (options) => {
    started.push({ increment: options.increment, cwd: options.cwd });
    most = Math.max(most, ++running);
    if (started.length === 1) await configure({ sessions: 4, projects: [{ name: "storytree" }, { name: "storytree-website", checkout: website }] });
    else await waitUntil(() => most >= 3, 30_000, "three lanes running at once");
    running--;
    b.briefs.push(options.brief);
    return 0;
  };
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (b.briefs.length === 4) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  assert.deepEqual(started.map((one) => one.increment).sort(), ["increment_a", "increment_b", "increment_c", "increment_site"], "the same dispatcher starts the new project's work");
  assert.equal(started.find((one) => one.increment === "increment_site").cwd, website, "in the project's own checkout");
  assert.ok(most >= 3, `the three after the edit ran at once, under the new cap of four (at most ${most} did)`);

  const broken = await box(t, { count: async () => 0, survey: async () => poolWork(["increment_a", "increment_b"]) });
  broken.home = broken.lanesDir;
  broken.env = { AGENT_POOL_CONFIG: join(broken.lanesDir, "agent-pool.json") };
  await writeFile(broken.env.AGENT_POOL_CONFIG, JSON.stringify({ checkout: "/srv/storytree03", lanes: broken.lanesDir, sessions: 1 }));
  delete broken.briefPaths; delete broken.projects; delete broken.maxLanes;
  broken.runLane = async (options) => { broken.briefs.push(options.increment); await writeFile(broken.env.AGENT_POOL_CONFIG, "{ not json"); return 0; };
  broken.sleep = async () => {
    await new Promise((go) => setImmediate(go));
    if (broken.lines.some((line) => line.includes("library survey failed"))) await writeFile(join(broken.lanesDir, "pool-stop"), "");
  };
  assert.equal(await main(["pool"], broken), 0, "the cap still reads: the dispatcher runs on");
  assert.deepEqual(broken.briefs, ["increment_a"], "one lane under the start's cap of one");
  assert.ok(broken.lines.some((line) => /library survey failed \(could not read the agent pool's configuration /.test(line)), broken.lines.join("\n"));

  const repo = await folder(t);
  await run("git", ["init", "-q"], { cwd: repo });
  await mkdir(join(repo, "packages/agent-pool/src"), { recursive: true });
  await writeFile(join(repo, "packages/agent-pool/src/launch.mjs"), "pool v1");
  await run("git", ["-c", "user.name=t", "-c", "user.email=t@t", "add", "-A"], { cwd: repo });
  await run("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "v1"], { cwd: repo });
  const version = () => codeVersion({ repo, config: b.env.AGENT_POOL_CONFIG, live: LIVE_CONFIG });
  const before = await version();
  await configure({ sessions: 2, projects: [{ name: "storytree" }] });
  assert.equal(await version(), before, "projects and sessions are read live");
  await configure({ sessions: 2, projects: [{ name: "storytree" }], addDirs: ["/wt"] });
  assert.notEqual(await version(), before, "any other field restarts it");
});

test("3.28 · a dispatcher whose machine names its own brief folder briefs its lanes from the copy there, and from the base's where it holds none", async (t) => {
  const b = await box(t, { survey: async () => poolWork(["one"]), count: async () => 0 });
  b.briefsDir = await folder(t);
  b.briefPaths = { checkout: "/srv/shop", lanes: "/srv/lanes" };
  await writeFile(join(b.briefsDir, "pool-brief.md"), "This machine's own rules: work from {checkout}.\n");
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (b.briefs.length) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  assert.ok(b.briefs[0].endsWith("This machine's own rules: work from /srv/shop.\n"), b.briefs[0]);

  const base = await box(t, { survey: async () => poolWork(["one"]), count: async () => 0 });
  base.briefsDir = await folder(t);
  base.briefPaths = { checkout: "/srv/shop", lanes: "/srv/lanes" };
  base.sleep = async () => { await new Promise((go) => setImmediate(go)); if (base.briefs.length) await writeFile(join(base.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], base), 0);
  assert.match(base.briefs[0], /Rules for every pool lane \(ADR-0955\)/, "a folder without the brief leaves the base's");
  assert.doesNotMatch(base.briefs[0], /\{checkout\}|\{lanes\}/, "its folders are filled in");
});

test("3.28 · a dispatcher whose checkout is a linked worktree runs and briefs its lanes from the repository's main worktree, where make_workspace accepts them", async (t) => {
  const main_ = join(await folder(t), "main"), linked = join(await folder(t), "dispatcher");
  const git = (...args) => run("git", args, { cwd: main_ });
  await mkdir(main_);
  await git("init", "-q");
  await git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "start");
  await git("worktree", "add", "-q", "-b", "laptop-dispatcher", linked);
  const b = await box(t, { survey: async () => poolWork(["one"]), count: async () => 0, rules: async () => "Work from {checkout}.\n" });
  b.home = b.lanesDir;
  b.env = { AGENT_POOL_CONFIG: join(b.lanesDir, "agent-pool.json") };
  await writeFile(b.env.AGENT_POOL_CONFIG, JSON.stringify({ checkout: linked, lanes: b.lanesDir }));
  delete b.briefPaths; delete b.laneRepo;
  const cwds = [];
  b.runLane = async (options) => { cwds.push(options.cwd); b.briefs.push(await readFile(options.brief, "utf8")); return 0; };
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (b.briefs.length) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  assert.equal(realpathSync.native(cwds[0]), realpathSync.native(main_));
  assert.ok(b.briefs[0].endsWith(`Work from ${cwds[0]}.\n`), b.briefs[0]);
});

test("3.30 · `probe` names each of the library and GitHub that refuses from the checkout it is given (by default the folder it runs in) and exits 1; it exits 0 when both answer", async (t) => {
  const b = await box(t), out = [], asked = [];
  b.out = (line) => out.push(line);
  b.refusals = async (cwd) => { asked.push(cwd); return ["the library (storytree library read): storytree allows one folder per project per machine"]; };
  assert.equal(await main(["probe", "C:/code/clone"], b), 1);
  assert.deepEqual(out, ["refused: the library (storytree library read): storytree allows one folder per project per machine"]);
  b.refusals = async (cwd) => { asked.push(cwd); return []; };
  assert.equal(await main(["probe"], b), 0);
  assert.deepEqual(asked, ["C:/code/clone", process.cwd()]);
  assert.equal(out.at(-1), `the library and GitHub answer from ${process.cwd()}`);
  assert.equal(await main(["probes"], b), 2);
  assert.match(out.at(-1), /^usage: .*\| probe \[checkout\] \| stop \| cloud$/);
});

test("3.31 · `stop` ends the dispatcher pool.pid names, and leaves a pid that is no dispatcher, or none, alone", async (t) => {
  const b = await box(t), out = [], killed = [];
  Object.assign(b, { out: (line) => out.push(line), kill: (pid) => killed.push(pid) });
  assert.equal(await main(["stop"], b), 0, "no pool.pid");
  await writeFile(join(b.lanesDir, "pool.pid"), "777\n");
  b.argsOf = async (pid) => (pid === "777" ? "node --import tsx packages/agent-pool/src/launch.mjs pool" : "");
  assert.equal(await main(["stop"], b), 0);
  assert.deepEqual(killed, [777]);
  b.argsOf = async () => "notepad.exe";
  assert.equal(await main(["stop"], b), 0);
  assert.deepEqual(killed, [777], "a reused pid is not the dispatcher");
  assert.deepEqual(out, ["no dispatcher is running", "stopped dispatcher 777", "no dispatcher is running"]);
});

test("3.8 · a dispatcher started while a lane an earlier one started still runs leaves that lane's increment alone until its engine ends, its claim not yet made", async (t) => {
  let lanes = ["increment_a"];
  const b = await box(t, { survey: async () => poolWork(["increment_a", "increment_b"]), count: async () => lanes.length, maxLanes: async () => 3, lanes: async () => lanes });
  const started = [];
  b.runLane = async (options) => { started.push(`${options.increment}${lanes.length ? " while increment_a's lane runs" : ""}`); options.say("2026-10-08T04:00:00Z engine claude allowance used"); return 0; };
  let looks = 0;
  b.sleep = async () => {
    looks += 1;
    await new Promise((go) => setImmediate(go));
    if (started.length === 1 && looks > 5) lanes = [];
    if (started.length === 2 || looks > 2000) await writeFile(join(b.lanesDir, "pool-stop"), "");
  };
  assert.equal(await main(["pool"], b), 0);
  assert.deepEqual(started, ["increment_b while increment_a's lane runs", "increment_a"], "increment_a starts only once the earlier lane's engine ended");
});

test("3.8 · a lane stopped by a signal leaves the pool running and its increment surveyed and started again; a lane exiting 75 still ends the pool", async () => {
  const lines = [], started = [];
  let looks = 0, stop = false;
  const code = await runPool({
    survey: async () => poolWork(["a"]), maxLanes: async () => 1, count: async () => 0,
    stopFile: "/lanes/pool-stop", exists: async () => stop, now, say: (line) => lines.push(line),
    launch: async (one) => { started.push(one.id); return started.length === 1 ? SIGNALED : 0; },
    sleep: async () => { looks += 1; await new Promise((go) => setImmediate(go)); if (started.length === 2 || looks > 20) stop = true; },
  });
  assert.equal(code, 0, "the pool ran on until its stop file");
  assert.deepEqual(started, ["a", "a"], "the signal-stopped increment was offered again at once, with no back-off");
  assert.ok(lines.some((line) => /stopped by a signal: requeued a/.test(line)), lines.join("\n"));

  const failing = await runPool({
    survey: async () => poolWork(["a", "b"]), maxLanes: async () => 1, count: async () => 0,
    stopFile: "/lanes/pool-stop", exists: async () => false, now, say: (line) => lines.push(line),
    launch: async () => 75, sleep: async () => { await new Promise((go) => setImmediate(go)); },
  });
  assert.equal(failing, 75);
  assert.match(lines.at(-1), /pool stopped: engine failing at once on a$/);
});

test("3.50 · the dispatcher judges its cloud lanes by the claim history and body it is given, and reads each pick's plugins from the reader it is given", async (t) => {
  const report = "Fault.\n\nCloud lane report (2026-10-08). Built, not landed: red on CI.\nDetail.";
  const fired = new Date(now() - 60 * 60_000).toISOString();
  const config = { enabled: true, cap: 2, reviews: true, trigger: "trig_01abc" };
  const stopped = (b) => async () => { b.events.push("sleep"); await new Promise((go) => setImmediate(go)); if (b.events.filter((one) => one === "sleep").length === 2) await writeFile(join(b.lanesDir, "pool-stop"), ""); };

  const judged = await box(t, { survey: async () => poolWork(["x"]), cloudConfig: config, count: async () => 0 });
  judged.sleep = stopped(judged);
  await writeFile(join(judged.lanesDir, "pool-cloud.json"), JSON.stringify({ lanes: [{ increment: "x", session: "session_x", at: fired, state: "live" }], fireErrors: 0 }));
  const asked = [], read = [];
  judged.history = async (lane) => { asked.push([lane.increment, lane.at]); return [{ session: "session_cloud", at: new Date(now() - 50 * 60_000).toISOString() }]; };
  judged.body = async (one) => { read.push(one.id); return report; };
  assert.equal(await main(["pool"], judged), 0);
  const [lane] = JSON.parse(await readFile(join(judged.lanesDir, "pool-cloud.json"), "utf8")).lanes;
  assert.deepEqual([lane.state, lane.claimed, lane.why], ["failed", "session_cloud", "ended without a hand-over: Cloud lane report (2026-10-08). Built, not landed: red on CI."]);
  assert.deepEqual(asked.slice(0, 1), [["x", fired]]);
  assert.ok(read.includes("x"), "the lane's body is read by id");

  const fetches = [];
  t.mock.method(globalThis, "fetch", async (url) => { fetches.push(url); throw new Error("no network in a test"); });
  const picks = await box(t, { survey: async () => poolWork(["y"]), cloudConfig: config, count: async () => 0, pace: async () => ({ hold: "pause", windows: ["cpu"], reason: "box saturated" }) });
  picks.sleep = stopped(picks);
  picks.secretsFile = join(picks.lanesDir, "secrets.json");
  await writeFile(picks.secretsFile, JSON.stringify({ CLOUD_TRIGGER_TOKEN: "sk-ant-oat01-x", CLOUD_TRIGGER_ID: "trig_01abc" }));
  const looked = [];
  picks.plugins = async (one) => { looked.push(one.id); return ["micks-dev-loop"]; };
  assert.equal(await main(["pool"], picks), 0);
  assert.deepEqual(looked.slice(0, 1), ["y"], "the given plugins reader answers for the pick");
  assert.deepEqual(fetches, [], "a pick naming a factory plugin is never fired");
});

test("3.50 · the dispatcher judges its cloud lanes by the beats reader it is given: a lane with no beat and no claim 10 minutes after its fire, fired after a beat was first seen, reads waiting", async (t) => {
  const config = { enabled: true, cap: 2, reviews: true, trigger: "trig_01abc" };
  const fired = new Date(now() - 60 * 60_000).toISOString();
  const b = await box(t, { survey: async () => poolWork(["x"]), cloudConfig: config, count: async () => 0 });
  b.sleep = async () => { b.events.push("sleep"); await new Promise((go) => setImmediate(go)); if (b.events.filter((one) => one === "sleep").length === 2) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  await writeFile(join(b.lanesDir, "pool-cloud.json"), JSON.stringify({ lanes: [{ increment: "x", session: "session_x", at: fired, state: "live" }], fireErrors: 0, beatsSeen: new Date(now() - 90 * 60_000).toISOString() }));
  const asked = [];
  b.history = async () => [];
  b.body = async () => "";
  b.beats = async (lane) => { asked.push([lane.increment, lane.at]); return undefined; };
  assert.equal(await main(["pool"], b), 0);
  const [lane] = JSON.parse(await readFile(join(b.lanesDir, "pool-cloud.json"), "utf8")).lanes;
  assert.deepEqual([lane.state, lane.why], ["waiting", undefined]);
  assert.deepEqual(asked.slice(0, 1), [["x", fired]], "the given beats reader is asked of the lane");
});

test("3.50 · with no beats reader given, the dispatcher reads each cloud lane's latest beat from its project's activity log by the lane's own increment: a lane with a beat still beats after it fails, one with none does not", async (t) => {
  const { dropTestDatabases, testServerUrl, uniqueProjectName } = await import("@storytree/library/testing/pg");
  const { openActivityLog } = await import("@storytree/session-management");
  const server = new URL(testServerUrl());
  const password = decodeURIComponent(server.password);
  server.password = "";
  const b = await box(t, { survey: async () => poolWork(["x", "y"]), cloudConfig: { enabled: true, cap: 2, reviews: true, trigger: "trig_01abc" }, count: async () => 0 });
  const previousHome = process.env.STORYTREE_HOME;
  t.after(() => {
    if (previousHome === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = previousHome;
  });
  process.env.STORYTREE_HOME = b.lanesDir;
  await Promise.all([
    writeFile(join(b.lanesDir, "settings.json"), JSON.stringify({ library: { location: "postgres", address: server.href } })),
    writeFile(join(b.lanesDir, "auth.json"), JSON.stringify({ postgres: { key: password } })),
  ]);
  const project = uniqueProjectName();
  const log = await openActivityLog(testServerUrl(), { machine: "launch-operations-test" });
  try {
    await log.beats.beat(project, `${project}-session`, { lane: true, increment: "x" });
    await log.beats.beat(project, `${project}-other`, { lane: true, increment: "z" });
    await log.beats.beat(`${project}-else`, `${project}-elsewhere`, { lane: true, increment: "y" });
    const fired = new Date(now() - 60 * 60_000).toISOString();
    const lane = (increment) => ({ increment, session: `session_${increment}`, at: fired, state: "live", project });
    await writeFile(join(b.lanesDir, "pool-cloud.json"), JSON.stringify({ lanes: [lane("x"), lane("y")], fireErrors: 0, beatsSeen: new Date(now() - 90 * 60_000).toISOString() }));
    b.sleep = async () => { b.events.push("sleep"); await new Promise((go) => setImmediate(go)); if (b.events.filter((one) => one === "sleep").length === 2) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
    b.history = async () => [{ session: "session_cloud", at: new Date(now() - 59 * 60_000).toISOString() }];
    b.body = async () => "";
    assert.equal(await main(["pool"], b), 0);
    const [x, y] = JSON.parse(await readFile(join(b.lanesDir, "pool-cloud.json"), "utf8")).lanes;
    assert.deepEqual([x.state, x.why, x.beating], ["failed", "its claim was released with no hand-over", true], "the lane's beat, found by its increment in its project, is a beat that has not ended");
    assert.deepEqual([y.state, y.why, "beating" in y], ["failed", "its claim was released with no hand-over", false], "another project's beat for its increment is not its own");
  } finally {
    await log.close();
    await dropTestDatabases([`storytree_${project}`]);
  }
});

const LAST_BEAT = new Date(now() - 5 * 60_000).toISOString();
const WENT_SILENT = `went silent at ${LAST_BEAT}, holding its claim`;

async function silentCloudLane(t) {
  const claims = [{ increment: "x", session: "session_cloud", holder: "live", since: new Date(now() - 50 * 60_000).toISOString() }];
  const b = await box(t, { survey: async () => poolWork(["x"], { claims }), cloudConfig: { enabled: true, cap: 2, reviews: true, trigger: "trig_01abc" }, count: async () => 0 });
  b.history = async () => [];
  b.beats = async () => ({ session: "session_cloud", at: LAST_BEAT });
  await writeFile(join(b.lanesDir, "pool-cloud.json"), JSON.stringify({ lanes: [{ increment: "x", session: "session_x", at: new Date(now() - 60 * 60_000).toISOString(), state: "live" }], fireErrors: 0 }));
  const judged = async () => {
    assert.equal(await main(["pool"], b), 0);
    const [lane] = JSON.parse(await readFile(join(b.lanesDir, "pool-cloud.json"), "utf8")).lanes;
    return [lane.state, lane.why];
  };
  return { b, judged };
}

test("3.50 · the dispatcher judges a silent cloud lane by the route reader it is given, asked since the lane's last beat", async (t) => {
  for (const [route, expected] of [["dropped", ["live", undefined]], ["up", ["failed", WENT_SILENT]]]) {
    const { b, judged } = await silentCloudLane(t);
    const asked = [];
    b.route = async (since) => { asked.push(since); return route; };
    assert.deepEqual(await judged(), expected, route);
    assert.deepEqual(asked.slice(0, 1), [LAST_BEAT]);
  }
});

test("3.50 · with no route reader given, the dispatcher reads the tunnel's journal with journalctl: a silent lane is kept when it shows all four connections lost since its last beat, and failed when it shows them registered", { skip: process.platform === "win32" && "platform:win32: the stand-in journalctl is a shell script" }, async (t) => {
  const bin = await folder(t);
  const journal = join(bin, "journal");
  await writeFile(join(bin, "journalctl"), `#!/bin/sh\nfor named in "-u storytree-cloudflared" "--since" "-o short-iso-precise"; do\n  case " $* " in *" $named "*) ;; *) exit 1 ;; esac\ndone\ncat "${journal}"\n`, { mode: 0o755 });
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  process.env.PATH = `${bin}${delimiter}${path}`;
  const shows = (time, said) => writeFile(journal, [0, 1, 2, 3].map((index) => `2026-10-08T${time}.00000${index}+00:00 box cloudflared[1]: ${said} connIndex=${index}\n`).join(""));

  await shows("03:56:00", "2026-10-08T03:56:00Z ERR Connection terminated");
  assert.deepEqual(await (await silentCloudLane(t)).judged(), ["live", undefined], "all four lost");
  await shows("03:50:00", "2026-10-08T03:50:00Z INF Registered tunnel connection");
  assert.deepEqual(await (await silentCloudLane(t)).judged(), ["failed", WENT_SILENT], "all four registered");
});
