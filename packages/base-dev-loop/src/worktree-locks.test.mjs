import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs, { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { withInstallLock } from "./worktree-locks.mjs";

const LOCK = "storytree-install.lock";
const DEAD = 111_111;
const OTHER = 222_222;
const DEAD_TAKER = 333_333;
const record = (pid) => JSON.stringify({ pid });

function gitDirIn(t) {
  const gitDir = mkdtempSync(path.join(tmpdir(), "worktree-locks-"));
  t.after(() => removeTemp(gitDir));
  return { gitDir, lock: path.join(gitDir, LOCK) };
}

function attempt(gitDir) {
  let ran = 0;
  const done = { ok: true, code: 0, done: true };
  const lines = [];
  const result = withInstallLock("/a/worktree", () => (ran++, done), { gitDir, waitMs: 100, pollMs: 5, log: (line) => lines.push(line) });
  return { ran, result, done, lines };
}

function answering(t, codeFor) {
  t.mock.method(process, "kill", (pid) => {
    const code = codeFor(pid);
    if (code) throw Object.assign(new Error(`kill ${code}`), { code });
    return true;
  });
}

function assertLeftToHolder({ ran, result }, pid) {
  assert.equal(ran, 0, "the work does not run under another's lock");
  assert.equal(result.ok, false);
  assert.equal(result.code, 1);
  assert.match(result.message, new RegExp(`\\b${pid}\\b`), result.message);
}

test("3.19 · a waiter taking over a dead holder's lock leaves alone the lock a rival took in the meantime", (t) => {
  const { gitDir, lock } = gitDirIn(t);
  writeFileSync(lock, record(DEAD));
  answering(t, (pid) => {
    if (pid !== DEAD) return undefined;
    writeFileSync(lock, record(OTHER));
    return "ESRCH";
  });
  assertLeftToHolder(attempt(gitDir), OTHER);
  assert.equal(readFileSync(lock, "utf8"), record(OTHER), "the rival's lock is left as it was");
  assert.deepEqual(readdirSync(gitDir), [LOCK], "no claim or scratch file is left");
});

function claimOnDeadLock(t, gitDir, lock) {
  const claims = [];
  const remove = fs.rmSync;
  const watching = t.mock.method(fs, "rmSync", (target, options) => {
    if (target === lock) claims.push(...readdirSync(gitDir).filter((name) => name !== LOCK && !name.includes(`.${process.pid}.`)));
    return remove(target, options);
  });
  syncBuiltinESMExports();
  try {
    writeFileSync(lock, record(DEAD));
    assert.equal(attempt(gitDir).ran, 1, "with nobody else taking it over, the dead holder's lock is taken");
  } finally {
    watching.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(claims.length, 1, `the takeover is claimed beside the lock: ${claims.join(", ")}`);
  return path.join(gitDir, claims[0]);
}

test("3.19 · while another live process is taking over a dead holder's lock, a waiter neither removes that lock nor runs its work", (t) => {
  const { gitDir, lock } = gitDirIn(t);
  answering(t, (pid) => (pid === DEAD ? "ESRCH" : undefined));
  const claim = claimOnDeadLock(t, gitDir, lock);

  writeFileSync(lock, record(DEAD));
  writeFileSync(claim, record(OTHER));
  const { ran, result } = attempt(gitDir);
  assert.equal(ran, 0, "the work does not run while another takes the lock over");
  assert.equal(result.ok, false);
  assert.ok(existsSync(lock), "the dead lock is left for the claimer to remove");
  assert.equal(readFileSync(lock, "utf8"), record(DEAD));
  assert.equal(readFileSync(claim, "utf8"), record(OTHER), "the claim is left as it was");
});

test("3.19 · a takeover claim left by a process that has since died does not block: the next waiter takes the dead holder's lock at once and leaves no file", (t) => {
  const { gitDir, lock } = gitDirIn(t);
  answering(t, (pid) => (pid === DEAD || pid === DEAD_TAKER ? "ESRCH" : undefined));
  const claim = claimOnDeadLock(t, gitDir, lock);

  writeFileSync(lock, record(DEAD));
  writeFileSync(claim, record(DEAD_TAKER));
  const { ran, result, lines } = attempt(gitDir);
  assert.equal(ran, 1, `the work runs: ${result.message}`);
  assert.equal(result.ok, true);
  assert.deepEqual(lines, [], "nothing is waited for");
  assert.deepEqual(readdirSync(gitDir), [], "neither the lock nor the dead claim is left");
});

test("3.19 · several processes that meet one dead holder's lock at once each run their work, one at a time", async (t) => {
  const { gitDir, lock } = gitDirIn(t);
  const events = path.join(gitDirIn(t).gitDir, "events");
  writeFileSync(lock, record(spawnSync(process.execPath, ["-e", ""], { windowsHide: true }).pid));
  const script = `
import { appendFileSync } from "node:fs";
import { withInstallLock } from ${JSON.stringify(new URL("./worktree-locks.mjs", import.meta.url).href)};
const [gitDir, events] = process.argv.slice(1);
const work = () => {
  appendFileSync(events, "in " + process.pid + "\\n");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  appendFileSync(events, "out " + process.pid + "\\n");
  return { ok: true };
};
const limit = setTimeout(() => process.exit(2), 60000);
process.stdin.on("end", () => {
  clearTimeout(limit);
  process.exitCode = withInstallLock(gitDir, work, { gitDir, waitMs: 60000, pollMs: 5, log: () => {} }).ok ? 0 : 1;
});
process.stdin.resume();
process.stdout.write("ready");
`;
  const count = 4;
  const children = Array.from({ length: count }, () => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script, gitDir, events], { timeout: 90_000, windowsHide: true });
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const ended = new Promise((resolve) => child.on("close", (status, signal) => resolve({ status, signal, stderr })));
    const ready = Promise.race([new Promise((resolve) => child.stdout.once("data", resolve)), ended]);
    return { child, ready, ended };
  });
  await Promise.all(children.map(({ ready }) => ready));
  for (const { child } of children) child.stdin.end();
  for (const ended of await Promise.all(children.map((child) => child.ended))) assert.equal(ended.status, 0, `${ended.signal ?? ""} ${ended.stderr}`);
  const lines = readFileSync(events, "utf8").trim().split("\n");
  const pids = lines.filter((line) => line.startsWith("in ")).map((line) => line.slice(3));
  assert.equal(new Set(pids).size, count, lines.join(", "));
  assert.deepEqual(lines, pids.flatMap((pid) => [`in ${pid}`, `out ${pid}`]), "no two run their work at once");
  assert.deepEqual(readdirSync(gitDir), []);
});

