import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { repoRoot } from "./testing/test-scope-fixtures.mjs";
import { shardPlan } from "./unit-pool.mjs";

const LINES = readFileSync(path.join(repoRoot, ".github/workflows/ci.yml"), "utf8").split(/\r?\n/);
const POSIX = process.platform === "win32" && "platform:posix: the workflow's own bash steps run here as the Linux runner runs them";
const SHARDS = [["Linux", "1/2"], ["Linux", "2/2"], ["Windows", "1/4"], ["Windows", "2/4"], ["Windows", "3/4"], ["Windows", "4/4"]];
const EVENTS = ["pull_request", "merge_group", "push"];

const indentOf = (line) => line.search(/\S/);
const blank = (line) => line.trim() === "" || line.trim().startsWith("#");
const bare = (value) => value.replace(/^(['"])(.*)\1$/, "$2");

function blockAfter(lines, at) {
  const indent = indentOf(lines[at]);
  let end = at + 1;
  while (end < lines.length && (blank(lines[end]) || indentOf(lines[end]) > indent)) end += 1;
  return lines.slice(at + 1, end);
}

function mapOf(lines) {
  const found = {};
  const first = lines.find((line) => !blank(line));
  if (first === undefined) return found;
  const indent = indentOf(first);
  for (let at = 0; at < lines.length; at += 1) {
    if (blank(lines[at]) || indentOf(lines[at]) !== indent) continue;
    const [, key, rest] = /^\s*([\w-]+):(.*)$/.exec(lines[at]) ?? [];
    if (key === undefined) continue;
    const value = rest.trim();
    const below = blockAfter(lines, at);
    if (/^[|>]-?$/.test(value)) {
      const past = below.findIndex((line) => line.trim() !== "" && indentOf(line) <= indent);
      const text = past === -1 ? below : below.slice(0, past);
      const inner = Math.min(...text.filter((line) => line.trim() !== "").map(indentOf));
      found[key] = text.map((line) => line.slice(inner)).join("\n");
    } else found[key] = value === "" ? mapOf(below) : bare(value);
  }
  return found;
}

function job(name) {
  const at = LINES.indexOf(`  ${name}:`);
  assert.notEqual(at, -1, `ci.yml has the job ${name}`);
  const body = blockAfter(LINES, at);
  const stepsAt = body.indexOf("    steps:");
  const steps = [];
  for (const line of stepsAt === -1 ? [] : blockAfter(body, stepsAt)) {
    if (line.startsWith("      - ")) steps.push([`        ${line.slice(8)}`]);
    else steps.at(-1)?.push(line);
  }
  const includeAt = body.findIndex((line) => /^\s*include:\s*$/.test(line));
  const matrix = [];
  for (const line of includeAt === -1 ? [] : blockAfter(body, includeAt)) {
    const [, dash, key, rest] = /^\s*(- )?([\w-]+):(.*)$/.exec(line) ?? [];
    if (key === undefined) continue;
    if (dash) matrix.push({});
    const value = rest.trim();
    matrix.at(-1)[key] = /^\d+$/.test(value) ? Number(value) : bare(value);
  }
  return { fields: mapOf(body.slice(0, stepsAt === -1 ? undefined : stepsAt)), steps: steps.map(mapOf), matrix };
}

const FUNCTIONS = {
  format: (text, ...values) => text.replace(/\{(\d+)\}/g, (_, at) => values[at] ?? ""),
  contains: (all, one) => all.includes(one),
  startsWith: (all, start) => String(all).startsWith(start),
  fromJSON: (text) => JSON.parse(text),
  always: () => true,
  cancelled: () => false,
  hashFiles: () => "hash",
};

function evaluate(expression, context) {
  const written = expression.trim().replace(/^\$\{\{([\s\S]*)\}\}$/, "$1");
  const code = written.replace(/'((?:[^']|'')*)'|([A-Za-z_][\w-]*(?:\.[\w*-]+)*)(\s*\()?/g, (all, text, name, call) => {
    if (text !== undefined) return JSON.stringify(text.replaceAll("''", "'"));
    if (call !== undefined) return `fn.${name}(`;
    return ["true", "false", "null"].includes(name) ? name : `get(${JSON.stringify(name)})`;
  });
  const get = (name) => name.split(".").reduce((at, key) => at?.[key], context) ?? "";
  const failed = context.job.status === "failure";
  return new Function("fn", "get", `return (${code});`)({ ...FUNCTIONS, success: () => !failed, failure: () => failed }, get);
}

