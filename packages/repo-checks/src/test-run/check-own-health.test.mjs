import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import { runStoryTests } from "./check-own-health.mjs";

const root = fileURLToPath(new URL("../../../..", import.meta.url));

test("7.12 · `pnpm check:own-health` runs a story's tests through this repo's harness and reads back each one's result from their junit report", async (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), "own-health-run-"));
  t.after(() => removeTemp(folder));
  const file = path.join(folder, "kettle.test.mjs");
  writeFileSync(file, [
    'import assert from "node:assert/strict";',
    'import { test } from "node:test";',
    'test("1.1 boils", () => {});',
    'test("1.2 pours", () => assert.fail("spilt"));',
    'test("1.3 whistles", { skip: "owner: needs a kettle" }, () => {});',
  ].join("\n"));
  const run = await runStoryTests([file], root);
  assert.notEqual(run.code, 0, "a failing test fails the run");
  assert.deepEqual(run.results?.map(({ name, status }) => [name, status]), [["1.1 boils", "passed"], ["1.2 pours", "failed"], ["1.3 whistles", "skipped"]]);
  assert.equal(run.results?.find(({ name }) => name === "1.3 whistles")?.message, "owner: needs a kettle");
});

test("7.12 · `pnpm check:own-health` runs the stories' tests without the library's sign-in: no PG* or HEALTH_PG_* variable reaches them", async (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), "own-health-env-"));
  const given = { PGPASSWORD: "not-for-tests", PGUSER: "storytree-ci-health", HEALTH_PG_ADDRESS: "postgres://library.example:5432/postgres" };
  const before = Object.fromEntries(Object.keys(given).map((name) => [name, process.env[name]]));
  Object.assign(process.env, given);
  t.after(async () => {
    for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    await removeTemp(folder);
  });
  const file = path.join(folder, "sealed.test.mjs");
  writeFileSync(file, [
    'import assert from "node:assert/strict";',
    'import { test } from "node:test";',
    'test("1.1 sees no sign-in", () => assert.deepEqual(Object.keys(process.env).filter((name) => /^(PG|HEALTH_PG_)/.test(name)), []));',
  ].join("\n"));
  const run = await runStoryTests([file], root);
  assert.deepEqual(run.results?.map(({ name, status, message }) => [name, status, message]), [["1.1 sees no sign-in", "passed", undefined]]);
});

test("7.12 · `pnpm check:own-health` run inside a run holding the heavy-run lock as a library lease still runs the stories' tests and reads back each one's result", async (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), "own-health-lease-"));
  const before = process.env.STORYTREE_HEAVY_LOCK_HOLDER;
  process.env.STORYTREE_HEAVY_LOCK_HOLDER = "4242";
  t.after(async () => {
    if (before === undefined) delete process.env.STORYTREE_HEAVY_LOCK_HOLDER; else process.env.STORYTREE_HEAVY_LOCK_HOLDER = before;
    await removeTemp(folder);
  });
  const file = path.join(folder, "leased.test.mjs");
  writeFileSync(file, [
    'import { test } from "node:test";',
    'test("1.1 runs under a leased outer run", () => {});',
  ].join("\n"));
  const run = await runStoryTests([file], root);
  assert.equal(run.code, 0, "the inner run passes");
  assert.deepEqual(run.results?.map(({ name, status }) => [name, status]), [["1.1 runs under a leased outer run", "passed"]]);
});

const door = fileURLToPath(new URL("../door/check-own-health.mjs", import.meta.url));
const inCi = (address) => ({ ...process.env, GITHUB_ACTIONS: "true", HEALTH_PG_ADDRESS: address });

test("7.12 · `pnpm check:own-health` run as a script in CI with no library address says nothing was recorded and exits 0", () => {
  const run = spawnSync(process.execPath, ["--import", "tsx", door], { cwd: root, encoding: "utf8", env: inCi("") });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^CI has no library to record health in: the repository variable HEALTH_PG_ADDRESS is unset/);
});

test("7.12 · `pnpm check:own-health` interrupted while it waits on the library says it is stopping Postgres and exits 130", { skip: process.platform === "win32" && "platform:posix: Windows has no SIGINT to deliver to a child" }, async (t) => {
  const silent = net.createServer(() => {});
  await new Promise((resolve) => silent.listen(0, "127.0.0.1", resolve));
  t.after(() => silent.close());
  const child = spawn(process.execPath, ["--import", "tsx", door], { cwd: root, env: inCi(`postgres://storytree@127.0.0.1:${silent.address().port}/postgres`), stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => child.kill("SIGKILL"));
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const closed = new Promise((resolve) => child.on("close", (code, signal) => resolve({ code, signal })));
  await new Promise((resolve) => child.stdout.on("data", (chunk) => String(chunk).includes("the library at") && resolve()));
  child.kill("SIGINT");
  assert.deepEqual(await closed, { code: 130, signal: null }, stderr);
  assert.match(stderr, /check: interrupted; stopping Postgres/);
});

function stepEnv(workflow, opener) {
  const lines = readFileSync(path.join(root, ".github/workflows", workflow), "utf8").split("\n");
  const start = lines.findIndex((line) => opener.test(line));
  assert.notEqual(start, -1, `${workflow} has a step opening with ${opener}`);
  const indent = lines[start].search(/\S/);
  const end = lines.findIndex((line, at) => at > start && line.trim() !== "" && line.search(/\S/) <= indent);
  const step = lines.slice(start + 1, end === -1 ? undefined : end);
  const envAt = step.findIndex((line) => /^\s*env:\s*$/.test(line));
  assert.notEqual(envAt, -1, `${workflow}'s step ${opener} has an env block`);
  const envIndent = step[envAt].search(/\S/);
  const env = {};
  for (const line of step.slice(envAt + 1)) {
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    if (line.search(/\S/) <= envIndent) break;
    const text = line.trim();
    const colon = text.indexOf(":");
    const key = text.slice(0, colon);
    if (colon > 0 && /^[A-Za-z_]\w*$/.test(key)) env[key] = text.slice(colon + 1).trim();
  }
  return env;
}

test("7.25 · own-health.yml's `Record own health` step sets STORYTREE_UNIT_LIMIT_MS to the value ci.yml's `pnpm run test` step sets", () => {
  const ci = stepEnv("ci.yml", /^\s*- run: pnpm run test\b/).STORYTREE_UNIT_LIMIT_MS;
  const ownHealth = stepEnv("own-health.yml", /^\s*- name: Record own health\s*$/).STORYTREE_UNIT_LIMIT_MS;
  assert.match(ci ?? "", /^\d+$/, "ci.yml's test step sets a per-unit time limit");
  assert.equal(ownHealth, ci, "own-health.yml's Record own health step runs each story's tests under CI's per-unit time limit");
});
