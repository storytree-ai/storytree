// Capability 2 · Storytree projects
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

import { pgCtl } from "@storytree/local-postgres";

export interface DriveAppOptions {
  readonly timeoutMs: number;
  readonly home?: string;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface DrivenApp {
  readonly home: string;
  readonly pgdata: string;
  readonly process: ChildProcess;
}

const DESKTOP = path.resolve(import.meta.dirname, "../..");

export async function driveApp<T>(options: DriveAppOptions, drive: (app: DrivenApp) => Promise<T>): Promise<T> {
  const scratch = options.home === undefined ? mkdtempSync(path.join(tmpdir(), "storytree-drive-")) : undefined;
  const home = options.home ?? scratch!;
  const pgdata = path.join(home, "pgdata");
  const command = options.command ?? (createRequire(path.join(DESKTOP, "package.json"))("electron") as string);
  const args = options.args ?? [DESKTOP, "--no-sandbox"];
  const child = spawn(command, [...args], { detached: true, stdio: "inherit", env: { ...process.env, ...options.env, STORYTREE_HOME: home } });
  let timer: NodeJS.Timeout | undefined;
  try {
    const failed = new Promise<never>((_, reject) => {
      child.once("error", reject);
      timer = setTimeout(() => reject(new Error(`driveApp: the drive ran past its limit of ${options.timeoutMs} ms`)), options.timeoutMs);
    });
    return await Promise.race([drive({ home, pgdata, process: child }), failed]);
  } finally {
    clearTimeout(timer);
    await stopApp(child, pgdata);
    if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(done: () => boolean, limitMs: number): Promise<boolean> {
  for (const deadline = Date.now() + limitMs; Date.now() < deadline; await new Promise(resolve => setTimeout(resolve, 50))) {
    if (done()) return true;
  }
  return done();
}

async function stopApp(child: ChildProcess, pgdata: string, { graceMs = 5_000 } = {}): Promise<void> {
  const pid = child.pid;
  if (pid !== undefined && groupAlive(pid)) {
    try { process.kill(-pid, "SIGTERM"); } catch {}
    if (!await until(() => !groupAlive(pid), graceMs)) {
      try { process.kill(-pid, "SIGKILL"); } catch {}
      await until(() => !groupAlive(pid), graceMs);
    }
  }
  child.unref();
  await stopPostgres(pgdata);
}

async function stopPostgres(pgdata: string, { graceMs = 10_000 } = {}): Promise<void> {
  const pidFile = path.join(pgdata, "postmaster.pid");
  if (!existsSync(pidFile)) return;
  const postmaster = Number(readFileSync(pidFile, "utf8").split("\n")[0]);
  await pgCtl(pgdata, ["stop", "-m", "immediate", "-w"], { timeoutMs: graceMs }).catch(() => undefined);
  if (!Number.isInteger(postmaster) || postmaster <= 0) return;
  const alive = (): boolean => {
    try { process.kill(postmaster, 0); return true; } catch { return false; }
  };
  if (!await until(() => !alive(), 2_000)) {
    try { process.kill(postmaster, "SIGKILL"); } catch {}
    await until(() => !alive(), 2_000);
  }
}
