import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import "../testing/no-host-factory.js";

import { mutationReport, mutationText, type MutationReport, type TestRun } from "../index.js";
import { adding, write } from "./testing/mutation-fixtures.js";

const NOT_KNOWN = /not known|unknown/i;
const CLAIMS_NONE = /no test reaches|reached by no test/i;

const manifest = (name: string): string => JSON.stringify({ name, private: true, type: "module" });
const ONE = "export const one = (n) => n === 1;\n";

const SPAWNS_ANOTHER: Record<string, string> = {
  "src/cli.mjs": "const word = (n) => (n > 10 ? \"big\" : \"small\");\nprocess.stdout.write(word(Number(process.argv[2])));\n",
  "src/cli.test.mjs": [
    "import assert from \"node:assert/strict\";",
    "import { execFileSync } from \"node:child_process\";",
    "import path from \"node:path\";",
    "import { test } from \"node:test\";",
    "const run = (n) => execFileSync(process.execPath, [path.join(import.meta.dirname, \"cli.mjs\"), String(n)], { encoding: \"utf8\" });",
    "test(\"1.1 · words\", () => { assert.equal(run(11), \"big\"); assert.equal(run(5), \"small\"); });",
  ].join("\n") + "\n",
};

const inPlugin = (plugin: string, files: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries({ "package.json": manifest(plugin), ...files }).map(([file, text]) => [`plugins/${plugin}/${file}`, text]));

const HARNESS = "import subprocess\n\ndef run(source):\n    return subprocess.run([\"node\", \"-e\", source], capture_output=True, text=True)\n";
const GYP = "import subprocess\n\ndef build():\n    return subprocess.call([\"make\"])\n";
const GYP_TEST = "def test_gyp():\n    assert 1 == 1\n";
const HARNESS_TEST = "from harness import run\n\ndef test_runtime():\n    assert run(\"process.stdout.write('1')\").stdout == \"1\"\n";

const OS_CALLS: Record<string, string> = {
  "via-exec": "os.execvp(\"node\", [\"node\", \"-v\"])",
  "via-popen": "os.popen(\"node -v\").read()",
  "via-posix-spawn": "os.posix_spawn(\"/usr/bin/node\", [\"node\", \"-v\"], os.environ)",
  "via-spawn": "os.spawnlp(os.P_WAIT, \"node\", \"node\", \"-v\")",
  "via-system": "os.system(\"node -v\")",
};
const osPlugin = ([plugin, call]: [string, string]): Record<string, string> =>
  inPlugin(plugin, { "src/os.js": ONE, "launch.py": `import os\n\ndef launch():\n    return ${call}\n`, "tests/test_launch.py": "def test_launch():\n    assert 1 == 1\n" });

const why = (report: MutationReport, file: string): string => (report.ran ? report.notRun.find((one) => one.file === file)?.why : undefined) ?? "";

