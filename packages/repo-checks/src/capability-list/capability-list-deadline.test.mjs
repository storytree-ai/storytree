import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp, waitUntil } from "@storytree/test-waits";

import * as capabilityList from "./capability-list.mjs";
import { cloudBranch } from "./testing/fixtures.mjs";
import { RETAKEN, WHOLE_TAKEN } from "../testing/review-ledger.mjs";

function temporary(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "capability-list-deadline-"));
  t.after(() => removeTemp(dir));
  return dir;
}

function repo(t) {
  const root = temporary(t);
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  return root;
}

function inCi(t, name, payload) {
  const file = path.join(temporary(t), "event.json");
  writeFileSync(file, JSON.stringify(payload));
  return { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: file };
}

const branchOf = (increment) => `claude/increment-${increment.slice("increment_".length)}-abc123`;
const queued = (t, increment) => inCi(t, "merge_group", { merge_group: { head_commit: { message: `Merge pull request #1 from storytree-ai/${branchOf(increment)}` } } });
const pullRequest = (t, increment) => ({ ...inCi(t, "pull_request", { pull_request: { user: { login: "a-person" } } }), GITHUB_HEAD_REF: branchOf(increment) });
const textOf = (lines) => lines.join("\n");

async function stallingLibrary(t, url, stalls = Infinity, onStalledQuery) {
  const upstream = new URL(url);
  const sockets = new Set();
  let accepted = 0;
  const proxy = net.createServer((client) => {
    accepted += 1;
    const server = net.connect(Number(upstream.port), upstream.hostname);
    for (const socket of [client, server]) {
      sockets.add(socket);
      socket.on("error", () => {});
    }
    client.pipe(server);
    client.on("close", () => server.destroy());
    if (accepted > stalls) {
      server.pipe(client);
      return;
    }
    let opened = false;
    let pending = Buffer.alloc(0);
    let told = false;
    client.on("data", () => {
      if (!opened || told) return;
      told = true;
      onStalledQuery?.();
    });
    server.on("data", (chunk) => {
      if (opened) return;
      pending = Buffer.concat([pending, chunk]);
      let at = 0;
      while (!opened && pending.length >= at + 5 && pending.length >= at + 1 + pending.readUInt32BE(at + 1)) {
        opened = pending[at] === "Z".charCodeAt(0);
        at += 1 + pending.readUInt32BE(at + 1);
      }
      client.write(pending.subarray(0, at));
      pending = pending.subarray(at);
    });
  });
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    proxy.close();
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const address = new URL(url);
  address.password = "";
  address.hostname = "127.0.0.1";
  address.port = String(proxy.address().port);
  return { address: address.href, password: decodeURIComponent(upstream.password), connections: () => accepted };
}

async function runQueuedCheck(t, { stalls, settings = {}, firstDeadlinePassesOnStall = false } = {}) {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run these tests through `pnpm test`, which starts a local Postgres");
  let child;
  const library = await stallingLibrary(t, url, stalls, firstDeadlinePassesOnStall ? () => child.send("the first read stalled") : undefined);
  const home = temporary(t);
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ library: { location: "postgres", address: library.address }, ...settings }));

  const script = fileURLToPath(new URL("../door/capability-list.mjs", import.meta.url));
  const clock = firstDeadlinePassesOnStall
    ? { imports: ["--import", new URL("./testing/held-deadline.mjs", import.meta.url).href], channel: ["ipc"], deadlineMs: "987654" }
    : { imports: [], channel: [], deadlineMs: "5000" };
  child = spawn(process.execPath, ["--import", "tsx", ...clock.imports, script], {
    cwd: path.resolve(path.dirname(script), "../../../.."),
    stdio: ["ignore", "pipe", "pipe", ...clock.channel],
    env: {
      ...process.env,
      ...queued(t, RETAKEN),
      GITHUB_HEAD_REF: branchOf(RETAKEN),
      STORYTREE_HOME: home,
      PGPASSWORD: library.password,
      STORYTREE_CAPABILITY_LIST_DEADLINE_MS: clock.deadlineMs,
    },
  });
  t.after(() => child.kill("SIGKILL"));
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  let ended;
  child.on("close", (code, signal) => (ended = { code, signal }));
  await waitUntil(() => ended, 30_000, "the check to exit by itself once its library stopped answering");
  return { ...ended, stdout, stderr, connections: library.connections() };
}

const QUEUE_NOT_CHECKED = "not checked: the capability list is checked on the pull request, not in the merge queue";

