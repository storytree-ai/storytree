import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { type Line, type NewLine } from "@storytree/library";
import pg from "pg";
import { openActivityLog } from "../activity/index.js";
import { buildHook } from "./hook-bin.js";
import { queueFolder } from "../hooks/queue.js";
import type { HookReading } from "../hooks/timing.js";
import { removeTempDir, writeMarker } from "@storytree/project-and-caller/testing/folders";
import { approveCheckout, placeTestServer, testServerUrl } from "@storytree/project-and-caller/testing/pg";

export const FIXTURES = fileURLToPath(new URL("../hooks/fixtures/", import.meta.url));

export const MACHINE = hostname().trim();

export function recorded(harness: "claude-code" | "codex", name: string, folder: string): string {
  const input = JSON.parse(readFileSync(path.join(FIXTURES, harness, `${name}.json`), "utf8")) as Record<string, unknown>;
  return JSON.stringify({ ...input, cwd: folder });
}

export interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
  ms: number;
}

export function runHook(harness: string, input: string, storytreeHome: string, flags: readonly string[] = [], env: NodeJS.ProcessEnv = {}): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const child = spawn(process.execPath, [hook, harness, ...flags], {
      env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: undefined, STORYTREE_MODEL: undefined, ANTHROPIC_MODEL: undefined, BASH_MAX_TIMEOUT_MS: undefined, STORYTREE_FACTORY: undefined, ...env, STORYTREE_HOME: storytreeHome },
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", reject);
    child.on("exit", (code) => resolve({ code, stdout, stderr, ms: performance.now() - started }));
    child.stdin.end(input);
  });
}

export function storytreeHome(dir: string, running: boolean): string {
  const home = path.join(dir, "storytree-home");
  mkdirSync(home, { recursive: true });
  if (running) placeTestServer(path.join(home, "pgdata"));
  return home;
}

export async function projectFolder(dir: string, project: string, home: string = path.join(dir, "storytree-home")): Promise<string> {
  const folder = path.join(dir, "site");
  mkdirSync(folder, { recursive: true });
  writeMarker(folder, `${JSON.stringify({ project })}\n`);
  await approveCheckout(folder, project, home);
  return folder;
}

export async function linesOf(project: string, { starts = false } = {}): Promise<Line[]> {
  const log = await openActivityLog(testServerUrl());
  try {
    return (await log.since(project, 0)).lines.filter((line) => starts || (line.kind !== "machine-started" && line.kind !== "hook-times"));
  } finally {
    await log.close();
  }
}

export function waitingLines(home: string): NewLine[] {
  const folder = queueFolder(home);
  if (!existsSync(folder)) return [];
  return readdirSync(folder).filter((name) => name.endsWith(".jsonl")).sort()
    .flatMap((name) => readFileSync(path.join(folder, name), "utf8").trim().split("\n").map((text) => (JSON.parse(text) as { line: NewLine }).line));
}

export async function hookReadings(home: string, project: string): Promise<HookReading[] | undefined> {
  const moving = () => readdirSync(home).some((name) => name.endsWith(".taking") && sizeOf(path.join(home, name)) > 0);
  if (moving()) return undefined;
  const uploaded = (await linesOf(project, { starts: true })).flatMap((line) => (line.kind === "hook-times" ? line.readings : []));
  const times = path.join(home, "hook-times.jsonl");
  const waiting = existsSync(times) ? readFileSync(times, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as HookReading) : [];
  return moving() ? undefined : [...uploaded, ...waiting].sort((one, other) => one.at.localeCompare(other.at));
}

export function sizeOf(file: string): number {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

export async function linesAnywhereFor(session: string, except: readonly string[] = []): Promise<number> {
  const url = new URL(testServerUrl());
  url.pathname = "/storytree-activity";
  const client = new pg.Client({ connectionString: url.href });
  try {
    await client.connect();
  } catch (error) {
    if ((error as { code?: string }).code === "3D000") return 0;
    throw error;
  }
  try {
    const { rows } = await client.query<{ count: string }>("SELECT count(*) FROM activity WHERE session = $1 AND kind <> ALL($2::text[])", [session, [...except]]);
    return Number(rows[0]!.count);
  } finally {
    await client.end();
  }
}

export function written(line: Line): Omit<Line, "seq" | "at" | "transcript"> {
  const { seq: _seq, at: _at, transcript: _transcript, ...rest } = line;
  return rest;
}

export function addedContext(ran: Ran): string | undefined {
  if (ran.stdout === "") return undefined;
  const output = JSON.parse(ran.stdout) as { hookSpecificOutput?: { hookEventName?: string; additionalContext?: string } };
  assert.equal(output.hookSpecificOutput?.hookEventName, "UserPromptSubmit");
  return output.hookSpecificOutput?.additionalContext;
}

export function prompted(harness: "claude-code" | "codex", folder: string, prompt: string, session: string): string {
  return JSON.stringify({ ...JSON.parse(recorded(harness, "user-prompt-submit", folder)), prompt, session_id: session });
}

export async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

let bins: string;
export let hook: string;

export function useHookBuild(): void {
  before(async () => {
    bins = mkdtempSync(path.join(tmpdir(), "storytree-link-bins-"));
    hook = await buildHook(bins);
  });

  after(async () => {
    await removeTempDir(bins);
  });
}