test("20.73 · a break in a file no JavaScript or TypeScript test was seen to reach, in a plugin whose Python tests stand beside a Python helper or product file that starts a process, is not run, saying reach is not known and naming those Python tests, never a survivor; where the plugin's Python starts none, or only another plugin has any, or what starts a process or tests stands only in node_modules, it survives untried, and a file a JavaScript test does run is still judged", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-python-"));
  const files = {
    ...inPlugin("bench", { ...SPAWNS_ANOTHER, "src/runtime.js": ONE, "tests/harness.py": HARNESS, "tests/test_runtime.py": HARNESS_TEST, "tests/runtime_test.py": HARNESS_TEST }),
    ...inPlugin("calm", { "src/idle.mjs": ONE, "tests/test_idle.py": "def test_idle():\n    assert 1 == 1\n", "node_modules/node-gyp/gyp.py": GYP }),
    ...inPlugin("product", { "src/view.js": ONE, "engine.py": "import subprocess\n\ndef engine():\n    return subprocess.check_output([\"node\", \"-v\"])\n", "tests/test_engine.py": "from engine import engine\n\ndef test_engine():\n    assert engine()\n", "node_modules/node-gyp/test_gyp.py": GYP_TEST }),
    ...inPlugin("still", { "src/still.mjs": ONE, "node_modules/node-gyp/gyp.py": GYP, "node_modules/node-gyp/test_gyp.py": GYP_TEST }),
    ...Object.assign({}, ...Object.entries(OS_CALLS).map(osPlugin)) as Record<string, string>,
  };
  const launched = Object.keys(OS_CALLS).map((plugin) => `plugins/${plugin}/src/os.js`);
  try {
    write(dir, files);
    const changed = ["plugins/bench/src/cli.mjs", "plugins/bench/src/runtime.js", "plugins/calm/src/idle.mjs", "plugins/product/src/view.js", "plugins/still/src/still.mjs", ...launched];
    const report = await mutationReport(dir, adding(Object.fromEntries(changed.map((file) => [file, files[file]!]))));
    assert.ok(report.ran, JSON.stringify(report));
    const evidence = JSON.stringify(report, null, 2);
    assert.deepEqual({ planted: report.planted, caught: report.caught, survivors: report.survivors.map(({ file, untried }) => ({ file, untried })), notRun: report.notRun.map(({ file, line }) => `${file}:${line}`) }, {
      planted: 10,
      caught: 1,
      survivors: [{ file: "plugins/calm/src/idle.mjs", untried: true }, { file: "plugins/still/src/still.mjs", untried: true }],
      notRun: ["plugins/bench/src/runtime.js:1", "plugins/product/src/view.js:1", ...launched.map((file) => `${file}:1`)],
    }, evidence);
    const runtime = why(report, "plugins/bench/src/runtime.js");
    assert.match(runtime, NOT_KNOWN);
    assert.ok(runtime.includes("plugins/bench/tests/test_runtime.py") && runtime.includes("plugins/bench/tests/runtime_test.py"), runtime);
    assert.doesNotMatch(runtime, /harness\.py|test_idle\.py|test_engine\.py/);
    const view = why(report, "plugins/product/src/view.js");
    assert.match(view, NOT_KNOWN);
    assert.ok(view.includes("plugins/product/tests/test_engine.py"), view);
    assert.doesNotMatch(view, /test_runtime\.py|test_idle\.py|product\/engine\.py|node_modules/);
  } finally {
    await removeTemp(dir);
  }
});

test("20.73 · a break in a file in no package, where Python tests stand anywhere in the checkout and a Python file starts a process, is not run, saying reach is not known and naming every such test, never a survivor", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-python-root-"));
  const files = {
    "runtime/runtime.js": ONE,
    "checks/harness.py": HARNESS,
    "checks/test_runtime.py": HARNESS_TEST,
    ...inPlugin("bench", { "tests/bench_test.py": "def test_bench():\n    assert 1 == 1\n" }),
  };
  try {
    write(dir, files);
    const report = await mutationReport(dir, adding({ "runtime/runtime.js": ONE }));
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual({ planted: report.planted, survivors: report.survivors, notRun: report.notRun.map(({ file, line }) => `${file}:${line}`) }, { planted: 1, survivors: [], notRun: ["runtime/runtime.js:1"] }, JSON.stringify(report, null, 2));
    const said = why(report, "runtime/runtime.js");
    assert.match(said, NOT_KNOWN);
    assert.ok(said.includes("checks/test_runtime.py") && said.includes("plugins/bench/tests/bench_test.py"), said);
    assert.doesNotMatch(said, /harness\.py/);
  } finally {
    await removeTemp(dir);
  }
});

test("20.74 · an untried survivor in the report's text says its reach is not known and never that no test reaches the file, naming the tests run to see whether they load it when there were any, and no test when there were none", { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-untried-"));
  const files = { ...inPlugin("mute", { "src/lone.mjs": ONE }), ...inPlugin("shell", { ...SPAWNS_ANOTHER, "src/idle.mjs": ONE }) };
  try {
    write(dir, files);
    const report = await mutationReport(dir, adding({ "plugins/mute/src/lone.mjs": ONE, "plugins/shell/src/idle.mjs": ONE }));
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual(report.survivors.map(({ file, untried }) => ({ file, untried })), [{ file: "plugins/mute/src/lone.mjs", untried: true }, { file: "plugins/shell/src/idle.mjs", untried: true }]);
    const text = mutationText(report);
    const [lone, idle] = ["plugins/mute/src/lone.mjs:1", "plugins/shell/src/idle.mjs:1"].map((at) => {
      const from = text.indexOf(`  ${at}  `);
      assert.ok(from !== -1, text);
      const next = text.indexOf("\n  plugins/", from + 1);
      return text.slice(from, next === -1 ? text.length : next);
    });
    for (const said of [lone!, idle!]) {
      assert.match(said, NOT_KNOWN, text);
      assert.doesNotMatch(said, CLAIMS_NONE, text);
    }
    assert.ok(idle!.includes("plugins/shell/src/cli.test.mjs"), text);
    assert.doesNotMatch(lone!, /\.test\./, text);
  } finally {
    await removeTemp(dir);
  }
});