test("4.52 · run as a script against a library that accepts each connection and then stops answering, the check reaches it twice and exits 1 by itself once both reads pass the deadline STORYTREE_CAPABILITY_LIST_DEADLINE_MS shortens, with one line on stderr saying the library stopped answering, could not be reached and the branch was not judged", async (t) => {
  const { code, signal, stderr, connections } = await runQueuedCheck(t);

  assert.deepEqual({ code, signal }, { code: 1, signal: null }, stderr);
  assert.equal(stderr.trimEnd().split("\n").length, 1, stderr);
  assertStalledLine(stderr);
  assert.equal(connections, 2, "the library is reached twice, no more");
});

test("4.53 · run as a script against a library whose first connection stops answering and whose second answers that it holds no such project, the check prints that second answer's lines and exits 1 by itself, though the first connection is still open, with nothing saying the library stopped answering", async (t) => {
  const experiment = `t-${randomBytes(4).toString("hex")}`;
  const ran = await runQueuedCheck(t, { stalls: 1, firstDeadlinePassesOnStall: true, settings: { experiment: { name: experiment, arm: "map-off" } } });

  assert.deepEqual(ran, {
    code: 1,
    signal: null,
    stdout: `${QUEUE_NOT_CHECKED}\n`,
    stderr: `The app's library has no project "x-${experiment}-map-off". Restore it from a snapshot with \`pnpm library:restore\`.\n`,
    connections: 2,
  });
});

function assertStalledLine(line) {
  assert.match(line, /stopped answering/i);
  assert.match(line, /could not be reached/i);
  assert.match(line, /not judged/i);
}

const turn = () => new Promise((resolve) => setImmediate(resolve));

