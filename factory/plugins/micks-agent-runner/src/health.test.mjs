import assert from "node:assert/strict";
import { chmod, mkdtemp, mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { appHome } from "./fixtures/github-app.mjs";
import { collector, google, ledgerOf, look, objectName, standInLibrary, uploaded, UUID, writeKey } from "./fixtures/google-bucket.mjs";
import { queuedRuns, storytreeHomeOnTestLibrary } from "./fixtures/leases.mjs";
import { LONG_LINE, LONG_LINE_TEXT, NO_ROOM, NO_ROOM_TEXT, SHORT_LINE, TWO_ROOM, TWO_ROOM_TEXT } from "./fixtures/readings.mjs";
import * as health from "./health.mjs";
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

const unit = (fields) => Object.entries({ LoadState: "loaded", ...fields }).map(([key, value]) => `${key}=${value}`).join("\n") + "\n";

async function box(t, { status = [], live = { 100: "node launch.mjs pool", 200: "node watch.mjs run" }, engines = 2, pin, reading = TWO_ROOM, pulls = {}, serviceOn = false, lanes = [], credentialEnds = [], testLine, now = NOW, lagWindow = async () => undefined, lagBox = unit({ ActiveState: "inactive", Result: "success", InactiveEnterTimestamp: `@${(NOW - 5 * 60_000) / 1000}` }) } = {}) {
  const lanesDir = await mkdtemp(join(tmpdir(), "pool-health-"));
  t.after(() => rm(lanesDir, { recursive: true, force: true }));
  await mkdir(join(lanesDir, "watch"));
  await writeFile(join(lanesDir, "pool.pid"), "100\n");
  await writeFile(join(lanesDir, "watch", "watch.pid"), "200\n");
  await writeFile(join(lanesDir, "pool.status"), [`${stamp(600)} dispatcher started`, ...status, ""].join("\n"));
  const lines = [];
  return {
    lanesDir, lines,
    b: { lanesDir, credentials: join(lanesDir, "no-credentials.json"), now: () => now, credentialEnds: async () => credentialEnds, out: (line) => lines.push(line), argsOf: async (pid) => live[pid] ?? "",
      count: async () => engines, lanes: async () => lanes, pin: async () => pin, reading: async () => reading, testLine: async () => testLine, serviceOn: async () => serviceOn, lagBox: async () => lagBox, lagWindow,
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

test("30.8 · engines running are read against the box's headroom, never a count: the details name the engines running, the room and the reading, and only engines over a hand pin are a concern", async (t) => {
  const roomy = await box(t, { engines: 3 });
  assert.equal(await main(["--all"], roomy.b), 0);
  assert.ok(roomy.lines.includes(`slots: 3 engines running, room for 2 more (${TWO_ROOM_TEXT})`), roomy.lines.join("\n"));

  const crowded = await box(t, { engines: 40, reading: NO_ROOM });
  assert.equal(await main(["--all"], crowded.b), 0, "forty engines and no room is no concern without a hand pin");
  assert.ok(crowded.lines.includes(`slots: 40 engines running, room for 0 more (${NO_ROOM_TEXT})`), crowded.lines.join("\n"));

  const within = await box(t, { engines: 3, pin: 5 });
  assert.equal(await main([], within.b), 0);

  const over = await box(t, { engines: 6, pin: 5 });
  assert.equal(await main([], over.b), 1);
  assert.match(over.lines[0], /^concern: 6 engines running, over the hand pin of 5/);
});

test("30.8 · while the test line holds, pool health's summary and slots detail also say so and it is no concern; a short or unread line leaves both as they read", async (t) => {
  const summary = "pool healthy: dispatcher running (pid 100), 2 engines running with room for 2 more, 0 sessions running, 0 hand-offs";
  const slots = `slots: 2 engines running, room for 2 more (${TWO_ROOM_TEXT})`;
  const held = await box(t, { testLine: LONG_LINE });
  assert.equal(await main([], held.b), 0, held.lines.join("\n"));
  assert.equal(held.lines.length, 1, held.lines.join("\n"));
  assert.ok(held.lines[0].startsWith("pool healthy: ") && held.lines[0].includes("2 engines running with room for 2 more") && held.lines[0].includes(`no new lanes: ${LONG_LINE_TEXT}`), held.lines[0]);
  held.lines.length = 0;
  assert.equal(await main(["--all"], held.b), 0, held.lines.join("\n"));
  const detail = held.lines.find((line) => line.startsWith("slots: "));
  assert.ok(detail.includes(`room for 2 more (${TWO_ROOM_TEXT})`) && detail.includes(`no new lanes: ${LONG_LINE_TEXT}`), detail);
  assert.ok(!held.lines.some((line) => line.startsWith("concern")), held.lines.join("\n"));

  for (const testLine of [SHORT_LINE, { unread: "boom" }]) {
    const clear = await box(t, { testLine });
    assert.equal(await main([], clear.b), 0);
    assert.deepEqual(clear.lines, [summary]);
    clear.lines.length = 0;
    assert.equal(await main(["--all"], clear.b), 0);
    assert.ok(clear.lines.includes(slots), clear.lines.join("\n"));
  }
});

test("30.8 · pool health reads its own machine's test line and says it holds, and says nothing of it on a machine-only box", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "pool-health-line-"));
  t.after(() => removeTemp(home));
  storytreeHomeOnTestLibrary(t, home);
  await queuedRuns(t, home, 2);
  const file = join(home, "agent-pool.json");
  const { lines, b } = await box(t);
  delete b.testLine;
  const read = async (fields) => {
    await writeFile(file, JSON.stringify({ machine: "another-machine", testLine: 2, ...fields }));
    lines.length = 0;
    assert.equal(await main([], { ...b, env: { AGENT_POOL_CONFIG: file, STORYTREE_HOME: home } }), 0, lines.join("\n"));
    return lines.join("\n");
  };
  assert.match(await read({}), /no new lanes: 2 whole test runs waiting, set length 2/);
  assert.doesNotMatch(await read({ machineOnly: true }), /no new lanes/);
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
  const healthy = await box(t, { engines: 1, pulls: { 11: green() }, status: [`${stamp(10)} start increment_a`] });
  await touch(join(healthy.lanesDir, "pool-increment_a-20261021T115000.log"), 1);
  await hand(healthy.lanesDir, 11, "increment_b");
  assert.equal(await main([], healthy.b), 0);
  assert.deepEqual(healthy.lines, ["pool healthy: dispatcher running (pid 100), 1 engines running with room for 2 more, 1 session running, 1 hand-off"]);

  const sick = await box(t, { engines: 9, pin: 5, live: { 200: "node watch.mjs run" } });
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

test("16.2 · a hand-off still with no CI job on its head 10 minutes after the watcher flipped it to draft and back is a stuck concern", async (t) => {
  const none = { commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [] } } } }] }, mergeQueueEntry: null };
  const { lanesDir, lines, b } = await box(t, { pulls: { 31: green(none), 32: green(none), 33: green(none), 34: green({ mergeQueueEntry: null }) } });
  await hand(lanesDir, 31, "increment_a", { jobless: { head: "abc", since: ago(45).toISOString(), retriggered: ago(11).toISOString() } });
  await hand(lanesDir, 32, "increment_b", { jobless: { head: "abc", since: ago(45).toISOString(), retriggered: ago(5).toISOString() } });
  await hand(lanesDir, 33, "increment_c", { jobless: { head: "abc", since: ago(20).toISOString() } });
  await hand(lanesDir, 34, "increment_d", { jobless: { head: "abc", since: ago(45).toISOString(), retriggered: ago(11).toISOString() } });
  assert.equal(await main([], b), 1);
  assert.deepEqual(lines.filter((line) => line.startsWith("concern")), [
    "concern: PR #31 increment_a stuck: no CI job has started on its head in 45m, and the watcher's draft-and-back flip 11m ago started none",
    "concern: PR #34 increment_d stalled green: open, ready, clean and its verify passed, but not in the merge queue",
  ]);
});