const spawning = (name: string): string => [
  "import { execFileSync } from \"node:child_process\";",
  "import { test } from \"node:test\";",
  `test("${name}", () => { execFileSync(process.execPath, ["-v"]); });`,
].join("\n") + "\n";

const TIMED = inPlugin("timed", { "src/first.mjs": ONE, "src/second.mjs": ONE, "src/a.test.mjs": spawning("a"), "src/b.test.mjs": spawning("b") });
const timedDiff = adding({ "plugins/timed/src/first.mjs": ONE, "plugins/timed/src/second.mjs": ONE });

function ticking(): { ran: string[]; run: TestRun; now: () => number } {
  const ran: string[] = [];
  let clock = 0;
  const run: TestRun = async (_root, tests) => {
    ran.push(...tests);
    clock += 1_000;
    return { passed: true, ms: 1_000 };
  };
  return { ran, run, now: () => clock };
}

test("20.75 · when the report's time runs out with a test that might load a file not yet run and none that ran loads it, the file's breaks are not run for lack of time, never untried survivors, even where Python tests that start a process stand beside it; where the last of those tests is run as the time runs out, each file they were run for survives untried", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-cut-short-"));
  try {
    write(dir, TIMED);
    const enough = ticking();
    const whole = await mutationReport(dir, timedDiff, [], { run: enough.run, now: enough.now, budgetMs: 1_500 });
    assert.ok(whole.ran);
    assert.deepEqual(enough.ran, ["plugins/timed/src/a.test.mjs", "plugins/timed/src/b.test.mjs"]);
    assert.deepEqual({ survivors: whole.survivors.map(({ file, untried }) => ({ file, untried })), notRun: whole.notRun }, {
      survivors: [{ file: "plugins/timed/src/first.mjs", untried: true }, { file: "plugins/timed/src/second.mjs", untried: true }],
      notRun: [],
    });
    write(dir, { "plugins/timed/tests/harness.py": HARNESS, "plugins/timed/tests/test_timed.py": HARNESS_TEST });
    const { ran, run, now } = ticking();
    const report = await mutationReport(dir, timedDiff, [], { run, now, budgetMs: 500 });
    assert.ok(report.ran);
    assert.deepEqual(ran, ["plugins/timed/src/a.test.mjs"]);
    assert.deepEqual({ survivors: report.survivors, notRun: report.notRun }, {
      survivors: [],
      notRun: [
        { file: "plugins/timed/src/first.mjs", line: 1, why: "the report's time ran out first" },
        { file: "plugins/timed/src/second.mjs", line: 1, why: "the report's time ran out first" },
      ],
    });
  } finally {
    await removeTemp(dir);
  }
});

test("20.75 · when the last test that might load a file is cut off as the report's time runs out, the breaks of each file it was to show are not run for lack of time, never untried survivors", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-cut-off-"));
  try {
    write(dir, TIMED);
    const ran: string[] = [];
    let clock = 0;
    const run: TestRun = async (_root, tests) => {
      ran.push(...tests);
      clock += 1_000;
      return clock > 1_500 ? { passed: false, ms: 1_000, timedOut: true } : { passed: true, ms: 1_000 };
    };
    const report = await mutationReport(dir, timedDiff, [], { run, now: () => clock, budgetMs: 1_500 });
    assert.ok(report.ran);
    assert.deepEqual(ran, ["plugins/timed/src/a.test.mjs", "plugins/timed/src/b.test.mjs"]);
    assert.deepEqual({ survivors: report.survivors, notRun: report.notRun }, {
      survivors: [],
      notRun: [
        { file: "plugins/timed/src/first.mjs", line: 1, why: "the report's time ran out first" },
        { file: "plugins/timed/src/second.mjs", line: 1, why: "the report's time ran out first" },
      ],
    });
  } finally {
    await removeTemp(dir);
  }
});
