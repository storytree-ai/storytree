import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { runTests } from "../index.js";
import { cgroupLimit, runSlots, TEST_HEAP_MB, testSlots } from "./memory.js";
import * as memory from "./memory.js";
import { probeRun } from "./probe.js";

const heapCeilingMb = (committed: readonly (number | undefined)[]): number | undefined => memory.heapCeilingMb(committed);

function write(dir: string, files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
}

function fakeGroups(self: string | undefined, limits: Record<string, string>): { selfCgroup: string; root: string; done: () => Promise<void> } {
  const dir = mkdtempSync(join(tmpdir(), "qa-cgroup-"));
  const root = join(dir, "tree");
  mkdirSync(root);
  for (const [group, text] of Object.entries(limits)) write(root, { [join(group, "memory.max")]: text });
  const selfCgroup = join(dir, "self-cgroup");
  if (self !== undefined) writeFileSync(selfCgroup, self);
  return { selfCgroup, root, done: () => removeTemp(dir) };
}

async function limitOf(self: string | undefined, limits: Record<string, string>): Promise<number | undefined> {
  const fake = fakeGroups(self, limits);
  try {
    return cgroupLimit(fake.selfCgroup, fake.root);
  } finally {
    await fake.done();
  }
}

const NESTED = "0::/a/b/c\n";

test("20.34 · a test file that allocates without end, run through runTests with a minute to run, fails well inside that minute, not timed out, its heap never passing one and a half times the heap ceiling", { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-allocating-"));
  try {
    const peak = join(dir, "peak.txt");
    write(dir, { "allocating.test.mjs": [
      "import { writeFileSync } from \"node:fs\";",
      "import { test } from \"node:test\";",
      "test(\"allocates without end\", () => {",
      "  const kept = [];",
      "  for (;;) {",
      "    kept.push({ at: kept.length, more: [kept.length] });",
      "    if (kept.length % 50_000 === 0) writeFileSync(process.env.PEAK_FILE, String(process.memoryUsage().heapUsed));",
      "  }",
      "});",
    ].join("\n") + "\n" });
    const result = await runTests(dir, ["allocating.test.mjs"], 60_000, { ...process.env, PEAK_FILE: peak });
    assert.equal(result.passed, false);
    assert.equal(result.timedOut, undefined);
    assert.ok(Number(readFileSync(peak, "utf8")) < 1.5 * TEST_HEAP_MB * 1024 * 1024, `its heap reached ${readFileSync(peak, "utf8")} bytes`);
  } finally {
    await removeTemp(dir);
  }
});

test("20.34 · runTests given a NODE_OPTIONS holding another option runs a test file that sees that option in effect and a heap limit under one and a half times the heap ceiling, and resolves passed", { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-heap-limited-"));
  try {
    write(dir, { "limited.test.mjs": [
      "import assert from \"node:assert/strict\";",
      "import { getHeapStatistics } from \"node:v8\";",
      "import { test } from \"node:test\";",
      "test(\"has the other option and a ceiling\", () => {",
      "  assert.equal(process.noDeprecation, true);",
      "  assert.ok(getHeapStatistics().heap_size_limit < 1.5 * Number(process.env.EXPECTED_CEILING_MB) * 1024 * 1024, String(getHeapStatistics().heap_size_limit));",
      "});",
    ].join("\n") + "\n" });
    const result = await runTests(dir, ["limited.test.mjs"], 60_000, { ...process.env, NODE_OPTIONS: "--no-deprecation", EXPECTED_CEILING_MB: String(TEST_HEAP_MB) });
    assert.deepEqual({ passed: result.passed, passing: result.passing, failing: result.failing }, { passed: true, passing: ["limited.test.mjs:4:1 has the other option and a ceiling"], failing: [] });
  } finally {
    await removeTemp(dir);
  }
});

