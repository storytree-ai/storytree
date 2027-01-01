import assert from "node:assert/strict";
import { chmod, mkdtemp, mkdir, readFile, realpath, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";

import { setFactory, setPartOff } from "@storytree/project-and-caller";
import { removeTemp } from "@storytree/test-waits";

import { main } from "./health.mjs";

const NOW = Date.parse("2026-10-21T12:00:00Z");
const ago = (minutes) => new Date(NOW - minutes * 60_000);
const stamp = (minutes) => ago(minutes).toISOString().replace(/\.\d{3}Z$/, "Z");

const green = (extra = {}) => ({
  state: "OPEN", isDraft: false, labels: { nodes: [] }, mergeStateStatus: "CLEAN", mergeable: "MERGEABLE", mergeQueueEntry: { state: "QUEUED" },
  headRefOid: "abc", headRefName: "claude/x", isCrossRepository: false, headRepository: { nameWithOwner: "storytree-ai/storytree" },
  commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ __typename: "CheckRun", name: "verify", status: "COMPLETED", conclusion: "SUCCESS" }] } } } }] },
  timelineItems: { nodes: [] }, ...extra,
});

async function box(t, { status = [], live = { 100: "node launch.mjs pool", 200: "node watch.mjs run" }, engines = 2, cap = 5, pulls = {}, serviceOn = false } = {}) {
  const lanesDir = await mkdtemp(join(tmpdir(), "pool-health-"));
  t.after(() => removeTemp(lanesDir));
  await mkdir(join(lanesDir, "watch"));
  await writeFile(join(lanesDir, "pool.pid"), "100\n");
  await writeFile(join(lanesDir, "watch", "watch.pid"), "200\n");
  await writeFile(join(lanesDir, "pool.status"), [`${stamp(600)} dispatcher started`, ...status, ""].join("\n"));
  const lines = [];
  return {
    lanesDir, lines,
    b: { lanesDir, storytreeHome: lanesDir, credentials: join(lanesDir, "no-credentials.json"), now: () => NOW, out: (line) => lines.push(line), argsOf: async (pid) => live[pid] ?? "",
      count: async () => engines, maxLanes: async () => cap, serviceOn: async () => serviceOn,
      pull: async (pr) => { if (!pulls[pr]) throw new Error("not found"); return pulls[pr]; } },
  };
}

async function touch(path, minutes, text = "") {
  await writeFile(path, text);
  await utimes(path, ago(minutes), ago(minutes));
}

const hand = (lanesDir, pr, increment, extra = {}) => writeFile(join(lanesDir, "watch", `${pr}.json`),
  JSON.stringify({ fixes: [], fixing: null, pr, increment, keepOpen: false, closed: false, handedAt: ago(30).toISOString(), ...extra }));

test("8.1 · a dispatcher not running is a concern unless the stop file says it was stopped on purpose", async (t) => {
  const down = await box(t, { live: { 200: "node watch.mjs run" } });
  assert.equal(await main([], down.b), 1);
  assert.match(down.lines[0], /^concern: dispatcher not running, and no pool-stop says that is on purpose/);

  const stopped = await box(t, { live: { 200: "node watch.mjs run" } });
  await writeFile(join(stopped.lanesDir, "pool-stop"), "");
  assert.equal(await main([], stopped.b), 0);
  assert.deepEqual(stopped.lines.filter((line) => line.startsWith("concern")), []);
  assert.match(stopped.lines.join("\n"), /dispatcher stopped on purpose \(pool-stop is there\)/);

  const reused = await box(t, { live: { 100: "vim notes.md", 200: "node watch.mjs run" } });
  assert.equal(await main([], reused.b), 1);

  const kept = await box(t, { serviceOn: true });
  assert.equal(await main(["--all"], kept.b), 0);
  assert.ok(kept.lines.includes("dispatcher: running (pid 100) under the service host's agent-pool/dispatcher"));
  const held = await box(t, { live: { 200: "node watch.mjs run" }, serviceOn: true });
  assert.equal(await main([], held.b), 1);
  assert.match(held.lines[0], /^concern: dispatcher not running, and no pool-stop says that is on purpose; its service is on, so `storytree services` says why/);
});

test("8.2 · engines running are read against the cap, and over the cap is a concern", async (t) => {
  const within = await box(t, { engines: 3, cap: 5 });
  assert.equal(await main([], within.b), 0);
  assert.match(within.lines.join("\n"), /3 of 5 slots/);

  const over = await box(t, { engines: 6, cap: 5 });
  assert.equal(await main([], over.b), 1);
  assert.match(over.lines[0], /^concern: 6 engines running, over the cap of 5/);
});

