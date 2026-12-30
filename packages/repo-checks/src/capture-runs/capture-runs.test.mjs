import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp, waitUntil } from "@storytree/test-waits";

import { gateSteps } from "../door/index.mjs";

const REPO = fileURLToPath(new URL("../../../../", import.meta.url));
const loadModule = () => import("./capture-runs.mjs");

const OK = `import { appendFileSync } from "node:fs";\nappendFileSync(process.argv[2], process.argv.slice(3).join(" ") + "\\n");\n`;
const THROWS = (message) => `import { appendFileSync } from "node:fs";\nappendFileSync(process.argv[2], "ran\\n");\nthrow new Error(${JSON.stringify(message)});\n`;
const BEATS = `setInterval(() => appendFileSync(process.argv[2] + ".beat", "."), 20);\n`;
const HANGS = `import { appendFileSync, writeFileSync } from "node:fs";\nwriteFileSync(process.argv[2] + ".pid", String(process.pid));\nappendFileSync(process.argv[2], "started\\n");\n${BEATS}`;

function checkout(t, scripts) {
  const root = mkdtempSync(path.join(tmpdir(), "capture-runs-"));
  t.after(() => removeTemp(root));
  symlinkSync(path.join(REPO, "node_modules"), path.join(root, "node_modules"), "junction");
  for (const [file, text] of Object.entries(scripts)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  const marker = path.join(root, "marker.txt");
  writeFileSync(marker, "");
  return { root, marker, lines: () => readFileSync(marker, "utf8").split("\n").filter(Boolean) };
}

function sink() {
  const out = [];
  return { out, write: (text) => out.push(String(text)), text: () => out.join("\n") };
}

test("12.1 · captureScripts lists, sorted and repo-relative, every capture.mjs and build.mjs at any depth under packages/<pkg>/testing/, and no other file or node_modules one", async (t) => {
  const { captureScripts } = await loadModule();
  const { root } = checkout(t, {
    "packages/b/testing/view/deep/capture.mjs": OK,
    "packages/a/testing/x/build.mjs": OK,
    "packages/a/testing/capture.mjs": OK,
    "packages/a/testing/x/helper.mjs": OK,
    "packages/a/testing/x/capture.test.mjs": OK,
    "packages/a/src/capture.mjs": OK,
    "packages/a/testing/node_modules/dep/build.mjs": OK,
    "packages/a/testing/x/node_modules/dep/capture.mjs": OK,
  });
  assert.deepEqual(captureScripts(root), [
    "packages/a/testing/capture.mjs",
    "packages/a/testing/x/build.mjs",
    "packages/b/testing/view/deep/capture.mjs",
  ]);
});

test("12.1 · captureScripts also lists every proof.mjs at any depth under packages/<pkg>/testing/, sorted with the capture and build scripts, and no proof.mjs elsewhere or in node_modules", async (t) => {
  const { captureScripts } = await loadModule();
  const { root } = checkout(t, {
    "packages/b/testing/view/deep/proof.mjs": OK,
    "packages/a/testing/proof.mjs": OK,
    "packages/a/testing/x/capture.mjs": OK,
    "packages/a/testing/x/build.mjs": OK,
    "packages/a/testing/x/proof-helper.mjs": OK,
    "packages/a/testing/x/proof.test.mjs": OK,
    "packages/a/src/proof.mjs": OK,
    "packages/a/testing/node_modules/dep/proof.mjs": OK,
  });
  assert.deepEqual(captureScripts(root), [
    "packages/a/testing/proof.mjs",
    "packages/a/testing/x/build.mjs",
    "packages/a/testing/x/capture.mjs",
    "packages/b/testing/view/deep/proof.mjs",
  ]);
});

test("12.1 · the check fails naming a proof.mjs under packages/*/testing that no run lists, and passes once a run lists it", async (t) => {
  const { checkCaptureRuns } = await loadModule();
  const { root } = checkout(t, {
    "packages/a/testing/view/proof.mjs": OK,
    "packages/a/testing/capture.mjs": OK,
  });
  const refusedLog = sink();
  const refusedError = sink();
  const refused = checkCaptureRuns({
    root,
    runs: [{ steps: [["packages/a/testing/capture.mjs"]] }],
    log: refusedLog.write,
    error: refusedError.write,
  });
  assert.equal(refused, 1);
  assert.ok(refusedError.text().includes("packages/a/testing/view/proof.mjs"), `names the unlisted proof: ${refusedError.text()}`);
  assert.ok(!refusedError.text().includes("packages/a/testing/capture.mjs"), `does not name the listed script: ${refusedError.text()}`);
  assert.equal(refusedLog.out.length, 0, "logs no pass");

  const passedLog = sink();
  const passedError = sink();
  const passed = checkCaptureRuns({
    root,
    runs: [{ steps: [["packages/a/testing/capture.mjs"]] }, { steps: [["packages/a/testing/view/proof.mjs", "--scratch"]] }],
    log: passedLog.write,
    error: passedError.write,
  });
  assert.equal(passed, 0, passedError.text());
  assert.equal(passedError.out.length, 0, passedError.text());
  assert.equal(passedLog.out.length, 1, "logs the pass");
});

test("12.1 · readRuns returns the runs array of packages/repo-checks/src/capture-runs/capture-runs.json, steps and timeoutMinutes as written", async (t) => {
  const { readRuns } = await loadModule();
  const runs = [
    { steps: [["packages/a/testing/x/build.mjs"], ["packages/a/testing/x/capture.mjs", "--fast"]], timeoutMinutes: 5 },
    { steps: [["packages/b/testing/capture.mjs"]] },
  ];
  const { root } = checkout(t, { "packages/repo-checks/src/capture-runs/capture-runs.json": JSON.stringify({ runs }) });
  assert.deepEqual(readRuns(root), runs);
});

test("12.1 · the check passes, logging and not erroring, when every capture and build script under packages/*/testing is a step of some run", async (t) => {
  const { checkCaptureRuns } = await loadModule();
  const { root } = checkout(t, {
    "packages/a/testing/x/build.mjs": OK,
    "packages/a/testing/x/capture.mjs": OK,
    "packages/b/testing/capture.mjs": OK,
  });
  const log = sink();
  const error = sink();
  const code = checkCaptureRuns({
    root,
    runs: [
      { steps: [["packages/a/testing/x/build.mjs"], ["packages/a/testing/x/capture.mjs", "--fast"]] },
      { steps: [["packages/b/testing/capture.mjs"]] },
    ],
    log: log.write,
    error: error.write,
  });
  assert.equal(code, 0, error.text());
  assert.equal(error.out.length, 0, error.text());
  assert.deepEqual(log.out, ["3 capture and build scripts, each a step of a run"]);
});

test("12.1 · the check fails naming each capture or build script no run lists, and each listed step whose script file is missing", async (t) => {
  const { checkCaptureRuns } = await loadModule();
  const { root } = checkout(t, {
    "packages/a/testing/x/capture.mjs": OK,
    "packages/a/testing/x/build.mjs": OK,
    "packages/b/testing/view/capture.mjs": OK,
  });
  const log = sink();
  const error = sink();
  const code = checkCaptureRuns({
    root,
    runs: [
      { steps: [["packages/a/testing/x/capture.mjs"], ["packages/a/testing/gone/capture.mjs"]] },
      { steps: [["packages/c/testing/deleted/build.mjs"]] },
    ],
    log: log.write,
    error: error.write,
  });
  assert.equal(code, 1);
  const text = error.text();
  for (const named of ["packages/a/testing/x/build.mjs", "packages/b/testing/view/capture.mjs", "packages/a/testing/gone/capture.mjs", "packages/c/testing/deleted/build.mjs"]) {
    assert.ok(text.includes(named), `names ${named}: ${text}`);
  }
  assert.ok(!text.includes("packages/a/testing/x/capture.mjs"), `does not name the listed, present script: ${text}`);
  assert.equal(log.out.length, 0, "logs no pass");
});

test("12.1 · the real checkout passes the check: every capture.mjs and build.mjs under packages/*/testing is a step of a run in capture-runs.json", async () => {
  const { checkCaptureRuns, readRuns } = await loadModule();
  const error = sink();
  const code = checkCaptureRuns({ root: REPO, runs: readRuns(REPO), log: () => {}, error: error.write });
  assert.equal(code, 0, error.text());
});

test("12.2 · firstError returns the first non-blank line after node's uncaught-exception caret line, else the first Error: line, else the last non-blank line", async () => {
  const { firstError } = await loadModule();
  assert.equal(
    firstError("file:///x/capture.mjs:83\n  throw new Error(`no road`);\n  ^\n\nError: no road on The library\n    at foo (file:///x/capture.mjs:83:9)\n"),
    "Error: no road on The library",
  );
  assert.equal(
    firstError("node:internal/modules/run_main:107\n    triggerUncaughtException(\n    ^\n\nlocator.click: Error: strict mode violation: getByText('x') resolved to 2 elements\n    at y\n"),
    "locator.click: Error: strict mode violation: getByText('x') resolved to 2 elements",
  );
  assert.equal(firstError("warming up\nTypeError: x is not a function\n    at z\nlast words\n"), "TypeError: x is not a function");
  assert.equal(firstError("one\ntwo\nthree\n\n"), "three");
});

test("12.2 · firstError ends a browserType.launch line with (signal=SIGSEGV) when the output says the browser died of it, and changes no other first error", async () => {
  const { firstError } = await loadModule();
  const died = (signal) => `Call log:\n  - <launching> /opt/google/chrome/chrome --headless\n  - [pid=2101] <process did exit: exitCode=null, signal=${signal}>\n\n    at capture.mjs:12:3\n`;
  const uncaught = (first) => `node:internal/modules/run_main:107\n    triggerUncaughtException(\n    ^\n\n${first}\nBrowser logs:\n\n`;
  const closed = "browserType.launch: Target page, context or browser has been closed";
  assert.equal(firstError(uncaught(closed) + died("SIGSEGV")), `${closed} (signal=SIGSEGV)`);
  assert.equal(firstError(`warming up\nError: ${closed}\n${died("SIGSEGV")}`), `Error: ${closed} (signal=SIGSEGV)`);
  assert.equal(firstError(uncaught(closed) + died("SIGTRAP")), closed, "a browser that did not die of SIGSEGV");
  const missing = "browserType.launch: Executable doesn't exist at /opt/google/chrome/chrome";
  assert.equal(firstError(uncaught(missing)), missing, "a launch the capture broke");
  const later = "page.waitForSelector: Timeout 30000ms exceeded.";
  assert.equal(firstError(uncaught(later) + died("SIGSEGV")), later, "a first error that is not the launch");
});

test("12.2 · runCaptures runs each run's steps in order with their arguments, a failing step stops its run only, and exits 1 naming each failed run by its last step's script with its first error, every run reported passed or failed", async (t) => {
  const { runCaptures } = await loadModule();
  const fx = checkout(t, {
    "packages/a/testing/one/capture.mjs": OK,
    "packages/a/testing/one/build.mjs": OK,
    "packages/b/testing/bad/build.mjs": THROWS("no road on The library"),
    "packages/b/testing/bad/capture.mjs": OK,
    "packages/c/testing/fine/capture.mjs": OK,
    "packages/d/testing/worse/capture.mjs": THROWS("wait target gone"),
  });
  const m = fx.marker;
  const log = sink();
  const error = sink();
  const code = await runCaptures({
    root: fx.root,
    runs: [
      { steps: [["packages/a/testing/one/build.mjs", m, "build", "x"], ["packages/a/testing/one/capture.mjs", m, "capture", "y"]] },
      { steps: [["packages/b/testing/bad/build.mjs", m], ["packages/b/testing/bad/capture.mjs", m, "never"]] },
      { steps: [["packages/c/testing/fine/capture.mjs", m, "fine"]] },
      { steps: [["packages/d/testing/worse/capture.mjs", m]] },
    ],
    log: log.write,
    error: error.write,
  });
  assert.equal(code, 1);
  assert.deepEqual(fx.lines(), ["build x", "capture y", "ran", "fine", "ran"]);
  const failure = error.text();
  assert.ok(failure.includes("packages/b/testing/bad/capture.mjs"), `names the run by its last step: ${failure}`);
  assert.ok(failure.includes("Error: no road on The library"), `gives its first error: ${failure}`);
  assert.ok(failure.includes("packages/d/testing/worse/capture.mjs"), `names the second failed run: ${failure}`);
  assert.ok(failure.includes("Error: wait target gone"), `gives the second's first error: ${failure}`);
  assert.ok(!failure.includes("packages/c/testing/fine/capture.mjs"), `does not name a passed run: ${failure}`);
  const reported = (name) => log.out.join("\n").split("\n").filter((line) => line.includes(name));
  assert.equal(reported("packages/a/testing/one/capture.mjs").length, 1);
  assert.match(reported("packages/a/testing/one/capture.mjs")[0], /passed/);
  assert.match(reported("packages/c/testing/fine/capture.mjs")[0], /passed/);
  assert.equal(reported("packages/b/testing/bad/capture.mjs").length, 1);
  assert.match(reported("packages/b/testing/bad/capture.mjs")[0], /failed/);
  assert.match(reported("packages/d/testing/worse/capture.mjs")[0], /failed/);
});

test("12.2 · runCaptures exits 0 and reports every run passed when all steps pass", async (t) => {
  const { runCaptures } = await loadModule();
  const fx = checkout(t, { "packages/a/testing/x/capture.mjs": OK, "packages/b/testing/capture.mjs": OK });
  const log = sink();
  const error = sink();
  const code = await runCaptures({
    root: fx.root,
    runs: [{ steps: [["packages/a/testing/x/capture.mjs", fx.marker, "a"]] }, { steps: [["packages/b/testing/capture.mjs", fx.marker, "b"]] }],
    log: log.write,
    error: error.write,
  });
  assert.equal(code, 0, error.text());
  assert.equal(error.out.length, 0, error.text());
  assert.deepEqual(fx.lines(), ["a", "b"]);
  assert.equal(log.text().split("\n").filter((line) => /passed/.test(line)).length, 2);
});

const read = (file) => (existsSync(file) ? readFileSync(file, "utf8") : "");

async function runPastLimit(t, { marker, limit, error }, run) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let code;
  run().then((got) => { code = got; });
  const ended = () => code !== undefined;
  try {
    await waitUntil(() => read(marker).endsWith("\n") || ended(), 60_000, "the hanging step to write its line");
    t.mock.timers.tick(limit - 1);
    const beats = read(`${marker}.beat`).length;
    await waitUntil(() => read(`${marker}.beat`).length >= beats + 3 || ended(), 60_000, "the step to go on running just under its limit");
    assert.equal(code, undefined, `the run ended before the step's limit passed: ${error.text()}`);
    t.mock.timers.tick(1);
    await waitUntil(ended, 60_000, "the run to end once the step's limit passed");
    return code;
  } finally {
    const pid = Number(read(`${marker}.pid`));
    if (!ended() && pid > 0) {
      for (const target of [-pid, pid]) {
        try {
          process.kill(target, "SIGKILL");
        } catch {}
      }
    }
    t.mock.timers.reset();
  }
}

