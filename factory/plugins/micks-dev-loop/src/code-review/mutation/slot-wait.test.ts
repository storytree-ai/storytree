import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";

import { quietFor, removeTemp, waitUntil } from "@storytree/test-waits";

import "../testing/no-host-factory.js";

import { testServerUrl, withLibrary } from "../testing/pg.js";
import { mutationReport, mutationText, openReviews, runTests, worktreeChange, type TestRun } from "../index.js";
import * as codeReview from "../index.js";
import { adding, write, PACKAGE, checkout, plan, MINUTE } from "./testing/mutation-fixtures.js";

function configureHeavyHome(home: string): NodeJS.ProcessEnv {
  const url = new URL(testServerUrl());
  const PGPASSWORD = decodeURIComponent(url.password);
  url.password = "";
  writeFileSync(join(home, "settings.json"), JSON.stringify({ library: { location: "postgres", address: url.href } }));
  return { PGPASSWORD };
}

async function openHeavyLeaseQueue(homes: string[]): Promise<{
  tickets(home: string): Promise<Array<{ pid: number; heldAt?: Date }>>;
  close(): Promise<void>;
}> {
  const { connect } = await import("@storytree/library");
  const fromStorytree = createRequire(new URL("../../../../../../package.json", import.meta.url));
  const leasesPath = createRequire(fromStorytree.resolve("@storytree/session-management")).resolve("@storytree/leases");
  const { leasesPool, queueOf } = await import(pathToFileURL(leasesPath).href);
  const server = await connect({ url: testServerUrl() });
  const db = await leasesPool(server);
  const key = (home: string) => `heavy-runs:${hostname()}:${home}`;
  return {
    tickets: (home: string) => queueOf(db, key(home)),
    close: async () => {
      await db.query("DELETE FROM lease_tickets WHERE key = ANY($1)", [homes.map(key)]);
      await server.close();
    },
  };
}

test("20.50 · each real runTests invocation holds a file-scoped light slot inherited by its test processes, so a nested full heavy run proceeds while a separate live process holds the full heavy lease", { timeout: 60_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "qa-run-tests-lock-home-"));
  const root = mkdtempSync(join(tmpdir(), "qa-run-tests-lock-root-"));
  const heavyLock = new URL("../../heavy-lock.mjs", import.meta.url).href;
  const env: NodeJS.ProcessEnv = { ...process.env, STORYTREE_HOME: home, ...configureHeavyHome(home) };
  delete env.STORYTREE_HEAVY_LOCK_HOLDER;
  const queue = await openHeavyLeaseQueue([home]);
  const holder = spawn(process.execPath, ["--input-type=module", "-e", [
    `import { acquireHeavyLock } from ${JSON.stringify(heavyLock)};`,
    "await acquireHeavyLock({ root: process.cwd(), what: 'desktop-lag-holder', log: () => {} });",
    "console.log('holding');",
    "setInterval(() => {}, 1000);",
  ].join("\n")], { cwd: home, env, stdio: ["ignore", "pipe", "pipe"] });
  let holderOutput = "";
  holder.stdout.on("data", (chunk) => { holderOutput += chunk; });
  holder.stderr.on("data", (chunk) => { holderOutput += chunk; });
  const holderDone = new Promise<void>((resolve) => holder.once("close", () => resolve()));
  const nestedError = join(root, "nested-error.txt");
  try {
    await waitUntil(() => holderOutput.includes("holding"), 20_000, `the separate holder to take the full heavy lock: ${holderOutput}`);
    write(root, { "heavy.test.mjs": [
      "import { writeFileSync } from \"node:fs\";",
      "import { test } from \"node:test\";",
      `import { acquireHeavyLock } from ${JSON.stringify(heavyLock)};`,
      "test(\"nested full heavy run inherits the light slot\", async () => {",
      "  try {",
      "    const release = await acquireHeavyLock({ root: process.cwd(), what: 'desktop-lag', waitMs: 0, log: () => {} });",
      "    await release();",
      "  } catch (error) {",
      `    writeFileSync(${JSON.stringify(nestedError)}, error.message);`,
      "    throw error;",
      "  }",
      "});",
    ].join("\n") + "\n" });
    const held = await queue!.tickets(home);
    assert.deepEqual(held.map((entry) => ({ pid: entry.pid, held: entry.heldAt !== undefined })), [{ pid: holder.pid, held: true }]);
    const result = await runTests(root, ["heavy.test.mjs"], 30_000, env);
    const error = existsSync(nestedError) ? readFileSync(nestedError, "utf8") : undefined;
    assert.deepEqual({ passed: result.passed, passing: result.passing, failing: result.failing, error }, {
      passed: true,
      passing: ["heavy.test.mjs:4:1 nested full heavy run inherits the light slot"],
      failing: [],
      error: undefined,
    }, error);
    assert.deepEqual(await queue!.tickets(home), held, "the separate holder keeps the full heavy lease");
  } finally {
    holder.kill("SIGKILL");
    await holderDone;
    await queue.close();
    await removeTemp(root);
    await removeTemp(home);
  }
});

