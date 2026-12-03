import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { factor, quietFor, removeTemp, scaled, waitUntil, type Clock } from "./index.js";

function fakeClock(): Clock & { pauses: number[] } {
  let at = 0;
  const pauses: number[] = [];
  return {
    pauses,
    now: () => at,
    sleep: async (ms) => {
      pauses.push(ms);
      at += ms;
    },
  };
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

test("1.1 · the factor is 1 on Linux and larger on Windows and macOS", () => {
  assert.equal(factor("linux"), 1);
  assert.ok(factor("win32") > 1, "CI's Windows runners pass the same tests several times slower");
  assert.ok(factor("darwin") > 1, "macOS runners pass them slower too");
  assert.equal(scaled(1000, "linux"), 1000);
  assert.equal(scaled(1000, "win32"), 4000, "a second stated is four on Windows");
});

test("2.1 · a wait backs off and returns what the check found as soon as it holds", async () => {
  const clock = fakeClock();
  let calls = 0;
  const found = await waitUntil(() => (++calls === 5 ? "ready" : false), 5000, "the server to answer", { clock, platform: "linux" });
  assert.equal(found, "ready");
  assert.equal(calls, 5);
  assert.deepEqual(clock.pauses, [25, 50, 100, 200], "pauses start small and double");
});

test("2.1 · a wait's pauses are capped and never run past the scaled budget", async () => {
  for (const platform of ["linux", "win32"] as const) {
    const clock = fakeClock();
    await assert.rejects(waitUntil(() => false, 10_000, "nothing", { clock, platform }));
    assert.ok(Math.max(...clock.pauses) <= 1000, "each pause is capped at 1 s");
    assert.equal(sum(clock.pauses), scaled(10_000, platform), `on ${platform} the wait spends exactly its scaled budget`);
  }
});

test("2.2 · a wait that runs out fails naming what it waited for and how long", async () => {
  const clock = fakeClock();
  await assert.rejects(waitUntil(async () => false, 1500, "the child to exit", { clock, platform: "win32" }), (error: Error) => {
    assert.match(error.message, /the child to exit/);
    assert.match(error.message, /6\.0 s/, "the time it waited, scaled");
    return true;
  });
});

test("2.3 · a quiet check watches the whole scaled window", async () => {
  const clock = fakeClock();
  let calls = 0;
  await quietFor(() => (calls++, false), 1000, "a second heartbeat", { clock, platform: "win32" });
  assert.equal(sum(clock.pauses), 4000, "it observed for the whole scaled window");
  assert.ok(calls > 2, "and looked more than at its two ends");
});

test("2.3 · a quiet check fails, naming what happened, the moment it does", async () => {
  const clock = fakeClock();
  let calls = 0;
  await assert.rejects(quietFor(() => ++calls === 3, 1000, "a second heartbeat", { clock, platform: "linux" }), /a second heartbeat happened after 0\.1 s/);
  assert.equal(calls, 3, "it stopped looking once it happened");
});

function heldRm(times: number, code: string) {
  const calls: string[] = [];
  return {
    calls,
    rm: async (target: string) => {
      calls.push(target);
      if (calls.length <= times) throw Object.assign(new Error(`${code}: resource busy`), { code });
    },
  };
}

test("3.1 · a removal retries while the folder is held, and removes it", async () => {
  for (const code of ["EBUSY", "EPERM", "ENOTEMPTY", "EACCES"]) {
    const clock = fakeClock();
    const held = heldRm(2, code);
    await removeTemp("/tmp/held", 10_000, { clock, platform: "linux", rm: held.rm });
    assert.equal(held.calls.length, 3, `${code} is retried until it clears`);
  }
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-test-waits-"));
  mkdirSync(path.join(dir, "inner"));
  writeFileSync(path.join(dir, "inner", "file.txt"), "x");
  await removeTemp(dir);
  assert.equal(existsSync(dir), false, "a real folder and what it holds are removed");
});

test("3.1 · any other removal error is thrown at once", async () => {
  const held = heldRm(1, "ENOTDIR");
  await assert.rejects(removeTemp("/tmp/odd", 10_000, { clock: fakeClock(), rm: held.rm }), /ENOTDIR/);
  assert.equal(held.calls.length, 1);
});

test("3.2 · a folder still held past the scaled budget is left with a warning", async () => {
  const clock = fakeClock();
  const held = heldRm(Infinity, "EBUSY");
  const warnings: string[] = [];
  await removeTemp("/tmp/stuck", 2000, { clock, platform: "win32", rm: held.rm, warn: (text) => warnings.push(text) });
  assert.equal(sum(clock.pauses), 8000, "it retried for the whole scaled budget");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /\/tmp\/stuck/);
});