const suite = (slug, { runs = 0, status = "QUEUED", conclusion = null, run = null } = {}) => ({ app: { slug }, checkRuns: { totalCount: runs }, conclusion, status, workflowRun: run === null ? null : { databaseId: run } });
const appSuites = [suite("claude"), suite("storytree-automation")];
const stuckSuites = [...appSuites, suite("github-actions", { runs: 1, status: "COMPLETED", conclusion: "STARTUP_FAILURE", run: 47900715986 }), suite("github-actions", { run: 47900813863 })];
const withSuites = (suites) => green({ mergeQueueEntry: null, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ __typename: "CheckRun", name: "capability list", status: "COMPLETED", conclusion: "SUCCESS" }] } }, checkSuites: { nodes: suites } } }] } });

test("16.2 · a hand-off flipped more than 10 minutes ago whose head still has another workflow's finished check run and an Actions run queued with no check run is a stuck concern, and one whose queued suites are only apps' with no workflow run is not", async (t) => {
  const { lanesDir, lines, b } = await box(t, { pulls: { 61: withSuites(stuckSuites), 62: withSuites(appSuites) } });
  const flipped = { jobless: { head: "abc", since: ago(45).toISOString(), retriggered: ago(11).toISOString() } };
  await hand(lanesDir, 61, "increment_a", flipped);
  await hand(lanesDir, 62, "increment_b", flipped);
  assert.equal(await main([], b), 1);
  assert.deepEqual(lines.filter((line) => line.startsWith("concern")), [
    "concern: PR #61 increment_a stuck: no CI job has started on its head in 45m, and the watcher's draft-and-back flip 11m ago started none",
  ]);
});

test("16.2 · pool health asks GitHub for each check suite's app, workflow run and check run count beside the head's checks, and names the stuck run's hand-off from the answer", { skip: process.platform !== "linux" && "platform:linux: box/gh/gh is the Mint box's bash script" }, async (t) => {
  const token = ["ghs", "16dot2AppInstallati0nT0ken0000000000"].join("_");
  const home = await appHome(t, { cache: { token, expiresAt: new Date(Date.now() + 50 * 60_000).toISOString() } });
  await writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify({ machineOnly: false }));
  const bin = join(home, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "answer.json"), JSON.stringify({ data: { repository: { pullRequest: withSuites(stuckSuites) } } }));
  await writeFile(join(bin, "gh"), `#!/usr/bin/env bash
if [ "$1 $2" = "api graphql" ]; then
  for arg in "$@"; do case "$arg" in query=*) printf '%s' "\${arg#query=}" > "$(dirname "$0")/query";; esac; done
  cat "$(dirname "$0")/answer.json"
  exit 0
fi
exit 4
`);
  await chmod(join(bin, "gh"), 0o755);
  const plain = { HOME: home, PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter) };
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME, GH_TOKEN: process.env.GH_TOKEN };
  t.after(() => { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  Object.assign(process.env, plain);
  delete process.env.GH_TOKEN;

  const { lanesDir, lines, b } = await box(t);
  delete b.pull;
  await hand(lanesDir, 51, "increment_a", { jobless: { head: "abc", since: ago(45).toISOString(), retriggered: ago(11).toISOString() } });
  assert.equal(await main([], { ...b, home, env: plain }), 1, lines.join("\n"));
  const query = await readFile(join(bin, "query"), "utf8");
  const asked = query.slice(Math.max(0, query.indexOf("checkSuites")));
  assert.match(query, /checkSuites\(first: \d+\)/, "the head's check suites are asked for");
  for (const field of ["status", "conclusion", "app { slug }", "workflowRun { databaseId }", "checkRuns { totalCount }"]) assert.ok(asked.includes(field), `the query's checkSuites asks for ${field}: ${query}`);
  assert.deepEqual(lines.filter((line) => line.startsWith("concern")), [
    "concern: PR #51 increment_a stuck: no CI job has started on its head in 45m, and the watcher's draft-and-back flip 11m ago started none",
  ]);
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

test("17.1 · a lane whose engine runs is listed and judged stuck by its logs, though an earlier dispatcher started it", async (t) => {
  const { lanesDir, lines, b } = await box(t, { lanes: ["increment_early", "increment_stuck"], status: [
    `${stamp(700)} start increment_stuck`, `${stamp(650)} start increment_early`, `${stamp(300)} dispatcher started`] });
  await touch(join(lanesDir, "pool-increment_early-20261021T011000.log"), 3);
  await touch(join(lanesDir, "pool-increment_stuck-20261021T002000.log"), 120);
  assert.equal(await main(["--all"], b), 1);
  assert.deepEqual(lines.filter((line) => line.startsWith("concern")), ["concern: increment_stuck stuck: running 11h40m, its log last grew 2h0m ago"]);
  assert.ok(lines.includes("session increment_early: running 10h50m, its log grew 3m ago"), lines.join("\n"));

  const down = await box(t, { live: {}, lanes: ["increment_early"], status: [`${stamp(650)} start increment_early`, `${stamp(300)} dispatcher started`] });
  await touch(join(down.lanesDir, "pool-increment_early-20261021T011000.log"), 3);
  await writeFile(join(down.lanesDir, "pool-stop"), "");
  assert.equal(await main([], down.b), 0);
  assert.match(down.lines[0], /, 1 session running,/);
});

const at = (minutes) => ago(minutes).toISOString();
const call = (id, name, input, minutes) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] }, parent_tool_use_id: null, timestamp: at(minutes) });
const taskStarted = (id, minutes) => ({ type: "system", subtype: "task_started", tool_use_id: id, written_at: at(minutes) });
const result = (id, minutes) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] }, parent_tool_use_id: null, timestamp: at(minutes) });
const beats = (id, tool, began) => Array.from({ length: began * 2 }, (_, k) => ({ type: "tool_progress", tool_use_id: `${id}-heartbeat-${k}`, tool_name: tool, parent_tool_use_id: id,
  elapsed_time_seconds: (k + 1) * 30, heartbeat: true, written_at: new Date(NOW - began * 60_000 + (k + 1) * 30_000).toISOString() }));
const ndjson = (...lines) => lines.flat().map((line) => JSON.stringify(line)).join("\n") + "\n";

const GATE = "pnpm gate > /tmp/gate.log 2>&1; echo exit $?";
const gateCall = (began, id = "toolu_1") => [call(id, "Bash", { command: GATE, timeout: 14_400_000 }, began), taskStarted(id, began),
  { type: "system", subtype: "thinking_tokens" }];
const hungLog = (began = 162) => ndjson(gateCall(began), beats("toolu_1", "Bash", began));
const besideARead = (returned) => {
  const all = beats("toolu_1", "Bash", 162), before = (162 - returned) * 2;
  return ndjson(gateCall(162), call("toolu_2", "Read", { file_path: "/tmp/gate.log" }, 162), all.slice(0, before), result("toolu_2", returned), all.slice(before));
};

const table = (...rows) => rows.map(([pid, ppid, args]) => `${String(pid).padStart(7)} ${String(ppid).padStart(7)} ${args}`).join("\n") + "\n";
const engine = (pid, increment) => [pid, 1, `claude -p --output-format stream-json --verbose Your increment: ${increment} Work it to a green pull request.`];
const gateUnder = (parent, shell, gate) => [[shell, parent, `/bin/bash -c ${GATE}`], [gate, shell, "node --import tsx scripts/gate.mjs"]];

const concernsOf = (lines) => lines.filter((line) => line.startsWith("concern"));