test("20.34 · testSlots gives half the memory a report may use over twice the heap ceiling, rounded down, at least one and at most one fewer than the cores, at least one", () => {
  const GiB = 1024 ** 3;
  assert.equal(testSlots(17.4e9, 12), 4);
  assert.equal(testSlots(8 * GiB, 12), 2);
  assert.equal(testSlots(8 * GiB - 1, 12), 1);
  assert.equal(testSlots(64 * GiB, 12), 11);
  assert.equal(testSlots(64 * GiB, 3), 2);
  assert.equal(testSlots(64 * GiB, 2), 1);
  assert.equal(testSlots(64 * GiB, 1), 1);
  assert.equal(testSlots(GiB, 12), 1);
});

test("20.34 · cgroupLimit gives the number the group named by the 0:: line of the self file sets, read from that group's memory.max under the root", async () => {
  assert.equal(await limitOf("1:name=systemd:/x\n0::/a/b/c\n", { "a/b/c": "1048576\n" }), 1048576);
  assert.equal(await limitOf("0::/\n", { "": "2147483648\n" }), 2147483648);
});

test("20.34 · cgroupLimit gives the smaller of a group's limit and its parent's when the group's is the smaller", async () => {
  assert.equal(await limitOf(NESTED, { "a/b/c": "100", "a/b": "200", "a": "300" }), 100);
});

test("20.34 · cgroupLimit gives a parent's limit when it is smaller than the group's own and the other parents'", async () => {
  assert.equal(await limitOf(NESTED, { "a/b/c": "500", "a/b": "400", "a": "100" }), 100);
  assert.equal(await limitOf(NESTED, { "a/b/c": "500", "a/b": "200", "a": "300" }), 200);
});

test("20.34 · cgroupLimit walks up to the root and counts the root's own limit", async () => {
  assert.equal(await limitOf(NESTED, { "a/b/c": "500", "": "50" }), 50);
  assert.equal(await limitOf(NESTED, { "": "9000" }), 9000);
});

test("20.34 · cgroupLimit takes max at the group as no limit and gives the number set above it", async () => {
  assert.equal(await limitOf(NESTED, { "a/b/c": "max\n", "a/b": "700\n", "a": "max\n" }), 700);
  assert.equal(await limitOf(NESTED, { "a/b/c": "max\n", "": "800\n" }), 800);
});

test("20.34 · cgroupLimit takes a level whose memory.max is missing as no limit and gives the number set above it", async () => {
  assert.equal(await limitOf(NESTED, { "a/b": "300" }), 300);
  assert.equal(await limitOf(NESTED, { "a/b/c": "400", "a/b": "max" }), 400);
});

test("20.34 · cgroupLimit gives undefined when every level says max or has no memory.max", async () => {
  assert.equal(await limitOf(NESTED, { "a/b/c": "max", "a/b": "max", "a": "max", "": "max" }), undefined);
  assert.equal(await limitOf(NESTED, {}), undefined);
});

test("20.34 · cgroupLimit gives undefined when the self file has no 0:: line, though the tree sets a limit", async () => {
  assert.equal(await limitOf("1:name=systemd:/a/b/c\n2:memory:/a/b\n", { "a/b/c": "100", "": "50" }), undefined);
  assert.equal(await limitOf("", { "": "50" }), undefined);
});

test("20.34 · cgroupLimit gives undefined when the self file cannot be read, though the tree sets a limit", async () => {
  assert.equal(await limitOf(undefined, { "a/b/c": "100", "": "50" }), undefined);
});

test("20.34 · cgroupLimit called with no arguments reads /proc/self/cgroup and /sys/fs/cgroup, as called with them by name", () => {
  assert.equal(cgroupLimit(), cgroupLimit("/proc/self/cgroup", "/sys/fs/cgroup"));
});

test("20.34 · runSlots gives the slots for the control group's limit, or the machine's memory where it sets none, over the cores, and the same answer on a second call", () => {
  const expected = testSlots(cgroupLimit() ?? totalmem(), availableParallelism());
  assert.equal(runSlots(), expected);
  assert.equal(runSlots(), expected);
});

const MiB = 1024 * 1024;