const filled = (text, context) => String(text).replace(/\$\{\{([\s\S]*?)\}\}/g, (_, expression) => String(evaluate(expression, context)));
const runs = (step, context) => step.if === undefined || Boolean(evaluate(step.if, context));

function contextOf(entry, { event = "pull_request", status = "success", attempt = 1, history = {} } = {}) {
  return {
    matrix: entry,
    runner: { os: entry.system },
    job: { status },
    github: { event_name: event, run_attempt: attempt, ref: "refs/heads/main", token: "token" },
    needs: { "queue-verdict": { outputs: { "run-id": "", attempt: "1" } }, "timing-history": { outputs: history } },
    steps: { shard: { outputs: { units: "true" } }, desktop: { outputs: { changed: "true" } }, "test-limit": { outputs: { minutes: "20" } } },
  };
}

function shardOf(entry, event) {
  const step = job("platforms").steps.find(({ run }) => run?.startsWith("pnpm run test"));
  return /--shard=(\d+\/\d+)/.exec(filled(step.run, contextOf(entry, { event })))?.[1];
}

function uploads(steps, entry, options) {
  const context = contextOf(entry, options);
  return steps.filter((step) => step.uses?.startsWith("actions/upload-artifact@") && runs(step, context))
    .map((step) => ({ path: step.with.path, name: filled(step.with.name, context) }));
}

function keptAs(entry, event) {
  const found = uploads(job("platforms").steps, entry, { event }).filter(({ name }) => name.startsWith("test-timings-"));
  assert.equal(found.length, 1, `${entry.system} ${shardOf(entry, event)} keeps one timing history on ${event}: ${JSON.stringify(found)}`);
  return found[0].name;
}

test("4.45 · ci.yml runs the units in two Linux shards and four Windows shards, each system's shards covering every unit once, each job under its own check and artifact names", () => {
  const { matrix, fields, steps } = job("platforms");
  for (const event of EVENTS) {
    assert.deepEqual(matrix.map((entry) => [entry.system, shardOf(entry, event)]).sort(), SHARDS, event);
  }
  const checks = matrix.map((entry) => filled(fields.name, contextOf(entry)));
  assert.equal(new Set(checks).size, matrix.length, checks.join(", "));
  for (const event of EVENTS) {
    for (const status of ["success", "failure"]) {
      const names = matrix.flatMap((entry) => uploads(steps, entry, { event, status }).map(({ name }) => name));
      assert.deepEqual(names.filter((name, at) => names.indexOf(name) !== at), [], `${event}, ${status}: two jobs upload one artifact name`);
    }
  }
});

test("4.45 · ci.yml's shards repeat a pull request's added tests once on Linux and once on Windows through a pnpm script, and build and run the desktop app in one Linux job", () => {
  const { matrix, steps } = job("platforms");
  const { scripts } = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const commandOf = (run) => scripts[/^pnpm run (\S+)$/.exec(run)?.[1]] ?? run;
  const only = (part) => {
    const found = steps.filter(({ run }) => run !== undefined && commandOf(run).includes(part));
    assert.equal(found.length, 1, `one step runs ${part}`);
    return found[0];
  };
  const detect = steps.find(({ id }) => id === "desktop");
  const systemsRunning = (step) => matrix.filter((entry) => {
    const context = contextOf(entry);
    context.steps.desktop.outputs.changed = runs(detect, context) ? "true" : "";
    return runs(step, context);
  }).map(({ system }) => system).sort();

  const repeat = only("repeat-new-tests.mjs");
  assert.deepEqual(systemsRunning(repeat), ["Linux", "Windows"], "the added tests are repeated");
  assert.match(repeat.run, /^pnpm run \S+$/, "the repeats run through pnpm, so a repeated test finds pnpm as it does in the test step");
  assert.match(commandOf(repeat.run), /(?:^|&& )node (?:--import tsx )?packages\/base-dev-loop\/src\/repeat-new-tests\.mjs packages\/repo-checks\/src\/door\/test\.mjs$/);
  assert.deepEqual(systemsRunning(only("@storytree/desktop build")), ["Linux"], "the desktop app is built");
  assert.deepEqual(systemsRunning(only("check-app-linux.mjs")), ["Linux"], "the real app is run");
});

