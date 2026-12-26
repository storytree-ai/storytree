import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const SRC = fileURLToPath(new URL("./", import.meta.url));
const PACKAGE = fileURLToPath(new URL("../", import.meta.url));
const TSX = import.meta.resolve("tsx");

const temp = mkdtempSync(path.join(tmpdir(), "linked-dev-loop-"));
const links = [];
after(async () => {
  for (const each of links.splice(0)) unlinkSync(each);
  await removeTemp(temp);
});

function link(target, at) {
  mkdirSync(path.dirname(at), { recursive: true });
  symlinkSync(target, at, "junction");
  links.push(at);
  return at;
}

const linkedSrc = path.join(link(PACKAGE, path.join(temp, "linked-package")), "src");

function write(file, text) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function read(file) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

const noGitConfig = path.join(temp, "no-git-config");
write(noGitConfig, "");
const home = path.join(temp, "home");
const ownEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:GIT_|STORYTREE_|CODEQL_|RUNNING_UNITS_|NODE_TEST_CONTEXT$|GITHUB_STEP_SUMMARY$|INIT_CWD$)/i.test(name)));
const env = { ...ownEnv, HOME: home, USERPROFILE: home, STORYTREE_HOME: path.join(home, ".storytree"), GIT_CONFIG_GLOBAL: noGitConfig, GIT_CONFIG_NOSYSTEM: "1" };

function repository(name, files) {
  const root = path.join(temp, name);
  mkdirSync(root);
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  const commit = (changed) => {
    for (const [file, text] of Object.entries(changed)) write(path.join(root, file), text);
    git("add", "-A");
    git("commit", "-q", "-m", "files");
  };
  git("init", "-q");
  commit(files);
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  return { root, commit };
}

function start(program, { imports = [], args = [], cwd = temp, extra = {}, input = "" } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...imports, program, ...args], { cwd, env: { ...env, ...extra }, timeout: 60_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status, signal) => resolve({ status, signal, stdout, stderr }));
    child.stdin.end(input);
  });
}

const said = ({ stdout, stderr }) => stdout + stderr;

describe("the gate and the test runner's programs started through a linked folder", { concurrency: 3 }, () => {
  test("1.7 · gate.mjs started through a linked folder runs the same steps, prints the same results table and exits 1 for a failing step, as by its real path", async () => {
    const project = path.join(temp, "gated");
    write(path.join(project, "package.json"), JSON.stringify({ name: "gated", private: true }));
    const pnpm = path.join(temp, "pnpm-stand-in.mjs");
    write(pnpm, `import { appendFileSync } from "node:fs";
appendFileSync(process.env.STEPS_RAN, process.argv.slice(2).join(" ") + "\\n");
process.exit(process.argv[3] === "test" ? 1 : 0);
`);
    const gate = async (folder, name) => {
      const ran = path.join(temp, `${name}.steps`);
      const result = await start(path.join(folder, "gate.mjs"), { cwd: project, extra: { npm_execpath: pnpm, STEPS_RAN: ran } });
      return { ...result, ran: read(ran) };
    };

    const real = await gate(SRC, "gate-real");
    assert.equal(real.status, 1, said(real));
    assert.equal(real.ran, "run typecheck\nrun test\n", said(real));
    assert.match(real.stdout, /results:\n {2}PASS {4}typecheck\n {2}FAIL {4}test — exit 1\n/);
    assert.deepEqual(await gate(linkedSrc, "gate-linked"), real);
  });

  test("4.49 · test.mjs started through a linked folder decides the same scope for the same change as by its real path, a change to what the runner imports running everything", async () => {
    const copied = readdirSync(SRC).filter((name) => name.endsWith(".mjs") && !name.endsWith(".test.mjs"));
    const { root } = repository("runner", {
      ".gitignore": "node_modules\n",
      "package.json": JSON.stringify({ name: "checkout", private: true }),
      "packages/base-dev-loop/package.json": JSON.stringify({ name: "@storytree/base-dev-loop", type: "module" }),
      ...Object.fromEntries(copied.map((name) => [`packages/base-dev-loop/src/${name}`, readFileSync(path.join(SRC, name), "utf8")])),
    });
    link(path.join(PACKAGE, "node_modules"), path.join(root, "packages/base-dev-loop/node_modules"));
    const changed = path.join(root, "packages/base-dev-loop/src/server-log.mjs");
    writeFileSync(changed, `${readFileSync(changed, "utf8")}\nexport const CHANGED = true;\n`);
    const linkedRoot = link(root, path.join(temp, "linked-runner"));
    const scope = (folder) => start(path.join(folder, "packages/base-dev-loop/src/test.mjs"), { imports: ["--import", TSX], args: ["--scope"], cwd: folder });

    const real = await scope(root);
    assert.equal(real.status, 0, said(real));
    assert.match(real.stdout, /^scope: full — everything — packages\/base-dev-loop\/src\/server-log\.mjs changed in the import closure of the test harness$/m, said(real));
    assert.deepEqual(await scope(linkedRoot), real);
  });

  test("4.49 · running-units.mjs started through a linked folder uploads the running units, as by its real path", async () => {
    const watch = async (folder, name) => {
      const own = path.join(temp, name);
      const units = path.join(own, "running-units.json");
      const uploaded = path.join(own, "uploaded");
      write(units, "the units running\n");
      write(path.join(own, "actions/actions/upload-artifact/v1/dist/upload/index.js"), `const { readFileSync, writeFileSync } = require("node:fs");
writeFileSync(process.env.UPLOADED, process.env.INPUT_NAME + ": " + readFileSync(process.env.INPUT_PATH, "utf8"));
process.kill(process.ppid, "SIGTERM");
`);
      const result = await start(path.join(folder, "running-units.mjs"), {
        extra: { RUNNING_UNITS_FILE: units, RUNNING_UNITS_NAME: "units", RUNNING_UNITS_ACTIONS: path.join(own, "actions"), UPLOADED: uploaded },
      });
      return { ...result, uploaded: read(uploaded) };
    };

    const real = await watch(SRC, "watch-real");
    assert.equal(real.uploaded, "units-a: the units running\n", said(real));
    assert.deepEqual(await watch(linkedSrc, "watch-linked"), real);
  });
});

