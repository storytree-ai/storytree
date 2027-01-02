import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

import { main, poolRules, prepareCheckout, PUSH_URL, readPowerLine, startHold } from "./launch.mjs";
import { localBrief, withLockFile } from "./queue.mjs";
import { box, folder, poolWork } from "./testing/launch-box.mjs";

const run = promisify(execFile);
test("3.26 · on Windows the checkout lock is a lock file: a second holder waits for the first, a dead holder's file does not block, and a failing holder lets it go", async (t) => {
  const path = join(await folder(t), "night-checkout.lock");
  const order = [], alive = new Set([1, 2]);
  let release, entered;
  const inside = new Promise((go) => { entered = go; });
  const first = withLockFile(path, () => new Promise((go) => { order.push("first"); release = go; entered(); }), { pid: 1, alive: (pid) => alive.has(pid) });
  await inside;
  assert.equal((await readFile(path, "utf8")).trim(), "1", "the lock file names its holder");
  await withLockFile(path, async () => { order.push("second"); }, { pid: 2, alive: (pid) => alive.has(pid),
    sleep: async () => { order.push("wait"); release(); await first; } });
  assert.deepEqual(order, ["first", "wait", "second"]);
  await assert.rejects(readFile(path, "utf8"), { code: "ENOENT" }, "the last holder removed it");
  await writeFile(path, "77\n");
  assert.equal(await withLockFile(path, async () => "ran", { pid: 3, alive: (pid) => pid !== 77, sleep: async () => assert.fail("a dead holder's lock blocked") }), "ran");
  await assert.rejects(withLockFile(path, async () => { throw new Error("prepare failed"); }, { pid: 3, alive: () => true }), /prepare failed/);
  await assert.rejects(readFile(path, "utf8"), { code: "ENOENT" }, "a failing holder lets it go");
});

test("3.26 · the lock file's own liveness check: a live holder, or one it may not signal, is waited on; a gone one's file is taken over", async (t) => {
  const path = join(await folder(t), "night-checkout.lock");
  const gone = 2 ** 31 - 1;
  for (const holder of [process.pid, process.platform === "win32" ? 4 : 1]) {
    await writeFile(path, `${holder}\n`);
    let waited = 0;
    const holding = withLockFile(path, async () => "ran", { pid: 3, sleep: async () => { waited += 1; await rm(path, { force: true }); } });
    assert.equal(await holding, "ran");
    assert.equal(waited, 1, `holder ${holder} is waited on`);
  }
  await writeFile(path, `${gone}\n`);
  assert.equal(await withLockFile(path, async () => "ran", { pid: 3, sleep: async () => assert.fail("a gone holder's lock blocked") }), "ran");
});

test("3.26 · a lock file Windows refuses with EPERM, as while a holder's file is being removed, is waited on and taken", async (t) => {
  const path = join(await folder(t), "lock");
  let refusals = 1, waited = 0;
  const write = async (...args) => {
    if (refusals-- > 0) throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
    return writeFile(...args);
  };
  assert.equal(await withLockFile(path, async () => "ran", { pid: 3, write, sleep: async () => { waited += 1; } }), "ran");
  assert.equal(waited, 1, "refused once, it waited once, then took the lock");
});

test("3.26 · on Windows the checkout's pnpm install runs through a shell, since pnpm is a .cmd there; git never does, and on Linux nothing does", async () => {
  for (const platform of ["win32", "linux"]) {
    const calls = [];
    await prepareCheckout({ repo: "/repo", platform, pnpm: (args) => ["pnpm", args], exec: async (command, args, options) => { calls.push({ command, shell: options.shell === true }); return { stdout: PUSH_URL }; } });
    assert.deepEqual(calls.filter((call) => call.shell).map((call) => call.command), platform === "win32" ? ["pnpm"] : [], platform);
    assert.ok(calls.some((call) => call.command === "pnpm"));
  }
});