test("17.2 · a lane whose log grew only by heartbeats for over 90 minutes is a hung concern naming the command its heartbeats name and how long it has been in it; under 90, or once the command returned, it is a session line", async (t) => {
  const { lanesDir, lines, b } = await box(t, { lanes: ["increment_a", "increment_b", "increment_c"], status: [
    `${stamp(200)} start increment_a`, `${stamp(200)} start increment_b`, `${stamp(200)} start increment_c`] });
  b.processes = async () => table(engine(500, "increment_a"), engine(501, "increment_b"), engine(502, "increment_c"));
  b.heavyRuns = async () => [];
  await touch(join(lanesDir, "pool-increment_a-20261021T084000.log"), 180);
  await touch(join(lanesDir, "pool-increment_a-20261021T084000.claude.log"), 0, besideARead(91));
  await touch(join(lanesDir, "pool-increment_b-20261021T084000.log"), 0, besideARead(89));
  await touch(join(lanesDir, "pool-increment_c-20261021T084000.log"), 2, ndjson(gateCall(162), beats("toolu_1", "Bash", 160), result("toolu_1", 2)));
  assert.equal(await main(["--all"], b), 1, lines.join("\n"));
  const concerns = concernsOf(lines);
  assert.equal(concerns.length, 1, lines.join("\n"));
  assert.ok(concerns[0].startsWith("concern: increment_a hung: running 3h20m, in one command for 2h42m"), concerns[0]);
  assert.ok(concerns[0].endsWith(`: Bash: ${GATE}`), concerns[0]);
  assert.ok(lines.some((line) => line.startsWith("session increment_b: running 3h20m, its log grew 1h29m ago")), lines.join("\n"));
  assert.ok(lines.some((line) => line.startsWith("session increment_c: running 3h20m, its log grew 2m ago")), lines.join("\n"));
});

test("17.2 · a hung concern names a call with no command by its description, and a long command of many lines on one line, cut short", async (t) => {
  const { lanesDir, lines, b } = await box(t, { lanes: ["increment_d", "increment_e"], status: [
    `${stamp(200)} start increment_d`, `${stamp(200)} start increment_e`] });
  b.processes = async () => table(engine(503, "increment_d"), engine(504, "increment_e"));
  b.heavyRuns = async () => [];
  const script = `cat > /tmp/seed.sql <<'EOF'\n${"insert into runs values (1);\n".repeat(200)}EOF\necho the-last-line`;
  await touch(join(lanesDir, "pool-increment_d-20261021T084000.log"), 0,
    ndjson(call("toolu_7", "Agent", { description: "Review the code slice", prompt: "Review it." }, 95), beats("toolu_7", "Agent", 95)));
  await touch(join(lanesDir, "pool-increment_e-20261021T084000.log"), 0,
    ndjson(call("toolu_8", "Bash", { command: script }, 100), beats("toolu_8", "Bash", 100)));
  assert.equal(await main([], b), 1, lines.join("\n"));
  const [described, long] = ["increment_d", "increment_e"].map((id) => concernsOf(lines).find((line) => line.startsWith(`concern: ${id} hung: `)));
  assert.ok(described?.includes("in one command for 1h35m") && described.endsWith(": Agent: Review the code slice"), lines.join("\n"));
  assert.ok(long?.includes("in one command for 1h40m") && long.includes("Bash: cat > /tmp/seed.sql <<'EOF'"), lines.join("\n"));
  assert.ok(!long.includes("\n") && !long.includes("the-last-line") && long.length < 500, `${long.length} characters: ${long.slice(0, 600)}`);
});

test("17.3 · a hand-off's running fix or review session is a hung or stuck concern by its pull request, increment and session number, though GitHub cannot be read; one gone, ended or still writing is none", async (t) => {
  const { lanesDir, lines, b } = await box(t, {
    live: { 100: "node launch.mjs pool", 200: "node watch.mjs run", 9: "node claude-runner.mjs", 10: "node claude-runner.mjs", 12: "node claude-runner.mjs" },
    pulls: { 42: green(), 43: green(), 44: green(), 45: green() } });
  b.processes = async () => table([9, 1, "node claude-runner.mjs"], [10, 1, "node claude-runner.mjs"], [12, 1, "node claude-runner.mjs"]);
  b.heavyRuns = async () => [];
  const log = async (name, minutes, text) => {
    const path = join(lanesDir, "watch", name);
    await touch(path, minutes, text);
    return path;
  };
  const fixing = async (pr, increment, pid, fixes) => hand(lanesDir, pr, increment, { fixing: pid === null ? null : { pid }, fixes });
  await fixing(41, "increment_a", 9, [{ at: at(200), pid: 9, log: await log("fix-41-1.log", 0, hungLog()) }]);
  await fixing(42, "increment_b", 10, [{ at: at(400), log: await log("fix-42-1.log", 300) },
    { at: at(200), pid: 10, review: true, log: await log("fix-42-2.log", 95, ndjson(result("toolu_3", 95))) }]);
  await fixing(43, "increment_c", 11, [{ at: at(200), pid: 11, log: await log("fix-43-1.log", 95) }]);
  await fixing(44, "increment_d", 12, [{ at: at(200), pid: 12, log: await log("fix-44-1.log", 2) }]);
  await fixing(45, "increment_e", null, [{ at: at(200), pid: 13, log: await log("fix-45-1.log", 95) }]);
  assert.equal(await main([], b), 1, lines.join("\n"));
  const sessions = concernsOf(lines).filter((line) => / session \d/.test(line));
  assert.equal(sessions.length, 2, lines.join("\n"));
  const hung = sessions.find((line) => line.startsWith("concern: PR #41 increment_a fix session 1 hung: running 3h20m, in one command for 2h42m"));
  assert.ok(hung?.endsWith(`: Bash: ${GATE}`), lines.join("\n"));
  assert.ok(sessions.includes("concern: PR #42 increment_b fix session 2 stuck: running 3h20m, its log last grew 1h35m ago"), lines.join("\n"));
});

async function silentLane(t, heavyRuns) {
  const made = await box(t, { lanes: ["increment_a"], status: [`${stamp(200)} start increment_a`] });
  made.b.processes = async () => table(engine(500, "increment_a"), ...gateUnder(500, 600, 700), engine(800, "increment_z"), ...gateUnder(800, 810, 900), [950, 1, "node scripts/test.mjs"]);
  made.b.heavyRuns = heavyRuns;
  await touch(join(made.lanesDir, "pool-increment_a-20261021T084000.log"), 0, hungLog());
  return made;
}
const HUNG_A = "concern: increment_a hung: running 3h20m, in one command for 2h42m";

test("17.4 · a lane's or fix session's run waiting for the heavy-run lock is no concern, only a detail line saying it is queued and since when", async (t) => {
  const lane = await silentLane(t, async () => [{ pid: 700, since: ago(160) }]);
  assert.equal(await main(["--all"], lane.b), 0, lane.lines.join("\n"));
  assert.ok(lane.lines.includes(`session increment_a: running 3h20m, in one command for 2h42m, queued for the heavy-run lock since 2h40m ago: Bash: ${GATE}`), lane.lines.join("\n"));

  const fix = await box(t, { live: { 100: "node launch.mjs pool", 200: "node watch.mjs run", 9: "node claude-runner.mjs" }, pulls: { 41: green() } });
  fix.b.processes = async () => table([9, 1, "node claude-runner.mjs"], [910, 9, "claude -p --output-format stream-json"], ...gateUnder(910, 920, 930));
  fix.b.heavyRuns = async () => [{ pid: 930, since: ago(160) }];
  const log = join(fix.lanesDir, "watch", "fix-41-1.log");
  await touch(log, 0, hungLog());
  await hand(fix.lanesDir, 41, "increment_a", { fixing: { pid: 9 }, fixes: [{ at: at(200), pid: 9, log }] });
  assert.equal(await main(["--all"], fix.b), 0, fix.lines.join("\n"));
  assert.ok(fix.lines.some((line) => line.includes("PR #41 increment_a fix session 1") && line.includes("queued for the heavy-run lock since 2h40m ago")), fix.lines.join("\n"));
});