function loneCopy(name, file) {
  const checkout = path.join(temp, name);
  mkdirSync(checkout);
  copyFileSync(path.join(SRC, file), path.join(checkout, path.basename(file)));
  return { real: path.join(checkout, path.basename(file)), linked: path.join(link(checkout, path.join(temp, `${name}-linked`)), path.basename(file)) };
}

describe("the merge queue's and the repeat's programs started through a linked folder", { concurrency: 4 }, () => {
  for (const { named, args, status, stdout } of [
    { named: "refuses a refusal it does not retry and exits 1", args: ["0", ""], status: 1, stdout: "::error::GitHub refused the enqueue, and the refusal is not one this job retries.\n" },
    { named: "says a pull request already queued is enqueued and exits 2", args: ["0", "QUEUED"], status: 2, stdout: "The enqueue's reply was a failure, but the pull request is in the merge queue (QUEUED): enqueued.\n" },
  ]) {
    test(`5.5 · land-enqueue.mjs, checked out as the one file and started through a linked folder, ${named}, as by its real path`, async () => {
      const copy = loneCopy(`enqueue-${status}`, "land-enqueue.mjs");
      const options = { args, input: "a required review is missing" };
      const real = await start(copy.real, options);
      assert.deepEqual(real, { status, signal: null, stdout, stderr: "" });
      assert.deepEqual(await start(copy.linked, options), real);
    });
  }

  test("5.5 · codeql-verdict.mjs, checked out as the one file and started through a linked folder, names the new high alert and exits 1, as by its real path", async () => {
    const copy = loneCopy("verdict", "codeql/codeql-verdict.mjs");
    const alerts = path.join(temp, "alerts");
    write(path.join(alerts, "ref.json"), JSON.stringify([{ number: 7, rule: { security_severity_level: "high" } }]));
    write(path.join(alerts, "main.json"), "[]");
    const options = { args: ["judge", alerts], extra: { CODEQL_ADVANCED_SETUP: "true", CODEQL_REF: "refs/pull/1/merge" } };

    const real = await start(copy.real, options);
    assert.deepEqual(real, { status: 1, signal: null, stdout: "::error::CodeQL alerts open here and not on main, at high or above: #7.\n", stderr: "" });
    assert.deepEqual(await start(copy.linked, options), real);
  });

  test("6.4 · repeat-new-tests.mjs started through a linked folder repeats the change's new test, reports it flaky and exits 1, as by its real path", async () => {
    const { root, commit } = repository("repeated", {
      ".gitignore": "node_modules\n",
      "a.test.mjs": `import { test } from "node:test";\ntest("1.1 · old", () => {});\n`,
      "entry.mjs": `import { appendFileSync } from "node:fs";\nappendFileSync(process.env.ENTRY_RAN, JSON.stringify(process.argv.slice(2)) + "\\n");\nprocess.exit(1);\n`,
    });
    commit({ "a.test.mjs": `import { test } from "node:test";\ntest("1.1 · old", () => {});\ntest("1.2 · new", () => {});\n` });
    write(path.join(root, "node_modules/tsx/package.json"), JSON.stringify({ name: "tsx", type: "module", exports: "./index.mjs" }));
    write(path.join(root, "node_modules/tsx/index.mjs"), "");
    const repeat = async (folder, name) => {
      const ran = path.join(temp, `${name}.entry`);
      const result = await start(path.join(folder, "repeat-new-tests.mjs"), { args: ["entry.mjs", "--times=2"], cwd: root, extra: { ENTRY_RAN: ran } });
      return { ...result, stdout: result.stdout.replace(/ in \d+\.\d s$/gm, " in N s"), ran: read(ran) };
    };

    const real = await repeat(SRC, "repeat-real");
    assert.equal(real.status, 1, said(real));
    assert.match(real.stdout, /^repeat: 1 new test, 2 times each: a\.test\.mjs › 1\.2 · new\nrepeat 1 of 2: FAILED in N s\nrepeat 2 of 2: FAILED in N s\nflaky: a\.test\.mjs failed 2 of 2 repeats\./, said(real));
    assert.equal(real.ran.split("\n").length, 3, "the test entry is run once for each repeat");
    assert.deepEqual(await repeat(linkedSrc, "repeat-linked"), real);
  });
});
