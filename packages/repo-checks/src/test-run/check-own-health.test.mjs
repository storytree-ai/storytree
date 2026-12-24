import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { connect } from "@storytree/library";
import { start as startPostgres } from "@storytree/local-postgres";
import { removeTemp } from "@storytree/test-waits";

import { runStoryTests } from "./check-own-health.mjs";
import { contractsOf } from "./test-run.mjs";

const root = fileURLToPath(new URL("../../../..", import.meta.url));

function standInRunHold(t, holder, take, signIn = { PGPASSWORD: "not-for-tests" }) {
  const dir = mkdtempSync(path.join(tmpdir(), "own-health-hold-"));
  const home = path.join(dir, "home");
  const factory = path.join(dir, "factory");
  const plugin = path.join(factory, "plugins", "my-lock");
  const events = path.join(dir, "events");
  mkdirSync(home, { recursive: true });
  mkdirSync(plugin, { recursive: true });
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ factory, "parts-off": ["my-lock"], "stand-ins": { "my-lock": "my-lock" } }));
  writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ name: "my-lock", storytree: { interface: 1, runHolds: [{ from: "./holds", export: "runHolds" }] }, exports: { "./holds": "./holds.cjs" } }));
  writeFileSync(path.join(plugin, "holds.cjs"), `const { appendFileSync } = require("node:fs"); const log = ${JSON.stringify(events)};
exports.runHolds = [{ name: "my lock", take: async ({ what }) => { ${take} } }];`);
  const given = { STORYTREE_HOME: home, STORYTREE_FACTORY: undefined, STORYTREE_HEAVY_LOCK_HOLDER: holder, ...signIn };
  const before = Object.fromEntries(Object.keys(given).map((name) => [name, process.env[name]]));
  const set = (values) => {
    for (const [name, value] of Object.entries(values)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  };
  set(given);
  t.after(async () => {
    set(before);
    await removeTemp(dir);
  });
  return { dir, events };
}