test("17.4 · a session whose run holds the heavy-run lock is judged from when it took it: no concern at 89 minutes, hung at 91, though another run of its own, listed before or after, is queued", async (t) => {
  const under = await silentLane(t, async () => [{ pid: 700, since: ago(160), heldAt: ago(89) }]);
  assert.equal(await main(["--all"], under.b), 0, under.lines.join("\n"));
  assert.ok(under.lines.some((line) => line.startsWith("session increment_a: running 3h20m")), under.lines.join("\n"));

  const over = await silentLane(t, async () => [{ pid: 700, since: ago(160), heldAt: ago(91) }]);
  assert.equal(await main([], over.b), 1, over.lines.join("\n"));
  assert.ok(concernsOf(over.lines)[0]?.startsWith(HUNG_A), over.lines.join("\n"));

  const queued = { pid: 700, since: ago(160) }, holding = { pid: 720, since: ago(150), heldAt: ago(91) };
  for (const runs of [[queued, holding], [holding, queued]]) {
    const both = await silentLane(t, async () => runs);
    both.b.processes = async () => table(engine(500, "increment_a"), ...gateUnder(500, 600, 700), ...gateUnder(500, 620, 720));
    assert.equal(await main([], both.b), 1, both.lines.join("\n"));
    assert.deepEqual(concernsOf(both.lines), [`${HUNG_A}, its log grown only by heartbeats: Bash: ${GATE}`]);
  }
});

test("17.4 · another session's run, or one of no session, queued for or holding the heavy-run lock excuses nothing", async (t) => {
  const { lines, b } = await silentLane(t, async () => [{ pid: 900, since: ago(160), heldAt: ago(5) }, { pid: 950, since: ago(150) }, { pid: 800, since: ago(140) }]);
  assert.equal(await main([], b), 1, lines.join("\n"));
  assert.equal(concernsOf(lines).length, 1, lines.join("\n"));
  assert.ok(concernsOf(lines)[0].startsWith(HUNG_A), lines.join("\n"));
});

test("17.4 · a heavy-run queue that cannot be read excuses nothing, and the hung concern says it was unread and why", async (t) => {
  const { lines, b } = await silentLane(t, async () => { throw new Error("connect ECONNREFUSED 127.0.0.1:5432\n    at TCPConnectWrap.afterConnect"); });
  assert.equal(await main([], b), 1, lines.join("\n"));
  const [concern] = concernsOf(lines);
  assert.ok(concern?.startsWith(HUNG_A) && concern.includes(`Bash: ${GATE}`), lines.join("\n"));
  assert.ok(concern.endsWith(" (the heavy-run queue could not be read: connect ECONNREFUSED 127.0.0.1:5432)"), concern);
});

test("17.4 · with no queue handed in, pool health reads this machine's own heavy-run queue, so a run waiting there is a queued line and no concern", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "pool-health-queued-"));
  t.after(() => removeTemp(home));
  storytreeHomeOnTestLibrary(t, home);
  await queuedRuns(t, home, 1);
  const file = join(home, "agent-pool.json");
  await writeFile(file, JSON.stringify({ machine: "another-machine" }));
  const { lanesDir, lines, b } = await box(t, { lanes: ["increment_a"], status: [`${stamp(200)} start increment_a`] });
  b.processes = async () => table(engine(5_000_001, "increment_a"), ...gateUnder(5_000_001, 5_000_002, process.pid));
  await touch(join(lanesDir, "pool-increment_a-20261021T084000.log"), 0, hungLog());
  assert.equal(await main(["--all"], { ...b, env: { AGENT_POOL_CONFIG: file, STORYTREE_HOME: home } }), 0, lines.join("\n"));
  const queued = lines.find((line) => line.startsWith("session increment_a: running 3h20m, in one command for 2h42m, queued for the heavy-run lock since "));
  assert.ok(queued, lines.join("\n"));
  assert.match(queued, / since (\d+h)?\d+m ago: Bash: pnpm gate /);
});

test("17.3 · a fix session is read from all its own logs, its hand-over, reconnect, resume and fresh logs too, and never another session's", async (t) => {
  const prs = [41, 42, 43, 44, 45, 46];
  const { lanesDir, lines, b } = await box(t, {
    live: { 100: "node launch.mjs pool", 200: "node watch.mjs run", ...Object.fromEntries(prs.map((pr) => [pr - 30, "node claude-runner.mjs"])) },
    pulls: Object.fromEntries(prs.map((pr) => [pr, green()])) });
  b.processes = async () => table(...prs.map((pr) => [pr - 30, 1, "node claude-runner.mjs"]));
  b.heavyRuns = async () => [];
  const log = (name, minutes, text) => touch(join(lanesDir, "watch", name), minutes, text);
  for (const pr of prs) {
    await hand(lanesDir, pr, `increment_${pr}`, { fixing: { pid: pr - 30 }, fixes: [{ at: at(200), pid: pr - 30, log: join(lanesDir, "watch", `fix-${pr}-1.log`) }] });
    await log(`fix-${pr}-1.log`, 95);
  }
  await log("fix-41-1.claude.log", 2);
  await log("fix-42-1.reconnect.log", 2);
  await log("fix-43-1.resume.log", 2);
  await log("fix-44-1.fresh.log", 2);
  await log("fix-45-1.reconnect-2.log", 0, hungLog());
  await log("fix-46-10.log", 2);
  assert.equal(await main([], b), 1, lines.join("\n"));
  const concerns = concernsOf(lines);
  assert.equal(concerns.length, 2, lines.join("\n"));
  assert.ok(concerns[0].startsWith("concern: PR #45 increment_45 fix session 1 hung: running 3h20m, in one command for 2h42m") && concerns[0].endsWith(`: Bash: ${GATE}`), lines.join("\n"));
  assert.equal(concerns[1], "concern: PR #46 increment_46 fix session 1 stuck: running 3h20m, its log last grew 1h35m ago");
});

test("17.3 · a running fix session with no log of its engine yet, its runner waiting for room for 95 minutes, is a detail line and no concern", async (t) => {
  const { lanesDir, lines, b } = await box(t, { live: { 100: "node launch.mjs pool", 200: "node watch.mjs run", 9: "node claude-runner.mjs" }, pulls: { 41: green() } });
  b.processes = async () => table([9, 1, "node claude-runner.mjs"]);
  b.heavyRuns = async () => [];
  await touch(join(lanesDir, "watch", "fix-41-1.runner.log"), 95, `${at(95)} waiting for room to start an engine\n`);
  await hand(lanesDir, 41, "increment_a", { fixing: { pid: 9 }, fixes: [{ at: at(95), pid: 9, log: join(lanesDir, "watch", "fix-41-1.log") }] });
  assert.equal(await main(["--all"], b), 0, lines.join("\n"));
  assert.ok(lines.some((line) => !line.startsWith("hand-off") && line.includes("PR #41 increment_a fix session 1")), lines.join("\n"));
});

const CONTINUE = "You ended your turn while your work was unfinished: continue. You left no report and pushed no branch for your increment.";
const resumed = (pid, session) => [pid, 1, `claude -p ${CONTINUE} --resume ${session} --permission-mode bypassPermissions --output-format stream-json --verbose`];
const inSession = (session, lines) => lines.map((line) => ({ ...line, session_id: session }));

