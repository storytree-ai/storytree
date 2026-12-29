import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs, { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { withInstallLock } from "./worktree-locks.mjs";

const LOCK = "storytree-install.lock";
const DEAD = 111_111;
const OTHER = 222_222;
const DEAD_TAKER = 333_333;
const PASSING = ["EPERM", "EACCES", "EBUSY"];
const record = (pid) => JSON.stringify({ pid });
const readUnfailed = fs.readFileSync;
const passing = (calls) => calls <= 3;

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

function failing(t, name, lock, code, fails) {
  const real = fs[name];
  const matches = typeof lock === "function" ? lock : (target) => target === lock;
  let calls = 0;
  const mock = t.mock.method(fs, name, (...args) => {
    const target = args[name === "linkSync" ? 1 : 0];
    if (matches(target) && fails(++calls, target)) throw Object.assign(new Error(`${name} ${code}`), { code });
    return real(...args);
  });
  syncBuiltinESMExports();
  return () => {
    mock.mock.restore();
    syncBuiltinESMExports();
  };
}

function install(lock, { waitMs = 10_000, log = () => {}, fault, faultAtRelease } = {}) {
  const heldBy = [];
  let restore = fault?.() ?? (() => {});
  const work = () => {
    heldBy.push(existsSync(lock) ? JSON.parse(readUnfailed(lock, "utf8")).pid : "no lock");
    if (faultAtRelease) restore = faultAtRelease();
    return "done";
  };
  try {
    return { heldBy, result: withInstallLock("/a/worktree", work, { gitDir: path.dirname(lock), waitMs, pollMs: 5, log }) };
  } finally {
    restore();
  }
}

function skewedClock(t) {
  let skew = 0;
  for (const clock of [Date, performance]) {
    const now = clock.now.bind(clock);
    t.mock.method(clock, "now", () => now() + skew);
  }
  return (ms) => (skew += ms);
}

function lockOrClaimOf(lock) {
  return (target) => target === lock || (target.startsWith(`${lock}.`) && !target.includes(`.${process.pid}.`));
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

test("3.19 · a passing EPERM, EACCES or EBUSY from linking or reading a live holder's lock does not overtake it: the waiter gives up naming the holder, or takes the lock once it is let go", (t) => {
  answering(t, () => undefined);
  for (const name of ["linkSync", "readFileSync"]) {
    for (const code of PASSING) {
      const what = `${name} ${code}`;
      const kept = gitDirIn(t);
      writeFileSync(kept.lock, record(OTHER));
      const gaveUp = install(kept.lock, { waitMs: 250, fault: () => failing(t, name, kept.lock, code, passing) });
      assert.deepEqual(gaveUp.heldBy, [], `${what}: the work does not run under another's lock`);
      assert.equal(gaveUp.result.ok, false, what);
      assert.equal(gaveUp.result.code, 1, what);
      assert.match(gaveUp.result.message, new RegExp(`\\b${OTHER}\\b`), what);
      assert.equal(readFileSync(kept.lock, "utf8"), record(OTHER), `${what}: the holder's lock is left as it was`);

      const freed = gitDirIn(t);
      writeFileSync(freed.lock, record(OTHER));
      const lines = [];
      const letGo = (line) => {
        lines.push(line);
        fs.rmSync(freed.lock);
      };
      const took = install(freed.lock, { log: letGo, fault: () => failing(t, name, freed.lock, code, passing) });
      assert.deepEqual(took.heldBy, [process.pid], `${what}: the work runs once, holding its own lock`);
      assert.equal(took.result, "done", what);
      assert.equal(lines.length, 1, `${what}: ${lines.join(" | ")}`);
      assert.match(lines[0], new RegExp(`waiting for process ${OTHER}\\b`), what);
      assert.deepEqual(readdirSync(freed.gitDir), [], `${what}: released`);
    }
  }

  const advance = skewedClock(t);
  const apart = gitDirIn(t);
  writeFileSync(apart.lock, record(OTHER));
  const twice = (calls) => {
    if (calls === 3) advance(6_000);
    if (calls === 4) fs.rmSync(apart.lock);
    return calls === 1 || calls === 3;
  };
  const { heldBy } = install(apart.lock, { waitMs: 60_000, fault: () => failing(t, "linkSync", apart.lock, "EPERM", twice) });
  assert.deepEqual(heldBy, [process.pid], "two passing errors further apart than the bound, the holder seen alive between them, do not add up");
});

test("3.19 · a passing EPERM, EACCES or EBUSY removing a dead holder's lock, or the takeover claim on it, is tried again: the work runs holding the lock, and no file is left", (t) => {
  answering(t, (pid) => (pid === DEAD ? "ESRCH" : undefined));
  for (const code of PASSING) {
    for (const removed of ["lock", "claim"]) {
      const what = `${removed} ${code}`;
      const { gitDir, lock } = gitDirIn(t);
      writeFileSync(lock, record(DEAD));
      const target = removed === "lock" ? lock : (file) => file !== lock && lockOrClaimOf(lock)(file);
      const { heldBy, result } = install(lock, { fault: () => failing(t, "rmSync", target, code, passing) });
      assert.deepEqual(heldBy, [process.pid], `${what}: the work runs once, holding its own lock`);
      assert.equal(result, "done", what);
      assert.deepEqual(readdirSync(gitDir), [], `${what}: released`);
    }
  }
});

test("3.19 · a passing EPERM, EACCES or EBUSY reading or removing the lock at release is tried again: the work's result is returned, its own lock removed and another's left", (t) => {
  answering(t, () => undefined);
  for (const code of PASSING) {
    for (const name of ["readFileSync", "rmSync"]) {
      const what = `${name} ${code}`;
      const { gitDir, lock } = gitDirIn(t);
      const { heldBy, result } = install(lock, { faultAtRelease: () => failing(t, name, lock, code, passing) });
      assert.deepEqual(heldBy, [process.pid], what);
      assert.equal(result, "done", what);
      assert.deepEqual(readdirSync(gitDir), [], `${what}: released`);
    }

    const replaced = gitDirIn(t);
    const takenByAnother = () => {
      writeFileSync(replaced.lock, record(OTHER));
      return failing(t, "readFileSync", replaced.lock, code, passing);
    };
    assert.equal(install(replaced.lock, { faultAtRelease: takenByAnother }).result, "done", code);
    assert.equal(readFileSync(replaced.lock, "utf8"), record(OTHER), `${code}: another's lock is left as it was`);
  }
});

test("3.19 · where no live process holds the lock, or at release, an EPERM, EACCES or EBUSY that never goes away ends within seconds: the work runs without a lock, or its result is returned with the lock left", (t) => {
  answering(t, (pid) => (pid === DEAD ? "ESRCH" : undefined));
  const advance = skewedClock(t);
  const lasting = (calls) => calls <= 2_000;
  const aSecondEach = (calls) => (advance(1_000), lasting(calls));
  const noWaitLimit = 1_000_000_000;

  const acquiring = (name, code, holder, waitMs, fails) => {
    const what = `${name} ${code}, waitMs ${waitMs}`;
    const { gitDir, lock } = gitDirIn(t);
    if (holder) writeFileSync(lock, record(holder));
    const { heldBy, result } = install(lock, { waitMs, fault: () => failing(t, name, lock, code, fails) });
    assert.deepEqual(heldBy, [holder ?? "no lock"], `${what}: the work runs once, without a lock of its own`);
    assert.equal(result, "done", what);
    assert.deepEqual(readdirSync(gitDir), holder ? [LOCK] : [], what);
    if (holder) assert.equal(readFileSync(lock, "utf8"), record(holder), what);
  };
  const releasing = (name, code, waitMs, fails) => {
    const what = `${name} ${code} at release, waitMs ${waitMs}`;
    const { lock } = gitDirIn(t);
    const { result } = install(lock, { waitMs, faultAtRelease: () => failing(t, name, lock, code, fails) });
    assert.equal(result, "done", what);
    assert.ok(existsSync(lock), `${what}: the lock that cannot be removed is left`);
    assert.equal(JSON.parse(readFileSync(lock, "utf8")).pid, process.pid, what);
  };

  for (const code of PASSING) {
    acquiring("linkSync", code, undefined, 100, lasting);
    acquiring("linkSync", code, DEAD, 100, lasting);
    acquiring("rmSync", code, DEAD, 100, lasting);
    releasing("readFileSync", code, 100, lasting);
    releasing("rmSync", code, 100, lasting);
  }
  acquiring("linkSync", "EBUSY", undefined, noWaitLimit, aSecondEach);
  acquiring("linkSync", "EBUSY", DEAD, noWaitLimit, aSecondEach);
  releasing("rmSync", "EBUSY", noWaitLimit, aSecondEach);
});

function assertGivesUpAtLimit(t, faulted, assertNamed) {
  answering(t, () => undefined);
  const advance = skewedClock(t);
  const aSecondEach = (calls) => (advance(1_000), calls <= 2_000);
  for (const code of PASSING) {
    for (const names of faulted) {
      for (const waitMs of [100, 30_000]) {
        const what = `${names.join(" and ")} ${code}, waitMs ${waitMs}`;
        const { gitDir, lock } = gitDirIn(t);
        writeFileSync(lock, record(OTHER));
        const lines = [];
        const fault = () => {
          const restores = names.map((name) => failing(t, name, lock, code, aSecondEach));
          return () => restores.forEach((restore) => restore());
        };
        const from = Date.now();
        const { heldBy, result } = install(lock, { waitMs, log: (line) => lines.push(line), fault });
        const waited = Date.now() - from;
        assert.deepEqual(heldBy, [], `${what}: the work does not run beside the holder`);
        assert.equal(result.ok, false, what);
        assert.equal(result.code, 1, what);
        assert.ok(waited >= waitMs && waited < waitMs + 10_000, `${what}: gave up after ${waited} ms`);
        assert.ok(result.message.includes(lock), `${what}: ${result.message}`);
        assertNamed(result.message, [...lines, result.message].join(" | "), what);
        assert.equal(readFileSync(lock, "utf8"), record(OTHER), `${what}: the lock is left as it was`);
        assert.deepEqual(readdirSync(gitDir), [LOCK], what);
      }
    }
  }
}

test("3.19 · an EPERM, EACCES or EBUSY linking a live holder's lock that outlasts the bound never overtakes it: at the wait's limit the run gives up, naming the holder and the lock file", (t) => {
  assertGivesUpAtLimit(t, [["linkSync"]], (message, _, what) => assert.match(message, new RegExp(`\\bprocess ${OTHER}\\b`), what));
});

test("3.19 · a standing lock whose record cannot be read for an EPERM, EACCES or EBUSY that outlasts the bound is never overtaken: at the wait's limit the run gives up, naming the lock file and no holder", (t) => {
  assertGivesUpAtLimit(t, [["readFileSync"], ["linkSync", "readFileSync"]], (_, said, what) => {
    assert.doesNotMatch(said, /\b(undefined|null|NaN)\b/, what);
    assert.doesNotMatch(said, new RegExp(`\\bprocess ${OTHER}\\b`), what);
  });
});

test("3.19 · a lock let go after an EPERM, EACCES or EBUSY has outlasted the bound, before the wait's limit, is taken: the work runs holding it", (t) => {
  answering(t, () => undefined);
  const advance = skewedClock(t);
  for (const code of PASSING) {
    for (const name of ["linkSync", "readFileSync"]) {
      const what = `${name} ${code}`;
      const { gitDir, lock } = gitDirIn(t);
      writeFileSync(lock, record(OTHER));
      const letGoAfterTenSeconds = (calls) => {
        advance(1_000);
        if (calls === 10) fs.rmSync(lock);
        return calls < 10;
      };
      const { heldBy, result } = install(lock, { waitMs: 60_000, fault: () => failing(t, name, lock, code, letGoAfterTenSeconds) });
      assert.deepEqual(heldBy, [process.pid], `${what}: the work runs once, holding its own lock`);
      assert.equal(result, "done", what);
      assert.deepEqual(readdirSync(gitDir), [], `${what}: released`);
    }
  }
});

test("3.19 · an ENOTSUP from linking the lock is not tried again: the work runs at once without a lock", (t) => {
  const { gitDir, lock } = gitDirIn(t);
  const { heldBy, result } = install(lock, { fault: () => failing(t, "linkSync", lock, "ENOTSUP", (calls) => calls === 1) });
  assert.deepEqual(heldBy, ["no lock"]);
  assert.equal(result, "done");
  assert.deepEqual(readdirSync(gitDir), []);
});

test("3.19 · an ENOTSUP linking, an EIO reading or an ENOSPC writing the run's scratch file never overtakes a live holder's standing lock: at the wait's limit the run gives up, naming the lock file, and the holder when its record can be read", (t) => {
  answering(t, () => undefined);
  const advance = skewedClock(t);
  const aSecondEach = (calls) => (advance(1_000), calls <= 2_000);
  const link = ["linkSync", "ENOTSUP"];
  const read = ["readFileSync", "EIO"];
  const write = ["writeFileSync", "ENOSPC"];
  const runs = [[[link], true], [[read], false], [[link, read], false], [[write], true]].map(([faulted, readable]) => {
    const what = faulted.map((fault) => fault.join(" ")).join(" and ");
    const { gitDir, lock } = gitDirIn(t);
    writeFileSync(lock, record(OTHER));
    const lines = [];
    const beside = (target) => target.startsWith(`${lock}.`);
    const fault = () => {
      const restores = faulted.map(([name, code]) => failing(t, name, name === "writeFileSync" ? beside : lock, code, aSecondEach));
      if (faulted.includes(write)) restores.push(failing(t, "readFileSync", lock, "EIO", () => (advance(1_000), false)));
      return () => restores.forEach((restore) => restore());
    };
    const from = Date.now();
    const { heldBy, result } = install(lock, { waitMs: 30_000, log: (line) => lines.push(line), fault });
    return { what, readable, gitDir, lock, lines, heldBy, result, waited: Date.now() - from };
  });
  assert.deepEqual(
    runs.map(({ what, heldBy }) => [what, heldBy]),
    runs.map(({ what }) => [what, []]),
    "the work never runs beside the holder",
  );
  for (const { what, readable, gitDir, lock, lines, result, waited } of runs) {
    assert.equal(result.ok, false, what);
    assert.equal(result.code, 1, what);
    assert.ok(waited >= 30_000 && waited < 40_000, `${what}: gave up after ${waited} ms`);
    assert.ok(result.message.includes(lock), `${what}: ${result.message}`);
    const said = [...lines, result.message].join(" | ");
    if (readable) assert.match(result.message, new RegExp(`\\bprocess ${OTHER}\\b`), what);
    else assert.doesNotMatch(said, new RegExp(`\\b(undefined|null|NaN|process ${OTHER})\\b`), what);
    assert.equal(readFileSync(lock, "utf8"), record(OTHER), `${what}: the lock is left as it was`);
    assert.deepEqual(readdirSync(gitDir), [LOCK], what);
  }
});

test("3.19 · a lock let go between the waiter's failed link and its read of it is taken: the work runs holding the lock, which is then released", (t) => {
  const { gitDir, lock } = gitDirIn(t);
  writeFileSync(lock, record(OTHER));
  const letGo = (calls) => {
    if (calls === 1) fs.rmSync(lock);
    return false;
  };
  const { heldBy, result } = install(lock, { fault: () => failing(t, "readFileSync", lock, "ENOENT", letGo) });
  assert.deepEqual(heldBy, [process.pid]);
  assert.equal(result, "done");
  assert.deepEqual(readdirSync(gitDir), []);
});

test("3.19 · a takeover claim of the run's own that cannot be removed does not make it wait on itself: it takes the dead holder's lock and runs its work, and never empties that claim under a process reading it", (t) => {
  answering(t, (pid) => (pid === DEAD ? "ESRCH" : undefined));
  const { gitDir, lock } = gitDirIn(t);
  writeFileSync(lock, record(DEAD));
  const lockOrClaim = lockOrClaimOf(lock);
  let lockRemovals = 0;
  const lockOnceClaimAlways = (_, target) => target !== lock || ++lockRemovals === 1;
  const lines = [];
  const readMidRewrite = [];
  const readingAsARewriteTruncates = (_, target) => {
    if (existsSync(target)) {
      fs.truncateSync(target);
      const claims = readdirSync(gitDir).filter((name) => name !== LOCK && !name.includes(`.${process.pid}.`));
      readMidRewrite.push(...claims.map((name) => readUnfailed(path.join(gitDir, name), "utf8")));
    }
    return false;
  };
  const fault = () => {
    const restores = [
      failing(t, "rmSync", lockOrClaim, "EPERM", lockOnceClaimAlways),
      failing(t, "writeFileSync", (target) => target.startsWith(`${lock}.${process.pid}.`), "EIO", readingAsARewriteTruncates),
    ];
    return () => restores.forEach((restore) => restore());
  };
  const { heldBy, result } = install(lock, { waitMs: 100, log: (line) => lines.push(line), fault });
  assert.deepEqual(readMidRewrite, [], "the claim is never emptied under a process reading it");
  assert.deepEqual(heldBy, [process.pid], result.message);
  assert.equal(result, "done");
  assert.deepEqual(lines, [], "nothing is waited for");
  const left = readdirSync(gitDir);
  assert.equal(left.length, 1, left.join(", "));
  assert.equal(JSON.parse(readFileSync(path.join(gitDir, left[0]), "utf8")).pid, process.pid, "what is left is the claim the run could not remove");
});

test("3.19 · a dead holder's lock whose takeover a live process has claimed, or whose claim cannot be read, is not overtaken when an EPERM, EACCES or EBUSY outlasts the bound: at the wait's limit the run gives up, naming that process, or the lock file and no process", (t) => {
  answering(t, (pid) => (pid === DEAD ? "ESRCH" : undefined));
  const { gitDir, lock } = gitDirIn(t);
  const claim = claimOnDeadLock(t, gitDir, lock);
  writeFileSync(lock, record(DEAD));
  writeFileSync(claim, record(OTHER));
  const advance = skewedClock(t);
  const aSecondEach = (calls) => (advance(1_000), calls <= 2_000);
  const rivalNamed = new RegExp(`\\bprocess ${OTHER}\\b`);
  for (const code of PASSING) {
    for (const [name, target, assertNamed, named] of [["linkSync", lock, assert.match, rivalNamed], ["readFileSync", claim, assert.doesNotMatch, /\bprocess \d/]]) {
      const what = `${name} ${code}`;
      const from = Date.now();
      const { heldBy, result } = install(lock, { waitMs: 30_000, fault: () => failing(t, name, target, code, aSecondEach) });
      assert.deepEqual(heldBy, [], `${what}: the work does not run while another takes the lock over`);
      assert.equal(result.ok, false, what);
      assert.equal(result.code, 1, what);
      assert.ok(Date.now() - from >= 30_000, `${what}: gave up before the wait's limit`);
      assert.ok(result.message.includes(lock), `${what}: ${result.message}`);
      assertNamed(result.message, named, what);
      assert.doesNotMatch(result.message, /\b(undefined|null|NaN)\b/, what);
      assert.equal(readFileSync(lock, "utf8"), record(DEAD), what);
      assert.equal(readFileSync(claim, "utf8"), record(OTHER), what);
    }
  }
});

test("3.19 · a dead holder's lock that an EPERM, EACCES or EBUSY never lets the run remove, nor its own takeover claim, does not make it wait on itself: the work runs without a lock", (t) => {
  answering(t, (pid) => (pid === DEAD ? "ESRCH" : undefined));
  for (const code of PASSING) {
    const { gitDir, lock } = gitDirIn(t);
    writeFileSync(lock, record(DEAD));
    const lines = [];
    const fault = () => failing(t, "rmSync", lockOrClaimOf(lock), code, (calls) => calls <= 2_000);
    const { heldBy, result } = install(lock, { waitMs: 100, log: (line) => lines.push(line), fault });
    assert.deepEqual(heldBy, [DEAD], `${code}: the work runs once, the dead lock still standing: ${result.message}`);
    assert.equal(result, "done", code);
    assert.deepEqual(lines, [], `${code}: nothing is waited for`);
    const owners = readdirSync(gitDir).map((name) => JSON.parse(readFileSync(path.join(gitDir, name), "utf8")).pid);
    assert.deepEqual(owners.sort(), [DEAD, process.pid].sort(), `${code}: the lock and the run's claim are left`);
  }
});

test("3.19 · an EPERM, EACCES or EBUSY removing the run's scratch file does not lose the work: a passing one is tried again and no file is left, one that never goes away leaves that file and returns the work's result", (t) => {
  for (const code of PASSING) {
    for (const [fails, waitMs, left] of [[passing, 10_000, 0], [(calls) => calls <= 2_000, 100, 1]]) {
      const what = `${code}, ${left} left`;
      const { gitDir, lock } = gitDirIn(t);
      const scratch = (target) => target.startsWith(`${lock}.${process.pid}.`);
      const { heldBy, result } = install(lock, { waitMs, fault: () => failing(t, "rmSync", scratch, code, fails) });
      assert.deepEqual(heldBy, [process.pid], what);
      assert.equal(result, "done", what);
      const names = readdirSync(gitDir);
      assert.equal(names.length, left, `${what}: ${names.join(", ")}`);
      assert.ok(!names.includes(LOCK), `${what}: the lock is released`);
    }
  }
});

function sessionStartSeconds(settings) {
  const hooks = JSON.parse(readFileSync(new URL(`../../../${settings}`, import.meta.url), "utf8")).hooks.SessionStart.flatMap((group) => group.hooks);
  return hooks.find((hook) => hook.command.includes("provision-worktree.mjs")).timeout;
}

test("3.19 · the install lock's default wait gives up, naming the holder and the lock file, before the session-start hook's time is up under both the Claude Code and the Codex settings", (t) => {
  const { gitDir, lock } = gitDirIn(t);
  writeFileSync(lock, record(OTHER));
  const advance = skewedClock(t);
  let looks = 0;
  answering(t, () => (advance(1_000), ++looks > 2_000 ? "ESRCH" : undefined));
  const lines = [];
  const from = Date.now();
  const result = withInstallLock("/a/worktree", () => assert.fail("the work ran beside a live holder"), { gitDir, pollMs: 1, log: (line) => lines.push(line) });
  const waited = (Date.now() - from) / 1000;
  assert.equal(result.ok, false);
  assert.match(result.message, new RegExp(`\\bprocess ${OTHER}\\b`), result.message);
  assert.ok(result.message.includes(lock), result.message);
  assert.equal(lines.at(-1), result.message, "the message is said");
  const limits = [".claude/settings.json", ".codex/hooks.json"].map((settings) => [settings, sessionStartSeconds(settings)]);
  assert.deepEqual(limits.filter(([, seconds]) => !(waited < seconds)), [], `the wait gave up only after ${Math.round(waited)} s`);
});