test("8.3 · a running session whose log has not grown in 90 minutes while the dispatcher lives is stuck", async (t) => {
  const { lanesDir, lines, b } = await box(t, { status: [
    `${stamp(200)} start increment_stuck`, `${stamp(200)} engine claude forced`,
    `${stamp(120)} start increment_busy`,
    `${stamp(300)} start increment_done`, `${stamp(250)} end increment_done exit 0`] });
  await touch(join(lanesDir, "pool-increment_stuck-20261021T084000.log"), 95);
  await touch(join(lanesDir, "pool-increment_busy-20261021T100000.log"), 100);
  await touch(join(lanesDir, "pool-increment_busy-20261021T100000.claude.log"), 2);
  await touch(join(lanesDir, "pool-increment_done.report.md"), 250);
  assert.equal(await main(["--all"], b), 1);
  const concerns = lines.filter((line) => line.startsWith("concern"));
  assert.deepEqual(concerns, ["concern: increment_stuck stuck: running 3h20m, its log last grew 1h35m ago"]);
  assert.ok(lines.includes("session increment_busy: running 2h0m, its log grew 2m ago"), lines.join("\n"));
  assert.ok(!lines.some((line) => line.includes("increment_done") && line.startsWith("session")));

  const down = await box(t, { live: {}, status: [`${stamp(200)} start increment_stuck`] });
  await touch(join(down.lanesDir, "pool-increment_stuck-20261021T084000.log"), 95);
  await main([], down.b);
  assert.ok(!down.lines.some((line) => /stuck/.test(line)), down.lines.join("\n"));
});

test("8.4 · a session that ended in the last day leaving no report since its start is a concern; a start refused at its claim (exit 78) is not", async (t) => {
  const { lanesDir, lines, b } = await box(t, { status: [
    `${stamp(2000)} start increment_old`, `${stamp(1900)} end increment_old exit 0`,
    `${stamp(300)} start increment_none`, `${stamp(200)} end increment_none exit 1`,
    `${stamp(180)} start increment_stale`, `${stamp(100)} end increment_stale exit 0`,
    `${stamp(90)} start increment_good`, `${stamp(60)} end increment_good exit 0`,
    `${stamp(50)} start increment_refused`, `${stamp(50)} not starting increment_refused: its claim was refused at the start (it waits on increment_x): exit 78`,
    `${stamp(50)} end increment_refused exit 78`] });
  await touch(join(lanesDir, "pool-increment_stale.report.md"), 500);
  await touch(join(lanesDir, "pool-increment_good.report.md"), 61);
  assert.equal(await main([], b), 1);
  assert.deepEqual(lines.filter((line) => line.startsWith("concern")), [
    "concern: increment_none ended 3h20m ago (exit 1) with no report",
    "concern: increment_stale ended 1h40m ago (exit 0) with no report",
  ]);
});

test("8.5 · each hand-off the watcher holds is read with its pull request's state, and hand-offs with no watcher running are a concern", async (t) => {
  const red = green({ mergeQueueEntry: null, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ __typename: "CheckRun", name: "verify", conclusion: "FAILURE" }] } } } }] } });
  const { lanesDir, lines, b } = await box(t, { pulls: { 11: green(), 12: red } });
  await hand(lanesDir, 11, "increment_a");
  await hand(lanesDir, 12, "increment_b", { fixes: [{ at: ago(5).toISOString() }], fixing: { pid: 9 } });
  await hand(lanesDir, 13, "increment_c");
  assert.equal(await main(["--all"], b), 1);
  assert.ok(lines.includes("hand-off PR #11 increment_a: handed 30m ago, pending, 0 fix sessions"), lines.join("\n"));
  assert.ok(lines.includes("hand-off PR #12 increment_b: handed 30m ago, red (verify failed), 1 fix session, one running"), lines.join("\n"));
  assert.ok(lines.includes("concern: PR #13 increment_c: could not read it on GitHub (not found)"), lines.join("\n"));

  const alone = await box(t, { live: { 100: "node launch.mjs pool" }, pulls: { 11: green() } });
  await hand(alone.lanesDir, 11, "increment_a");
  assert.equal(await main([], alone.b), 1);
  assert.deepEqual(alone.lines, ["concern: watcher not running while it holds 1 hand-off"]);
});

test("8.6 · a handed-over pull request open, ready, unheld, clean, its verify passed, yet out of the merge queue is a stalled green concern", async (t) => {
  const out = { mergeQueueEntry: null };
  const { lanesDir, lines, b } = await box(t, { pulls: {
    21: green(out), 22: green(), 23: green({ ...out, isDraft: true }), 24: green({ ...out, labels: { nodes: [{ name: "hold" }] } }),
    25: green({ ...out, mergeStateStatus: "BLOCKED" }), 26: green({ ...out, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [] } } } }] } }),
  } });
  for (const pr of [21, 22, 23, 24, 25, 26]) await hand(lanesDir, pr, `increment_${pr}`);
  assert.equal(await main([], b), 1);
  assert.deepEqual(lines.filter((line) => line.startsWith("concern")), [
    "concern: PR #21 increment_21 stalled green: open, ready, clean and its verify passed, but not in the merge queue",
  ]);
});