test("17.4 · a resumed lane's engine, briefed only to continue its session, has its waiting run matched by the session id its heartbeats carry, and no other resumed session's", async (t) => {
  const [mine, other] = ["b13d6fae-b737-4f1f-8e4c-8cb07eb31df3", "0f7a2c19-5d3e-4b8a-9c11-2e6f4a1d7b90"];
  const { lanesDir, lines, b } = await box(t, { status: [`${stamp(200)} start increment_a`, `${stamp(200)} start increment_b`] });
  b.processes = async () => table(resumed(500, mine), ...gateUnder(500, 600, 700), resumed(501, other));
  b.heavyRuns = async () => [{ pid: 700, since: ago(160) }];
  for (const [id, session] of [["increment_a", mine], ["increment_b", other]]) {
    await touch(join(lanesDir, `pool-${id}-20261021T084000.log`), 170);
    await touch(join(lanesDir, `pool-${id}-20261021T084000.reconnect.log`), 0, ndjson(inSession(session, gateCall(162)), inSession(session, beats("toolu_1", "Bash", 162))));
  }
  assert.equal(await main(["--all"], b), 1, lines.join("\n"));
  assert.ok(lines.includes(`session increment_a: running 3h20m, in one command for 2h42m, queued for the heavy-run lock since 2h40m ago: Bash: ${GATE}`), lines.join("\n"));
  const concerns = concernsOf(lines);
  assert.equal(concerns.length, 1, lines.join("\n"));
  assert.ok(concerns[0].startsWith("concern: increment_b hung: running 3h20m, in one command for 2h42m"), concerns[0]);
});

test("17.2 · the command is read from the session's most recently modified log: a side file grown later does not hide it, and an earlier run's heartbeats name none", async (t) => {
  const side = await silentLane(t, async () => []);
  await touch(join(side.lanesDir, "pool-increment_a-gate.log"), 100, "PASS typecheck\n");
  assert.equal(await main([], side.b), 1, side.lines.join("\n"));
  assert.ok(concernsOf(side.lines)[0]?.startsWith(HUNG_A) && concernsOf(side.lines)[0].endsWith(`: Bash: ${GATE}`), side.lines.join("\n"));

  const earlier = await box(t, { lanes: ["increment_a"], status: [`${stamp(200)} start increment_a`] });
  await touch(join(earlier.lanesDir, "pool-increment_a-20261021T040000.log"), 300, ndjson(gateCall(400), beats("toolu_1", "Bash", 400).slice(0, 200)));
  await touch(join(earlier.lanesDir, "pool-increment_a-20261021T084000.log"), 95, ndjson(result("toolu_9", 95)));
  assert.equal(await main([], earlier.b), 1, earlier.lines.join("\n"));
  assert.deepEqual(concernsOf(earlier.lines), ["concern: increment_a stuck: running 3h20m, its log last grew 1h35m ago"]);

  const unlogged = await box(t, { lanes: ["increment_a"], status: [`${stamp(95)} start increment_a`] });
  unlogged.b.processes = async () => table(engine(500, "increment_a"));
  unlogged.b.heavyRuns = async () => [];
  await touch(join(unlogged.lanesDir, "pool-increment_a-20261021T040000.log"), 300, ndjson(gateCall(700), beats("toolu_1", "Bash", 700).slice(0, 800)));
  assert.equal(await main([], unlogged.b), 1, unlogged.lines.join("\n"));
  assert.deepEqual(concernsOf(unlogged.lines), ["concern: increment_a stuck: running 1h35m, its log last grew 1h35m ago"]);
});

const LOG_A = "pool-increment_a-20261021T084000.log";

test("17.2 · a half-written last line of the log is skipped, and the session hung behind it is still named with its command", async (t) => {
  const { lanesDir, lines, b } = await silentLane(t, async () => []);
  await touch(join(lanesDir, LOG_A), 0, `${hungLog()}{"type":"tool_progress","tool_use_id":"toolu_1-heartbeat-324","tool_na`);
  assert.equal(await main([], b), 1, lines.join("\n"));
  assert.ok(concernsOf(lines)[0]?.startsWith(HUNG_A) && concernsOf(lines)[0].endsWith(`: Bash: ${GATE}`), lines.join("\n"));
});

test("17.2 · a command whose own call is not in the log is named by the tool its heartbeats give", async (t) => {
  const { lanesDir, lines, b } = await silentLane(t, async () => []);
  await touch(join(lanesDir, LOG_A), 0, ndjson(taskStarted("toolu_1", 162), beats("toolu_1", "Bash", 162)));
  assert.equal(await main([], b), 1, lines.join("\n"));
  assert.ok(concernsOf(lines)[0]?.startsWith(HUNG_A) && concernsOf(lines)[0].endsWith("its log grown only by heartbeats: Bash"), lines.join("\n"));
});

test("17.2 · heartbeats with no written_at are timed from the log's modified time", async (t) => {
  const { lanesDir, lines, b } = await silentLane(t, async () => []);
  await touch(join(lanesDir, LOG_A), 2, ndjson(gateCall(164), beats("toolu_1", "Bash", 162).map(({ written_at, ...beat }) => beat)));
  assert.equal(await main([], b), 1, lines.join("\n"));
  assert.ok(concernsOf(lines)[0]?.startsWith("concern: increment_a hung: running 3h20m, in one command for 2h44m"), lines.join("\n"));
});