test("12.2 · a step that outlives the timeout is killed and its run fails saying it timed out; a run's own timeoutMinutes overrides timeoutMs", async (t) => {
  const { runCaptures } = await loadModule();
  const fx = checkout(t, {
    "packages/a/testing/hang/capture.mjs": HANGS,
    "packages/b/testing/slow/capture.mjs": HANGS,
    "packages/c/testing/fine/capture.mjs": OK,
  });
  const log = sink();
  const error = sink();
  const code = await runPastLimit(t, { marker: fx.marker, limit: 1500, error }, () => runCaptures({
    root: fx.root,
    timeoutMs: 1500,
    runs: [
      { steps: [["packages/a/testing/hang/capture.mjs", fx.marker]] },
      { steps: [["packages/c/testing/fine/capture.mjs", fx.marker, "fine"]] },
    ],
    log: log.write,
    error: error.write,
  }));
  assert.equal(code, 1, error.text());
  assert.match(error.text(), /packages\/a\/testing\/hang\/capture\.mjs[\s\S]*timed out/);
  assert.deepEqual(fx.lines(), ["started", "fine"]);

  const own = sink();
  const slow = path.join(fx.root, "slow.txt");
  const ownCode = await runPastLimit(t, { marker: slow, limit: 1800, error: own }, () => runCaptures({
    root: fx.root,
    timeoutMs: 60 * 60 * 1000,
    runs: [{ steps: [["packages/b/testing/slow/capture.mjs", slow]], timeoutMinutes: 0.03 }],
    log: () => {},
    error: own.write,
  }));
  assert.equal(ownCode, 1, own.text());
  assert.match(own.text(), /packages\/b\/testing\/slow\/capture\.mjs[\s\S]*timed out/);
});