test("3.27 · the start rule holds a lane back on battery and while the library or GitHub does not answer, naming each that refused; a machine with no battery is plugged in", async () => {
  const online = async () => [], offline = async () => ["the library (storytree library read): no answer", "GitHub (gh api rate_limit): gh: not logged in"];
  assert.equal((await startHold({ power: async () => "Offline", refusals: online })).reason, "on battery: a lane starts only while the machine is plugged in");
  assert.equal((await startHold({ power: async () => "Online", refusals: offline })).reason, "offline: the library (storytree library read): no answer; GitHub (gh api rate_limit): gh: not logged in");
  for (const line of ["Online", "Unknown", ""]) assert.equal(await startHold({ power: async () => line, refusals: online }), undefined, `power line ${line || "unread"}`);
  assert.equal(await startHold({ power: async () => { throw new Error("no powershell"); }, refusals: online }), undefined, "an unread power line holds nothing back");
  assert.equal((await startHold({ power: async () => "Offline", refusals: () => assert.fail("probed while on battery") })).windows[0], "power");
});

test("3.27 · on Windows the power line is read by one PowerShell command that loads Microsoft.PowerShell.Utility by its full path under $PSHOME before its Add-Type, and is answered trimmed", async () => {
  const ran = [];
  const line = await readPowerLine({ platform: "win32", exec: async (command, args) => { ran.push({ command, args }); return { stdout: "Offline\r\n" }; } });
  assert.equal(line, "Offline");
  assert.equal(ran.length, 1);
  assert.equal(ran[0].command, "powershell.exe");
  assert.deepEqual(ran[0].args.slice(0, -1), ["-NoProfile", "-NonInteractive", "-Command"]);
  assert.deepEqual(ran[0].args.at(-1).split(/;|\n/).map((statement) => statement.trim()).filter(Boolean), [
    "Import-Module ($PSHOME + '\\Modules\\Microsoft.PowerShell.Utility\\Microsoft.PowerShell.Utility.psd1')",
    "Add-Type -AssemblyName System.Windows.Forms",
    "[System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus",
  ]);
});

test("3.27 · a machine-only dispatcher on battery or offline starts nothing and says why once, then starts once plugged in and online; any other dispatcher never reads them", async (t) => {
  const work = poolWork(["mine"]);
  work.increments[0].machine = "laptop";
  let power = "Offline", online = false, looks = 0;
  const b = await box(t, { survey: async () => ({ ...work, here: "laptop" }), count: async () => 0, maxLanes: async () => 1,
    power: async () => power, refusals: async () => (online ? [] : ["GitHub (gh api rate_limit): no answer"]) });
  b.env = { AGENT_POOL_CONFIG: join(b.lanesDir, "agent-pool.json") };
  await writeFile(b.env.AGENT_POOL_CONFIG, JSON.stringify({ machineOnly: true }));
  b.sleep = async () => {
    await new Promise((go) => setImmediate(go));
    looks += 1;
    if (looks === 2) power = "Online";
    if (looks === 3) online = true;
    if (b.briefs.length) await writeFile(join(b.lanesDir, "pool-stop"), "");
  };
  assert.equal(await main(["pool"], b), 0);
  assert.deepEqual(b.briefs.map((brief) => brief.split("\n")[0]), ["# Pool lane: mine"]);
  const holds = b.lines.filter((line) => /holding back dispatch/.test(line)).map((line) => line.replace(/^\S+ /, ""));
  assert.deepEqual(holds, ["holding back dispatch: on battery: a lane starts only while the machine is plugged in",
    "holding back dispatch: offline: GitHub (gh api rate_limit): no answer"], "each said once, though on battery for two looks");
  assert.ok(b.lines.findIndex((line) => /offline/.test(line)) < b.lines.findIndex((line) => /start mine/.test(line)));

  const shared = await box(t, { survey: async () => poolWork(["any"]), count: async () => 0, maxLanes: async () => 1,
    power: () => assert.fail("the shared pool read the power line"), refusals: () => assert.fail("the shared pool probed the network") });
  shared.sleep = async () => { await new Promise((go) => setImmediate(go)); if (shared.briefs.length) await writeFile(join(shared.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], shared), 0);
  assert.equal(shared.briefs.length, 1);
});

test("3.28 · a dispatcher configured with its own checkout and lanes folder briefs its lanes with those folders", async (t) => {
  const b = await box(t, { survey: async () => poolWork(["one"]), count: async () => 0,
    rules: async () => "Work from {checkout}, never {checkout}-wt. Your report goes to {lanes}/pool-<increment>.report.md.\n" });
  b.home = b.lanesDir;
  b.env = { AGENT_POOL_CONFIG: join(b.lanesDir, "agent-pool.json") };
  await writeFile(b.env.AGENT_POOL_CONFIG, JSON.stringify({ checkout: "C:/no-such-folder/storytree03", lanes: "~/.storytree/agent-pool" }));
  delete b.briefPaths;
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (b.briefs.length) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  assert.ok(b.briefs[0].endsWith(`Work from C:/no-such-folder/storytree03, never C:/no-such-folder/storytree03-wt. Your report goes to ${join(b.lanesDir, ".storytree", "agent-pool")}/pool-<increment>.report.md.\n`), b.briefs[0]);
});