test("17.5 · pool health's line for a hand-off reads by the watcher's replaced runs: a red only a replaced run holds reads pending, the newer run's own failure reads red naming the check, and a newer run of another workflow or event replaces nothing", { skip: process.platform === "win32" && "platform:posix: the fake gh is a bash script" }, async (t) => {
  const check = (name, workflow, runNumber, conclusion, event = "pull_request") => ({ __typename: "CheckRun", name, status: "COMPLETED", conclusion,
    detailsUrl: `https://github.com/storytree-ai/storytree/actions/runs/${80_175_000_000 + runNumber}/job/${80_175_000_000 + runNumber}${name.length}`,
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
  await writeFile(join(bin, "gh.mjs"), `import { askedGh } from ${JSON.stringify(new URL("./fixtures/asked-gh.mjs", import.meta.url).href)};
const args = process.argv.slice(2);
const answers = ${JSON.stringify(answers)};
process.stdout.write((await askedGh(answers[args.find((one) => one.startsWith("pr=")).slice(3)])(args)).stdout);
`);
  await writeFile(join(bin, "gh"), `#!/usr/bin/env bash
exec "${process.execPath}" "$(dirname "$0")/gh.mjs" "$@"
`);
  await chmod(join(bin, "gh"), 0o755);
  await mkdir(join(lanesDir, ".storytree"));
  await writeFile(join(lanesDir, ".storytree", "agent-pool.json"), JSON.stringify({ machineOnly: true }));
  for (const [pr, increment] of [[51, "increment_a"], [52, "increment_b"], [53, "increment_c"]]) await hand(lanesDir, pr, increment);
  await main(["--all"], { ...b, home: lanesDir, env: { HOME: lanesDir, PATH: [bin, "/usr/bin", "/bin"].join(delimiter) } });
  assert.deepEqual(lines.filter((line) => /^(concern|hand-off)/.test(line)), [
    "hand-off PR #51 increment_a: handed 30m ago, pending, 0 fix sessions",
    "hand-off PR #52 increment_b: handed 30m ago, red (lint failed), 0 fix sessions",
    "hand-off PR #53 increment_c: handed 30m ago, red (capability list failed), 0 fix sessions",
  ], lines.join("\n"));
});

test("18.1 · a lag-box tick that failed, at any step, is a concern until a tick succeeds", async (t) => {
  const sick = await box(t, { lagBox: unit({ ActiveState: "failed", Result: "exit-code", InactiveEnterTimestamp: `@${(NOW - 7 * 60_000) / 1000}` }) });
  assert.equal(await main([], sick.b), 1);
  assert.deepEqual(sick.lines, ["concern: the lag box's last tick failed 7m ago (storytree-lag-box.service: exit-code); journalctl --user -u storytree-lag-box.service names the step"]);

  const well = await box(t);
  assert.equal(await main(["--all"], well.b), 0);
  assert.ok(well.lines.includes("lag box: last tick ended 5m ago (success)"), well.lines.join("\n"));

  const untimed = await box(t, { lagBox: unit({ ActiveState: "failed", Result: "exit-code", InactiveEnterTimestamp: "" }) });
  assert.equal(await main([], untimed.b), 1);
  assert.deepEqual(untimed.lines, ["concern: the lag box's last tick failed (storytree-lag-box.service: exit-code); journalctl --user -u storytree-lag-box.service names the step"]);

  const none = await box(t, { lagBox: unit({ LoadState: "not-found", ActiveState: "inactive", Result: "success", InactiveEnterTimestamp: "" }) });
  assert.equal(await main(["--all"], none.b), 0);
  assert.ok(!none.lines.some((line) => line.includes("lag box")), none.lines.join("\n"));
  const unread = await box(t, { lagBox: "" });
  assert.equal(await main(["--all"], unread.b), 0);
  assert.ok(!unread.lines.some((line) => line.includes("lag box")), unread.lines.join("\n"));
});

test("18.2 · a lag window that ended NOT RUN is a concern naming its age and reason, exit 1, though its tick succeeded or one is active, until a window measures; a failed tick keeps 18.1's one concern", async (t) => {
  let asked = 0;
  const window = (state, reason) => async () => ((asked += 1), { state, reason, ended: ago(200).toISOString() });
  const notRun = window("not-run", "no quiet box: 1 headless agent engine running: pid 4141");
  const concern = "concern: the lag box's last window ended NOT RUN 3h20m ago: no quiet box: 1 headless agent engine running: pid 4141";

  const ended = await box(t, { lagWindow: notRun });
  assert.equal(await main([], ended.b), 1, ended.lines.join("\n"));
  assert.deepEqual(ended.lines, [concern]);
  ended.lines.length = 0;
  assert.equal(await main(["--all"], ended.b), 1);
  assert.ok(ended.lines.includes(concern) && ended.lines.includes("lag box: last tick ended 5m ago (success)"), ended.lines.join("\n"));

  const going = await box(t, { lagWindow: notRun, lagBox: unit({ ActiveState: "activating", Result: "success", InactiveEnterTimestamp: "" }) });
  assert.equal(await main([], going.b), 1, going.lines.join("\n"));
  assert.deepEqual(going.lines, [concern]);

  for (const lagWindow of [window("done", "took 40 min"), async () => undefined]) {
    const clear = await box(t, { lagWindow });
    assert.equal(await main(["--all"], clear.b), 0, clear.lines.join("\n"));
    assert.ok(!clear.lines.some((line) => line.includes("last window")), clear.lines.join("\n"));
  }

  asked = 0;
  const failed = await box(t, { lagWindow: notRun, lagBox: unit({ ActiveState: "failed", Result: "exit-code", InactiveEnterTimestamp: `@${(NOW - 7 * 60_000) / 1000}` }) });
  assert.equal(await main([], failed.b), 1);
  assert.deepEqual(failed.lines, ["concern: the lag box's last tick failed 7m ago (storytree-lag-box.service: exit-code); journalctl --user -u storytree-lag-box.service names the step"]);
  const none = await box(t, { lagWindow: notRun, lagBox: unit({ LoadState: "not-found", ActiveState: "inactive", Result: "success", InactiveEnterTimestamp: "" }) });
  assert.equal(await main([], none.b), 0, none.lines.join("\n"));
  assert.equal(asked, 0, "the history is asked only where the unit is loaded and its tick did not fail");
});

test("18.2 · a lag box history that cannot be read is a detail line under --all saying why, never a concern", async (t) => {
  const unread = await box(t, { lagWindow: async () => ({ unread: "connect ECONNREFUSED 127.0.0.1:5432" }) });
  const line = "lag box: its last window could not be read (connect ECONNREFUSED 127.0.0.1:5432)";
  assert.equal(await main(["--all"], unread.b), 0, unread.lines.join("\n"));
  assert.ok(unread.lines.includes(line), unread.lines.join("\n"));
  assert.ok(!unread.lines.some((said) => said.startsWith("concern: ")), unread.lines.join("\n"));
  unread.lines.length = 0;
  assert.equal(await main([], unread.b), 0);
  assert.ok(!unread.lines.some((said) => said.includes("lag box")), unread.lines.join("\n"));
});

test("18.2 · with no reading handed in, pool health runs lag-box.mjs last-window in the pool's checkout: a null answer is nothing, a NOT RUN answer is the concern, and a run that fails is the unread line with its first line and exit 0", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "pool-health-window-"));
  t.after(() => removeTemp(home));
  const checkout = join(home, "checkout");
  const config = join(home, "agent-pool.json");
  await writeFile(config, JSON.stringify({ checkout }));
  const { lines, b } = await box(t);
  delete b.lagWindow;
  const asked = [];
  const read = async (answer) => {
    lines.length = 0;
    const exec = async (file, args, options) => {
      asked.push({ file, args: [...args.slice(0, -2), basename(args.at(-2)), args.at(-1)], cwd: options.cwd });
      return answer();
    };
    const code = await main(["--all"], { ...b, home, env: { AGENT_POOL_CONFIG: config, STORYTREE_HOME: home }, exec });
    return { code, said: lines.filter((line) => line.startsWith("concern: ") || line.includes("last window")) };
  };

  assert.deepEqual(await read(() => ({ stdout: "null\n" })), { code: 0, said: [] }, "no run yet");
  assert.deepEqual(asked, [{ file: process.execPath, args: ["--import", "tsx", "lag-box.mjs", "last-window"], cwd: checkout }]);
  const notRun = `${JSON.stringify({ state: "not-run", reason: "no quiet box: a test's lane", ended: ago(200).toISOString() })}\n`;
  assert.deepEqual(await read(() => ({ stdout: notRun })), { code: 1, said: ["concern: the lag box's last window ended NOT RUN 3h20m ago: no quiet box: a test's lane"] });
  assert.deepEqual(await read(() => { throw Object.assign(new Error("Command failed"), { killed: false, stderr: "could not reach the library\n    at connect\n" }); }),
    { code: 0, said: ["lag box: its last window could not be read (could not reach the library)"] });
});

test("18.2 · a lag box history that gives no answer in 20 seconds is given up on: the unread line under --all says so, exit 0 and no concern", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "pool-health-silent-"));
  t.after(() => removeTemp(home));
  const config = join(home, "agent-pool.json");
  await writeFile(config, "{}");
  const { lines, b } = await box(t);
  delete b.lagWindow;
  const asked = [];
  const exec = async (file, args, options) => {
    asked.push({ verb: args.at(-1), timeout: options.timeout });
    throw Object.assign(new Error(`Command failed: ${file} ${args.join(" ")}`), { killed: true, signal: "SIGTERM", code: null, stdout: "", stderr: "(node:4141) ExperimentalWarning: said before the child was killed\n" });
  };

  const code = await main(["--all"], { ...b, home, env: { AGENT_POOL_CONFIG: config, STORYTREE_HOME: home }, exec });

  assert.equal(code, 0, lines.join("\n"));
  assert.deepEqual(asked, [{ verb: "last-window", timeout: 20_000 }], lines.join("\n"));
  assert.deepEqual(lines.filter((line) => line.startsWith("concern: ") || line.includes("last window")), ["lag box: its last window could not be read (no answer within 20 s)"]);
});

const MIDNIGHT = Date.parse("2026-10-21T00:00:00Z");
const LANE_TOKEN = "the lanes' Claude token";
const ACCESS_TOKEN = "the Cloudflare Access service token";
const GH_TOKEN = "the owner's gh token";