test("8.7 · concerns print first and exit non-zero; with none, one pool healthy line and exit 0", async (t) => {
  const healthy = await box(t, { engines: 1, cap: 5, pulls: { 11: green() }, status: [`${stamp(10)} start increment_a`] });
  await touch(join(healthy.lanesDir, "pool-increment_a-20261021T115000.log"), 1);
  await hand(healthy.lanesDir, 11, "increment_b");
  assert.equal(await main([], healthy.b), 0);
  assert.deepEqual(healthy.lines, ["pool healthy: dispatcher running (pid 100), 1 of 5 slots, 1 session running, 1 hand-off"]);

  const sick = await box(t, { engines: 9, cap: 5, live: { 200: "node watch.mjs run" } });
  assert.equal(await main(["--all"], sick.b), 1);
  const first = sick.lines.findIndex((line) => !line.startsWith("concern"));
  assert.equal(first, 2, sick.lines.join("\n"));
  assert.ok(sick.lines.slice(first).every((line) => !line.startsWith("concern")));
  assert.ok(!sick.lines.some((line) => line.startsWith("pool healthy")));
});

test("8.8 · a hand-off whose pull request's head is not on this repository, or whose head GitHub does not say, is a concern, never read as stalled green", async (t) => {
  const { lanesDir, lines, b } = await box(t, { pulls: { 21: green({ mergeQueueEntry: null, isCrossRepository: true, headRepository: { nameWithOwner: "mallory/storytree" } }), 22: green({ isCrossRepository: undefined }) } });
  await hand(lanesDir, 21, "increment_a");
  await hand(lanesDir, 22, "increment_b");
  assert.equal(await main([], b), 1);
  assert.deepEqual(lines, ["concern: PR #21 increment_a: its head is not on storytree-ai/storytree, or GitHub did not say where it is",
    "concern: PR #22 increment_b: its head is not on storytree-ai/storytree, or GitHub did not say where it is"]);
});

test("8.9 · A lane whose engine started with any tool server other than storytree, or a stored claude.ai login on the box, is a concern", async (t) => {
  const { lanesDir, lines, b } = await box(t, { status: [`${stamp(20)} start increment_a`, `${stamp(20)} start increment_b`] });
  const init = (servers) => `${JSON.stringify({ type: "system", subtype: "init", session_id: "s", mcp_servers: servers.map((name) => ({ name, status: "connected" })) })}\n{"type":"assistant"}\n`;
  await touch(join(lanesDir, "pool-increment_a-20261021T114000.log"), 1, init(["storytree"]));
  await touch(join(lanesDir, "pool-increment_b-20261021T114000.claude.log"), 1, init(["storytree", "claude.ai Gmail", "claude.ai Google Drive"]));
  await touch(join(lanesDir, "watch", "fix-31-1.log"), 5, init(["github"]));
  await touch(join(lanesDir, "pool-increment_c-20261019T114000.log"), 3 * 24 * 60, init(["claude.ai Gmail"]));
  assert.equal(await main([], b), 1);
  assert.deepEqual(lines, ["concern: pool-increment_b-20261021T114000.claude.log: its engine started with tool servers other than storytree (claude.ai Gmail, claude.ai Google Drive)",
    "concern: watch/fix-31-1.log: its engine started with tool servers other than storytree (github)"]);

  const clean = await box(t);
  await touch(join(clean.lanesDir, "pool-increment_a-20261021T114000.log"), 1, init(["storytree"]));
  assert.equal(await main([], clean.b), 0);
  await touch(clean.b.credentials, 1, "{}");
  assert.equal(await main([], clean.b), 1);
  assert.deepEqual(clean.lines.slice(1), [`concern: a stored claude.ai login is on this box (${clean.b.credentials}); lanes run only on the lane token, so sign the box out of claude.ai`]);
});

test("8.10 · each hand-off is read on its own project's repository, and one its repository cannot read is a concern, never another repository's pull request of that number", async (t) => {
  const asked = [];
  const { lanesDir, lines, b } = await box(t);
  b.pull = async (pr, repo) => {
    asked.push([pr, repo]);
    if (repo !== "storytree-ai/storytree") throw new Error("Could not resolve to a PullRequest with the number of 31.\nmore");
    return green({ state: "MERGED", mergeQueueEntry: null });
  };
  await hand(lanesDir, 11, "increment_a");
  await hand(lanesDir, 31, "increment_r", { project: { repo: "storytree-ai/reward-access-website", folder: "/srv/reward" } });
  assert.equal(await main(["--all"], b), 1);
  assert.deepEqual(asked, [[11, "storytree-ai/storytree"], [31, "storytree-ai/reward-access-website"]]);
  assert.ok(lines.includes("concern: PR #31 increment_r: could not read it on GitHub (Could not resolve to a PullRequest with the number of 31.)"), lines.join("\n"));
  assert.ok(!lines.some((line) => line.startsWith("hand-off PR #31")), lines.join("\n"));
});

