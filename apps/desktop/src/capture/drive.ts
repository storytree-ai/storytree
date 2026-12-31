import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

import { pgCtl } from "@storytree/local-postgres";

export interface DriveAppOptions {
  readonly timeoutMs: number;
  readonly graceMs?: number;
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
const KILL_WAIT_MS = 30_000;
const EXIT_WAIT_MS = 3_000;

export async function driveApp<T>(options: DriveAppOptions, drive: (app: DrivenApp) => Promise<T>): Promise<T> {
  const scratch = options.home === undefined ? mkdtempSync(path.join(tmpdir(), "storytree-drive-")) : undefined;
  const home = options.home ?? scratch!;
  const pgdata = path.join(home, "pgdata");
  const command = options.command ?? (createRequire(path.join(DESKTOP, "package.json"))("electron") as string);
  const args = options.args ?? [DESKTOP, "--no-sandbox"];
  const child = spawn(command, [...args], { detached: true, windowsHide: true, stdio: "inherit", env: { ...process.env, ...options.env, STORYTREE_HOME: home } });
  let timer: NodeJS.Timeout | undefined;
  let exitWait: NodeJS.Timeout | undefined;
  try {
    const exited = new Promise<Error>(resolve => {
      child.once("exit", (code, signal) => resolve(new Error(`driveApp: the app exited before the drive ended, with ${code === null ? `signal ${signal}` : `exit code ${code}`}`)));
    });
    const failed = new Promise<never>((_, reject) => {
      child.once("error", reject);
      void exited.then(reject);
      timer = setTimeout(() => reject(new Error(`driveApp: the drive ran past its limit of ${options.timeoutMs} ms`)), options.timeoutMs);
    });
    const driven = (async () => drive({ home, pgdata, process: child }))();
    const outcome = await Promise.race([driven.then(value => ({ value }), (error: unknown) => ({ error })), failed]);
    if ("value" in outcome) return outcome.value;
    const exit = child.pid === undefined ? undefined : await Promise.race([exited, new Promise<undefined>(resolve => { exitWait = setTimeout(() => resolve(undefined), EXIT_WAIT_MS); })]);
    if (exit === undefined) throw outcome.error;
    exit.cause = outcome.error;
    throw exit;
  } finally {
    clearTimeout(timer);
    clearTimeout(exitWait);
    await stopApp(child, pgdata, { ...options.graceMs === undefined ? {} : { graceMs: options.graceMs } });
    if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

function groupAlive(pid: number): boolean {
  try {
    process.kill(process.platform === "win32" ? pid : -pid, 0);
    return true;
  } catch {
    return false;
  }
}

function endTree(pid: number, signal: "SIGTERM" | "SIGKILL"): Promise<void> {
  if (process.platform !== "win32") {
    try { process.kill(-pid, signal); } catch {}
    return Promise.resolve();
  }
  const args = signal === "SIGKILL" ? ["/pid", String(pid), "/T", "/F"] : ["/pid", String(pid), "/T"];
  return new Promise(resolve => execFile("taskkill", args, { windowsHide: true }, () => resolve()));
}

async function until(done: () => boolean, limitMs: number): Promise<boolean> {
  for (const deadline = Date.now() + limitMs; Date.now() < deadline; await new Promise(resolve => setTimeout(resolve, 50))) {
    if (done()) return true;
  }
  return done();
}

async function stopApp(child: ChildProcess, pgdata: string, { graceMs = 5_000 }: { graceMs?: number } = {}): Promise<void> {
  const pid = child.pid;
  if (pid !== undefined && groupAlive(pid)) {
    const gone = () => !groupAlive(pid) && (child.exitCode !== null || child.signalCode !== null);
    await endTree(pid, "SIGTERM");
    if (!await until(gone, graceMs)) {
      await endTree(pid, "SIGKILL");
      await until(gone, KILL_WAIT_MS);
    }
  }
  await stopPostgres(pgdata);
}

async function stopPostgres(pgdata: string, { graceMs = 10_000 } = {}): Promise<void> {
  if (!existsSync(path.join(pgdata, "postmaster.pid"))) return;
  await pgCtl(pgdata, ["stop", "-m", "immediate", "-w"], { timeoutMs: graceMs }).catch(() => undefined);
}