test("21.1 · a box credential 30 days or fewer from its end date is a concern naming it, that date and the days left, one past it a concern saying it lapsed, and main exits 1", async (t) => {
  const { lines, b } = await box(t, { now: MIDNIGHT, credentialEnds: [
    { key: "laneToken", name: LANE_TOKEN, end: "2026-11-20" },
    { key: "cloudflareAccess", name: ACCESS_TOKEN, end: "2026-10-31" },
    { key: "gh", name: GH_TOKEN, end: "2026-10-01" },
  ] });
  assert.equal(await main([], b), 1);
  const concerns = lines.filter((line) => line.startsWith("concern: "));
  assert.equal(concerns.length, 3, lines.join("\n"));
  const about = (name) => concerns.find((line) => line.includes(name)) ?? `no concern names ${name}`;
  assert.match(about(LANE_TOKEN), /2026-11-20/);
  assert.match(about(LANE_TOKEN), /\b30 days\b/);
  assert.doesNotMatch(about(LANE_TOKEN), /lapsed/);
  assert.match(about(ACCESS_TOKEN), /2026-10-31/);
  assert.match(about(ACCESS_TOKEN), /\b10 days\b/);
  assert.doesNotMatch(about(ACCESS_TOKEN), /lapsed/);
  assert.match(about(GH_TOKEN), /2026-10-01/);
  assert.match(about(GH_TOKEN), /lapsed/);
});

test("21.1 · a box credential more than 30 days from its end date is no concern, only a detail line under --all naming it and its end date", async (t) => {
  const ends = [{ key: "laneToken", name: LANE_TOKEN, end: "2026-11-21" }, { key: "gh", name: GH_TOKEN, end: "2027-11-01" }];
  const quiet = await box(t, { now: MIDNIGHT, credentialEnds: ends });
  assert.equal(await main([], quiet.b), 0);
  assert.equal(quiet.lines.length, 1, quiet.lines.join("\n"));
  assert.match(quiet.lines[0], /^pool healthy: /);

  const all = await box(t, { now: MIDNIGHT, credentialEnds: ends });
  assert.equal(await main(["--all"], all.b), 0);
  assert.ok(all.lines.every((line) => !line.startsWith("concern")), all.lines.join("\n"));
  assert.ok(all.lines.some((line) => line.includes(LANE_TOKEN) && line.includes("2026-11-21")), all.lines.join("\n"));
  assert.ok(all.lines.some((line) => line.includes(GH_TOKEN) && line.includes("2027-11-01")), all.lines.join("\n"));
});

test("21.2 · a box credential whose end date is unknown is a concern naming it as unknown and where to record it, and main exits 1", async (t) => {
  const { lines, b } = await box(t, { credentialEnds: [{ key: "cloudflareAccess", name: ACCESS_TOKEN, end: undefined }] });
  assert.equal(await main([], b), 1);
  const concerns = lines.filter((line) => line.startsWith("concern: "));
  assert.equal(concerns.length, 1, lines.join("\n"));
  assert.match(concerns[0], new RegExp(ACCESS_TOKEN));
  assert.match(concerns[0], /unknown/);
  assert.match(concerns[0], /credentialEnds/);
});

function ghNeverRun() {
  const calls = [];
  const gh = async (args, env) => {
    calls.push({ args, env });
    throw new Error(`gh ${args.join(" ")} was run`);
  };
  return { gh, calls };
}

test("21.2 · the lanes' Claude token's and the Cloudflare Access token's end dates are read from the record, as unknown when it gives none, no gh token is named, though the record holds a gh date, and gh is never run", async () => {
  for (const [record, ends] of [
    [{ laneToken: "2027-09-30", cloudflareAccess: "2027-10-20", gh: "2027-11-01" }, [["laneToken", "2027-09-30"], ["cloudflareAccess", "2027-10-20"]]],
    [{ gh: "2027-11-01" }, [["laneToken", undefined], ["cloudflareAccess", undefined]]],
    [{}, [["laneToken", undefined], ["cloudflareAccess", undefined]]],
    [undefined, [["laneToken", undefined], ["cloudflareAccess", undefined]]],
  ]) {
    const { gh, calls } = ghNeverRun();
    const read = await health.credentialEnds({ record, gh });
    assert.deepEqual(read.map(({ key, end }) => [key, end]), ends, JSON.stringify(record));
    assert.match(read[0].name, /CLAUDE_CODE_OAUTH_TOKEN/);
    assert.match(read[1].name, /Cloudflare Access/);
    assert.deepEqual(calls, [], `${JSON.stringify(record)}: gh was run`);
  }
});

test("21.2 · a recorded end date that is not a YYYY-MM-DD date is named as unknown, a concern, never a detail line", async (t) => {
  const { lines, b } = await box(t, { now: MIDNIGHT, credentialEnds: [
    { key: "laneToken", name: LANE_TOKEN, end: "soon" },
    { key: "cloudflareAccess", name: ACCESS_TOKEN, end: "2027-13-45" },
  ] });
  assert.equal(await main(["--all"], b), 1);
  const concerns = lines.filter((line) => line.startsWith("concern: "));
  assert.equal(concerns.length, 2, lines.join("\n"));
  for (const name of [LANE_TOKEN, ACCESS_TOKEN]) {
    const concern = concerns.find((line) => line.includes(name)) ?? `no concern names ${name}`;
    assert.match(concern, /unknown/);
    assert.match(concern, /credentialEnds/);
  }
  assert.ok(lines.every((line) => line.startsWith("concern: ") || !(line.includes(LANE_TOKEN) || line.includes(ACCESS_TOKEN))), lines.join("\n"));
});

test("21.2 · on the box, pool health reads the machine file's credentialEnds record and runs no gh to name a gh token, whoever gh is signed in as", { skip: process.platform === "win32" && "platform:posix: the fake gh is a bash script, as the Mint box's gh is called" }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "pool-health-home-"));
  t.after(() => removeTemp(home));
  await mkdir(join(home, ".storytree"));
  await writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify({ credentialEnds: { laneToken: "2026-11-05", cloudflareAccess: "2027-10-20", gh: "2026-11-10" } }));
  await mkdir(join(home, "bin"));
  const ran = join(home, "gh-ran.txt");
  await writeFile(join(home, "bin", "gh"), `#!/usr/bin/env bash
echo "$*" >> ${JSON.stringify(ran)}
if [ "$*" = "auth token" ]; then echo "gho_login"; exit 0; fi
if [ "$*" = "api -i user" ]; then printf 'HTTP/2.0 200 OK\\r\\nGithub-Authentication-Token-Expiration: 2026-11-10 00:26:43 UTC\\r\\n\\r\\n{"login":"mick"}\\n'; exit 0; fi
echo "gh: not faked: $*" >&2; exit 1
`);
  await chmod(join(home, "bin", "gh"), 0o755);
  const saved = { PATH: process.env.PATH };
  t.after(() => { process.env.PATH = saved.PATH; });
  process.env.PATH = [join(home, "bin"), saved.PATH].join(delimiter);

  const { lines, b } = await box(t);
  delete b.credentialEnds;
  assert.equal(await main(["--all"], { ...b, home, env: {} }), 1);
  assert.deepEqual(lines.filter((line) => line.startsWith("concern: ")), [
    "concern: the lanes' Claude token (CLAUDE_CODE_OAUTH_TOKEN) ends on 2026-11-05, in 15 days",
  ], lines.join("\n"));
  assert.deepEqual(lines.filter((line) => line.startsWith("credential ")), [
    "credential the Cloudflare Access service token for cloud sessions: ends on 2027-10-20",
  ], lines.join("\n"));
  assert.ok(lines.every((line) => !/\bgh\b/.test(line)), lines.join("\n"));
  await assert.rejects(readFile(ran, "utf8"), { code: "ENOENT" }, "gh was run");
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