test("20.38 · heapCeilingMb gives twice the largest committed heap in whole megabytes, rounded up, never under 256 nor over 20.34's ceiling", () => {
  assert.equal(heapCeilingMb([300 * MiB, 10 * MiB]), 600);
  assert.equal(heapCeilingMb([200 * MiB]), 400);
  assert.equal(heapCeilingMb([200 * MiB + 1]), 401);
  assert.equal(heapCeilingMb([128 * MiB]), 256);
  assert.equal(heapCeilingMb([127 * MiB]), 256);
  assert.equal(heapCeilingMb([1 * MiB]), 256);
  assert.equal(heapCeilingMb([512 * MiB]), TEST_HEAP_MB);
  assert.equal(heapCeilingMb([513 * MiB]), TEST_HEAP_MB);
  assert.equal(heapCeilingMb([4096 * MiB, 1 * MiB]), TEST_HEAP_MB);
});

test("20.38 · heapCeilingMb gives none when any file has no committed heap or there is no file, so the run keeps 20.34's ceiling", () => {
  assert.equal(heapCeilingMb([300 * MiB, undefined]), undefined);
  assert.equal(heapCeilingMb([undefined]), undefined);
  assert.equal(heapCeilingMb([]), undefined);
});

test("20.38 · testSlots and runSlots given a smaller heap ceiling give half the memory over twice that ceiling, at least one and at most one fewer than the cores", () => {
  const GiB = 1024 ** 3;
  assert.equal(testSlots(8 * GiB, 12, 256), 8);
  assert.equal(testSlots(8 * GiB, 6, 256), 5);
  assert.equal(testSlots(8 * GiB, 12, 600), 3);
  assert.equal(testSlots(8 * GiB, 12, TEST_HEAP_MB), 2);
  assert.equal(testSlots(GiB, 12, 256), 1);
  assert.equal(testSlots(GiB - 1, 12, 256), 1);
  assert.equal(testSlots(64 * GiB, 1, 256), 1);
  assert.equal(runSlots(256, 8 * GiB, 12), 8);
  assert.equal(runSlots(600, 8 * GiB, 12), 3);
  assert.equal(runSlots(TEST_HEAP_MB, 8 * GiB, 12), 2);
});

test("20.38 · runTests given a heap ceiling of 300 runs a test file whose heap limit is near 300 megabytes while a node child it starts reads 20.34's ceiling, and resolves passed", { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-measured-heap-"));
  try {
    write(dir, { "measured.test.mjs": [
      "import assert from \"node:assert/strict\";",
      "import { execFileSync } from \"node:child_process\";",
      "import { getHeapStatistics } from \"node:v8\";",
      "import { test } from \"node:test\";",
      "const MiB = 1024 * 1024;",
      "test(\"own heap near 300, child's near 1024\", () => {",
      "  const own = getHeapStatistics().heap_size_limit;",
      "  const child = Number(execFileSync(process.execPath, [\"-e\", \"console.log(require('node:v8').getHeapStatistics().heap_size_limit)\"], { encoding: \"utf8\" }));",
      "  assert.ok(own > 400 * MiB && own < 600 * MiB, `own ${own}`);",
      "  assert.ok(child > 1024 * MiB && child < 1536 * MiB, `child ${child}`);",
      "});",
    ].join("\n") + "\n" });
    const result = await runTests(dir, ["measured.test.mjs"], 60_000, process.env, { heapMb: 300 });
    assert.deepEqual({ passed: result.passed, passing: result.passing, failing: result.failing }, { passed: true, passing: ["measured.test.mjs:6:1 own heap near 300, child's near 1024"], failing: [] });
  } finally {
    await removeTemp(dir);
  }
});