test("8.10 · a project's hand-off whose pull request reads on its own repository with its head there is judged against that repository, not read as a head off storytree's", async (t) => {
  const { lanesDir, lines, b } = await box(t, { pulls: { 32: green({ headRepository: { nameWithOwner: "storytree-ai/reward-access-website" } }) } });
  await hand(lanesDir, 32, "increment_w", { project: { repo: "storytree-ai/reward-access-website", folder: "/srv/reward" } });
  assert.equal(await main(["--all"], b), 0, lines.join("\n"));
  assert.deepEqual(lines.filter((line) => line.startsWith("concern")), []);
  assert.ok(lines.includes("hand-off PR #32 increment_w: handed 30m ago, pending, 0 fix sessions"), lines.join("\n"));
});

test("8.5 · a hand-off's merge-queue removal is read from its last fix session, or from its hand-over when it has had none", async (t) => {
  const ejected = (extra = {}) => green({ mergeQueueEntry: null, mergeStateStatus: "BLOCKED", timelineItems: { nodes: [{ createdAt: ago(20).toISOString(), reason: "FAILED_CHECKS" }] }, ...extra });
  const { lanesDir, lines, b } = await box(t, { pulls: { 41: ejected(), 42: ejected() } });
  await hand(lanesDir, 41, "increment_a");
  await hand(lanesDir, 42, "increment_b", { fixes: [{ at: ago(5).toISOString() }] });
  await main(["--all"], b);
  assert.ok(lines.includes("hand-off PR #41 increment_a: handed 30m ago, red (the merge queue removed it (FAILED_CHECKS) and did not take it back), 0 fix sessions"), lines.join("\n"));
  assert.ok(lines.includes("hand-off PR #42 increment_b: handed 30m ago, pending, 1 fix session"), lines.join("\n"));
});

async function standIn(t, { off = true, health = true } = {}) {
  const at = await realpath(await mkdtemp(join(tmpdir(), "pool-health-home-")));
  t.after(() => removeTemp(at));
  const plugin = join(at, "factory", "plugins", "my-runner");
  await mkdir(join(plugin, "src"), { recursive: true });
  const exports = { "./runner": "./src/runner.mjs", ...(health ? { "./health": "./src/health.mjs" } : {}) };
  await writeFile(join(plugin, "package.json"), JSON.stringify({ name: "my-runner", type: "module", exports, storytree: { interface: 1, for: "agent-pool" } }));
  await writeFile(join(plugin, "src", "health.mjs"),
    'import { writeFileSync } from "node:fs";\nexport async function main(...given) { writeFileSync(new URL("./called.json", import.meta.url), JSON.stringify(given)); return 3; }\n');
  setFactory(join(at, "factory"), at);
  setPartOff("agent-pool", true, at, "my-runner");
  if (!off) setPartOff("agent-pool", false, at);
  return { at, called: join(plugin, "src", "called.json") };
}

function watched(b) {
  const used = [];
  for (const key of ["out", "now", "argsOf", "count", "maxLanes", "serviceOn", "pull"]) {
    const was = b[key];
    b[key] = (...given) => { used.push(key); return was(...given); };
  }
  return used;
}

test("8.11 · with the agent pool switched off and a plugin standing in, health runs the plugin's ./health with the same arguments, exits with its exit, and reads nothing itself", async (t) => {
  const { at, called } = await standIn(t);
  const { lines, b } = await box(t, { live: {}, engines: 9, cap: 1 });
  const used = watched(b);
  assert.equal(await main(["--all"], { ...b, storytreeHome: at }), 3);
  assert.deepEqual(JSON.parse(await readFile(called, "utf8")), [["--all"]]);
  assert.deepEqual(used, []);
  assert.deepEqual(lines, []);
});

test("8.11 · with the agent pool on, storytree's own health reads the pool even where the plugin that stood in for it exports ./health", async (t) => {
  const { at, called } = await standIn(t, { off: false });
  const { lines, b } = await box(t, { engines: 1, cap: 5 });
  assert.equal(await main([], { ...b, storytreeHome: at }), 0);
  assert.deepEqual(lines, ["pool healthy: dispatcher running (pid 100), 1 of 5 slots, 0 sessions running, 0 hand-offs"]);
  await assert.rejects(readFile(called, "utf8"), { code: "ENOENT" });
});

test("8.11 · with the agent pool switched off and a stand-in that exports no ./health, health fails naming the plugin and ./health, never reading the pool itself", async (t) => {
  const { at } = await standIn(t, { health: false });
  const { lines, b } = await box(t);
  const used = watched(b);
  await assert.rejects(main([], { ...b, storytreeHome: at }), /my-runner does not export "\.\/health"/);
  assert.deepEqual(used, []);
  assert.deepEqual(lines, []);
});