test("7.12 · `pnpm check:own-health` runs a story's tests through this repo's harness and reads back each one's result from their junit report", async (t) => {
  const { dir } = standInRunHold(t, undefined, "return () => {};");
  const file = path.join(dir, "kettle.test.mjs");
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
  const signIn = { PGPASSWORD: "not-for-tests", PGUSER: "storytree-ci-health", HEALTH_PG_ADDRESS: "postgres://library.example:5432/postgres" };
  const { dir } = standInRunHold(t, undefined, "return () => {};", signIn);
  const file = path.join(dir, "sealed.test.mjs");
  writeFileSync(file, [
    'import assert from "node:assert/strict";',
    'import { test } from "node:test";',
    'test("1.1 sees no sign-in", () => assert.deepEqual(Object.keys(process.env).filter((name) => /^(PG|HEALTH_PG_)/.test(name)), []));',
  ].join("\n"));
  const sealed = [["1.1 sees no sign-in", "passed", undefined]];
  const outside = await runStoryTests([file], root);
  assert.deepEqual(outside.results?.map(({ name, status, message }) => [name, status, message]), sealed, "started outside any run that holds the lock");
  process.env.STORYTREE_HEAVY_LOCK_HOLDER = "4242";
  const inside = await runStoryTests([file], root);
  assert.deepEqual(inside.results?.map(({ name, status, message }) => [name, status, message]), sealed, "started inside a run that holds the lock");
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

test("7.12 · `pnpm check:own-health` started inside a run that holds the heavy-run lock runs the stories' tests under that hold, asking for no slot when every other is held elsewhere, and reads back each one's result with no sign-in in their environment", async (t) => {
  const { dir, events } = standInRunHold(t, "4242", 'appendFileSync(log, "asked for " + what + "\\n"); throw new Error("every slot is held elsewhere");');
  const file = path.join(dir, "under-a-hold.test.mjs");
  writeFileSync(file, [
    'import assert from "node:assert/strict";',
    'import { test } from "node:test";',
    'test("1.1 sees no sign-in", () => assert.deepEqual(Object.keys(process.env).filter((name) => /^(PG|HEALTH_PG_)/.test(name)), []));',
    'test("1.2 pours", () => assert.fail("spilt"));',
    'test("1.3 whistles", { skip: "owner: needs a kettle" }, () => {});',
  ].join("\n"));
  const run = await runStoryTests([file], root);
  assert.deepEqual(run.results?.map(({ name, status }) => [name, status]), [["1.1 sees no sign-in", "passed"], ["1.2 pours", "failed"], ["1.3 whistles", "skipped"]], `the story's tests did not run under the outer hold (exit ${run.code})`);
  assert.equal(run.results.find(({ name }) => name === "1.3 whistles").message, "owner: needs a kettle");
  assert.notEqual(run.code, 0, "a failing test fails the run");
  assert.equal(existsSync(events), false, "no slot was asked for");
});

test("7.12 · `pnpm check:own-health` started outside any run that holds the heavy-run lock takes the run hold around the stories' tests and lets it go once they have run", async (t) => {
  const { dir, events } = standInRunHold(t, undefined, 'appendFileSync(log, "take for " + what + "\\n"); return () => appendFileSync(log, "release\\n");');
  const file = path.join(dir, "takes-a-hold.test.mjs");
  writeFileSync(file, [
    'import { appendFileSync } from "node:fs";',
    'import { test } from "node:test";',
    `test("1.1 runs under its own hold", () => appendFileSync(${JSON.stringify(events)}, "test\\n"));`,
  ].join("\n"));
  const run = await runStoryTests([file], root);
  assert.deepEqual(run.results?.map(({ name, status }) => [name, status]), [["1.1 runs under its own hold", "passed"]], `the story's test did not run (exit ${run.code})`);
  assert.equal(run.code, 0, "the run passes");
  assert.equal(readFileSync(events, "utf8"), "take for pnpm test\ntest\nrelease\n");
});

const refusedSlot = 'appendFileSync(log, "asked for " + what + "\\n"); throw new Error("every slot is held elsewhere");';

test("7.12 · `pnpm check:own-health` started inside a run that holds the heavy-run lock tells each story's test which run holds it", async (t) => {
  const { dir } = standInRunHold(t, "4242", refusedSlot);
  const file = path.join(dir, "told.test.mjs");
  writeFileSync(file, [
    'import assert from "node:assert/strict";',
    'import { test } from "node:test";',
    'test("1.1 is told who holds the lock", () => assert.equal(process.env.STORYTREE_HEAVY_LOCK_HOLDER, "4242"));',
  ].join("\n"));
  const run = await runStoryTests([file], root);
  assert.deepEqual(run.results?.map(({ name, status, message }) => [name, status, message]), [["1.1 is told who holds the lock", "passed", undefined]]);
});

test("7.12 · `pnpm check:own-health` started inside a run that holds the heavy-run lock lets a run a story's test starts itself go under that hold, asking for no slot", async (t) => {
  const { dir, events } = standInRunHold(t, "4242", refusedSlot);
  const nested = path.join(dir, "nested.test.mjs");
  writeFileSync(nested, [
    'import { test } from "node:test";',
    'test("2.1 runs nested", () => {});',
  ].join("\n"));
  const file = path.join(dir, "starts-a-run.test.mjs");
  writeFileSync(file, [
    'import assert from "node:assert/strict";',
    'import { test } from "node:test";',
    `import { runStoryTests } from ${JSON.stringify(new URL("./check-own-health.mjs", import.meta.url).href)};`,
    'test("1.1 starts a run of its own", async () => {',
    `  const run = await runStoryTests([${JSON.stringify(nested)}], ${JSON.stringify(root)});`,
    '  assert.deepEqual(run.results?.map(({ name, status }) => [name, status]), [["2.1 runs nested", "passed"]]);',
    '});',
  ].join("\n"));
  const run = await runStoryTests([file], root);
  assert.equal(existsSync(events), false, "the run the story's test started asked for a slot");
  assert.deepEqual(run.results?.map(({ name, status }) => [name, status]), [["1.1 starts a run of its own", "passed"]], `the nested run did not go under the outer hold (exit ${run.code})`);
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

test("7.29 · `pnpm check:own-health --factory <folder>` leaves out a plugin this computer's loader takes from another folder, naming that folder, and records nothing for it", async (t) => {
  const made = (prefix) => {
    const folder = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
    t.after(() => removeTemp(folder));
    return folder;
  };
  const factory = made("own-health-factory-");
  const elsewhere = made("own-health-loaded-");
  const home = mkdtempSync(path.join(tmpdir(), "own-health-home-"));
  mkdirSync(path.join(factory, "plugins", "kettle"), { recursive: true });
  writeFileSync(path.join(factory, "plugins", "kettle", "package.json"), JSON.stringify({ name: "kettle" }));
  execFileSync("git", ["init", "-q"], { cwd: factory });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "factory"], { cwd: factory });
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ factory: elsewhere }));

  t.after(() => removeTemp(home));
  const inLibrary = async (body) => {
    const server = await startPostgres({ dataDir: path.join(home, "pgdata") });
    try {
      const storytree = await connect({ url: server.url });
      try {
        const library = await storytree.openProject("storytree");
        try {
          await body(library);
        } finally {
          await library.close();
        }
      } finally {
        await storytree.close();
      }
    } finally {
      await server.stop();
    }
  };

  await inLibrary((library) => library.importPluginPlan("kettle", { story: { title: "Boil the water" }, capabilities: [{ title: "1 · Boiling", contracts: [{ title: "1.1 · It boils" }] }] }));
  const env = { ...process.env, STORYTREE_HOME: home };
  delete env.STORYTREE_FACTORY;
  delete env.GITHUB_ACTIONS;
  const run = spawnSync(process.execPath, ["--import", "tsx", door, "--factory", factory], { cwd: root, encoding: "utf8", env });
  const said = `${run.stdout}${run.stderr}`;
  assert.ok(said.split("\n").some((line) => line.includes("plugins/kettle") && line.includes(elsewhere)), `no line leaves out plugins/kettle, naming ${elsewhere}:\n${said}`);
  assert.equal(run.status, 0, said);
  await inLibrary(async (library) => {
    const { stories } = await library.projectTree();
    assert.deepEqual(await library.healthHistory(contractsOf(stories[0]).contractIds.get("1.1")), []);
  });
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
