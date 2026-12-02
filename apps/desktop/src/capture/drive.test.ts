import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp, waitUntil } from "@storytree/test-waits";

const STAND_IN = fileURLToPath(new URL("./testing/stand-in-app.ts", import.meta.url));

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

async function drive<T>(t: TestContext, timeoutMs: number, body: (reported: () => Promise<Pids>) => Promise<T>): Promise<{ result: Promise<T>; pids: () => Pids }> {
  const { driveApp } = await import("./drive.js");
  const home = mkdtempSync(path.join(tmpdir(), "drive-app-"));
  let seen: Pids | undefined;
  t.after(async () => {
    for (const pid of seen === undefined ? [] : [seen.app, seen.postmaster]) {
      try { process.kill(pid, "SIGKILL"); } catch {}
    }
    await removeTemp(home);
  });
  const reported = async (): Promise<Pids> => {
    seen = await waitUntil(() => {
      try { return JSON.parse(readFileSync(path.join(home, "stand-in.json"), "utf8")) as Pids; } catch { return undefined; }
    }, 90_000, "the stand-in app to report its pids");
    return seen;
  };
  const result = driveApp({ timeoutMs, home, command: process.execPath, args: ["--import", "tsx", STAND_IN] }, () => body(reported));
  return { result, pids: () => seen ?? assert.fail("the stand-in app never reported its pids") };
}

test("2.68 · a drive that returns leaves neither the app nor its Postgres running, and its result comes back", async t => {
  const { result, pids } = await drive(t, 120_000, async reported => {
    await reported();
    return "the drive's result";
  });
  assert.equal(await result, "the drive's result");
  const { app, postmaster } = pids();
  assert.equal(alive(app), false, "the app is gone");
  await waitUntil(() => !alive(postmaster), 5_000, "the embedded Postgres to be gone");
});

test("2.68 · a drive that throws leaves neither the app nor its Postgres running, and its own error rejects", async t => {
  const { result, pids } = await drive(t, 120_000, async reported => {
    await reported();
    throw new Error("the drive failed on purpose");
  });
  await assert.rejects(result, { message: "the drive failed on purpose" });
  const { app, postmaster } = pids();
  assert.equal(alive(app), false, "the app is gone");
  await waitUntil(() => !alive(postmaster), 5_000, "the embedded Postgres to be gone");
});

test("2.68 · a drive that runs past its limit is rejected naming the limit, and leaves neither the app nor its Postgres running", async t => {
  const { result, pids } = await drive(t, 15_000, async reported => {
    await reported();
    await new Promise<never>(() => {});
  });
  await assert.rejects(result, /15000|15 s\b|15 seconds/);
  const { app, postmaster } = pids();
  assert.equal(alive(app), false, "the app is gone");
  await waitUntil(() => !alive(postmaster), 5_000, "the embedded Postgres to be gone");
});