test("8.12 · while the pool is stopped because the library cannot be reached, pool health reports it as a concern, saying since when and why", async (t) => {
  const { POLICY_MARKER, policyStep } = await import("./policy.mjs");
  const clear = await box(t);
  assert.equal(await main([], clear.b), 0);
  assert.doesNotMatch(clear.lines.join("\n"), /library cannot be reached/, "with no marker there is no such concern");

  const stopped = await box(t);
  await assert.rejects(policyStep({ read: async () => { throw new Error("connect ECONNREFUSED 127.0.0.1:5432"); }, file: join(stopped.lanesDir, "agent-pool.json"), lanesDir: stopped.lanesDir })());
  await utimes(join(stopped.lanesDir, POLICY_MARKER), ago(40), ago(40));
  assert.equal(await main([], stopped.b), 1);
  const concerns = stopped.lines.filter((line) => line.startsWith("concern: "));
  assert.equal(concerns.length, 1, concerns.join("\n"));
  assert.match(concerns[0], /pool is stopped/i);
  assert.match(concerns[0], /library cannot be reached/);
  assert.match(concerns[0], /ECONNREFUSED 127\.0\.0\.1:5432/, "it says why");
  assert.match(concerns[0], /40m|2026-10-21T11:20/, "it says since when");
});

const refusedAt = (minutes, id, why = "its claim was refused at the start (it waits on increment_x)") => [
  `${stamp(minutes)} start ${id}`, `${stamp(minutes)} not starting ${id}: ${why}: exit 78`, `${stamp(minutes)} end ${id} exit 78`];
const failedAt = (minutes, id, message) => [
  `${stamp(minutes)} start ${id}`, `${stamp(minutes)} lane runner: ${message}; exit 75, which stops the dispatcher`, `${stamp(minutes)} end ${id} exit 75`];

test("8.13 · the dispatcher's last three lane starts, all ended in the past hour refused or failed at their start, are a concern naming the latest one's error; fewer than three, an older one, or one that started its engine is none", async (t) => {
  const concernsOf = (lines) => lines.filter((line) => line.startsWith("concern"));

  const refused = await box(t, { status: [
    ...refusedAt(50, "increment_a", "its claim was refused at the start (it waits on increment_x)"),
    ...refusedAt(40, "increment_b", "its claim was refused at the start (increment_y is held)"),
    ...refusedAt(30, "increment_c", "its claim was refused at the start (spawn pnpm ENOENT)")] });
  assert.equal(await main([], refused.b), 1, refused.lines.join("\n"));
  const named = concernsOf(refused.lines);
  assert.equal(named.length, 1, named.join("\n"));
  assert.match(named[0], /spawn pnpm ENOENT/);
  assert.doesNotMatch(named[0], /increment_x|increment_y is held/, "it names the latest error, not an earlier one");

  const mixed = await box(t, { status: [
    ...refusedAt(50, "increment_a"), ...failedAt(40, "increment_b", "spawn pnpm ENOENT"),
    ...refusedAt(30, "increment_c", "its claim was refused at the start (spawn pnpm ENOENT)")] });
  assert.equal(await main([], mixed.b), 1, mixed.lines.join("\n"));
  assert.equal(concernsOf(mixed.lines).filter((line) => /spawn pnpm ENOENT/.test(line)).length, 1, mixed.lines.join("\n"));

  const failedLatest = await box(t, { status: [
    ...refusedAt(50, "increment_a"), ...refusedAt(40, "increment_b"), ...failedAt(30, "increment_c", "spawn pnpm ENOENT")] });
  assert.equal(await main([], failedLatest.b), 1, failedLatest.lines.join("\n"));
  assert.ok(concernsOf(failedLatest.lines).some((line) => /spawn pnpm ENOENT/.test(line)), failedLatest.lines.join("\n"));

  const two = await box(t, { status: [...refusedAt(40, "increment_a", "spawn pnpm ENOENT"), ...refusedAt(30, "increment_b", "spawn pnpm ENOENT")] });
  assert.equal(await main([], two.b), 0, two.lines.join("\n"));
  assert.deepEqual(concernsOf(two.lines), []);

  const old = await box(t, { status: [
    ...refusedAt(90, "increment_a", "spawn pnpm ENOENT"), ...refusedAt(40, "increment_b", "spawn pnpm ENOENT"), ...refusedAt(30, "increment_c", "spawn pnpm ENOENT")] });
  assert.equal(await main([], old.b), 0, old.lines.join("\n"));
  assert.deepEqual(concernsOf(old.lines), []);

  const started = await box(t, { status: [
    ...refusedAt(50, "increment_a", "spawn pnpm ENOENT"),
    `${stamp(45)} start increment_b`, `${stamp(40)} end increment_b exit 0`,
    ...refusedAt(30, "increment_c", "spawn pnpm ENOENT")] });
  await touch(join(started.lanesDir, "pool-increment_b.report.md"), 41);
  assert.equal(await main([], started.b), 0, started.lines.join("\n"));
  assert.deepEqual(concernsOf(started.lines), []);
});