const testWaitsIndex = pathToFileURL(path.resolve(import.meta.dirname, "index.ts")).href;

async function runFixture(source: string, testLimitMs: number): Promise<string> {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-test-waits-run-"));
  try {
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type: "module" }));
    const file = path.join(dir, "fixture.test.ts");
    writeFileSync(file, `import assert from "node:assert/strict";\nimport { setTimeout as pause } from "node:timers/promises";\nimport { test } from "node:test";\nimport { waitUntil } from ${JSON.stringify(testWaitsIndex)};\n${source}`);
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const args = ["--import", import.meta.resolve("tsx"), "--test", `--test-timeout=${testLimitMs}`, "--test-reporter=tap", file];
    const done = await promisify(execFile)(process.execPath, args, { cwd: dir, env, timeout: 60_000 }).catch((error: { stdout?: string; stderr?: string }) => error);
    return `${done.stdout ?? ""}${done.stderr ?? ""}`;
  } finally {
    await removeTemp(dir);
  }
}

test("2.4 · a test that fails at its time limit while a scaled wait is open reports the wait, how long it had waited and its stated and scaled budgets", async () => {
  const output = await runFixture(
    `const clock = { now: () => performance.now() + 100_000, sleep: (ms: number) => pause(ms) };
test("stalled", async () => {
  await waitUntil(() => false, 700, "the marker file to appear", { platform: "win32", clock });
});
`,
    500,
  );
  assert.match(output, /not ok \d+ - stalled/, "the test failed at its limit");
  const line = output.split("\n").find((text) => text.startsWith("#") && text.includes("the marker file to appear")) ?? "";
  const diagnostic = line.match(/still waiting for the marker file to appear after (\d+\.\d) s when its test ended \(a budget of (\d+\.\d) s, scaled to (\d+\.\d) s here\)/);
  assert.ok(diagnostic, "a diagnostic names what it waited for with the stated and the scaled budget");
  assert.equal(diagnostic[2], "0.7", "the stated budget is reported");
  assert.equal(diagnostic[3], "2.8", "the scaled budget is reported");
  const elapsed = Number.parseFloat(diagnostic[1]!);
  assert.ok(elapsed >= 0.4 && elapsed <= 1.5, `it had waited about the test's 0.5 s limit, not ${elapsed} s`);
});

test("2.4 · a scaled wait that needs longer than its stated budget but finishes inside the test limit passes with no diagnostic", async () => {
  const output = await runFixture(
    `test("slow but in time", async () => {
  const readyAt = Date.now() + 900;
  await waitUntil(() => Date.now() >= readyAt, 500, "the slow marker", { platform: "win32" });
});
`,
    4000,
  );
  assert.match(output, /\nok \d+ - slow but in time/);
  assert.doesNotMatch(output, /not ok/);
  assert.doesNotMatch(output, /the slow marker/, "its scaled budget was not cut, so nothing is reported");
});

test("2.4 · a wait left open by a passing test is not reported on a later failing test", async () => {
  const output = await runFixture(
    `test("abandons a wait and passes", async () => {
  const left = waitUntil(() => false, 300, "the abandoned marker", { platform: "win32" });
  left.catch(() => undefined);
  await Promise.race([left, pause(50)]);
});

test("stalls on its own wait", async () => {
  await waitUntil(() => false, 400, "the second marker", { platform: "win32" });
});
`,
    600,
  );
  assert.match(output, /\nok \d+ - abandons a wait and passes/);
  assert.match(output, /not ok \d+ - stalls on its own wait/);
  assert.match(output, /# [^\n]*the second marker/, "the failing test's own open wait is named");
  assert.doesNotMatch(output, /the abandoned marker/, "the passing test's abandoned wait is not");
});

test("2.4 · a wait that settled, found or given up, is not reported on the test that then fails", async () => {
  const output = await runFixture(
    `test("settles its waits then fails", async () => {
  const readyAt = Date.now() + 100;
  await waitUntil(() => Date.now() >= readyAt, 500, "the settled marker", { platform: "win32" });
  await assert.rejects(waitUntil(() => false, 50, "the given-up marker", { platform: "linux" }), /gave up waiting/);
  await waitUntil(() => false, 300, "the live marker", { platform: "win32" });
});
`.replace('import { test }', 'import { test }'),
    700,
  );
  assert.match(output, /not ok \d+ - settles its waits then fails/);
  assert.match(output, /# [^\n]*the live marker/, "the wait still open is named");
  assert.doesNotMatch(output, /the settled marker/, "a wait that found what it waited for is forgotten");
  assert.doesNotMatch(output, /the given-up marker/, "a wait that gave up is forgotten");
});
