import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { judgeEdited } from "./edited.js";
import { mutationReport, type TestRun } from "./mutation.js";

const MiB = 1024 * 1024;
const MACHINE = { memoryBytes: 8 * 1024 ** 3, cores: 12 };

function write(dir: string, files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
}

const SOURCE = { file: "packages/killed/src/on.mjs", text: "export const on = (x) => x === 1;\n" };
const FIRST = "packages/killed/src/first.test.mjs";
const SECOND = "packages/killed/src/second.test.mjs";

async function runsGiven(heaps: Record<string, number | undefined>): Promise<{ probed: boolean; heapMb: number | undefined; slots: number | undefined }[]> {
  const dir = mkdtempSync(join(tmpdir(), "qa-measured-report-"));
  const scratch = mkdtempSync(join(tmpdir(), "qa-measured-report-scratch-"));
  try {
    write(dir, { [SOURCE.file]: SOURCE.text });
    const diff = ["diff --git a/" + SOURCE.file + " b/" + SOURCE.file, "--- /dev/null", "+++ b/" + SOURCE.file, "@@ -0,0 +1,1 @@", "+" + SOURCE.text.trimEnd()].join("\n") + "\n";
    const reach = { tests: () => Object.keys(heaps), downstream: () => [], damage: () => 0 };
    const given: { probed: boolean; heapMb: number | undefined; slots: number | undefined }[] = [];
    const run: TestRun = async (root, tests, _limitMs, _env, options) => {
      given.push({ probed: options?.probe !== undefined, heapMb: options?.heapMb, slots: options?.slots });
      const names = tests.map((one) => `${one}:1:1 on`);
      if (options?.probe !== undefined) {
        return { passed: true, ms: 1, passing: names, failing: [], tops: Object.fromEntries(names.map((one) => [one, "on"])), reading: Object.fromEntries(tests.map((one) => [one, { loose: [], tops: {}, ...(heaps[one] === undefined ? {} : { heap: heaps[one] }) }])) };
      }
      const whole = readFileSync(join(root, SOURCE.file), "utf8") === SOURCE.text;
      return { passed: whole, ms: 1, passing: whole ? names : [], failing: whole ? [] : names };
    };
    const report = await mutationReport(dir, diff, [], { scratch, reach, run, machine: MACHINE });
    assert.deepEqual({ ran: report.ran, caught: report.ran && report.caught }, { ran: true, caught: 1 });
    return given;
  } finally {
    await removeTemp(dir);
    await removeTemp(scratch);
  }
}

test("20.38 · a report whose files committed 100 and 300 megabytes in the probed run gives the planted run a ceiling of 600 and three files at once, and the probed run neither", async () => {
  const given = await runsGiven({ [FIRST]: 100 * MiB, [SECOND]: 300 * MiB });
  assert.deepEqual(given, [
    { probed: true, heapMb: undefined, slots: undefined },
    { probed: false, heapMb: 600, slots: 3 },
    { probed: false, heapMb: 600, slots: 3 },
  ]);
});

test("20.38 · a report with a file whose probed run committed no heap keeps 20.34's ceiling and count for the planted run", async () => {
  const given = await runsGiven({ [FIRST]: 100 * MiB, [SECOND]: undefined });
  assert.deepEqual(given, [
    { probed: true, heapMb: undefined, slots: undefined },
    { probed: false, heapMb: undefined, slots: undefined },
    { probed: false, heapMb: undefined, slots: undefined },
  ]);
});

test("20.38 · an edited test's planted run gets a ceiling of 600 and three files at once measured from its old and new versions' probed heaps, and its probed run gets neither", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-measured-edited-"));
  const source = "packages/demo/src/grade.mjs";
  const testFile = "packages/demo/src/grade.test.mjs";
  const oldFile = "packages/demo/src/grade.mutation-old.test.mjs";
  const text = "export const negative = (n) => n < 0;\n";
  try {
    write(dir, { [source]: text });
    const given: { probed: boolean; heapMb: number | undefined; slots: number | undefined }[] = [];
    const run: TestRun = async (_root, tests, _limitMs, _env, options) => {
      given.push({ probed: options?.probe !== undefined, heapMb: options?.heapMb, slots: options?.slots });
      const names = tests.map((file) => `${file}:2:1 grades`);
      const tops = Object.fromEntries(names.map((name) => [name, "grades"]));
      if (options?.probe !== undefined) return {
        passed: true, ms: 1, passing: names, failing: [], tops,
        reading: Object.fromEntries(tests.map((file) => [file, { loose: [], tops: { grades: [`${source}:1`] }, heap: (file === oldFile ? 100 : 300) * MiB }])),
      };
      return { passed: false, ms: 1, passing: [], failing: names, tops };
    };
    await judgeEdited({ root: dir, copy: dir, run, left: () => 60_000, env: async () => ({}), machine: MACHINE }, testFile, 1, "import { test } from \"node:test\";\ntest(\"grades\", () => {});\n", [
      { file: source, line: 1, source: text.trim(), what: "`<` to `>=`", at: text.indexOf("<"), length: 1, replacement: ">=" },
    ]);
    assert.deepEqual(given, [
      { probed: true, heapMb: undefined, slots: undefined },
      { probed: false, heapMb: 600, slots: 3 },
    ]);
  } finally {
    await removeTemp(dir);
  }
});