const at = (minutes) => ago(minutes).toISOString();
const call = (id, name, input, minutes) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] }, parent_tool_use_id: null, timestamp: at(minutes) });
const result = (id, minutes) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] }, parent_tool_use_id: null, timestamp: at(minutes) });
const beats = (id, tool, began) => Array.from({ length: began * 2 }, (_, k) => ({ type: "tool_progress", tool_use_id: `${id}-heartbeat-${k}`, tool_name: tool, parent_tool_use_id: id,
  elapsed_time_seconds: (k + 1) * 30, heartbeat: true, session_id: "s", uuid: `${id}-${k}`, written_at: new Date(ago(began).getTime() + (k + 1) * 30_000).toISOString() }));
const ndjson = (...lines) => lines.flat().map((line) => JSON.stringify(line)).join("\n") + "\n";
const concernsOf = (lines) => lines.filter((line) => line.startsWith("concern"));

const GATE = "pnpm gate > /tmp/gate.log 2>&1; echo exit $?";
const gateCall = (began) => [call("toolu_1", "Bash", { command: GATE, timeout: 14_400_000 }, began),
  { type: "system", subtype: "task_started", tool_use_id: "toolu_1", written_at: at(began) }, { type: "system", subtype: "thinking_tokens" }];
const hungLog = () => ndjson(gateCall(162), beats("toolu_1", "Bash", 162));
const besideARead = (returned) => {
  const all = beats("toolu_1", "Bash", 162), before = (162 - returned) * 2;
  return ndjson(gateCall(162), call("toolu_2", "Read", { file_path: "/tmp/gate.log" }, 162), all.slice(0, before), result("toolu_2", returned), all.slice(before));
};
const earlier = () => ndjson(call("toolu_0", "Bash", { command: "echo an-earlier-engine" }, 180), beats("toolu_0", "Bash", 10));

test("8.15 · a running lane whose log has grown only by heartbeat lines for over 90 minutes is a hung concern naming the command and how long it has been in it; under 90 it is a session line, and once the command returned it is read by when its log last grew", async (t) => {
  const ids = ["increment_a", "increment_b", "increment_c", "increment_f"];
  const { lanesDir, lines, b } = await box(t, { status: ids.map((id) => `${stamp(200)} start ${id}`) });
  const log = (name, minutes, text) => touch(join(lanesDir, `pool-${name}.log`), minutes, text);
  await log("increment_a-20261021T084000", 180, earlier());
  await log("increment_a-20261021T084000.claude", 0, besideARead(91));
  await log("increment_b-20261021T084000", 0, besideARead(89));
  await log("increment_c-20261021T084000", 2, ndjson(gateCall(162), beats("toolu_1", "Bash", 160), result("toolu_1", 2)));
  await log("increment_f-20261021T084000", 95, ndjson(gateCall(162), beats("toolu_1", "Bash", 60), result("toolu_1", 95)));
  assert.equal(await main(["--all"], b), 1, lines.join("\n"));
  assert.deepEqual(concernsOf(lines), [
    `concern: increment_a hung: running 3h20m, in one command for 2h42m, its log grown only by heartbeats: Bash: ${GATE}`,
    "concern: increment_f stuck: running 3h20m, its log last grew 1h35m ago",
  ], lines.join("\n"));
  assert.ok(lines.includes("session increment_b: running 3h20m, its log grew 1h29m ago"), lines.join("\n"));
  assert.ok(lines.includes("session increment_c: running 3h20m, its log grew 2m ago"), lines.join("\n"));
});

test("8.15 · a hung concern names a call with no command by its description, and a long command of many lines on one line, cut short, each from the lane's newest-written log", async (t) => {
  const { lanesDir, lines, b } = await box(t, { status: [`${stamp(200)} start increment_d`, `${stamp(200)} start increment_e`] });
  const log = (name, minutes, text) => touch(join(lanesDir, `pool-${name}.log`), minutes, text);
  const script = `cat > /tmp/seed.sql <<'EOF'\n${"insert into runs values (1);\n".repeat(200)}EOF\necho the-last-line`;
  await log("increment_d-20261021T084000", 180, earlier());
  await log("increment_d-20261021T084000.reconnect", 0,
    ndjson(call("toolu_7", "Agent", { description: "Review the code slice", prompt: "Review the code slice of this change." }, 95), beats("toolu_7", "Agent", 95)));
  await log("increment_e-20261021T084000", 0, ndjson(call("toolu_8", "Bash", { command: script }, 100), beats("toolu_8", "Bash", 100)));
  assert.equal(await main([], b), 1, lines.join("\n"));
  assert.equal(concernsOf(lines).length, 2, lines.join("\n"));
  assert.equal(lines[0], "concern: increment_d hung: running 3h20m, in one command for 1h35m, its log grown only by heartbeats: Agent: Review the code slice");
  const opening = "concern: increment_e hung: running 3h20m, in one command for 1h40m, its log grown only by heartbeats: ";
  assert.ok(lines[1].startsWith(`${opening}Bash: cat > /tmp/seed.sql <<'EOF' insert into runs values (1); insert into runs`), lines[1].slice(0, 400));
  assert.ok(!lines[1].includes("\n") && !lines[1].includes("the-last-line"), lines[1].slice(0, 400));
  assert.ok(lines[1].length - opening.length <= 210, `the command shown is ${lines[1].length - opening.length} characters long`);
});