test("4.45 · verify passes shard plans that agree within each system, and refuses when a system's plans differ or one of its shards left none", { skip: POSIX }, async (t) => {
  const { matrix, steps } = job("platforms");
  const verify = job("verify").steps;
  const at = mkdtempSync(path.join(tmpdir(), "ci-verify-"));
  t.after(() => removeTemp(at));
  const context = contextOf({ system: "Linux" });
  const download = verify.find((step) => step.with?.pattern !== undefined);
  const downloaded = new RegExp(`^${download.with.pattern.split("*").join(".*")}$`);
  const checks = verify.filter((step) => step.run?.includes("shard-plan") && runs(step, context));
  assert.ok(checks.length > 0, "verify compares the shard plans");

  const planName = (entry, attempt = 1) => {
    const found = uploads(steps, entry, { attempt }).filter(({ path: kept }) => kept.endsWith("shard-plan.txt"));
    assert.equal(found.length, 1, `${entry.system} ${shardOf(entry, "pull_request")} keeps one shard plan`);
    assert.match(found[0].name, downloaded, "verify downloads it");
    return found[0].name;
  };
  const planOf = (entry) => `the plan of ${entry.system}\n`;
  const refused = (change) => {
    rmSync(path.join(at, "shard-plans"), { recursive: true, force: true });
    const plans = Object.fromEntries(matrix.map((entry) => [planName(entry), planOf(entry)]));
    change(plans);
    for (const [name, text] of Object.entries(plans)) {
      mkdirSync(path.join(at, "shard-plans", name), { recursive: true });
      writeFileSync(path.join(at, "shard-plans", name, "shard-plan.txt"), text);
    }
    return checks.some((step) => spawnSync("bash", ["-eo", "pipefail", "-c", step.run], { cwd: at }).status !== 0);
  };

  assert.equal(new Set(matrix.map((entry) => planName(entry))).size, matrix.length, "each shard's plan has its own name");
  assert.equal(refused(() => {}), false, "each system's plans agree");
  for (const entry of matrix) {
    const shard = `${entry.system} ${shardOf(entry, "pull_request")}`;
    assert.equal(refused((plans) => { plans[planName(entry)] = "another split\n"; }), true, `${shard} planned differently`);
    assert.equal(refused((plans) => { delete plans[planName(entry)]; }), true, `${shard} left no plan`);
    assert.equal(refused((plans) => { plans[planName(entry)] = "an earlier attempt's split\n"; plans[planName(entry, 2)] = planOf(entry); }), false, `${shard}'s latest attempt is the one compared`);
  }
});