test("3.19 · where the lock cannot be written, the work runs without one and its result is returned", (t) => {
  const gitDir = path.join(gitDirIn(t).gitDir, "missing");
  const { ran, result, done } = attempt(gitDir);
  assert.equal(ran, 1);
  assert.equal(result, done);
  assert.ok(!existsSync(gitDir));
});

test("3.19 · a holder this user may not signal (kill answers EPERM) is alive, and its lock is not overtaken", (t) => {
  const { gitDir, lock } = gitDirIn(t);
  writeFileSync(lock, record(OTHER));
  answering(t, () => "EPERM");
  assertLeftToHolder(attempt(gitDir), OTHER);
  assert.equal(readFileSync(lock, "utf8"), record(OTHER));
});

test("3.19 · a lock whose record names no process (unreadable, or no positive whole pid) is taken over and released", (t) => {
  const { gitDir, lock } = gitDirIn(t);
  answering(t, () => undefined);
  const records = ["", "{\"pid\":", "null", "{}", record(0), record(-5), record(1.5), record(String(OTHER))];
  for (const text of records) {
    writeFileSync(lock, text);
    const { ran, result } = attempt(gitDir);
    assert.equal(ran, 1, `${JSON.stringify(text)}: taken over`);
    assert.equal(result.ok, true, result.message);
    assert.deepEqual(readdirSync(gitDir), [], `${JSON.stringify(text)}: released`);
  }
});

test("3.19 · a lock replaced by another's record while the work runs is left in place at release", (t) => {
  const { gitDir, lock } = gitDirIn(t);
  let heldBy;
  const work = () => {
    heldBy = JSON.parse(readFileSync(lock, "utf8")).pid;
    writeFileSync(lock, record(OTHER));
    return "done";
  };
  assert.equal(withInstallLock("/a/worktree", work, { gitDir, waitMs: 100, pollMs: 5, log: () => {} }), "done");
  assert.equal(heldBy, process.pid, "the work ran holding the lock");
  assert.ok(existsSync(lock), "another's lock is not removed");
  assert.equal(readFileSync(lock, "utf8"), record(OTHER));
});