function checkStallingFirst(t, env, later) {
  const root = repo(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const run = { asked: 0, answer: undefined };
  const reach = () => {
    run.asked += 1;
    return run.asked === 1 ? new Promise(() => {}) : later();
  };
  capabilityList.checkBranch({ root, env, reach, changedFiles: () => [] }).then((result) => (run.answer = result));
  return run;
}

async function passFirstDeadline(t, run) {
  await turn();
  assert.equal(run.asked, 1, "the library was asked");

  t.mock.timers.tick(59_999);
  await turn();
  assert.equal(run.asked, 1, "the library was reached again before the first read had passed 60 seconds");
  assert.equal(run.answer, undefined, "the check gave up before 60 seconds");

  t.mock.timers.tick(1);
  await turn();
  assert.equal(run.asked, 2, "the library was not reached again once the first read passed 60 seconds");
}

async function assertGivesUpAfterTwoDeadlines(t, env) {
  const run = checkStallingFirst(t, env, () => new Promise(() => {}));
  await passFirstDeadline(t, run);
  assert.equal(run.answer, undefined, "the check gave up after one read");

  t.mock.timers.tick(59_999);
  await turn();
  assert.equal(run.answer, undefined, "the check gave the second read less than 60 seconds");

  t.mock.timers.tick(1);
  await turn();
  const { answer } = run;
  assert.ok(answer !== undefined, "the check is still waiting on the library after two reads of 60 seconds");
  assert.deepEqual({ code: answer.code, stalled: answer.stalled, errLines: answer.err.length }, { code: 1, stalled: true, errLines: 1 }, textOf(answer.err));
  assertStalledLine(answer.err[0]);
  assert.ok(!answer.err[0].includes("\n"), answer.err[0]);

  t.mock.timers.tick(60_000);
  await turn();
  assert.equal(run.asked, 2, "the library was reached more than twice");
}

async function assertJudgedBySecondAnswer(t, env, second, expected) {
  const run = checkStallingFirst(t, env, async () => second);
  await passFirstDeadline(t, run);
  assert.deepEqual(run.answer, expected);
}

test("4.52 · a pull request's check whose library never answers reaches it again at 60 seconds, is still waiting just before 120 seconds, and at 120 seconds answers code 1, stalled, with one line saying the library stopped answering, could not be reached and the branch was not judged", async (t) => {
  await assertGivesUpAfterTwoDeadlines(t, pullRequest(t, WHOLE_TAKEN));
});

test("4.52 · a merge queue check whose library never answers reaches it again at 60 seconds, is still waiting just before 120 seconds, and at 120 seconds answers code 1, stalled, with one line saying the library stopped answering, could not be reached and the branch was not judged", async (t) => {
  await assertGivesUpAfterTwoDeadlines(t, queued(t, RETAKEN));
});

test("4.53 · a merge queue check whose first read passes 60 seconds unanswered and whose second finds no finding standing answers code 0 with that verdict's lines and no error line, marked stalled so the script still ends", async (t) => {
  await assertJudgedBySecondAnswer(t, queued(t, RETAKEN), [], { code: 0, stalled: true, out: [QUEUE_NOT_CHECKED, `${RETAKEN} has no review finding standing`], err: [] });
});

test("4.53 · a merge queue check whose first read passes 60 seconds unanswered and whose second finds a finding standing fails with that finding, code 1, and no line saying the library stopped answering", async (t) => {
  await assertJudgedBySecondAnswer(t, queued(t, RETAKEN), ["finding 7 stands"], { code: 1, stalled: true, out: [QUEUE_NOT_CHECKED], err: [`${RETAKEN}'s review does not stand clear:\n  finding 7 stands`] });
});

test("4.53 · a pull request's check whose first read passes 60 seconds unanswered and whose second finds the branch clear answers code 0 with that verdict's lines and no error line, marked stalled so the script still ends", async (t) => {
  const clear = { unlisted: [], checked: 0, stale: [], staleTitles: [], review: [] };
  await assertJudgedBySecondAnswer(t, pullRequest(t, WHOLE_TAKEN), clear, {
    code: 0,
    stalled: true,
    out: [`every capability this branch changes (0 files placed) is on ${WHOLE_TAKEN}'s list`, `${WHOLE_TAKEN} has no review finding standing`],
    err: [],
  });
});

test("4.53 · a pull request's check whose first read passes 60 seconds unanswered and whose second finds no such increment fails saying so, code 1, and no line saying the library stopped answering", async (t) => {
  await assertJudgedBySecondAnswer(t, pullRequest(t, WHOLE_TAKEN), { missing: true }, {
    code: 1,
    stalled: true,
    out: [],
    err: [`This branch names ${WHOLE_TAKEN}, which is not an increment in the library.`],
  });
});

test("4.53 · a merge queue check whose first read passes 60 seconds unanswered and whose second answers undefined fails, code 1, with the not-checked line and no error line, marked stalled so the script still ends", async (t) => {
  await assertJudgedBySecondAnswer(t, queued(t, RETAKEN), undefined, { code: 1, stalled: true, out: [QUEUE_NOT_CHECKED], err: [] });
});

test("4.53 · a pull request's check whose first read passes 60 seconds unanswered and whose second answers undefined fails, code 1, with no lines of its own, marked stalled so the script still ends", async (t) => {
  await assertJudgedBySecondAnswer(t, pullRequest(t, WHOLE_TAKEN), undefined, { code: 1, stalled: true, out: [], err: [] });
});

async function assertReachedOnce(t, env, answer, expected) {
  const root = repo(t);
  let asked = 0;
  const reach = async () => {
    asked += 1;
    return answer;
  };
  const result = await capabilityList.checkBranch({ root, env, reach, changedFiles: () => [] });
  assert.deepEqual({ asked, result }, { asked: 1, result: expected });
}

test("4.53 · a merge queue check whose library answers the first time reaches it once and answers that verdict's lines, code 0, with no stalled mark", async (t) => {
  await assertReachedOnce(t, queued(t, RETAKEN), [], { code: 0, out: [QUEUE_NOT_CHECKED, `${RETAKEN} has no review finding standing`], err: [] });
});

test("4.53 · a pull request's check whose library answers the first time reaches it once and answers that verdict's lines, code 0, with no stalled mark", async (t) => {
  const clear = { unlisted: [], checked: 0, stale: [], staleTitles: [], review: [] };
  await assertReachedOnce(t, pullRequest(t, WHOLE_TAKEN), clear, {
    code: 0,
    out: [`every capability this branch changes (0 files placed) is on ${WHOLE_TAKEN}'s list`, `${WHOLE_TAKEN} has no review finding standing`],
    err: [],
  });
});

function ending(t, stop) {
  assert.equal(typeof capabilityList.endStalled, "function", "capability-list.mjs exports no endStalled(code, { stop, exit })");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const exits = [];
  capabilityList.endStalled(2, { stop, exit: (code) => exits.push(code) });
  return exits;
}

test("4.52 · a stalled check waits for the library it started to stop, then exits once with its code", async (t) => {
  let stopped;
  const exits = ending(t, () => new Promise((resolve) => (stopped = resolve)));
  await turn();
  assert.deepEqual(exits, [], "it exited before the library had stopped");
  stopped();
  await turn();
  assert.deepEqual(exits, [2]);
  t.mock.timers.tick(3_000);
  await turn();
  assert.deepEqual(exits, [2]);
});

test("4.52 · a stalled check whose library fails to stop still exits with its code", async (t) => {
  const exits = ending(t, () => Promise.reject(new Error("the server would not stop")));
  await turn();
  assert.deepEqual(exits, [2]);
});

test("4.52 · a stalled check whose library never finishes stopping is still waiting just before 3 seconds and exits with its code at 3 seconds", async (t) => {
  const exits = ending(t, () => new Promise(() => {}));
  await turn();
  t.mock.timers.tick(2_999);
  await turn();
  assert.deepEqual(exits, [], "it gave the stop less than 3 seconds");
  t.mock.timers.tick(1);
  await turn();
  assert.deepEqual(exits, [2]);
});

test("4.52 · a check whose library answers, or throws, before the deadline clears its 60 second timer", async (t) => {
  const set = t.mock.method(globalThis, "setTimeout");
  const cleared = t.mock.method(globalThis, "clearTimeout");
  const check = (reach) => capabilityList.checkBranch({ root: repo(t), env: queued(t, RETAKEN), reach });
  const assertCleared = (when) => {
    const deadlines = set.mock.calls.filter((call) => call.arguments[1] === 60_000).map((call) => call.result);
    const gone = new Set(cleared.mock.calls.map((call) => call.arguments[0]));
    assert.ok(deadlines.length > 0, `no 60 second timer was set ${when}`);
    assert.deepEqual(deadlines.filter((timer) => !gone.has(timer)).length, 0, `the 60 second timer is still running ${when}`);
    set.mock.resetCalls();
  };

  assert.equal((await check(async () => [])).code, 0);
  assertCleared("after the library answered");
  await assert.rejects(check(async () => { throw new Error("the read failed"); }), /the read failed/);
  assertCleared("after the library threw");
});

const NOT_ASKED = `branch ${cloudBranch} names no increment, and the library could not be asked which increment's claim is on it`;

test("4.1 outside CI, a cloud-named branch whose library never answers is still waiting just before 60 seconds, and at 60 seconds is not checked, code 0, saying the library could not be asked which increment's claim is on it", async (t) => {
  const root = repo(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let asked = 0;
  let answer;
  const reach = () => {
    asked += 1;
    return new Promise(() => {});
  };
  capabilityList.checkBranch({ root, env: { GITHUB_HEAD_REF: cloudBranch }, reach, changedFiles: () => [] }).then((result) => (answer = result));
  await turn();
  assert.equal(asked, 1, "the library was not asked which claim is on the branch");

  t.mock.timers.tick(59_999);
  await turn();
  assert.equal(answer, undefined, "the check gave up before 60 seconds");

  t.mock.timers.tick(1);
  await turn();
  assert.ok(answer !== undefined, "the check is still waiting on the library after 60 seconds");
  assert.deepEqual({ code: answer.code, out: answer.out, err: answer.err }, { code: 0, out: [`not checked: ${NOT_ASKED}`], err: [] });
});

test("4.1 run as a script outside CI against a library that stops answering, the check and its --when each exit 0 by themselves on the deadline, saying the library could not be asked which increment's claim is on the branch", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run these tests through `pnpm test`, which starts a local Postgres");
  const library = await stallingLibrary(t, url);
  const home = temporary(t);
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ library: { location: "postgres", address: library.address } }));
  const script = fileURLToPath(new URL("../door/capability-list.mjs", import.meta.url));

  const run = async (args) => {
    const child = spawn(process.execPath, ["--import", "tsx", script, ...args], {
      cwd: path.resolve(path.dirname(script), "../../../.."),
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        GITHUB_ACTIONS: "",
        GITHUB_EVENT_NAME: "",
        GITHUB_EVENT_PATH: "",
        GITHUB_HEAD_REF: cloudBranch,
        STORYTREE_HOME: home,
        PGPASSWORD: library.password,
        STORYTREE_CAPABILITY_LIST_DEADLINE_MS: "5000",
      },
    });
    t.after(() => child.kill("SIGKILL"));
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
    let ended;
    child.on("close", (code, signal) => (ended = { code, signal }));
    await waitUntil(() => ended, 30_000, `the check ${args.join(" ")} to exit by itself once its library stopped answering`);
    return { ...ended, stdout, stderr };
  };
  const [checked, when] = await Promise.all([run([]), run(["--when"])]);

  assert.deepEqual(checked, { code: 0, signal: null, stdout: `not checked: ${NOT_ASKED}\n`, stderr: "" });
  assert.deepEqual({ code: when.code, signal: when.signal }, { code: 0, signal: null }, when.stderr);
  assert.match(when.stdout, /^\{.*\}\n$/, when.stdout);
  assert.deepEqual(JSON.parse(when.stdout), { run: false, reason: NOT_ASKED });
});