test("4.45 · ci.yml's step asking whether a shard tests anything says yes for a shard its plan gives units and nothing for one given none, so an empty Windows shard only warns of missing test evidence", { skip: POSIX }, (t) => {
  const { matrix, steps } = job("platforms");
  const asking = steps.find(({ id }) => id === "shard");
  const evidence = steps.find((step) => step.with?.path === ".pgtest/windows-evidence");
  const at = mkdtempSync(path.join(tmpdir(), "ci-shard-"));
  t.after(() => removeTemp(at));
  mkdirSync(path.join(at, ".pgtest"));
  const asked = (entry, hasUnits) => {
    const context = contextOf(entry);
    const plan = Array.from({ length: entry.shards }, (_, i) => ((i + 1 === entry.shard) === hasUnits ? ["packages/cli", "packages/library"] : []));
    const output = path.join(at, "output");
    writeFileSync(path.join(at, ".pgtest/shard-plan.txt"), shardPlan(plan));
    writeFileSync(output, "");
    const ran = spawnSync("bash", ["-eo", "pipefail", "-c", filled(asking.run, context)], { cwd: at, env: { ...process.env, GITHUB_OUTPUT: output }, encoding: "utf8" });
    assert.equal(ran.status, 0, ran.stdout + ran.stderr);
    const said = readFileSync(output, "utf8");
    context.steps.shard.outputs = Object.fromEntries(said.split("\n").filter(Boolean).map((line) => line.split("=")));
    const missing = runs(evidence, context) ? filled(evidence.with["if-no-files-found"], context) : "not uploaded";
    return [said, missing];
  };

  assert.deepEqual(matrix.map((entry) => [entry.system, `${entry.shard}/${entry.shards}`]).sort(), SHARDS);
  for (const entry of matrix) {
    const shard = `${entry.system} ${entry.shard}/${entry.shards}`;
    const windows = entry.system === "Windows";
    assert.deepEqual(asked(entry, true), ["units=true\n", windows ? "error" : "not uploaded"], `${shard}, given units`);
    assert.deepEqual(asked(entry, false), ["", windows ? "warn" : "not uploaded"], `${shard}, given none`);
  }
});

