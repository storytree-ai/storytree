import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { delimiter, join } from "node:path";

import { connect } from "@storytree/library";
import { locateLibrary } from "@storytree/project-and-caller";

import { planUsageStore, recordReading, type PlanUsageDb, type PlanUsageWindow } from "./store.js";

const KIMI_SOURCE = "Kimi Code CLI usage route";
const READY_WITHIN_MS = 30_000;
const ANSWER_WITHIN_MS = 30_000;
const STOP_WITHIN_MS = 3_000;
const WINDOWS: readonly (readonly [string, PlanUsageWindow])[] = [["monthTotal", "month"], ["limit5h", "five-hours"]];

export interface KimiRecorded {
  readonly window: PlanUsageWindow;
  readonly percent: number;
}

const objectIn = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

export async function recordKimiUsage(db: PlanUsageDb, payload: unknown, { machine = hostname(), now = new Date() }: { machine?: string; now?: Date } = {}): Promise<KimiRecorded[]> {
  const data = objectIn(payload, "data");
  if (objectIn(data, "kind") !== "ok") return [];
  const usages = objectIn(objectIn(data, "quota"), "usages");
  const recorded: KimiRecorded[] = [];
  for (const [name, window] of WINDOWS) {
    const ratio = objectIn(objectIn(usages, name), "usedRatio");
    const reset = objectIn(objectIn(usages, name), "resetAt");
    if (typeof ratio !== "number" || !(ratio >= 0 && ratio <= 1)) continue;
    if (typeof reset !== "string" || reset === "" || Number.isNaN(Date.parse(reset))) continue;
    const percent = Number((ratio * 100).toPrecision(12));
    await recordReading(db, { engine: "kimi", window, percent, resetsAt: new Date(reset).toISOString(), source: KIMI_SOURCE, machine, seenAt: now.toISOString() });
    recorded.push({ window, percent });
  }
  return recorded;
}

export async function readKimiUsage({ command, signal }: { command: string; signal?: AbortSignal }): Promise<unknown> {
  const child = spawn(command, ["web", "--json", "--port", "0"], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  const ended = new Promise<void>((resolve) => {
    child.once("close", () => resolve());
    child.once("error", () => resolve());
  });
  let forced: NodeJS.Timeout | undefined;
  const stop = () => {
    child.kill("SIGTERM");
    forced ??= setTimeout(() => child.kill("SIGKILL"), STOP_WITHIN_MS);
  };
  signal?.addEventListener("abort", stop, { once: true });
  const deadline = setTimeout(stop, READY_WITHIN_MS + ANSWER_WITHIN_MS);
  try {
    const ready = await new Promise<{ origin: string; token: string }>((resolve, reject) => {
      child.once("error", () => reject(new Error("kimi could not be started")));
      child.once("close", () => reject(new Error("kimi ended before it was ready")));
      let pending = "";
      child.stdout!.setEncoding("utf8");
      const take = (chunk: string) => {
        pending += chunk;
        const end = pending.indexOf("\n");
        if (end === -1) return;
        child.stdout!.off("data", take);
        const line = pending.slice(0, end).replace(/\r$/, "");
        try {
          const parsed: unknown = JSON.parse(line);
          const origin = objectIn(parsed, "origin");
          const token = objectIn(parsed, "token");
          if (typeof origin !== "string" || typeof token !== "string" || token === "") throw new Error("no origin and token");
          resolve({ origin, token });
        } catch {
          reject(new Error("kimi's ready line was not the origin and token expected"));
        }
      };
      child.stdout!.on("data", take);
    });
    const answer = await fetch(new URL("/api/v1/oauth/usage", ready.origin), { headers: { authorization: `Bearer ${ready.token}` }, signal: AbortSignal.timeout(ANSWER_WITHIN_MS) }).catch(() => {
      throw new Error("kimi's usage route could not be reached");
    });
    if (!answer.ok) throw new Error(`kimi's usage route answered ${answer.status}`);
    return await answer.json().catch(() => {
      throw new Error("kimi's usage route did not answer JSON");
    });
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener("abort", stop);
    child.stdout?.destroy();
    stop();
    await ended;
    clearTimeout(forced);
  }
}

function executable(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findKimi(): string | undefined {
  const name = process.platform === "win32" ? "kimi.exe" : "kimi";
  const folders = [...(process.env.PATH ?? "").split(delimiter).filter((folder) => folder !== ""), join(homedir(), ".kimi-code", "bin")];
  return folders.map((folder) => join(folder, name)).find(executable);
}

const WINDOW_WORDS: Readonly<Record<PlanUsageWindow, string>> = { week: "week", month: "month", "five-hours": "five hours" };

export const kimiUsage = {
  async start(host: { log(line: string): void; readonly stopping: AbortSignal }): Promise<void> {
    const command = findKimi();
    if (command === undefined) {
      host.log("kimi usage: kimi was not found on PATH or in ~/.kimi-code/bin, so no Kimi plan usage is recorded");
      return;
    }
    try {
      const payload = await readKimiUsage({ command, signal: host.stopping });
      const where = locateLibrary();
      if (!where.found) {
        host.log(`kimi usage: read, but the library is not reachable: ${where.message}`);
        return;
      }
      const library = await connect(where.connect);
      try {
        const recorded = await recordKimiUsage(await planUsageStore(library), payload);
        host.log(recorded.length === 0 ? "kimi usage: the usage route gave no window to record" : `kimi usage: recorded ${recorded.map(({ window, percent }) => `${WINDOW_WORDS[window]} ${Math.round(percent)}%`).join(", ")}`);
      } finally {
        await library.close();
      }
    } catch (error) {
      host.log(`kimi usage: not recorded: ${error instanceof Error ? error.message : "an error"}`);
    }
  },
};
