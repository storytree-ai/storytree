import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ratioRows } from "./test-ratio.mjs";
import { checkout } from "./testing.mjs";

test("13.3 the report gives test and implementation code lines per package and overall, counting no blank or comment line and no // inside a string, template or regular expression", () => {
  const boil = [
    "// heats",
    "",
    'const url = "https://x"; /* why',
    "   still why */",
    "const one = '//'; /* why",
    "   still why */",
    "const t = `a // ${url}",
    "// inside the template",
    "${url}",
    "// inside it again, after a substitution",
    "`;",
    "/* off",
    "   still off */ const re = /\\/\\//; /* why",
    "   still why */",
    "",
  ].join("\n");
  const rows = ratioRows([
    { path: "packages/kettle/src/boil.ts", text: boil },
    { path: "packages/kettle/src/boil.test.ts", text: 'import { test } from "node:test";\ntest("boils", () => {});\n' },
    { path: "apps/desk/src/main.ts", text: "export const x = 1;\n" },
  ]);
  assert.deepEqual(rows, [
    ["", "test", "implementation", "ratio"],
    ["apps/desk", "0", "1", "0.00"],
    ["packages/kettle", "2", "8", "0.25"],
    ["all", "2", "9", "0.22"],
  ]);
});

test("13.24 · the test ratio counts the lines of the checkout's factory/plugins beside packages/ and apps/", (t) => {
  const { root } = checkout(t, {
    "packages/kettle/src/boil.ts": "export const boil = 1;\n",
    "apps/desk/src/main.ts": "export const x = 1;\n",
    "factory/plugins/brew/src/steep.mjs": "export const a = 1;\nexport const b = 2;\n",
    "factory/plugins/brew/src/steep.test.mjs": 'import { test } from "node:test";\ntest("3.1 steeps", () => {});\n',
    "factory/loose.mjs": "export const loose = 1;\n",
  });
  const run = spawnSync(process.execPath, [fileURLToPath(new URL("./test-ratio.mjs", import.meta.url))], { cwd: root, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(run.stdout.trim().split("\n").slice(2).map((line) => line.trim().split(/\s+/)), [
    ["test", "implementation", "ratio"],
    ["apps/desk", "0", "1", "0.00"],
    ["factory/plugins/brew", "2", "2", "1.00"],
    ["packages/kettle", "0", "1", "0.00"],
    ["all", "2", "4", "0.50"],
  ], run.stdout);
});