test("20.50 · two overlapping runTests invocations with different STORYTREE_HOMEs each give their nested full heavy run its own light-slot hold and leave both separate full holders intact", { timeout: 60_000 }, async () => {
  const heavyLock = new URL("../../heavy-lock.mjs", import.meta.url).href;
  const names = ["STORYTREE_HOME", "STORYTREE_HEAVY_LOCK_HOLDER"] as const;
  const previous = names.map((name) => [name, process.env[name]] as const);
  const machines = ["one", "two"].map((label) => {
    const home = mkdtempSync(join(tmpdir(), `qa-run-tests-overlap-${label}-home-`));
    const root = mkdtempSync(join(tmpdir(), `qa-run-tests-overlap-${label}-root-`));
    const env: NodeJS.ProcessEnv = { ...process.env, STORYTREE_HOME: home, ...configureHeavyHome(home) };
    delete env.STORYTREE_HEAVY_LOCK_HOLDER;
    const holder = spawn(process.execPath, ["--input-type=module", "-e", [
      `import { acquireHeavyLock } from ${JSON.stringify(heavyLock)};`,
      `await acquireHeavyLock({ root: process.cwd(), what: ${JSON.stringify(`desktop-lag-holder-${label}`)}, log: () => {} });`,
      "console.log('holding');",
      "setInterval(() => {}, 1000);",
    ].join("\n")], { cwd: home, env, stdio: ["ignore", "pipe", "pipe"] });
    let holderOutput = "";
    holder.stdout.on("data", (chunk) => { holderOutput += chunk; });
    holder.stderr.on("data", (chunk) => { holderOutput += chunk; });
    const holderDone = new Promise<void>((resolve) => holder.once("close", () => resolve()));
    return { label, home, root, env, holder, holderDone, holderOutput: () => holderOutput, nestedError: join(root, "nested-error.txt") };
  });
  let queue: Awaited<ReturnType<typeof openHeavyLeaseQueue>> | undefined;
  try {
    queue = await openHeavyLeaseQueue(machines.map((machine) => machine.home));
    for (const machine of machines) {
      write(machine.root, { "heavy.test.mjs": [
        "import assert from \"node:assert/strict\";",
        "import { readdirSync, readFileSync, writeFileSync } from \"node:fs\";",
        "import { test } from \"node:test\";",
        `import { acquireHeavyLock } from ${JSON.stringify(heavyLock)};`,
        "test(\"nested full heavy run inherits its own light slot\", async () => {",
        "  try {",
        "    const slots = readdirSync(process.env.STORYTREE_HOME).filter((name) => name.startsWith('heavy-run.light-'));",
        "    assert.deepEqual(slots.map((name) => JSON.parse(readFileSync(process.env.STORYTREE_HOME + '/' + name, 'utf8')).id), [process.env.STORYTREE_HEAVY_LOCK_HOLDER]);",
        "    const release = await acquireHeavyLock({ root: process.cwd(), what: 'desktop-lag', waitMs: 0, log: () => {} });",
        "    await release();",
        "  } catch (error) {",
        `    writeFileSync(${JSON.stringify(machine.nestedError)}, error.message);`,
        "    throw error;",
        "  }",
        "});",
      ].join("\n") + "\n" });
    }
    await Promise.all(machines.map((machine) => waitUntil(() => machine.holderOutput().includes("holding"), 20_000, `${machine.label}'s separate holder to take its full heavy lock: ${machine.holderOutput()}`)));
    const held = await Promise.all(machines.map((machine) => queue!.tickets(machine.home)));
    assert.deepEqual(held.map((entries) => entries.map((entry) => ({ pid: entry.pid, held: entry.heldAt !== undefined }))), machines.map((machine) => [{ pid: machine.holder.pid, held: true }]));
    const results = await Promise.all(machines.map((machine) => runTests(machine.root, ["heavy.test.mjs"], 30_000, machine.env)));
    const actual = results.map((result, index) => ({
      label: machines[index]!.label,
      passed: result.passed,
      passing: result.passing,
      failing: result.failing,
      error: existsSync(machines[index]!.nestedError) ? readFileSync(machines[index]!.nestedError, "utf8") : undefined,
    }));
    assert.deepEqual(actual, machines.map(({ label }) => ({
      label,
      passed: true,
      passing: ["heavy.test.mjs:5:1 nested full heavy run inherits its own light slot"],
      failing: [],
      error: undefined,
    })), actual.map(({ label, error }) => `${label}: ${error}`).join("\n"));
    assert.deepEqual(await Promise.all(machines.map((machine) => queue!.tickets(machine.home))), held, "each separate holder keeps its own full heavy lease");
  } finally {
    for (const machine of machines) machine.holder.kill("SIGKILL");
    await Promise.all(machines.map((machine) => machine.holderDone));
    await queue?.close();
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await Promise.all(machines.flatMap((machine) => [removeTemp(machine.root), removeTemp(machine.home)]));
  }
});

