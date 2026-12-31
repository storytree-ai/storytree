import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { scaled } from "@storytree/test-waits";

import * as runner from "../runner/index.ts";

const cli = createRequire(import.meta.url).resolve("@playwright/test/cli");
const runnerEntry = JSON.stringify(pathToFileURL(path.resolve(import.meta.dirname, "../door/runner.ts")).href);

export function fixtureFolder(prefix: string): string {
  const folder = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  write(folder, "package.json", JSON.stringify({ type: "module" }));
  return folder;
}

export function write(folder: string, file: string, text: string): string {
  const target = path.join(folder, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text);
  return target;
}

export function config(folder: string, settings: { results?: string; pictures?: string } = {}): void {
  const all = { testDir: path.join(folder, "tests"), output: path.join(folder, "output"), ...settings };
  write(folder, "playwright.config.ts", `import { browserTests } from ${runnerEntry};\nexport default browserTests(${JSON.stringify(all)});\n`);
}

export function testFile(folder: string, name: string, body: string): string {
  return write(folder, path.join("tests", name), testSource(body));
}

export interface Ran {
  readonly status: number | null;
  readonly output: string;
}

function environment(env: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...process.env, CI: "1", FORCE_COLOR: "0", ...env };
  delete merged.NODE_TEST_CONTEXT;
  for (const [name, value] of Object.entries(merged)) if (value === undefined) delete merged[name];
  return merged;
}

function node(args: readonly string[], cwd: string, env: NodeJS.ProcessEnv): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, env, timeout: scaled(120_000), killSignal: "SIGKILL" });
    let output = "";
    child.stdout.on("data", chunk => { output += String(chunk); });
    child.stderr.on("data", chunk => { output += String(chunk); });
    child.once("error", reject);
    child.once("close", (status, signal) => resolve({ status, output: signal === null ? output : `${output}\nended by ${signal}` }));
  });
}

export function playwrightTest(folder: string, env: Record<string, string | undefined> = {}, args: string[] = []): Promise<Ran> {
  const merged = environment({ CAPTURE_CHANNEL: process.env.CAPTURE_CHANNEL ?? "chrome", ...env });
  return node([cli, "test", "-c", path.join(folder, "playwright.config.ts"), ...args], folder, merged);
}

export const NO_BROWSER_NAMED = { CAPTURE_CHROMIUM: undefined, PLANET_CHROMIUM: undefined, CAPTURE_CHANNEL: undefined };

export interface RunnerRun {
  readonly root: string;
  readonly files: string[];
  readonly output: string;
  readonly results?: string;
  readonly timeoutMs?: number;
  readonly titles?: string[];
  readonly reporters?: string[];
}

type RunnerCommand = (run: RunnerRun) => { args: string[]; env: Record<string, string> };

export function runnerCommand(run: RunnerRun, env: Record<string, string | undefined> = {}): Promise<Ran> {
  const merged = environment({ ...NO_BROWSER_NAMED, ...env });
  const names = Object.keys(NO_BROWSER_NAMED);
  const before = names.map(name => [name, process.env[name]] as const);
  const set = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  let command: ReturnType<RunnerCommand>;
  try {
    for (const name of names) set(name, merged[name]);
    command = (runner as unknown as { browserTestCommand: RunnerCommand }).browserTestCommand(run);
  } finally {
    for (const [name, value] of before) set(name, value);
  }
  return node(command.args, run.root, { ...merged, ...command.env });
}

export function testSource(body: string): string {
  return `import { expect, test } from ${runnerEntry};\n${body}\n`;
}

export function filesUnder(folder: string): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => path.relative(folder, path.join(entry.parentPath, entry.name)))
    .sort();
}

export function once<T>(make: () => Promise<T>): () => Promise<T> {
  let made: Promise<T> | undefined;
  return () => made ??= make();
}
