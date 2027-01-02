import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import { killWaitProblems, killWaitRepoProblems } from "./kill-wait.mjs";
import { RULES } from "./index.mjs";

const FILE = "packages/agent-pool/src/runner.mjs";
const messages = (text) => killWaitProblems(FILE, text.join("\n"));
const problem = (line, name) => `${FILE}:${line} the wait after SIGKILL reuses ${name}, the graceful-shutdown bound; give the forced kill its own wait (escape_e96183accd07)`;

const RUNNER = [
  `  const survivors = await until(settleMs);`,
  `  if (!survivors.length) return;`,
  `  signal(survivors.map((one) => one.pid), "SIGTERM");`,
  `  const stubborn = await until(graceMs);`,
  `  signal(stubborn.map((one) => one.pid), "SIGKILL");`,
  `  if (stubborn.length) await until(graceMs);`,
  `  const killed = new Set(stubborn.map((one) => one.pid));`,
];
const DRIVE_BEFORE = [
  `    await endTree(pid, "SIGTERM");`,
  `    if (!await until(() => !groupAlive(pid), graceMs)) {`,
  `      await endTree(pid, "SIGKILL");`,
  `      await until(() => !groupAlive(pid), graceMs);`,
  `    }`,
];
const DRIVE_AFTER = [
  `    const gone = () => !groupAlive(pid) && (child.exitCode !== null || child.signalCode !== null);`,
  `    await endTree(pid, "SIGTERM");`,
  `    if (!await until(gone, graceMs)) {`,
  `      await endTree(pid, "SIGKILL");`,
  `      await until(gone, KILL_WAIT_MS);`,
  `    }`,
];

test("14.13 · pnpm lint's kill-wait rule refuses a SIGKILL sent within 6 lines after a SIGTERM whose following wait reuses the timeout-shaped name that bounded the wait between them, naming the file, the SIGKILL line, that name and escape_e96183accd07; the forced kill with its own bound, a type union, a SIGKILL far from the SIGTERM, a reuse only before or only beyond two lines after, and a reused name that is no timeout pass", () => {
  const names = RULES.map(({ name }) => name);
  assert.ok(names.includes("kill-wait"), names.join(", "));
  assert.equal(names[names.indexOf("process-match") + 1], "kill-wait");
  assert.equal(RULES.find(({ name }) => name === "kill-wait").problems, killWaitRepoProblems);

  assert.deepEqual(messages(RUNNER), [problem(5, "graceMs")]);
  assert.deepEqual(messages(DRIVE_BEFORE), [problem(3, "graceMs")]);
  assert.deepEqual(messages([`child.kill("SIGTERM");`, `await until(done, STOP_TIMEOUT);`, `child.kill("SIGKILL");`, `await until(done, STOP_TIMEOUT);`]), [problem(3, "STOP_TIMEOUT")]);

  assert.deepEqual(messages(DRIVE_AFTER), []);
  assert.deepEqual(messages(RUNNER.map((line) => line.replace("if (stubborn.length) await until(graceMs)", "if (stubborn.length) await until(killWaitMs)"))), []);
  assert.deepEqual(messages([`signal(...), "SIGTERM");`, `const stubborn = await until(graceMs);`, `signal(...), "SIGKILL");`, `if (stubborn.length) await until(KILL_WAIT_MS);`]), []);
  assert.deepEqual(messages([`function endTree(pid: number, signal: "SIGTERM" | "SIGKILL"): Promise<void> {`, `  await until(graceMs);`, `  child.kill("SIGKILL");`, `  await until(graceMs);`]), []);
  assert.deepEqual(messages([`child.kill("SIGTERM");`, `await until(done, graceMs);`, ...Array(10).fill(`work();`), `child.kill("SIGKILL");`, `await until(done, graceMs);`]), []);
  assert.deepEqual(messages([`child.kill("SIGTERM");`, `child.kill("SIGKILL");`, `await until(done, graceMs);`]), []);
  assert.deepEqual(messages([`child.kill("SIGTERM");`, `await until(done, graceMs);`, `child.kill("SIGKILL");`, `work();`, `work();`, `await until(done, graceMs);`]), []);
  assert.deepEqual(messages([`child.kill("SIGTERM");`, `await until(pids);`, `child.kill("SIGKILL");`, `await until(pids);`]), []);
});

test("14.13 · killWaitRepoProblems reads only tracked non-test .js, .mjs, .ts and .tsx files under packages/ and apps/: a tracked source's reused wait is one problem at its file and line, and an untracked source, a tracked test file and a tracked non-source holding the same lines are none", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "kill-wait-"));
  t.after(() => removeTemp(root));
  const offending = `${DRIVE_BEFORE.join("\n")}\n`;
  const files = {
    "apps/desktop/src/stop.ts": offending,
    "packages/loose/src/stop.ts": offending,
    "packages/kept/src/stop.test.ts": offending,
    "packages/kept/docs/stop.md": offending,
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  execFileSync("git", ["init", "-q"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  execFileSync("git", ["add", "--", "apps/desktop/src/stop.ts", "packages/kept/src/stop.test.ts", "packages/kept/docs/stop.md"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });

  assert.deepEqual(await killWaitRepoProblems(root), [
    "apps/desktop/src/stop.ts:3 the wait after SIGKILL reuses graceMs, the graceful-shutdown bound; give the forced kill its own wait (escape_e96183accd07)",
  ]);
});

test("14.13 · this repository's tracked sources give every forced kill its own wait: pnpm lint's kill-wait rule finds no problem in them", async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
  assert.deepEqual(await killWaitRepoProblems(root), []);
});

test("14.18 · pnpm lint's kill-wait rule reports a breach in a tracked source file under factory/plugins/ as it does one under packages/", async (t) => {
  const OFFENDS = `${RUNNER.join("\n")}\n`;
  const root = mkdtempSync(path.join(tmpdir(), "kill-wait-factory-"));
  t.after(() => removeTemp(root));
  const files = {
    "factory/plugins/voice/src/held.mjs": OFFENDS,
    "factory/plugins/voice/src/held.test.mjs": OFFENDS,
    "factory/plugins/voice/src/loose.mjs": OFFENDS,
    "docs/factory/plugins/voice/src/held.mjs": OFFENDS,
    "packages/x/src/held.mjs": OFFENDS,
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  execFileSync("git", ["init", "-q"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  execFileSync("git", ["add", "--", ...Object.keys(files).filter((file) => !file.endsWith("/loose.mjs"))], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });

  const reuses = (file) => `${file}:5 the wait after SIGKILL reuses graceMs, the graceful-shutdown bound; give the forced kill its own wait (escape_e96183accd07)`;
  assert.deepEqual((await killWaitRepoProblems(root)).sort(), [reuses("factory/plugins/voice/src/held.mjs"), reuses("packages/x/src/held.mjs")]);
});

test("14.21 · killWaitRepoProblems returns exactly the kept source's problem when another tracked offending source is deleted from disk and the deletion is not staged", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "kill-wait-deleted-"));
  t.after(() => removeTemp(root));
  const offending = `${DRIVE_BEFORE.join("\n")}\n`;
  for (const file of ["apps/desktop/src/gone.ts", "packages/kept/src/stop.ts"]) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), offending);
  }
  execFileSync("git", ["init", "-q"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  execFileSync("git", ["add", "-A"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  rmSync(path.join(root, "apps/desktop/src/gone.ts"));

  assert.deepEqual(await killWaitRepoProblems(root), [
    "packages/kept/src/stop.ts:3 the wait after SIGKILL reuses graceMs, the graceful-shutdown bound; give the forced kill its own wait (escape_e96183accd07)",
  ]);
});