const HEAVY_LOCK = new URL("../../heavy-lock.mjs", import.meta.url).href;

async function heldSlots(): Promise<{ root: string; env: NodeJS.ProcessEnv; freeOne(): void; close(): Promise<void> }> {
  const base = mkdtempSync(join(tmpdir(), "qa-held-slots-"));
  const home = join(base, "home");
  const root = join(base, "root");
  mkdirSync(home);
  mkdirSync(root);
  const env: NodeJS.ProcessEnv = { ...process.env, STORYTREE_HOME: home };
  delete env.STORYTREE_HEAVY_LOCK_HOLDER;
  const holder = spawn(process.execPath, ["--input-type=module", "-e", [
    `import { acquireHeavyLock } from ${JSON.stringify(HEAVY_LOCK)};`,
    "const take = () => acquireHeavyLock({ root: process.cwd(), what: 'slot-holder', scope: 'files', env: { ...process.env }, log: () => {} });",
    "const first = await take();",
    "await take();",
    "process.stdin.once('data', () => first());",
    "console.log('holding');",
    "setInterval(() => {}, 1000);",
  ].join("\n")], { cwd: base, env, stdio: ["pipe", "pipe", "pipe"] });
  let output = "";
  holder.stdout.on("data", (chunk) => { output += chunk; });
  holder.stderr.on("data", (chunk) => { output += chunk; });
  const done = new Promise<void>((resolve) => holder.once("close", () => resolve()));
  const close = async (): Promise<void> => {
    holder.kill("SIGKILL");
    await done;
    await removeTemp(base);
  };
  try {
    await waitUntil(() => output.includes("holding"), 20_000, `the separate holder to take both light slots: ${output}`);
  } catch (error) {
    await close();
    throw error;
  }
  return { root, env, freeOne: () => { holder.stdin.write("free\n"); }, close };
}