test("20.5 · from a plain shell whose PATH lacks the gh wrapper and whose gh holds no login, a shared pool's hand-off is read on GitHub with the App's installation token and reads as a hand-off line, not a concern", { skip: process.platform !== "linux" && "platform:linux: box/gh/gh is the Mint box's bash script" }, async (t) => {
  const token = ["ghs", "20dot5AppInstallati0nT0ken0000000000"].join("_");
  const home = await appHome(t, { cache: { token, expiresAt: new Date(Date.now() + 50 * 60_000).toISOString() } });
  await writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify({ machineOnly: false }));
  const bin = join(home, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "gh"), `#!/usr/bin/env bash
if [ "\${GH_TOKEN-}" = ${JSON.stringify(token)} ] && [ "$1 $2" = "api graphql" ] && printf '%s\\n' "$@" | grep -qx 'pr=51'; then
  printf '%s\\n' ${JSON.stringify(JSON.stringify({ data: { repository: { pullRequest: green() } } }))}
  exit 0
fi
echo "To get started with GitHub CLI, please run:  gh auth login" >&2
exit 4
`);
  await chmod(join(bin, "gh"), 0o755);
  const plain = { HOME: home, PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter) };
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME, GH_TOKEN: process.env.GH_TOKEN };
  t.after(() => { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  Object.assign(process.env, plain);
  delete process.env.GH_TOKEN;

  const { lanesDir, lines, b } = await box(t);
  delete b.pull;
  await hand(lanesDir, 51, "increment_a");
  assert.equal(await main(["--all"], { ...b, home, env: plain }), 0, lines.join("\n"));
  assert.ok(!lines.some((line) => line.includes("could not read it on GitHub")), lines.join("\n"));
  assert.ok(lines.includes("hand-off PR #51 increment_a: handed 30m ago, pending, 0 fix sessions"), lines.join("\n"));
});

test("28.2 · while the pool is stopped because the library cannot be reached, pool health reports it as a concern, saying since when and why", async (t) => {
  const clear = await box(t);
  assert.equal(await main([], clear.b), 0);
  assert.doesNotMatch(clear.lines.join("\n"), /library cannot be reached/, "with no marker there is no such concern");

  const stopped = await box(t);
  await touch(join(stopped.lanesDir, "pool-library-unreachable"), 40, "connect ECONNREFUSED 127.0.0.1:5432\n");
  assert.equal(await main([], stopped.b), 1);
  assert.deepEqual(stopped.lines.filter((line) => line.startsWith("concern: ")), [
    "concern: pool is stopped: the library cannot be reached, since 2026-10-21T11:20:00.000Z (40m ago): connect ECONNREFUSED 127.0.0.1:5432",
  ]);
});

test("28.2 · an unreadable library-outage marker still reports the pool stopped with its marker time and no invented reason", async (t) => {
  const stopped = await box(t);
  const marker = join(stopped.lanesDir, "pool-library-unreachable");
  await mkdir(marker);
  await utimes(marker, ago(40), ago(40));
  assert.equal(await main([], stopped.b), 1);
  assert.deepEqual(stopped.lines.filter((line) => line.startsWith("concern: ")), [
    "concern: pool is stopped: the library cannot be reached, since 2026-10-21T11:20:00.000Z (40m ago): ",
  ]);
});

const INCREMENT = "increment_aaaaaaaaaaaa";

const healthOf = async (made, args = ["--all"]) => {
  made.lines.length = 0;
  const code = await main(args, made.b);
  return { code, lines: [...made.lines], concerns: made.lines.filter((line) => line.startsWith("concern: ")) };
};

const sinceMinutes = (minutes) => new RegExp(`${ago(minutes).toISOString().slice(0, 19)}|\\b${minutes}m\\b`);

test("37.5 · with no key pool health says so under --all and in the healthy summary, never a concern; a look that fails or leaves a report unrecorded is a concern saying since when, which and why, until a look leaves none", async (t) => {
  const made = await box(t);
  const file = join(made.lanesDir, "pool-cloud.json");
  await writeFile(file, ledgerOf([INCREMENT]).text);
  const key = await writeKey(made.lanesDir);
  const library = standInLibrary({ [INCREMENT]: "The steps." });
  const stand = google({ [objectName(INCREMENT)]: uploaded(INCREMENT) });
  let at = NOW - 40 * 60_000;
  const clock = () => at;

  await look(collector({ stand, library, key: join(made.lanesDir, "absent.json"), file, clock }));
  const keyless = await healthOf(made);
  assert.equal(keyless.lines.filter((line) => /report/i.test(line) && /\bkey\b/i.test(line)).length, 1, keyless.lines.join("\n"));
  assert.deepEqual([keyless.code, keyless.concerns], [0, []]);
  const summary = await healthOf(made, []);
  assert.equal(summary.lines.length, 1);
  assert.match(summary.lines[0], /^pool healthy: .*report/i);
  assert.match(summary.lines[0], /\bkey\b/i);
  assert.equal(summary.code, 0);

  const cloud = collector({ stand, library, key, file, clock });
  at = NOW - 30 * 60_000;
  stand.broken = (request) => (request.kind === "sign-in" ? [401, { error: "invalid_grant" }] : undefined);
  await look(cloud);
  const unsigned = await healthOf(made);
  assert.equal(unsigned.concerns.length, 1, unsigned.lines.join("\n"));
  assert.match(unsigned.concerns[0], /401/);
  assert.match(unsigned.concerns[0], sinceMinutes(30));
  assert.equal(unsigned.code, 1);

  at = NOW - 20 * 60_000;
  stand.broken = () => undefined;
  library.broken = () => new Error("connection reset");
  await look(cloud);
  const stuck = await healthOf(made);
  assert.equal(stuck.concerns.length, 1, stuck.lines.join("\n"));
  assert.ok(stuck.concerns[0].includes(UUID), `which report: ${stuck.concerns[0]}`);
  assert.match(stuck.concerns[0], /connection reset/);
  assert.match(stuck.concerns[0], sinceMinutes(30), "since the first look of the spell");
  assert.equal(stuck.code, 1);

  at = NOW - 10 * 60_000;
  library.broken = () => undefined;
  await look(cloud);
  const cleared = await healthOf(made);
  assert.deepEqual([cleared.code, cleared.concerns], [0, []]);
  assert.ok(cleared.lines.some((line) => /\b1\b\D{0,30}recorded|recorded\D{0,10}\b1\b/i.test(line)), cleared.lines.join("\n"));

  at = NOW - 4 * 60_000;
  stand.broken = (request) => (request.kind === "list" ? [503, "Service Unavailable"] : undefined);
  await look(cloud);
  const again = await healthOf(made);
  assert.equal(again.concerns.length, 1, again.lines.join("\n"));
  assert.match(again.concerns[0], sinceMinutes(4), "a new spell counts from its own first look");
});

test("37.5 · a working collector's reports recorded and refused are counted under --all with no concern, and a pool that never looked says nothing", async (t) => {
  const counted = await box(t);
  const recorded = { recorded: ago(60).toISOString() };
  await writeFile(join(counted.lanesDir, "pool-cloud.json"), JSON.stringify({ lanes: [], fireErrors: 0, reports: { state: "working", objects: { a: recorded, b: recorded, c: recorded, d: { refused: "too large" }, e: { refused: "never fired" } } } }));
  const working = await healthOf(counted);
  const line = working.lines.find((one) => /report/i.test(one)) ?? "";
  assert.match(line, /\b3\b\D{0,30}recorded|recorded\D{0,10}\b3\b/i, working.lines.join("\n"));
  assert.match(line, /\b2\b\D{0,30}refused|refused\D{0,10}\b2\b/i);
  assert.deepEqual([working.code, working.concerns], [0, []]);

  const bare = await box(t);
  const never = await box(t);
  await writeFile(join(never.lanesDir, "pool-cloud.json"), JSON.stringify({ lanes: [], fireErrors: 0 }));
  for (const args of [["--all"], []]) assert.deepEqual((await healthOf(never, args)).lines, (await healthOf(bare, args)).lines);
});