const fixSession = (brief) => `node --import tsx /srv/storytree/packages/agent-pool/src/runner.mjs run /srv/lanes/watch/${brief}-brief.md`;
const watching = (live) => ({ 100: "node launch.mjs pool", 200: "node watch.mjs run", ...live });
const sessionLog = async (lanesDir, name, minutes, text) => {
  const path = join(lanesDir, "watch", `${name}.log`);
  await touch(path, minutes, text);
  return path;
};

test("8.16 · a hand-off's running fix or review session is a hung or stuck concern by its pull request, increment and session number, though GitHub cannot be read; one ended, gone or still writing is neither", async (t) => {
  const { lanesDir, lines, b } = await box(t, {
    live: watching({ 9: fixSession("fix-41-1"), 10: fixSession("review-42-2"), 12: fixSession("fix-44-1"), 14: "vim notes.md" }),
    pulls: { 42: green(), 43: green(), 44: green(), 45: green(), 46: green() } });
  const log = (name, minutes, text) => sessionLog(lanesDir, name, minutes, text);
  const fixing = (pr, increment, pid, fixes) => hand(lanesDir, pr, increment, { fixing: pid === null ? null : { pid }, fixes });
  await fixing(41, "increment_a", 9, [{ at: at(200), pid: 9, log: await log("fix-41-1", 0, hungLog()) }]);
  await fixing(42, "increment_b", 10, [{ at: at(400), pid: 8, log: await log("fix-42-1", 300) },
    { at: at(200), pid: 10, review: true, log: await log("review-42-2", 95, ndjson(result("toolu_3", 95))) }]);
  await fixing(43, "increment_c", 11, [{ at: at(200), pid: 11, log: await log("fix-43-1", 95) }]);
  await fixing(44, "increment_d", 12, [{ at: at(200), pid: 12, log: await log("fix-44-1", 2) }]);
  await fixing(45, "increment_e", null, [{ at: at(200), pid: 13, log: await log("fix-45-1", 95) }]);
  await fixing(46, "increment_f", 14, [{ at: at(200), pid: 14, log: await log("fix-46-1", 95) }]);
  assert.equal(await main([], b), 1, lines.join("\n"));
  const sessions = concernsOf(lines).filter((line) => / session \d/.test(line));
  assert.equal(sessions.length, 2, lines.join("\n"));
  assert.equal(sessions[0], `concern: PR #41 increment_a fix session 1 hung: running 3h20m, in one command for 2h42m, its log grown only by heartbeats: Bash: ${GATE}`);
  assert.match(sessions[1], /^concern: PR #42 increment_b (fix|review) session 2 stuck: running 3h20m, its log last grew 1h35m ago$/);
});

test("8.16 · a running fix session is read from its own log and the reconnect, claude, resume and fresh logs beside it, never another session's or the runner's own", async (t) => {
  const prs = [41, 42, 43, 44, 45, 46];
  const { lanesDir, lines, b } = await box(t, {
    live: watching(Object.fromEntries(prs.map((pr) => [pr - 30, fixSession(`fix-${pr}-1`)]))),
    pulls: Object.fromEntries(prs.map((pr) => [pr, green()])) });
  const log = (name, minutes, text) => sessionLog(lanesDir, name, minutes, text);
  for (const pr of prs) {
    await hand(lanesDir, pr, `increment_${pr}`, { fixing: { pid: pr - 30 }, fixes: [{ at: at(200), pid: pr - 30, log: await log(`fix-${pr}-1`, 95) }] });
  }
  await log("fix-41-1.claude", 2);
  await log("fix-42-1.reconnect", 2);
  await log("fix-43-1.resume", 2);
  await log("fix-44-1.fresh", 2);
  await log("fix-45-1.reconnect-2", 0, hungLog());
  await log("fix-46-1.runner", 2, `${at(2)} lane runner: still here\n`);
  await log("fix-46-10", 2);
  assert.equal(await main([], b), 1, lines.join("\n"));
  assert.deepEqual(concernsOf(lines), [
    `concern: PR #45 increment_45 fix session 1 hung: running 3h20m, in one command for 2h42m, its log grown only by heartbeats: Bash: ${GATE}`,
    "concern: PR #46 increment_46 fix session 1 stuck: running 3h20m, its log last grew 1h35m ago",
  ], lines.join("\n"));
});

test("8.16 · a running fix session whose engine has written no log yet, its runner waiting for room for 95 minutes, is a detail line and no concern", async (t) => {
  const { lanesDir, lines, b } = await box(t, { live: watching({ 9: fixSession("fix-41-1") }), pulls: { 41: green() } });
  await sessionLog(lanesDir, "fix-41-1.runner", 95, `${at(95)} waiting for room to start an engine\n`);
  await hand(lanesDir, 41, "increment_a", { fixing: { pid: 9 }, fixes: [{ at: at(95), pid: 9, log: join(lanesDir, "watch", "fix-41-1.log") }] });
  assert.equal(await main(["--all"], b), 0, lines.join("\n"));
  assert.ok(lines.some((line) => /^(?!hand-off).*PR #41 increment_a fix session 1\b.*no log/.test(line)), lines.join("\n"));
});

test("8.15 · a hung command whose heartbeat lines carry no written_at is timed back from when the lane's log was last modified", async (t) => {
  const { lanesDir, lines, b } = await box(t, { status: [`${stamp(200)} start increment_g`] });
  const untimed = beats("toolu_1", "Bash", 162).map(({ written_at, ...beat }) => beat);
  await touch(join(lanesDir, "pool-increment_g-20261021T084000.log"), 5, ndjson(gateCall(167), untimed));
  assert.equal(await main([], b), 1, lines.join("\n"));
  assert.deepEqual(lines, [`concern: increment_g hung: running 3h20m, in one command for 2h47m, its log grown only by heartbeats: Bash: ${GATE}`]);
});

test("8.15 · a restarted lane whose only log is an earlier run's, ending in heartbeats and last written before this start, is stuck in 8.3's words and does not name the old command", async (t) => {
  const { lanesDir, lines, b } = await box(t, { status: [`${stamp(95)} start increment_h`] });
  await touch(join(lanesDir, "pool-increment_h-20261021T064000.log"), 290,
    ndjson(call("toolu_0", "Bash", { command: "echo an-earlier-run" }, 300), beats("toolu_0", "Bash", 300).slice(0, 20)));
  assert.equal(await main([], b), 1, lines.join("\n"));
  assert.deepEqual(lines, ["concern: increment_h stuck: running 1h35m, its log last grew 1h35m ago"]);
});

test("8.17 · pool health's line for a hand-off reads by the watcher's replaced runs: a red only a replaced run holds reads pending, the newer run's own failure reads red naming the check, and a newer run of another workflow or event replaces nothing", { skip: process.platform === "win32" && "platform:posix: the fake gh is a bash script" }, async (t) => {
  const check = (name, workflow, runNumber, conclusion, event = "pull_request") => ({ __typename: "CheckRun", name, status: "COMPLETED", conclusion,
    detailsUrl: `https://github.com/storytree-ai/storytree/actions/runs/${80_817_000_000 + runNumber}/job/${80_817_000_000 + runNumber}${name.length}`,
    checkSuite: { workflowRun: { event, runNumber, workflow: { id: workflow } } } });
  const answer = (...nodes) => green({ commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { pageInfo: { hasNextPage: false }, nodes } } } }] } });
  const replaced = check("capability list", "W_list", 4909, "FAILURE");
  const answers = {
    51: answer(replaced, check("capability list", "W_list", 4910, "SUCCESS")),
    52: answer(replaced, check("lint", "W_list", 4910, "FAILURE")),
    53: answer(replaced, check("verify", "W_ci", 7606, "SUCCESS"), check("capability list", "W_list", 4910, "SUCCESS", "push")),
  };
  const { lanesDir, lines, b } = await box(t);
  delete b.pull;
  const bin = join(lanesDir, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "gh.mjs"), `import { askedGh } from ${JSON.stringify(new URL("./testing/watcher/asked-gh.mjs", import.meta.url).href)};
const args = process.argv.slice(2);
const answers = ${JSON.stringify(answers)};
process.stdout.write((await askedGh(answers[args.find((one) => one.startsWith("pr=")).slice(3)])(args)).stdout);
`);
  await writeFile(join(bin, "gh"), `#!/usr/bin/env bash
exec "${process.execPath}" "$(dirname "$0")/gh.mjs" "$@"
`);
  await chmod(join(bin, "gh"), 0o755);
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  process.env.PATH = [bin, path].join(delimiter);
  for (const [pr, increment] of [[51, "increment_a"], [52, "increment_b"], [53, "increment_c"]]) await hand(lanesDir, pr, increment);
  await main(["--all"], { ...b, home: lanesDir, env: {} });
  assert.deepEqual(lines.filter((line) => /^(concern|hand-off)/.test(line)), [
    "hand-off PR #51 increment_a: handed 30m ago, pending, 0 fix sessions",
    "hand-off PR #52 increment_b: handed 30m ago, red (lint failed), 0 fix sessions",
    "hand-off PR #53 increment_c: handed 30m ago, red (capability list failed), 0 fix sessions",
  ], lines.join("\n"));
});
