import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ChildProcess } from "node:child_process";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { ensureCluster, findBinaries } from "@storytree/local-postgres";
import { removeTemp, waitUntil } from "@storytree/test-waits";

const STAND_IN = fileURLToPath(new URL("./testing/stand-in-app.ts", import.meta.url));
const DESKTOP = fileURLToPath(new URL("../..", import.meta.url));

interface Pids {
  readonly app: number;
  readonly postmaster: number;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function drive<T>(t: TestContext, timeoutMs: number, body: (reported: () => Promise<Pids>) => Promise<T>, before?: (home: string) => Promise<void>): Promise<{ result: Promise<T>; pids: () => Pids; appGone: () => boolean }> {
  const { driveApp } = await import("./drive.js");
  const home = mkdtempSync(path.join(tmpdir(), "drive-app-"));
  let seen: Pids | undefined;
  let child: ChildProcess | undefined;
  t.after(async () => {
    if (seen !== undefined) {
      const postmasterPid = (): string | undefined => { try { return readFileSync(path.join(home, "pgdata", "postmaster.pid"), "utf8").split("\n")[0]?.trim(); } catch { return undefined; } };
      if (child !== undefined && child.exitCode === null && child.signalCode === null) try { process.kill(seen.app, "SIGKILL"); } catch {}
      if (postmasterPid() === String(seen.postmaster)) try { process.kill(seen.postmaster, "SIGKILL"); } catch {}
    }
    await removeTemp(home);
  });
  await before?.(home);
  const reported = async (): Promise<Pids> => {
    seen = await waitUntil(() => {
      try { return JSON.parse(readFileSync(path.join(home, "stand-in.json"), "utf8")) as Pids; } catch { return undefined; }
    }, 90_000, "the stand-in app to report its pids");
    return seen;
  };
  const result = driveApp({ timeoutMs, home, command: process.execPath, args: ["--import", "tsx", STAND_IN] }, app => {
    child = app.process;
    return body(reported);
  });
  const pids = (): Pids => seen ?? assert.fail("the stand-in app never reported its pids");
  const appGone = (): boolean => {
    const spawned = child ?? assert.fail("the drive never handed its callback the app");
    assert.equal(pids().app, spawned.pid, "the reported app pid is the spawned app's");
    return spawned.exitCode !== null || spawned.signalCode !== null || !alive(pids().app);
  };
  return { result, pids, appGone };
}

test("14.24 · a drive that returns leaves neither the app nor its Postgres running, and its result comes back", async t => {
  const { result, pids, appGone } = await drive(t, 120_000, async reported => {
    await reported();
    return "the drive's result";
  });
  assert.equal(await result, "the drive's result");
  const { postmaster } = pids();
  assert.equal(appGone(), true, "the app is gone");
  await waitUntil(() => !alive(postmaster), 5_000, "the embedded Postgres to be gone");
});

test("14.24 · a drive that throws leaves neither the app nor its Postgres running, and its own error rejects", async t => {
  const { result, pids, appGone } = await drive(t, 120_000, async reported => {
    await reported();
    throw new Error("the drive failed on purpose");
  });
  await assert.rejects(result, { message: "the drive failed on purpose" });
  const { postmaster } = pids();
  assert.equal(appGone(), true, "the app is gone");
  await waitUntil(() => !alive(postmaster), 5_000, "the embedded Postgres to be gone");
});

test("14.24 · a drive whose callback throws before returning a promise rejects with its own error, and the exit its stop causes raises no unhandled rejection", { timeout: 120_000 }, async t => {
  const { driveApp } = await import("./drive.js");
  const home = mkdtempSync(path.join(tmpdir(), "drive-app-"));
  t.after(() => removeTemp(home));
  const unhandled: string[] = [];
  const record = (reason: unknown): void => { unhandled.push(String(reason)); };
  process.on("unhandledRejection", record);
  t.after(() => { process.off("unhandledRejection", record); });
  let app: ChildProcess | undefined;
  const driven = driveApp({ timeoutMs: 60_000, home, command: process.execPath, args: ["-e", "setInterval(() => {}, 1000);"] }, handle => {
    app = handle.process;
    throw new Error("the drive failed before it returned a promise");
  });
  await assert.rejects(driven, { message: "the drive failed before it returned a promise" });
  await new Promise(resolve => setImmediate(resolve));
  const spawned = app ?? assert.fail("the drive never handed its callback the app");
  assert.notEqual(spawned.exitCode ?? spawned.signalCode, null, "the stop ended the app");
  assert.deepEqual(unhandled, []);
});

test("14.24 · a drive that runs past its limit is rejected naming the limit, and leaves neither the app nor its Postgres running", { timeout: 240_000 }, async t => {
  const { result, pids, appGone } = await drive(t, 30_000, async reported => {
    await reported();
    await new Promise<never>(() => {});
  }, async home => {
    await ensureCluster(path.join(home, "pgdata"), { bin: findBinaries({ resolveFrom: DESKTOP }) });
  });
  await assert.rejects(result, /30000|30 s\b|30 seconds/);
  const { postmaster } = pids();
  assert.equal(appGone(), true, "the app is gone");
  await waitUntil(() => !alive(postmaster), 5_000, "the embedded Postgres to be gone");
});

async function driveScript(t: TestContext, script: string, graceMs?: number): Promise<{ home: string; pid: number }> {
  const { driveApp } = await import("./drive.js");
  const home = mkdtempSync(path.join(tmpdir(), "drive-app-"));
  t.after(() => removeTemp(home));
  let app: ChildProcess | undefined;
  await driveApp({ timeoutMs: 60_000, home, command: process.execPath, args: ["-e", script], ...(graceMs === undefined ? {} : { graceMs }) }, async handle => {
    app = handle.process;
    await waitUntil(() => existsSync(path.join(home, "ready")), 30_000, "the stand-in app to be ready");
  });
  const spawned = app ?? assert.fail("the drive never handed its callback the app");
  const pid = spawned.pid ?? assert.fail("the app has no pid");
  t.after(() => { if (spawned.exitCode === null && spawned.signalCode === null) try { process.kill(-pid, "SIGKILL"); } catch {} });
  return { home, pid };
}

const READY = `require("node:fs").writeFileSync(process.env.STORYTREE_HOME + "/ready", "1"); setInterval(() => {}, 1000);`;

test("14.24 · an app that tidies up on SIGTERM is given the chance to, and the drive settles as soon as it has exited", { timeout: 60_000, skip: process.platform === "win32" && "platform:posix: Node on Windows cannot catch SIGTERM, so a Windows app is only ever force-stopped" }, async t => {
  const { home, pid } = await driveScript(t, `
    process.on("SIGTERM", () => setTimeout(() => { require("node:fs").writeFileSync(process.env.STORYTREE_HOME + "/tidied", "1"); process.exit(0); }, 300));
    ${READY}`, 600_000);
  assert.equal(existsSync(path.join(home, "tidied")), true, "the app finished its own shutdown before the drive settled");
  assert.equal(alive(pid), false, "the app is gone");
});

test("14.24 · an app that ignores SIGTERM is still gone when the drive settles", async t => {
  const { pid } = await driveScript(t, `process.on("SIGTERM", () => {}); ${READY}`);
  assert.equal(alive(pid), false, "the app is gone");
});

test("14.24 · an app still tidying up when its graceMs runs out is ended before it finishes, and is gone", async t => {
  const { home, pid } = await driveScript(t, `
    process.on("SIGTERM", () => setTimeout(() => { require("node:fs").writeFileSync(process.env.STORYTREE_HOME + "/tidied", "1"); process.exit(0); }, 2_500));
    ${READY}`, 200);
  assert.equal(alive(pid), false, "the app is gone");
  assert.equal(existsSync(path.join(home, "tidied")), false, "the app was ended before it finished tidying");
});

const HELD_LIMIT_MS = 1_000;

async function rejectionWhenTheAppEndsItself(t: TestContext, script: string): Promise<string> {
  const { driveApp } = await import("./drive.js");
  const home = mkdtempSync(path.join(tmpdir(), "drive-app-"));
  let app: ChildProcess | undefined;
  t.after(() => { if (app !== undefined && app.exitCode === null && app.signalCode === null) app.kill("SIGKILL"); });
  t.after(() => removeTemp(home));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const driven = driveApp({ timeoutMs: HELD_LIMIT_MS, home, command: process.execPath, args: ["-e", script] }, handle => {
    app = handle.process;
    return new Promise<never>(() => {});
  });
  t.mock.timers.reset();
  let outcome: string | undefined;
  driven.then(() => { outcome = "the drive was not rejected"; }, (error: Error) => { outcome = error.message; });
  return await waitUntil(() => outcome, 30_000, "the drive to be rejected at its app's exit, its limit's timer never firing");
}

for (const code of [73, 0]) {
  test(`14.33 · a drive whose app exits with code ${code} before the drive ends is rejected at that exit, its limit's timer never firing, naming that code`, { timeout: 180_000 }, async t => {
    const message = await rejectionWhenTheAppEndsItself(t, `process.exit(${code})`);
    assert.match(message, /exited before the drive ended/);
    assert.match(message, new RegExp(`\\b${code}\\b`));
  });
}

test("14.33 · a drive whose app is ended by a signal before the drive ends is rejected at that exit, its limit's timer never firing, naming the signal", { timeout: 180_000, skip: process.platform === "win32" && "platform:posix: Windows reports an exit code, never a signal, for an app that ends itself" }, async t => {
  const message = await rejectionWhenTheAppEndsItself(t, `process.kill(process.pid, "SIGUSR2"); setInterval(() => {}, 1000);`);
  assert.match(message, /exited before the drive ended/);
  assert.match(message, /\bSIGUSR2\b/);
});

async function driveThatFailsWithItsAppUp(t: TestContext, atFailure: () => void = () => {}): Promise<{ own: Error; appExits: () => void; rejection: () => Promise<Error> }> {
  const { driveApp } = await import("./drive.js");
  const home = mkdtempSync(path.join(tmpdir(), "drive-app-"));
  let app: ChildProcess | undefined;
  t.after(() => { if (app !== undefined && app.exitCode === null && app.signalCode === null) app.kill("SIGKILL"); });
  t.after(() => removeTemp(home));
  const own = new Error("Target page, context or browser has been closed");
  const script = `
    const fs = require("node:fs");
    fs.writeFileSync(process.env.STORYTREE_HOME + "/ready", "1");
    setInterval(() => { if (fs.existsSync(process.env.STORYTREE_HOME + "/exit-now")) process.exit(73); }, 10);`;
  let failing!: () => void;
  const failed = new Promise<void>(resolve => { failing = resolve; });
  let rejected: Error | undefined;
  const settled = driveApp({ timeoutMs: 60_000, home, command: process.execPath, args: ["-e", script] }, async handle => {
    app = handle.process;
    await waitUntil(() => existsSync(path.join(home, "ready")), 30_000, "the stand-in app to be ready");
    atFailure();
    failing();
    throw own;
  }).then(() => { rejected = new Error("the drive was not rejected"); }, (error: Error) => { rejected = error; });
  await Promise.race([failed, settled]);
  const appExits = (): void => writeFileSync(path.join(home, "exit-now"), "1");
  const rejection = (): Promise<Error> => waitUntil(() => rejected, 30_000, "the drive to be rejected");
  return { own, appExits, rejection };
}

async function failingDriveWaitedOn(t: TestContext, waitedMs: number): Promise<Awaited<ReturnType<typeof driveThatFailsWithItsAppUp>>> {
  const driven = await driveThatFailsWithItsAppUp(t, () => t.mock.timers.enable({ apis: ["setTimeout"] }));
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(waitedMs);
  t.mock.timers.reset();
  return driven;
}

test("14.33 · a drive that fails with its own error, whose app then exits by itself 2999 ms into the wait, is rejected naming the exit code, the drive's own error as its cause", { timeout: 180_000 }, async t => {
  const { own, appExits, rejection } = await failingDriveWaitedOn(t, 2_999);
  appExits();
  const error = await rejection();
  assert.match(error.message, /exited before the drive ended/);
  assert.match(error.message, /\b73\b/);
  assert.equal(error.cause, own);
});

test("14.33 · a drive that fails with its own error while its app stays up is rejected with that error once 3000 ms have passed", { timeout: 180_000 }, async t => {
  const { own, rejection } = await failingDriveWaitedOn(t, 3_000);
  assert.equal(await rejection(), own);
});

test("14.33 · a drive that failed and was then rejected at its app's exit leaves no timer of its own pending", { timeout: 180_000 }, async t => {
  const realSetTimeout = globalThis.setTimeout;
  const armed: { readonly ms: number | undefined; readonly timer: NodeJS.Timeout }[] = [];
  const clearArmed = (): void => { for (const { timer } of armed) clearTimeout(timer); };
  const holding = t.mock.method(globalThis, "setTimeout", ((callback: () => void, ms?: number) => {
    const timer = realSetTimeout(callback, ms === 3_000 ? 3_600_000 : ms);
    armed.push({ ms, timer });
    return timer;
  }) as typeof setTimeout);
  t.after(clearArmed);
  const { appExits, rejection } = await driveThatFailsWithItsAppUp(t);
  appExits();
  assert.match((await rejection()).message, /exited before the drive ended/);
  holding.mock.restore();
  assert.deepEqual(armed.map(({ ms }) => ms).filter(ms => ms === 60_000 || ms === 3_000), [60_000, 3_000], "the drive armed its limit and its wait for the exit where this test sees them");
  const pendingTimers = (): number => process.getActiveResourcesInfo().filter(kind => kind === "Timeout").length;
  const settled = pendingTimers();
  clearArmed();
  assert.equal(settled - pendingTimers(), 0, "timers armed during the drive and still pending once it had settled");
});