test("3.48 · a pool lane's brief names its lanes folder in its header, and the rules a cloud lane reads unfilled (pool-brief.md as shipped) carry no literal {lanes}", async (t) => {
  const shipped = await readFile(new URL("./pool-brief.md", import.meta.url), "utf8");
  assert.ok(!shipped.includes("{lanes}"), "a cloud lane reads this file raw: a {lanes} in it reaches the lane unfilled");
  const b = await box(t, { survey: async () => poolWork(["one"]), count: async () => 0, rules: async () => shipped });
  b.home = b.lanesDir;
  b.env = { AGENT_POOL_CONFIG: join(b.lanesDir, "agent-pool.json") };
  await writeFile(b.env.AGENT_POOL_CONFIG, JSON.stringify({ checkout: "/srv/storytree03", lanes: b.lanesDir }));
  delete b.briefPaths;
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (b.briefs.length) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  const header = b.briefs[0].split("\n").slice(0, 3).join("\n");
  assert.ok(header.includes(`Your lanes folder: ${b.lanesDir}.`), header);
});

test("arc-surface 6.5 · the shipped pool brief (pool-brief.md) tells a question prep session to record ok once its would-be answer and prep mark are written or once the question is retired under a standing rule (step 7a), with step 10's or step 7a's line as the note, ok too, for a settled question still to be scored, once its score is recorded, with the verdicts as the note, and failed otherwise", async () => {
  const shipped = await readFile(new URL("./pool-brief.md", import.meta.url), "utf8");
  const bullets = shipped.split("\n").filter((line) => line.includes("Question prep <attempt> for <question>"));
  assert.equal(bullets.length, 1, shipped);
  const [bullet] = bullets;
  const ok = bullet.slice(0, bullet.indexOf("--outcome failed"));

  assert.match(ok, /would-be answer/i, bullet);
  assert.match(ok, /prep mark/i, bullet);
  assert.match(ok, /\bor\b[^`]*\bretired\b[^`]*\bstanding rule\b[^`]*\bstep 7a\b/i, `a retirement under a standing rule is an ok outcome too: ${bullet}`);
  const note = /--outcome ok --note "([^"]*) \[attempt=<attempt>\]"/.exec(ok)?.[1];
  assert.ok(note !== undefined, `the ok command carries a note and the attempt's name: ${bullet}`);
  assert.match(note, /\bstep 10\b/, `the note is step 10's line: ${note}`);
  assert.match(note, /\b7a\b/, `or step 7a's, for a retirement: ${note}`);
  assert.ok(ok.split(/(?<=\.)\s+/).some((one) => /\bsettled\b/i.test(one) && /\b(score|verdicts)\b[^,`]*\b(recorded|written)\b|\brecorded\b[^,`]*\b(score|verdicts)\b/i.test(one)), `a settled question's recorded score is an ok outcome too: ${bullet}`);
  const notes = [...ok.matchAll(/--outcome ok --note "([^"]*) \[attempt=<attempt>\]"/g)].map((found) => found[1]);
  assert.ok(notes.some((one) => /\bverdicts?\b/i.test(one)), `the note of a score is its verdicts: ${bullet}`);
  assert.match(bullet, /--outcome failed --note "[^"]*\[attempt=<attempt>\]"` otherwise\b/, bullet);
});

test("arc-surface 6.13 · the shipped pool brief's question prep rule says to score only the question the payload names, never the others the precheck lists", async () => {
  const shipped = await readFile(new URL("./pool-brief.md", import.meta.url), "utf8");
  const bullets = shipped.split("\n").filter((line) => line.includes("Question prep <attempt> for <question>"));
  assert.equal(bullets.length, 1, shipped);
  const [bullet] = bullets;
  const sentences = bullet.split(/(?<=\.)\s+/);
  assert.ok(
    sentences.some((one) => /\b(leave|leaving|never|not)\b[^.]*\bothers?\b|\bothers?\b[^.]*\bown attempts?\b/i.test(one)),
    `the other questions the precheck lists are left to their own attempts: ${bullet}`,
  );
  const ownClauses = bullet.split(/[.;,]\s+| and (?=leave\b|never\b)/).filter((clause) => !/\bothers?\b/i.test(clause));
  assert.ok(ownClauses.some((clause) => /\bscor/i.test(clause) && /\b(only|names?|named)\b/i.test(clause)), `it scores the question the payload names: ${bullet}`);
});

test("3.35 · a dispatcher whose machine names a second project offers that project's ready work beside storytree's, in `ready` and its picks, and starts its lane in that project's checkout, briefed with it, its failures counted there", async (t) => {
  const website = await folder(t);
  const b = await box(t, {
    count: async () => 0, rules: async () => "Work from {checkout}.\n",
    survey: async (project) => {
      const work = poolWork(project === "storytree" ? ["increment_ours"] : ["increment_site"]);
      for (const one of work.increments) one.title = `${project}: ${one.id}`;
      return work;
    },
  });
  b.home = b.lanesDir;
  b.env = { AGENT_POOL_CONFIG: join(b.lanesDir, "agent-pool.json") };
  await writeFile(b.env.AGENT_POOL_CONFIG, JSON.stringify({ checkout: "/srv/storytree03", lanes: b.lanesDir,
    projects: [{ name: "storytree" }, { name: "storytree-website", checkout: website }] }));
  delete b.briefPaths; delete b.projects;
  const out = [];
  assert.equal(await main(["ready"], { ...b, out: (line) => out.push(line) }), 0);
  assert.deepEqual(JSON.parse(out.join("\n")).ready, [
    { id: "increment_ours", title: "storytree: increment_ours", project: "storytree" },
    { id: "increment_site", title: "storytree-website: increment_site", project: "storytree-website" },
  ]);
  const lanes = {};
  b.runLane = async (options) => { lanes[options.increment] = { cwd: options.cwd, project: options.project, brief: await readFile(options.brief, "utf8") }; b.briefs.push(options.brief); return 0; };
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (b.briefs.length === 2) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  assert.deepEqual(lanes.increment_site.cwd, website, "the second project's lane starts in its checkout");
  assert.equal(lanes.increment_site.project, "storytree-website");
  assert.ok(lanes.increment_site.brief.includes(`Work from ${website},`), lanes.increment_site.brief);
  assert.equal(lanes.increment_ours.cwd, b.repo, "storytree's lane starts where it always has");
  assert.equal(lanes.increment_ours.project, "storytree");
  assert.ok(lanes.increment_ours.brief.endsWith("Work from /srv/storytree03.\n"), lanes.increment_ours.brief);
});

test("3.36 · a lane for a project other than storytree is briefed with that project's name, checkout, checks and review from the machine's pool config, and a storytree lane's brief is unchanged", async (t) => {
  const website = await folder(t);
  const b = await box(t, {
    count: async () => 0,
    survey: async (project) => poolWork({ storytree: ["increment_ours"], "storytree-website": ["increment_site", "increment_look"], shop: ["increment_bare"] }[project],
      { bodies: { increment_look: "needs: read-only" } }),
  });
  b.home = b.lanesDir;
  b.env = { AGENT_POOL_CONFIG: join(b.lanesDir, "agent-pool.json") };
  await writeFile(b.env.AGENT_POOL_CONFIG, JSON.stringify({ checkout: "/srv/storytree03", lanes: b.lanesDir, projects: [{ name: "storytree" },
    { name: "storytree-website", checkout: website, checks: ["pnpm install --frozen-lockfile", "pnpm typecheck"], review: "Run the site's own review." },
    { name: "shop", checkout: website }] }));
  delete b.briefPaths; delete b.projects;
  const briefs = {};
  b.runLane = async (options) => { briefs[options.increment] = await readFile(options.brief, "utf8"); b.briefs.push(options.brief); return 0; };
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (b.briefs.length === 4) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  const site = briefs.increment_site;
  assert.match(site, /^# Pool lane: increment_site\n\nYour increment: increment_site\.\n/);
  assert.match(site, /Rules for every pool lane of project storytree-website/);
  assert.ok(site.includes(`Work from ${website}, storytree-website's checkout`), "it works from its own checkout");
  assert.ok(site.includes("  - `pnpm install --frozen-lockfile`\n  - `pnpm typecheck`\n"), "its checks, in order, from its config");
  assert.ok(site.includes("**Review.** Run the site's own review."), "its review, from its config");
  assert.ok(site.includes("hand it to the pool's watcher from /srv/storytree03"), "the watcher is reached from storytree's checkout");
  assert.ok(site.includes(`${b.lanesDir}/pool-<increment>.report.md`));
  assert.doesNotMatch(site, /pnpm gate|\{\w+\}/, "nothing of storytree's gate, and every slot filled");
  assert.match(briefs.increment_bare, /names no checks of its own/, "a project naming no checks is told so");
  assert.match(briefs.increment_bare, /names no review of its own/, "and no review");
  assert.equal(briefs.increment_ours, `# Pool lane: increment_ours\n\nYour increment: increment_ours. Your lanes folder: ${b.lanesDir}.\n\n${localBrief(await poolRules(""), { checkout: "/srv/storytree03", lanes: b.lanesDir })}`,
    "storytree's lane keeps storytree's brief");
});

test("3.37 · another project's lane has that project's checkout brought to origin/main before it starts, pushing to its own repository over SSH, with no install; storytree's refresh is unchanged", async (t) => {
  const repo = await folder(t);
  const git = (...args) => run("git", args, { cwd: repo });
  await git("init", "-q");
  const ran = [];
  const prepare = () => prepareCheckout({ repo, project: "storytree-website", exec: async (command, args, options) => {
    ran.push([command, ...args]);
    if (command === "git" && args[0] === "config") return run(command, args, options);
    return { stdout: "" };
  } });
  const pushUrl = async () => (await git("config", "--get", "remote.origin.pushurl").catch(() => ({ stdout: "" }))).stdout.trim();
  await git("remote", "add", "origin", "https://github.com/storytree-ai/storytree-website");
  await prepare();
  assert.deepEqual(ran.slice(0, 2), [["git", "fetch", "-q", "origin"], ["git", "merge", "-q", "--ff-only", "origin/main"]], "fetched and brought to origin/main");
  assert.ok(!ran.some(([command]) => command === "pnpm"), "no install: its own checks install");
  assert.equal(await pushUrl(), "git@github.com:storytree-ai/storytree-website.git", "pushes go to its own repository over SSH");
  await git("config", "remote.origin.pushurl", PUSH_URL);
  await prepare();
  assert.equal(await pushUrl(), "git@github.com:storytree-ai/storytree-website.git");
  await git("config", "remote.origin.pushurl", "git@github.com-website:storytree-ai/storytree-website.git");
  await prepare();
  assert.equal(await pushUrl(), "git@github.com-website:storytree-ai/storytree-website.git");
  await git("config", "--unset", "remote.origin.pushurl");
  await git("config", "remote.origin.url", "git@github.com-website:storytree-ai/storytree-website.git");
  await prepare();
  assert.equal(await pushUrl(), "");

  const website = await folder(t);
  const b = await box(t, { count: async () => 0, maxLanes: async () => 1, rules: async () => "Work from {checkout}.\n",
    survey: async (project) => poolWork(project === "storytree" ? ["increment_ours"] : ["increment_site"]) });
  b.home = b.lanesDir;
  b.env = { AGENT_POOL_CONFIG: join(b.lanesDir, "agent-pool.json") };
  await writeFile(b.env.AGENT_POOL_CONFIG, JSON.stringify({ checkout: "/srv/storytree03", lanes: b.lanesDir, projects: [{ name: "storytree" }, { name: "storytree-website", checkout: website }] }));
  delete b.briefPaths; delete b.projects;
  const prepared = [];
  b.prepare = async (...args) => { prepared.push(args); };
  b.runLane = async (options) => { prepared.push(options.increment); b.briefs.push(options.brief); return 0; };
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (b.briefs.length === 2) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  const before = (id) => prepared[prepared.indexOf(id) - 1];
  assert.deepEqual(before("increment_site"), [website, "storytree-website"], "the website's checkout, refreshed as the website's");
  assert.deepEqual(before("increment_ours"), [], "storytree's lane refreshes storytree's checkout, as it always has");
});

test("3.38 · another project's read-only, blind and planning lanes start in its checkout, briefed for its repository: the installed storytree command, and none of storytree's own roles or scripts", async (t) => {
  const website = await folder(t);
  const arcs = [{ id: "arc_plan", state: "active", title: "Plan me", created: "2026-10-01T00:00:00Z", openQuestions: 0 }];
  const b = await box(t, { count: async () => 0, maxLanes: async () => 2,
    survey: async (project) => project === "storytree" ? poolWork([])
      : { ...poolWork(["increment_look", "increment_eye"], { bodies: { increment_look: "needs: read-only", increment_eye: "needs: blind" } }), arcs } });
  b.home = b.lanesDir;
  b.env = { AGENT_POOL_CONFIG: join(b.lanesDir, "agent-pool.json") };
  await writeFile(b.env.AGENT_POOL_CONFIG, JSON.stringify({ checkout: "/srv/storytree03", lanes: b.lanesDir, projects: [{ name: "storytree" }, { name: "storytree-website", checkout: website }] }));
  delete b.briefPaths; delete b.projects;
  const lanes = {};
  b.runLane = async (options) => { lanes[options.increment ?? "plan"] = { cwd: options.cwd, project: options.project, brief: await readFile(options.brief, "utf8") }; b.briefs.push(options.brief); return 0; };
  b.sleep = async () => { await new Promise((go) => setImmediate(go)); if (b.briefs.length === 3) await writeFile(join(b.lanesDir, "pool-stop"), ""); };
  assert.equal(await main(["pool"], b), 0);
  assert.deepEqual(Object.keys(lanes).sort(), ["increment_eye", "increment_look", "plan"]);
  for (const [id, lane] of Object.entries(lanes)) {
    assert.equal(lane.cwd, website, `${id} starts in the website's checkout`);
    assert.equal(lane.project, "storytree-website", id);
    assert.ok(lane.brief.includes("project storytree-website"), `${id} is briefed for its project`);
    assert.ok(lane.brief.includes("`storytree "), `${id} uses the installed command`);
    assert.doesNotMatch(lane.brief, /pnpm (-s )?storytree|\.claude\/agents|\{\w+\}/, `${id}: nothing of storytree's own repository, and every slot filled`);
  }
  assert.match(lanes.plan.brief, /^# Planning lane: arc_plan\n/);
  assert.match(lanes.increment_look.brief, /Rules for every read-only pool lane of project storytree-website/);
  assert.match(lanes.increment_eye.brief, /^# Pool lane: increment_eye\n\nYour increment: increment_eye\. You are a blind reviewer/);
});

test("3.62 · the shipped pool brief (pool-brief.md) tells a cloud lane that cannot reach the library, or whose token is refused, to run library-wait in its turn for up to an hour, and what to do on exit 75, 0 and 1", async () => {
  const shipped = await readFile(new URL("./pool-brief.md", import.meta.url), "utf8");
  const rules = shipped.split(/\n(?=- )/).filter((block) => block.includes("library-wait.mjs"));
  assert.equal(rules.length, 1, `one rule of the shipped brief names the wait command: ${shipped}`);
  const [rule] = rules;

  assert.match(rule, /cloud lane/i);
  assert.match(rule, /cannot reach the library/i);
  assert.match(rule, /Cloudflare Access/, rule);
  assert.match(rule, /\b401\b/, rule);
  assert.match(rule, /\b403\b/, rule);
  assert.ok(rule.includes("node --import tsx packages/agent-pool/src/library-wait.mjs"), rule);
  assert.match(rule, /foreground/i, rule);
  assert.match(rule, /longest time limit/i, rule);
  assert.match(rule, /never end(ing)? (the|your|a|its) turn/i, rule);
  assert.match(rule, /\bhour\b/i, rule);

  const marks = [...rule.matchAll(/\bexits?(?: code)? `?(75|0|1)\b/gi)];
  const on = (code) => {
    const at = marks.findIndex((mark) => mark[1] === code);
    assert.ok(at >= 0, `says what to do on exit ${code}: ${rule}`);
    const next = marks.slice(at + 1).find((mark) => mark[1] !== code);
    return rule.slice(marks[at].index, next?.index);
  };
  assert.match(on("75"), /command it prints/i);
  const back = on("0");
  assert.match(back, /claim/i);
  assert.match(back, /another lane/i);
  assert.match(back, /push/i);
  assert.match(back, /\bend\b/i);
  const over = on("1");
  assert.match(over, /commit/i);
  assert.match(over, /push/i);
  assert.match(over, /last message/i);
  assert.match(over, /which of the two|cause/i);
  assert.match(over, /\bstop\b/i);
});

test("3.65 · the shipped pool brief tells a cloud lane whose hour is over to write the full error and what it was doing to files and run lane-report after pushing and before its last message, to say the printed line and stop with no retry, and never to report on GitHub", async () => {
  const shipped = await readFile(new URL("./pool-brief.md", import.meta.url), "utf8");
  const rules = shipped.split(/\n(?=- )/).filter((block) => block.includes("library-wait.mjs"));
  assert.equal(rules.length, 1, `one rule of the shipped brief names the wait command: ${shipped}`);
  const [rule] = rules;
  assert.match(rule, /cloud lane/i);
  const hour = rule.search(/\bexits?(?: code)? `?1\b/i);
  assert.ok(hour >= 0, `says what to do once the hour is over: ${rule}`);
  const over = rule.slice(hour);

  const command = "node --import tsx packages/agent-pool/src/lane-report.mjs";
  assert.ok(over.includes(command), `once the hour is over it runs lane-report: ${over}`);
  const reported = over.indexOf(command);
  const committed = over.search(/\bcommit/i);
  const pushed = over.search(/\bpush/i);
  assert.ok(committed >= 0 && committed < reported && pushed >= 0 && pushed < reported, `commits and pushes before the report: ${over}`);
  assert.ok(over.toLowerCase().lastIndexOf("last message") > reported, `reports before the last message: ${over}`);
  for (const flag of ["--increment", "--cause", "--error @", "--doing @"]) assert.ok(over.includes(flag), `gives ${flag}: ${over}`);
  assert.match(over, /full error/i);
  assert.match(over, /\bwhat\b[^.]*\bdoing\b/i);
  assert.match(over, /\bfiles?\b/i);
  assert.match(over, /printed line|line it prints|prints[^.]*\bline\b|\bline\b[^.]*print/i);
  assert.match(over, /whether|either way|even if/i);
  assert.match(over, /no retry|(do not|don't|never) (retry|run it (again|twice))|without retrying|run it once/i);
  assert.match(over, /\bstop\b/i);
  assert.match(over, /never\b[^.]*\bGitHub\b/i);
});

test("3.69 · the shipped pool brief has a change to a plugin in factory/plugins land by a storytree pull request handed to the watcher, keeps the factory-clone rule, and names voice in the opening line of every rule that sends a lane to the factory clone or a factory worktree", async () => {
  const shipped = await readFile(new URL("./pool-brief.md", import.meta.url), "utf8");
  const rules = shipped.split(/\n(?=- )/);
  const opening = (rule) => rule.split("\n")[0];

  const landing = rules.filter((rule) => rule.includes("factory/plugins") && !/push origin HEAD:main|worktree add/.test(rule) && /storytree/i.test(rule) && /pull request/i.test(rule) && /watcher/i.test(rule));
  assert.ok(landing.length > 0, `no rule says a change to factory/plugins lands by a storytree pull request handed to the watcher:\n${shipped}`);

  const clone = rules.filter((rule) => /your-factory|push origin HEAD:main|factory worktree|worktree of (the )?(old )?factory/i.test(rule));
  assert.ok(clone.some((rule) => rule.includes("your-factory") && rule.includes("push origin HEAD:main")), `voice still lands from the factory clone:\n${shipped}`);
  assert.deepEqual(clone.filter((rule) => !/\bvoice\b/i.test(opening(rule))).map((rule) => opening(rule).slice(0, 90)), []);
});

test("3.72 · the shipped pool brief tells a cloud lane, where it says when to open its pull request, that the body holds the line Increment: <id>", async () => {
  const shipped = await readFile(new URL("./pool-brief.md", import.meta.url), "utf8");
  const rules = shipped.split(/\n(?=- )/).filter((block) => block.startsWith("- **A cloud lane pushes from its first commit"));
  assert.equal(rules.length, 1, `one rule of the shipped brief is the cloud lane's push rule:\n${shipped}`);
  const opening = rules[0].split(/\n(?= {2}- )/).filter((step) => /pull request\b[^.]*\bgate is green/i.test(step));
  assert.equal(opening.length, 1, `one step of that rule says when the pull request is opened:\n${rules[0]}`);
  const [step] = opening;
  assert.match(step, /\bbody\b/i, `that step names the pull request's body:\n${step}`);
  assert.match(step, /\bline\b[^.\n]*`Increment: <(?:id|increment)>`/i, `and gives the line the body holds:\n${step}`);
});