async function waitingRun(t: TestContext, slots: { root: string; env: NodeJS.ProcessEnv }, tests: string[], limitMs: number): Promise<{ running: ReturnType<TestRun>; waits: number[]; settled(): boolean; lockLimit: number }> {
  const { WAIT_LIMIT_MS } = await import(HEAVY_LOCK) as { WAIT_LIMIT_MS: number };
  const said = t.mock.method(console, "log", () => {});
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const waits: number[] = [];
  let settled = false;
  const running = runTests(slots.root, tests, limitMs, slots.env, { waited: (ms: number) => { waits.push(ms); } });
  const settle = (): void => { settled = true; };
  running.then(settle, settle);
  await waitUntil(() => said.mock.calls.some((call) => String(call.arguments[0]).includes("waiting for a light slot")), 20_000, "the run to start waiting for a light slot");
  return { running, waits, settled: () => settled, lockLimit: WAIT_LIMIT_MS };
}

test("20.57 · a run begun while both light slots are held is still waiting just short of the lock's wait limit, far past its own time limit, then passes once one frees, its measured time counting none of the wait, and reports that whole wait", { timeout: 60_000 }, async (t) => {
  const slots = await heldSlots();
  try {
    write(slots.root, { "quick.test.mjs": "import { test } from \"node:test\";\ntest(\"quick\", () => {});\n" });
    const run = await waitingRun(t, slots, ["quick.test.mjs"], 20_000);
    t.mock.timers.tick(run.lockLimit - 1);
    await quietFor(run.settled, 1_500, "the run settling with both light slots still held");
    slots.freeOne();
    const result = await run.running;
    assert.deepEqual({ passed: result.passed, timedOut: result.timedOut, passing: result.passing, ms: result.ms }, { passed: true, timedOut: undefined, passing: ["quick.test.mjs:2:1 quick"], ms: 0 }, result.output);
    assert.deepEqual(run.waits, [run.lockLimit - 1]);
  } finally {
    await slots.close();
  }
});

test("20.57 · a run still waiting for its slot when the lock's wait limit passes rejects with the lock's give-up and reports that whole wait", { timeout: 60_000 }, async (t) => {
  const slots = await heldSlots();
  try {
    const run = await waitingRun(t, slots, ["never.test.mjs"], 20_000);
    t.mock.timers.tick(run.lockLimit + 5_000);
    await assert.rejects(run.running, { message: "gave up after 60 min waiting for a light slot of the heavy-run lock: its queue had not moved in that time" });
    assert.deepEqual(run.waits, [run.lockLimit + 5_000]);
  } finally {
    await slots.close();
  }
});

test("20.57 · a report whose runs wait for slots past its deadline, or past its own budget, still judges every break, carries the total wait and says it in its text", async () => {
  for (const [named, limits] of [["deadline", { deadline: 3 * MINUTE }], ["budget", { budgetMs: 3 * MINUTE }]] as const) {
    const dir = mkdtempSync(join(tmpdir(), `qa-slot-wait-${named}-`));
    try {
      write(dir, PACKAGE);
      let clock = 0;
      let calls = 0;
      const run: TestRun = async (root, tests, limitMs, env, given) => {
        const { waited, ...rest } = given ?? {};
        calls++;
        clock += 10 * MINUTE;
        waited?.(10 * MINUTE);
        return runTests(root, tests, limitMs, env, rest);
      };
      const report = await mutationReport(dir, adding(PACKAGE), [], { run, now: () => clock, ...limits });
      assert.ok(report.ran);
      assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors.map(({ file, line }) => `${file}:${line}`), notRun: report.notRun.map(({ file, line }) => `${file}:${line}`) }, {
        planted: 5,
        caught: 2,
        survivors: ["packages/demo/src/grade.mjs:2", "packages/demo/src/loud.mjs:2"],
        notRun: ["packages/demo/src/broken.mjs:1"],
      }, named);
      assert.match(report.notRun[0]!.why, /fail with nothing broken/);
      assert.equal(report.waitedMs, calls * 10 * MINUTE, named);
      assert.ok(mutationText(report).includes(`waited ${calls * 10} min for a light slot`), mutationText(report));
    } finally {
      await removeTemp(dir);
    }
  }
});