test("20.38 · runTests given a file count starts that many test files at once: one at a time for 1, two together for 2", { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-measured-slots-"));
  try {
    const file = (name: string, rendezvous: boolean): string => [
      "import { appendFileSync, readFileSync } from \"node:fs\";",
      "import { test } from \"node:test\";",
      `import { waitUntil } from ${JSON.stringify(import.meta.resolve("@storytree/test-waits"))};`,
      `const log = process.env.SLOT_LOG;`,
      `test("${name}", async () => {`,
      `  appendFileSync(log, "start ${name}\\n");`,
      ...(rendezvous ? ["  await waitUntil(() => readFileSync(log, \"utf8\").split(\"\\n\").filter((line) => line.startsWith(\"start\")).length === 2, 20_000, \"both test files to start\");"] : []),
      `  appendFileSync(log, "end ${name}\\n");`,
      "});",
    ].join("\n") + "\n";
    const order = async (slots: number, rendezvous: boolean): Promise<string[]> => {
      const log = join(dir, `log-${slots}.txt`);
      writeFileSync(log, "");
      write(dir, { "a.test.mjs": file("a", rendezvous), "b.test.mjs": file("b", rendezvous) });
      const result = await runTests(dir, ["a.test.mjs", "b.test.mjs"], 60_000, { ...process.env, SLOT_LOG: log }, { slots });
      assert.equal(result.passed, true);
      return readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => line.split(" ")[0]!);
    };
    assert.deepEqual(await order(1, false), ["start", "end", "start", "end"]);
    assert.deepEqual(await order(2, true), ["start", "start", "end", "end"]);
  } finally {
    await removeTemp(dir);
  }
});

test("20.38 · an overlapped probe reading flattened into loose hits keeps the committed heap it measured", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-overlapped-heap-"));
  const source = "src/thing.mjs";
  const testFile = "overlapped.test.mjs";
  try {
    const env: NodeJS.ProcessEnv = {};
    const probing = probeRun(dir, dir, { [source]: [[1, 0, []]] }, env);
    const given = JSON.parse(env["ST_MUTATION_PROBE"]!) as { out: string; targets: Record<string, string> };
    const at = Object.keys(given.targets)[0]!;
    writeFileSync(given.out, [
      JSON.stringify({ file: testFile, top: "first", hits: { [at]: [1] }, heap: 100 * MiB }),
      JSON.stringify({ file: testFile, top: "second", hits: { [at]: [1] }, overlap: true, heap: 300 * MiB }),
    ].join("\n") + "\n");
    assert.deepEqual(probing.reading((file) => file).reading?.[testFile], {
      loose: [`${source}:1`, `${source}:1`], tops: {}, heap: 300 * MiB,
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.38 · a probed run with nothing broken reads each test file's committed heap in bytes: a file holding a large array reads far above one holding none, and both read above zero", { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-measured-reading-"));
  try {
    write(dir, {
      "src/thing.mjs": "export const thing = (x) => x + 1;\n",
      "big.test.mjs": [
        "import assert from \"node:assert/strict\";",
        "import { test } from \"node:test\";",
        "import { thing } from \"./src/thing.mjs\";",
        "const kept = Array.from({ length: 4_000_000 }, (_, at) => ({ at }));",
        "test(\"holds\", () => { assert.equal(thing(kept.length), 4_000_001); });",
      ].join("\n") + "\n",
      "small.test.mjs": [
        "import assert from \"node:assert/strict\";",
        "import { test } from \"node:test\";",
        "import { thing } from \"./src/thing.mjs\";",
        "test(\"holds none\", () => { assert.equal(thing(1), 2); });",
      ].join("\n") + "\n",
    });
    const result = await runTests(dir, ["big.test.mjs", "small.test.mjs"], 60_000, process.env, { probe: { "src/thing.mjs": [[1, 0, []]] } });
    assert.equal(result.passed, true);
    const big = result.reading?.["big.test.mjs"]?.heap;
    const small = result.reading?.["small.test.mjs"]?.heap;
    assert.ok(typeof small === "number" && small > 0, `small read ${small}`);
    assert.ok(typeof big === "number" && big > small + 80 * MiB, `big read ${big}, small ${small}`);
    assert.ok(big < 1024 * MiB, `big read ${big}`);
  } finally {
    await removeTemp(dir);
  }
});
