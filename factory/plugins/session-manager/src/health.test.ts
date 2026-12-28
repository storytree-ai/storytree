import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { HEALTH_STEP, reportHealth } from "./health.js";
import { managerBrief, startRun } from "./run.js";

const now = new Date("2026-12-10T02:15:00.000Z");
const instructions = "---\nname: mint-box-overnight-manager\n---\n\nYou are the SESSION MANAGER.\n";
const WRITER = fileURLToPath(new URL("./bins/factory-health.ts", import.meta.url));

type Line = { session: string; harness: string; source: string; kind: string; state: string; why: string; did: string };

function recording() {
  const appended: Array<{ project: string; line: Line }> = [];
  return { appended, append: async (project: string, line: Line) => void appended.push({ project, line }) };
}

test("1.15 · the factory-health step names the writer by its absolute path in the factory (bins/factory-health.ts beside it, which exists) and the three flags, run with node --import tsx", () => {
  assert.ok(HEALTH_STEP.includes(`node --import tsx ${WRITER}`), HEALTH_STEP);
  assert.ok(path.isAbsolute(WRITER) && WRITER.endsWith(path.join("plugins", "session-manager", "src", "bins", "factory-health.ts")), WRITER);
  assert.ok(existsSync(WRITER), `the writer ${WRITER} does not exist`);
  for (const flag of ["--state", "--why", "--did"]) assert.ok(HEALTH_STEP.includes(flag), `${flag} in ${HEALTH_STEP}`);
  for (const state of ["running", "idle", "stuck"]) assert.ok(HEALTH_STEP.includes(state), `${state} in ${HEALTH_STEP}`);
});

test("1.15 · every run's brief ends with the factory-health step, after the projects and question-prep additions, both as managerBrief builds it and as startRun writes it", () => {
  assert.ok(managerBrief(instructions, now).trimEnd().endsWith(HEALTH_STEP.trimEnd()), managerBrief(instructions, now));
  assert.ok(managerBrief(instructions, now, "THE PROJECTS THE BOX NAMES\n\n- storytree-website").trimEnd().endsWith(HEALTH_STEP.trimEnd()));
  const dir = mkdtempSync(path.join(os.tmpdir(), "session-manager-health-"));
  const { files } = startRun({
    instructions, runsDir: path.join(dir, "runs"), runLane: [process.execPath, "-e", ""], repoDir: dir, env: process.env, now, home: dir,
    projects: [{ name: "storytree" }, { name: "storytree-website", checkout: path.join(dir, "website") }],
  });
  const brief = readFileSync(files.brief, "utf8");
  assert.match(brief, /storytree-website/);
  assert.ok(brief.trimEnd().endsWith(HEALTH_STEP.trimEnd()), brief.slice(-400));
});

test("1.15 · the factory-health step defines running as sessions working or work in flight (a claim held by a live session, a pull request with the watcher or in the merge queue, a cloud lane before its deadline), and idle and stuck as only when nothing is working or in flight", () => {
  const flat = HEALTH_STEP.replace(/\s+/g, " ");
  assert.match(flat, /running:[^.]*sessions are working[^.]*work is in flight/, flat);
  assert.match(flat, /claim held by a live session/, flat);
  assert.match(flat, /pull request[^.]*watcher[^.]*merge queue/, flat);
  assert.match(flat, /cloud lane before its deadline/, flat);
  assert.match(flat, /idle:[^.]*nothing is working[^.]*in flight/, flat);
  assert.match(flat, /stuck:[^.]*nothing is working[^.]*in flight/, flat);
  assert.doesNotMatch(flat, /running: sessions are working\./, flat);
});

test("1.16 · the writer appends one manager-reported line to storytree's activity log with the state, why and what the run did", async () => {
  const log = recording();
  await reportHealth(["--state", "idle", "--why", "nothing ready to work on", "--did", "released one stale claim"], log.append);
  assert.deepEqual(log.appended, [{
    project: "storytree",
    line: { session: "session-manager", harness: "session-manager", source: "tool", kind: "manager-reported", state: "idle", why: "nothing ready to work on", did: "released one stale claim" },
  }]);
});

test("1.16 · the writer accepts each of running, idle and stuck, and refuses, appending nothing, any other state naming the problem: Idle, paused, an empty state and a missing one", async () => {
  for (const state of ["running", "idle", "stuck"]) {
    const log = recording();
    await reportHealth(["--state", state, "--why", "w", "--did", "d"], log.append);
    assert.equal(log.appended.length, 1);
    assert.equal(log.appended[0]?.line.state, state);
  }
  for (const bad of [["--state", "Idle"], ["--state", "paused"], ["--state", ""], []]) {
    const log = recording();
    await assert.rejects(reportHealth([...bad, "--why", "w", "--did", "d"], log.append), (error: Error) => error instanceof Error && /state/i.test(error.message) && /running/.test(error.message), `refuses ${JSON.stringify(bad)}`);
    assert.deepEqual(log.appended, []);
  }
});

test("1.16 · the writer refuses, appending nothing, an empty or missing why and an empty or missing did, each message naming the flag", async () => {
  for (const [args, flag] of [
    [["--state", "idle", "--why", "", "--did", "d"], "why"],
    [["--state", "idle", "--did", "d"], "why"],
    [["--state", "idle", "--why", "w", "--did", ""], "did"],
    [["--state", "idle", "--why", "w"], "did"],
  ] as const) {
    const log = recording();
    await assert.rejects(reportHealth(args, log.append), (error: Error) => error instanceof Error && error.message.includes(flag), `refuses ${JSON.stringify(args)}`);
    assert.deepEqual(log.appended, []);
  }
});