async function pickedHistories(has) {
  const { fields, steps } = job("timing-history");
  const script = steps.find((step) => step.with?.script !== undefined).with.script.replace(/^.*await import\(.*$/m, "");
  const picked = {};
  const AsyncFunction = (async () => {}).constructor;
  await new AsyncFunction("core", "github", "context", "mainTimingHistory", script)(
    { notice: () => {}, setOutput: (name, value) => { picked[name] = value; } },
    {},
    { repo: {} },
    async ({ name }) => ({ runId: has(name) ? `run-of:${name}` : undefined, reason: name }),
  );
  const context = { ...contextOf({ system: "Linux" }), steps: { pick: { outputs: picked } } };
  return Object.fromEntries(Object.entries(fields.outputs).map(([name, value]) => [name, filled(value, context)]));
}

async function historyRead(t, entry, has) {
  const home = mkdtempSync(path.join(tmpdir(), "ci-history-"));
  t.after(() => removeTemp(home));
  const under = (file) => file.replace(/^~/, home);
  const context = contextOf(entry, { history: await pickedHistories(has) });
  const { steps } = job("platforms");
  for (const step of steps.slice(0, steps.findIndex(({ run }) => run?.startsWith("pnpm run test")))) {
    if (!runs(step, context)) continue;
    if (step.uses?.startsWith("actions/download-artifact@")) {
      const name = filled(step.with.name, context);
      assert.equal(filled(step.with["run-id"], context), `run-of:${name}`, `${name} comes from the run picked for it`);
      mkdirSync(under(step.with.path), { recursive: true });
      writeFileSync(path.join(under(step.with.path), "test-timings.jsonl"), rowsOf(name).map((row) => `${row}\n`).join(""));
    } else if (step.run?.includes(".storytree/0.3")) {
      const ran = spawnSync("bash", ["-eo", "pipefail", "-c", filled(step.run, context)], { cwd: home, env: { ...process.env, HOME: home }, encoding: "utf8" });
      assert.equal(ran.status, 0, ran.stdout + ran.stderr);
    }
  }
  const file = path.join(home, ".storytree/0.3/test-timings.jsonl");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
}

const rowsOf = (name) => [`{"at":"2026-01-01","from":"${name}"}`, `{"at":"2026-02-02","from":"${name}"}`];

test("4.45 · a system's shards read one timing history, made of the histories main keeps for that system's shards, also after a push that stands on the queue's run", { skip: POSIX }, async (t) => {
  const { matrix } = job("platforms");
  assert.deepEqual(matrix.map((entry) => [entry.system, shardOf(entry, "pull_request")]).sort(), SHARDS);
  const kept = matrix.map((entry) => ({ entry, name: keptAs(entry, "push") }));
  assert.equal(new Set(kept.map(({ name }) => name)).size, matrix.length, "each shard keeps a history of its own");

  for (const { entry } of kept) {
    const own = kept.filter((other) => other.entry.system === entry.system).map(({ name }) => name);
    const shard = `${entry.system} ${shardOf(entry, "pull_request")}`;
    assert.deepEqual(await historyRead(t, entry, () => true), own.flatMap(rowsOf).sort(), shard);
    assert.deepEqual(await historyRead(t, entry, (name) => name === own[0]), rowsOf(own[0]), `${shard}, with one history picked`);
    assert.deepEqual(await historyRead(t, entry, () => false), [], `${shard}, with no history yet`);
  }

  const timings = job("timings");
  const carried = timings.matrix.map((entry) => {
    const context = contextOf(entry, { event: "push" });
    const from = timings.steps.find((step) => step.uses?.startsWith("actions/download-artifact@"));
    const [keeps] = uploads(timings.steps, entry, { event: "push" });
    return [filled(from.with.name, context), keeps.name];
  });
  assert.deepEqual(carried.sort(), matrix.map((entry) => [keptAs(entry, "merge_group"), keptAs(entry, "push")]).sort());
});

async function launchedBy(t, step, entry, attempt) {
  const work = mkdtempSync(path.join(tmpdir(), "ci-runner-"));
  t.after(() => removeTemp(work));
  const workspace = path.join(work, "storytree", "storytree");
  const context = contextOf(entry, { attempt });
  Object.assign(context.runner, { temp: path.join(work, "_temp") });
  Object.assign(context.github, { workspace });
  const written = { GITHUB_ENV: path.join(work, "github-env"), GITHUB_OUTPUT: path.join(work, "github-output") };
  for (const file of Object.values(written)) writeFileSync(file, "");
  const env = {
    ...written,
    GITHUB_WORKSPACE: workspace,
    GITHUB_RUN_ATTEMPT: String(attempt),
    RUNNER_WORKSPACE: path.dirname(workspace),
    RUNNER_TEMP: path.join(work, "_temp"),
    RUNNER_OS: entry.system,
    ACTIONS_RUNTIME_TOKEN: "runtime-token",
    ACTIONS_RESULTS_URL: "https://results.invalid/",
    ...Object.fromEntries(Object.entries(step.env ?? {}).map(([name, value]) => [name, filled(value, context)])),
  };
  const spawned = [];
  const published = [];
  const childProcess = {
    spawn: (command, ...rest) => {
      const args = Array.isArray(rest[0]) ? rest.shift() : [];
      const call = { command, args, options: rest[0] ?? {}, unref: false };
      spawned.push(call);
      return { pid: 1, unref: () => { call.unref = true; }, on: () => {}, once: () => {} };
    },
  };
  const load = createRequire(import.meta.url);
  const required = (name) => (/^(node:)?child_process$/.test(name) ? childProcess : load(name));
  const runner = {
    env,
    argv: [process.execPath, path.join(work, "_actions", "actions", "github-script", "0123abc", "dist", "index.js")],
    execPath: process.execPath,
    platform: process.platform,
    cwd: () => workspace,
  };
  const core = new Proxy({}, { get: (_, name) => (...values) => { if (name === "exportVariable" || name === "setOutput") published.push(...values); } });
  const script = filled(step.with.script, context).replace(/await import\(\s*(['"`])((?:node:)?child_process)\1\s*\)/g, 'require("$2")');
  const AsyncFunction = (async () => {}).constructor;
  await new AsyncFunction("core", "github", "context", "require", "process", script)(core, {}, { repo: {}, runAttempt: attempt }, required, runner);

  assert.equal(spawned.length, 1, "the step starts one process");
  const [{ command, args, options, unref }] = spawned;
  const from = options.cwd ?? workspace;
  const given = options.env ?? env;
  const leaked = JSON.stringify(published) + Object.values(written).map((file) => readFileSync(file, "utf8")).join("");
  return { work, workspace, command, args: args.map((arg) => path.resolve(from, arg)), options, unref, given, from, leaked };
}

test("4.48 · ci.yml's Windows shards start the running-units watcher detached before their test step, each shard and attempt under its own artifact name, with no added permission and no upload token published", async (t) => {
  const { fields, matrix, steps } = job("platforms");
  const textOf = (step) => [step.run, step.with?.script, ...Object.values(step.env ?? {})].join("\n");
  const starting = steps.filter((step) => textOf(step).includes("running-units.mjs"));
  assert.equal(starting.length, 1, "one step in platforms starts running-units.mjs");
  const [step] = starting;

  assert.match(step.uses ?? "", /^actions\/github-script@[0-9a-f]{40}/, "only an action is given the runner's upload token");
  assert.equal(step["continue-on-error"], "true");
  const testStep = steps.findIndex(({ run }) => run?.startsWith("pnpm run test --shard"));
  assert.ok(testStep !== -1 && steps.indexOf(step) < testStep, "it starts before the test step");
  for (const event of EVENTS) {
    assert.deepEqual(matrix.filter((entry) => runs(step, contextOf(entry, { event }))).map(({ system, shard }) => `${system} ${shard}`).sort(), ["Windows 1", "Windows 2", "Windows 3", "Windows 4"], event);
  }
  assert.deepEqual(fields.permissions, { contents: "read", actions: "read" });
  for (const other of steps) assert.doesNotMatch(textOf(other), /ACTIONS_RUNTIME_TOKEN/);

  const names = [];
  for (const entry of matrix.filter(({ system }) => system === "Windows")) {
    for (const attempt of [1, 2]) {
      const { work, workspace, command, args, options, unref, given, from, leaked } = await launchedBy(t, step, entry, attempt);
      assert.ok(command === process.execPath || command === "node", command);
      assert.ok(args.includes(path.join(workspace, "packages/base-dev-loop/src/running-units.mjs")), args.join(" "));
      assert.equal(options.detached, true);
      assert.deepEqual([options.stdio].flat().filter((way) => way !== "ignore"), []);
      assert.notEqual(options.stdio, undefined);
      assert.equal(unref, true);
      assert.equal(given.ACTIONS_RUNTIME_TOKEN, "runtime-token");
      assert.equal(given.ACTIONS_RESULTS_URL, "https://results.invalid/");
      assert.equal(path.resolve(from, given.RUNNING_UNITS_FILE ?? ""), path.join(workspace, ".pgtest", "running-units.json"));
      assert.equal(path.resolve(from, given.RUNNING_UNITS_ACTIONS ?? ""), path.join(work, "_actions"));
      assert.match(given.RUNNING_UNITS_NAME ?? "", /^running-units-[\w.-]+$/);
      assert.equal(leaked.includes("runtime-token"), false, "the token is written to no output or environment file");
      names.push(given.RUNNING_UNITS_NAME);
    }
  }
  assert.equal(new Set(names).size, 8, names.join(", "));
});

function writtenBy(t, step, context, env = {}) {
  const at = mkdtempSync(path.join(tmpdir(), "ci-deadline-"));
  t.after(() => removeTemp(at));
  const [envFile, outputFile] = ["env", "output"].map((name) => path.join(at, name));
  writeFileSync(envFile, "");
  writeFileSync(outputFile, "");
  const ran = spawnSync("bash", ["-eo", "pipefail", "-c", filled(step.run, context)], { cwd: at, env: { ...process.env, ...env, GITHUB_ENV: envFile, GITHUB_OUTPUT: outputFile }, encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  const read = (file) => Object.fromEntries(readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
  return { env: read(envFile), output: read(outputFile) };
}

const seconds = () => Math.floor(Date.now() / 1000);

function clockAt(t, now) {
  const bin = mkdtempSync(path.join(tmpdir(), "ci-clock-"));
  t.after(() => removeTemp(bin));
  writeFileSync(path.join(bin, "date"), `#!/bin/sh\n[ "$*" = "+%s" ] || exit 1\necho ${now}\n`, { mode: 0o755 });
  return { PATH: `${bin}${path.delimiter}${process.env.PATH}` };
}

test("6.6 · ci.yml sets the repeats of a pull request's new tests a deadline of their own, in a bash step after the test step and before the repeat step, run wherever the repeats run, falling in the second half of the repeat step's limit", { skip: POSIX }, (t) => {
  const { matrix, steps } = job("platforms");
  const testAt = steps.findIndex(({ run }) => run?.startsWith("pnpm run test --shard"));
  const repeatAt = steps.findIndex(({ run }) => run === "pnpm run test:repeat");
  assert.ok(testAt !== -1 && repeatAt > testAt, "the repeats run after the test step");
  const repeat = steps[repeatAt];
  const limit = Number(repeat["timeout-minutes"]) * 60;
  assert.ok(limit > 0, `the repeat step has a limit of its own: ${repeat["timeout-minutes"]}`);
  assert.equal(repeat.env?.STORYTREE_TEST_DEADLINE, undefined, "the repeat step does not override the deadline set for it");

  const setting = steps.slice(testAt + 1, repeatAt).filter(({ run }) => run?.includes("STORYTREE_TEST_DEADLINE"));
  assert.equal(setting.length, 1, "one step between the test step and the repeat step sets the deadline");
  const repeating = matrix.filter((entry) => runs(repeat, contextOf(entry)));
  assert.deepEqual(repeating.map(({ system }) => system).sort(), ["Linux", "Windows"]);
  for (const entry of repeating) {
    const context = contextOf(entry);
    assert.equal(runs(setting[0], context), true, `${entry.system} ${entry.shard} repeats, so it sets the deadline`);
    assert.equal(setting[0].shell, "bash", "the step runs in bash on Windows too, whose default shell reads no $(( ))");
    const before = seconds();
    const deadline = Number(writtenBy(t, setting[0], context, { STORYTREE_TEST_DEADLINE: String(before - 60) }).env.STORYTREE_TEST_DEADLINE);
    const after = seconds();
    assert.ok(deadline >= before + limit / 2 && deadline < after + limit, `a fresh deadline ${deadline - before} s ahead, inside the repeat step's ${limit} s`);
  }
});

test("6.6 · ci.yml's job limit leaves room for the test step's latest end and then the repeat step's whole limit", { skip: POSIX }, (t) => {
  const { matrix, fields, steps } = job("platforms");
  const context = contextOf(matrix[0]);
  const starting = steps.find(({ run }) => run?.includes("STORYTREE_TEST_DEADLINE=$(("));
  const limiting = steps.find(({ id }) => id === "test-limit");
  const repeat = steps.find(({ run }) => run === "pnpm run test:repeat");

  const now = 1_000_000_000;
  const clock = clockAt(t, now);
  const deadline = Number(writtenBy(t, starting, context, clock).env.STORYTREE_TEST_DEADLINE);
  const toDeadline = (deadline - now) / 60;
  const past = Number(writtenBy(t, limiting, context, { ...clock, STORYTREE_TEST_DEADLINE: String(now + 30) }).output.minutes);
  assert.deepEqual([toDeadline, past], [31, 2], "the test step's deadline, and how far past it the step's own limit ends it, in minutes of the job");

  const needed = toDeadline + past + Number(repeat["timeout-minutes"]);
  assert.ok(Number(fields["timeout-minutes"]) >= needed, `the job's ${fields["timeout-minutes"]} minutes hold the test step's ${toDeadline + past} and the repeats' ${repeat["timeout-minutes"]}, ${needed} in all`);
});