test("12.2 · runCaptures with a shard runs only the runs whose 0-based position p has p % total === index - 1", async (t) => {
  const { runCaptures } = await loadModule();
  const names = ["w", "x", "y", "z", "v"];
  const scripts = Object.fromEntries(names.map((name) => [`packages/${name}/testing/capture.mjs`, OK]));
  const fx = checkout(t, scripts);
  const runs = names.map((name) => ({ steps: [[`packages/${name}/testing/capture.mjs`, fx.marker, name]] }));
  const second = await runCaptures({ root: fx.root, runs, shard: { index: 2, total: 2 }, log: () => {}, error: () => {} });
  assert.equal(second, 0);
  assert.deepEqual(fx.lines(), ["x", "z"]);
  writeFileSync(fx.marker, "");
  const first = await runCaptures({ root: fx.root, runs, shard: { index: 1, total: 3 }, log: () => {}, error: () => {} });
  assert.equal(first, 0);
  assert.deepEqual(fx.lines(), ["w", "z"]);
});

test("12.3 · the captures nightly workflow runs pnpm captures:run on main's head on a schedule and by workflow_dispatch", () => {
  const file = new URL("../../../../.github/workflows/captures-nightly.yml", import.meta.url);
  assert.ok(existsSync(file), "the workflow file exists");
  const text = readFileSync(file, "utf8");
  assert.ok(/^[ \t]+schedule:\s*\n(?:[ \t]*#.*\n)*[ \t]+- cron: "[^"\n]+"/m.test(text), "has a schedule");
  assert.ok(/^[ \t]+workflow_dispatch:/m.test(text), "can be dispatched by hand");
  assert.match(text, /uses: actions\/checkout@[\s\S]*?with:[\s\S]*?\bref: main\b/, "checks out main's head");
  assert.ok(/^[ \t]*- run: pnpm captures:run\b/m.test(text), "runs the captures");
});

test("12.3 · ci.yml runs pnpm check:capture-runs, and the gate's steps include a check:capture-runs step that runs capture-runs.mjs", () => {
  const ci = readFileSync(new URL("../../../../.github/workflows/ci.yml", import.meta.url), "utf8");
  assert.ok(/^[ \t]*- run: pnpm check:capture-runs$/m.test(ci), "ci.yml runs pnpm check:capture-runs");
  const step = gateSteps.find(({ name }) => name === "check:capture-runs");
  assert.ok(step, "the gate has a check:capture-runs step");
  const { args } = step.command({ root: REPO });
  assert.ok(args.includes("packages/repo-checks/src/door/capture-runs.mjs"), `runs capture-runs.mjs: ${args}`);
  assert.ok(!args.includes("--run"), "checks rather than runs the captures");
});

test("12.3 · the root package.json scripts check:capture-runs and captures:run call capture-runs.mjs, the second with --run", () => {
  const { scripts } = JSON.parse(readFileSync(new URL("../../../../package.json", import.meta.url), "utf8"));
  assert.match(scripts["check:capture-runs"] ?? "", /packages\/repo-checks\/src\/door\/capture-runs\.mjs$/);
  assert.match(scripts["captures:run"] ?? "", /packages\/repo-checks\/src\/door\/capture-runs\.mjs --run\b/);
});

const GRANDCHILD = `import { appendFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
writeFileSync(process.argv[2] + ".pid", String(process.pid));
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" });
appendFileSync(process.argv[2], child.pid + "\\n");
${BEATS}`;

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("12.2 · a timed-out step is killed with the processes it started, so the run ends and no grandchild is left running", { skip: process.platform === "win32" && "platform:posix: windows kills only the step's own process" }, async (t) => {
  const { runCaptures } = await loadModule();
  const fx = checkout(t, { "packages/a/testing/spawns/capture.mjs": GRANDCHILD });
  const error = sink();
  let pids = [];
  try {
    const code = await runPastLimit(t, { marker: fx.marker, limit: 1500, error }, () => runCaptures({ root: fx.root, timeoutMs: 1500, runs: [{ steps: [["packages/a/testing/spawns/capture.mjs", fx.marker]] }], log: () => {}, error: error.write }));
    pids = fx.lines().map(Number);
    assert.equal(code, 1, error.text());
    assert.match(error.text(), /timed out/);
    assert.ok(pids.length === 1 && Number.isInteger(pids[0]), "the step started a grandchild");
    await waitUntil(() => !alive(pids[0]), 60_000, "the grandchild the timed-out step started to be gone");
  } finally {
    pids = fx.lines().map(Number);
    for (const pid of pids) if (alive(pid)) process.kill(pid, "SIGKILL");
  }
});

test("12.1 · run as a script, capture-runs.mjs checks the checkout and exits 0 saying every script is a step of a run; imported by another script, it runs nothing", (t) => {
  const direct = spawnSync(process.execPath, ["--import", "tsx", "packages/repo-checks/src/door/capture-runs.mjs"], { cwd: REPO, encoding: "utf8" });
  assert.equal(direct.status, 0, direct.stderr);
  assert.match(direct.stdout, /^\d+ capture and build scripts, each a step of a run\n$/);

  const dir = mkdtempSync(path.join(tmpdir(), "capture-runs-import-"));
  t.after(() => removeTemp(dir));
  const importer = path.join(dir, "importer.mjs");
  writeFileSync(importer, `await import(${JSON.stringify(new URL("./capture-runs.mjs", import.meta.url).href)});\nconsole.log("imported");\n`);
  const imported = spawnSync(process.execPath, [importer], { encoding: "utf8" });
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(imported.stdout, "imported\n");
});

const SAYS = (writes, exitCode) => `for (const [stream, text] of ${JSON.stringify(writes)}) process[stream].write(text);
process.exitCode = ${exitCode};
`;

const printed = (log) => log.text().replace(/\(\d+ s\)$/gm, "(N s)").split("\n");

function assertEachStreamInOrder(logged, { stdout, stderr }) {
  assert.equal(logged.length, stdout.length + stderr.length, logged.join("\n"));
  assert.deepEqual(logged.filter((line) => stdout.includes(line)), stdout, logged.join("\n"));
  assert.deepEqual(logged.filter((line) => stderr.includes(line)), stderr, logged.join("\n"));
}

test("12.4 · under a failed run's \"failed\" line runCaptures logs what the failing step wrote to stdout and stderr, each stream's lines in the order written, each line starting \"    | \", logs no output of a passing step or run and nothing for a failing step that wrote nothing, and keeps the output out of the closing summary of one line per failed run", async (t) => {
  const { runCaptures } = await loadModule();
  const passing = SAYS([["stdout", "a passing step's stdout\n"], ["stderr", "a passing step's stderr\n"]], 0);
  const fx = checkout(t, {
    "packages/a/testing/x/build.mjs": passing,
    "packages/a/testing/x/capture.mjs": SAYS([
      ["stdout", "phase 1: opening the library\n"],
      ["stderr", "  packages/a/testing/x/capture.mjs: a check of its own failed\n\n"],
      ["stderr", "Error: the road never drew\n"],
      ["stdout", "phase 2: gave up\n"],
    ], 1),
    "packages/b/testing/capture.mjs": passing,
    "packages/c/testing/x/build.mjs": passing,
    "packages/c/testing/x/capture.mjs": SAYS([], 3),
  });
  const log = sink();
  const error = sink();
  const code = await runCaptures({
    root: fx.root,
    runs: [
      { steps: [["packages/a/testing/x/build.mjs"], ["packages/a/testing/x/capture.mjs"]] },
      { steps: [["packages/b/testing/capture.mjs"]] },
      { steps: [["packages/c/testing/x/build.mjs"], ["packages/c/testing/x/capture.mjs"]] },
    ],
    log: log.write,
    error: error.write,
  });
  assert.equal(code, 1, error.text());
  const logged = printed(log);
  assert.equal(logged[0], "failed packages/a/testing/x/capture.mjs (N s)");
  assertEachStreamInOrder(logged.slice(1, -2), {
    stdout: ["    | phase 1: opening the library", "    | phase 2: gave up"],
    stderr: ["    |   packages/a/testing/x/capture.mjs: a check of its own failed", "    | ", "    | Error: the road never drew"],
  });
  assert.deepEqual(logged.slice(-2), ["passed packages/b/testing/capture.mjs (N s)", "failed packages/c/testing/x/capture.mjs (N s)"]);
  assert.deepEqual(error.text().split("\n"), [
    "2 of 3 capture runs failed:",
    "  packages/a/testing/x/capture.mjs: Error: the road never drew",
    "  packages/c/testing/x/capture.mjs: exited 3",
  ]);
});

test("12.4 · of a failing step that wrote more than 8,000 characters, runCaptures logs exactly the last 8,000, starting mid-line where the cut falls", async (t) => {
  const { runCaptures } = await loadModule();
  const dropped = `${"an early phase nobody needs\n".repeat(1000)}the start of the line the cut falls in, `;
  const whole = Array.from({ length: 79 }, (_, at) => `check ${String(at).padStart(2, "0")} · `.padEnd(99, "x"));
  const rest = "the rest of that line".padEnd(99, ".");
  const kept = [rest, ...whole];
  const tail = kept.map((line) => `${line}\n`).join("");
  assert.equal(tail.length, 8000, "the fixture's tail is 8,000 characters");
  const fx = checkout(t, { "packages/a/testing/capture.mjs": SAYS([["stdout", dropped + tail]], 1) });
  const log = sink();
  const error = sink();
  const code = await runCaptures({ root: fx.root, runs: [{ steps: [["packages/a/testing/capture.mjs"]] }], log: log.write, error: error.write });
  assert.equal(code, 1, error.text());
  assert.deepEqual(printed(log), ["failed packages/a/testing/capture.mjs (N s)", ...kept.map((line) => `    | ${line}`)]);
});

test("12.4 · under the \"failed\" line of a run whose step timed out, runCaptures logs what that step wrote before it was killed, each line starting \"    | \"", async (t) => {
  const { runCaptures } = await loadModule();
  const fx = checkout(t, {
    "packages/a/testing/hang/capture.mjs": `import { appendFileSync, writeFileSync } from "node:fs";
writeFileSync(process.argv[2] + ".pid", String(process.pid));
process.stdout.write("phase 1: opening the library\\n", () => process.stderr.write("phase 2: waiting for the road\\n", () => appendFileSync(process.argv[2], "started\\n")));
${BEATS}`,
  });
  const log = sink();
  const error = sink();
  const code = await runPastLimit(t, { marker: fx.marker, limit: 1500, error }, () => runCaptures({
    root: fx.root,
    timeoutMs: 1500,
    runs: [{ steps: [["packages/a/testing/hang/capture.mjs", fx.marker]] }],
    log: log.write,
    error: error.write,
  }));
  assert.equal(code, 1, error.text());
  assert.match(error.text(), /timed out/);
  const logged = printed(log);
  assert.equal(logged[0], "failed packages/a/testing/hang/capture.mjs (N s)");
  assertEachStreamInOrder(logged.slice(1), { stdout: ["    | phase 1: opening the library"], stderr: ["    | phase 2: waiting for the road"] });
});

const WIDE = "€".repeat(300_000);
const SAYS_WIDE = (stream) => `process.${stream}.write("€".repeat(${WIDE.length}));
process.exitCode = 1;
`;

test("12.4 · of a failing step that wrote one line of multi-byte characters longer than a pipe read holds, on stdout or on stderr, runCaptures logs and summarises every character whole", async (t) => {
  const { runCaptures } = await loadModule();
  const fx = checkout(t, { "packages/a/testing/capture.mjs": SAYS_WIDE("stdout"), "packages/b/testing/capture.mjs": SAYS_WIDE("stderr") });
  const log = sink();
  const error = sink();
  const code = await runCaptures({
    root: fx.root,
    runs: [{ steps: [["packages/a/testing/capture.mjs"]] }, { steps: [["packages/b/testing/capture.mjs"]] }],
    log: log.write,
    error: error.write,
  });
  assert.equal(code, 1);
  const tail = `    | ${WIDE.slice(-8000)}`;
  const logged = printed(log);
  assert.deepEqual([logged.length, logged[0], logged[2]], [4, "failed packages/a/testing/capture.mjs (N s)", "failed packages/b/testing/capture.mjs (N s)"]);
  assert.ok(logged[1] === tail, "logs the stdout step's last 8,000 characters as written");
  assert.ok(logged[3] === tail, "logs the stderr step's last 8,000 characters as written");
  const summary = error.text().split("\n");
  assert.deepEqual([summary.length, summary[0]], [3, "2 of 2 capture runs failed:"]);
  assert.ok(summary[1] === `  packages/a/testing/capture.mjs: ${WIDE}`, "summarises the stdout step's whole line as written");
  assert.ok(summary[2] === `  packages/b/testing/capture.mjs: ${WIDE}`, "summarises the stderr step's whole line as written");
});
