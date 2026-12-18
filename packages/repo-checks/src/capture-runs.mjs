import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RUNS = "packages/repo-checks/src/capture-runs.json";
const SCRIPT = /^(?:capture|build|proof)\.mjs$/;
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;

function within(folder, found) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) within(full, found);
    else if (SCRIPT.test(entry.name)) found.push(full);
  }
  return found;
}

export function captureScripts(root) {
  const packages = path.join(root, "packages");
  const found = [];
  for (const entry of readdirSync(packages, { withFileTypes: true })) {
    const testing = path.join(packages, entry.name, "testing");
    if (entry.isDirectory() && existsSync(testing)) within(testing, found);
  }
  return found.map((file) => path.relative(root, file).split(path.sep).join("/")).sort();
}

export function readRuns(root) {
  return JSON.parse(readFileSync(path.join(root, RUNS), "utf8")).runs;
}

export function checkCaptureRuns({ root, runs, log = console.log, error = console.error }) {
  const listed = new Set(runs.flatMap((run) => run.steps.map(([script]) => script)));
  const unlisted = captureScripts(root).filter((script) => !listed.has(script));
  const missing = [...listed].filter((script) => !existsSync(path.join(root, script)));
  const said = [];
  if (unlisted.length > 0) said.push(`No run in ${RUNS} lists these capture and build scripts; add each as a step of a run:\n${unlisted.map((script) => `  ${script}`).join("\n")}`);
  if (missing.length > 0) said.push(`${RUNS} lists these scripts, which do not exist; take each out:\n${missing.map((script) => `  ${script}`).join("\n")}`);
  if (said.length > 0) {
    error(said.join("\n"));
    return 1;
  }
  log(`${listed.size} capture and build scripts, each a step of a run`);
  return 0;
}

export function firstError(output) {
  const lines = output.split("\n");
  const caret = lines.findIndex((line) => /^\s*\^+\s*$/.test(line));
  const after = caret < 0 ? undefined : lines.slice(caret + 1).find((line) => line.trim() !== "");
  const named = lines.find((line) => /Error: /.test(line));
  return (after ?? named ?? lines.findLast((line) => line.trim() !== "") ?? "").trim();
}

function step(root, [script, ...args], timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", script, ...args], { cwd: root, env: process.env, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let timedOut = false;
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === "win32") child.kill("SIGKILL");
      else process.kill(-child.pid, "SIGKILL");
    }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0 && !timedOut, reason: timedOut ? `timed out after ${Math.round(timeoutMs / 1000)} s` : firstError(output) || `exited ${code}` });
    });
  });
}

export async function runCaptures({ root, runs, shard, timeoutMs = DEFAULT_TIMEOUT_MS, log = console.log, error = console.error }) {
  const chosen = shard === undefined ? runs : runs.filter((_, position) => position % shard.total === shard.index - 1);
  const failures = [];
  for (const run of chosen) {
    const last = run.steps.at(-1)[0];
    const limit = run.timeoutMinutes === undefined ? timeoutMs : run.timeoutMinutes * 60 * 1000;
    const started = Date.now();
    let outcome = { ok: true };
    for (const each of run.steps) {
      outcome = await step(root, each, limit);
      if (!outcome.ok) break;
    }
    log(`${outcome.ok ? "passed" : "failed"} ${last} (${Math.round((Date.now() - started) / 1000)} s)`);
    if (!outcome.ok) failures.push(`${last}: ${outcome.reason}`);
  }
  if (failures.length > 0) {
    error(`${failures.length} of ${chosen.length} capture runs failed:\n${failures.map((failure) => `  ${failure}`).join("\n")}`);
    return 1;
  }
  return 0;
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../../..", import.meta.url));
  const given = process.argv.find((arg) => arg.startsWith("--shard="));
  const [index, total] = given === undefined ? [] : given.slice("--shard=".length).split("/").map(Number);
  const shard = given === undefined ? undefined : { index, total };
  process.exitCode = process.argv.includes("--run")
    ? await runCaptures({ root, runs: readRuns(root), shard })
    : checkCaptureRuns({ root, runs: readRuns(root) });
}