test("20.57 · a report says a wait under a minute in seconds and a longer one in minutes, rounded, on a change with breaks or with only edited tests, and says nothing of a wait under a second", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-slot-wait-words-"));
  try {
    write(dir, PACKAGE);
    for (const [ms, carried, said] of [[999, undefined, undefined], [1_000, 1_000, "1 s"], [20_600, 20_600, "21 s"], [100_000, 100_000, "2 min"]] as const) {
      let calls = 0;
      const run: TestRun = async (_root, _tests, _limitMs, _env, given) => {
        if (calls++ === 0) given?.waited?.(ms);
        return { passed: true, ms: 1 };
      };
      const report = await mutationReport(dir, adding(PACKAGE), [], { run });
      assert.ok(report.ran);
      assert.equal(report.waitedMs, carried, `${ms} ms`);
      assert.equal(/waited (\d+ \w+) for a light slot/.exec(mutationText(report))?.[1], said, mutationText(report));
      if (said === undefined) assert.doesNotMatch(mutationText(report), /light slot/);
    }
    const edited = mutationText({ ran: true, planted: 0, caught: 0, survivors: [], notRun: [], candidates: 0, edited: [{ test: "a.test.mjs", at: 1, planted: 1, caught: 1, weakened: [], notRun: 0 }], ms: 1_000, waitedMs: 120_000 });
    assert.ok(edited.includes("waited 2 min for a light slot"), edited);
  } finally {
    await removeTemp(dir);
  }
});

test("20.57 · a test brief whose first mutation report waits for a slot past the brief's deadline still judges the next report's breaks, and only the report that waited says so", async () => {
  const own = checkout();
  const other = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const reviews = await openReviews(storytree);
      const brief = await reviews.brief(library, increment, worktreeChange(own), undefined, undefined, [worktreeChange(other)]);
      let clock = 0;
      let calls = 0;
      const run: TestRun = async (_root, _tests, _limitMs, _env, given) => {
        if (calls++ === 0) {
          clock += 30 * MINUTE;
          given?.waited?.(30 * MINUTE);
        }
        return { passed: true, ms: 1 };
      };
      const shown = await codeReview.briefWithReports(storytree, brief, own, { run, now: () => clock, deadline: 3 * MINUTE });
      const reports = [shown.mutation!, shown.outside![0]!.report].map((report) => {
        assert.ok(report.ran);
        return { planted: report.planted, survivors: report.survivors.length, notRun: report.notRun, waitedMs: report.waitedMs };
      });
      assert.deepEqual(reports, [
        { planted: 5, survivors: 5, notRun: [], waitedMs: 30 * MINUTE },
        { planted: 5, survivors: 5, notRun: [], waitedMs: undefined },
      ]);
      assert.equal(shown.text.split("for a light slot").length - 1, 1, shown.text);
      assert.ok(shown.text.includes("waited 30 min for a light slot"), shown.text);
    });
  } finally {
    await removeTemp(own);
    await removeTemp(other);
  }
});

test("20.57 · a test brief's mutation report that gives up waiting for a slot is not run, its reason giving the refusal and the total it waited", async () => {
  const own = checkout();
  try {
    await withLibrary(async (library, storytree) => {
      const increment = await plan(library);
      const reviews = await openReviews(storytree);
      const brief = await reviews.brief(library, increment, worktreeChange(own));
      const gaveUp = "gave up after 60 min waiting for a light slot of the heavy-run lock: its queue had not moved in that time";
      let clock = 0;
      let calls = 0;
      const run: TestRun = async (_root, _tests, _limitMs, _env, given) => {
        const wait = (calls++ === 0 ? 20 : 60) * MINUTE;
        clock += wait;
        given?.waited?.(wait);
        if (calls > 1) throw new Error(gaveUp);
        return { passed: true, ms: 1 };
      };
      const shown = await codeReview.briefWithReports(storytree, brief, own, { run, now: () => clock });
      const mutation = shown.mutation!;
      assert.ok(!mutation.ran, JSON.stringify(mutation));
      assert.ok(mutation.reason.includes(gaveUp), mutation.reason);
      assert.ok(mutation.reason.includes("waited 80 min for a light slot"), mutation.reason);
      assert.ok(shown.text.includes(mutationText(mutation)), shown.text);
    });
  } finally {
    await removeTemp(own);
  }
});
