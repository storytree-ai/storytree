import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { removeTemp, runNode } from "@storytree/test-waits";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const DOOR = "packages/repo-checks/src/door";
const TSX = import.meta.resolve("tsx");
const MODULES_WITH_NO_PROGRAM = ["allocation-rule.ts", "coverage-map.mjs", "index.mjs", "library-reach.mjs", "library-server.mjs", "package-rule.ts", "started-directly.mjs", "test-run.mjs"];

const temp = mkdtempSync(path.join(tmpdir(), "linked-doors-"));
const linked = path.join(temp, "linked");
symlinkSync(ROOT, linked, "junction");
after(async () => {
  unlinkSync(linked);
  await removeTemp(temp);
});

function write(file, text) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

const home = path.join(temp, "home");
const noGitConfig = path.join(temp, "no-git-config");
write(noGitConfig, "");
const ownEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:GIT_|STORYTREE_|NODE_TEST_CONTEXT$|GITHUB_STEP_SUMMARY$)/i.test(name)));
const env = { ...ownEnv, HOME: home, USERPROFILE: home, STORYTREE_HOME: path.join(home, ".storytree"), GIT_CONFIG_GLOBAL: noGitConfig, GIT_CONFIG_NOSYSTEM: "1" };

function repository(name, files) {
  const root = path.join(temp, name);
  mkdirSync(root);
  const git = (...args) => execFileSync("git", args, { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q");
  for (const [file, text] of Object.entries(files)) write(path.join(root, file), text);
  git("add", ".");
  return { root, git };
}

const token = ["planted", "pixel", "token", "0123456789"].join("-");
write(path.join(home, ".storytree", "pixellab-token"), `${token}\n`);

const leaking = repository("leaking", { "notes.md": `kept in ${["", "home", "jbloggs", "notes"].join("/")}\n` });

const pushed = repository("pushed", { "notes.txt": `${token}\n` });
pushed.git("-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "push");
const pushedCommit = pushed.git("rev-parse", "HEAD").trim();

const staging = repository("staging", { "docs/design/rail/stills/shot.png": "bytes" });

const captures = path.join(temp, "captures");
const dirtyCapture = () => write(path.join(captures, "run.log"), `opened ${["", "home", "jbloggs", "forest"].join("/")}\n`);

const heldStory = path.join(temp, "kettle.test.mjs");
write(heldStory, `import assert from "node:assert/strict";
import { test } from "node:test";
test("1.1 boils", () => {});
test("1.2 pours", () => assert.fail("spilt"));
`);
const resultsReporter = path.join(temp, "results-reporter.mjs");
write(resultsReporter, `export default async function* results(events) {
  for await (const { type, data } of events) {
    if (type === "test:pass") yield "passed " + data.name + "\\n";
    if (type === "test:fail") yield "failed " + data.name + "\\n";
  }
}
`);
const heldTemp = path.join(temp, "held-temp");
mkdirSync(heldTemp);

function standingIn(jobs) {
  const code = `import { registerHooks } from "node:module";
const jobs = Object.entries(${JSON.stringify(jobs)});
registerHooks({ load(url, context, nextLoad) {
  const job = jobs.find(([file]) => url.endsWith("/packages/repo-checks/src/" + file));
  return job === undefined ? nextLoad(url, context) : { format: "module", source: job[1], shortCircuit: true };
} });`;
  return `data:text/javascript,${encodeURIComponent(code)}`;
}

const start = (folder, door, { args = [], imports = [], cwd = ROOT, input = "", vars = {} }) => runNode([...imports.flatMap((each) => ["--import", each]), path.join(folder, DOOR, door), ...args], { cwd, env: { ...env, ...vars }, timeout: 120_000, input });

const CASES = [
  {
    door: "leak-scan.mjs",
    does: "reports the leak planted in a tree and exits 1",
    options: { imports: [TSX], args: ["--tree", leaking.root] },
    status: 1,
    stdout: /^1 leaks in 1 files$[\s\S]*notes\.md: 1 × /m,
  },
  {
    door: "push-check.mjs",
    does: "refuses a push that adds a credential this machine holds",
    options: { args: ["origin"], cwd: pushed.root, input: `refs/heads/main ${pushedCommit} refs/heads/main ${"0".repeat(40)}\n` },
    status: 1,
    stderr: /notes\.txt \(commit [0-9a-f]{10}\) adds the value of the PixelLab token/,
  },
  {
    door: "lint.mjs",
    does: "prints the length report it was asked for",
    options: { imports: [TSX], args: ["--length", "no-such-file.mjs"] },
    status: 0,
    stdout: /^no-such-file\.mjs: not measured \(no such file\)\n$/,
  },
  {
    door: "capability-list.mjs",
    does: "prints its check's verdict and exits with its code",
    options: {
      imports: [TSX, standingIn({ "capability-list/capability-list.mjs": `export const textReader = () => undefined;
export const baseReader = () => undefined;
export const endStalled = () => undefined;
export const checkBranch = async () => ({ code: 5, out: ["stand-in: checkBranch was called"], err: ["stand-in: and refused"], stalled: false });` })],
    },
    status: 5,
    stdout: /^stand-in: checkBranch was called\n$/,
    stderr: /^stand-in: and refused\n$/,
  },
  {
    door: "check-own-health.mjs",
    does: "runs the health check and exits with its code",
    options: {
      imports: [TSX, standingIn({ "test-run/check-own-health.mjs": `export const main = async ({ factory }) => { console.log("stand-in: main was called with factory " + factory); return 4; };
export const stop = async () => {};` })],
    },
    status: 4,
    stdout: /^stand-in: main was called with factory undefined\n$/,
  },
  {
    door: "comment-hatches.mjs",
    does: "tells the branch's comment hatches and exits with the telling's code",
    options: {
      imports: [TSX, standingIn({
        "lint/oxlint.mjs": `export const commentHatches = async () => ["stand-in hatch"];`,
        "lint/comment-hatches.mjs": `export const cliRunner = () => undefined;
export const tellHatches = async ({ hatches }) => { console.log("stand-in: tellHatches was called with " + hatches.join()); return 6; };`,
      })],
    },
    status: 6,
    stdout: /^stand-in: tellHatches was called with stand-in hatch\n$/,
  },
  {
    door: "library-pilot.mjs",
    does: "prints its usage",
    options: {},
    status: 0,
    stdout: /"usage": "library-pilot\.mjs oracle <checkout>/,
  },
  {
    door: "lockfile-additions.mjs",
    does: "runs the lockfile report",
    options: {
      imports: [standingIn({ "lockfile/lockfile-additions.mjs": `export const reportLockfileAdditions = async () => console.log("stand-in: reportLockfileAdditions was called");` })],
    },
    status: 0,
    stdout: /^stand-in: reportLockfileAdditions was called\n$/,
  },
  {
    door: "mounted-parts.mjs",
    does: "names a part that no longer mounts and exits 1",
    options: {
      imports: [TSX, standingIn({ "mounted-parts/mounted-parts.mjs": `export const unmountedParts = () => ["stand-in: a part no longer mounts"];` })],
    },
    status: 1,
    stderr: /^check:mounted-parts: stand-in: a part no longer mounts\n$/,
  },
  {
    door: "new-loops.mjs",
    does: "prints its check's verdict and exits with its code",
    options: {
      imports: [TSX, standingIn({ "new-loops/new-loops.mjs": `export const checkNewLoops = async () => ({ code: 7, out: ["stand-in: checkNewLoops was called"], err: ["stand-in: and refused"] });` })],
    },
    status: 7,
    stdout: /^stand-in: checkNewLoops was called\n$/,
    stderr: /^stand-in: and refused\n$/,
  },
  {
    door: "seed-records.mjs",
    does: "refuses a seed that holds what the sanitisers drop",
    options: {
      imports: [TSX, standingIn({ "seed-records/seed-records.mjs": `export const scrubEvidence = () => [];
export const seedFilesFor = () => ["planted/seed.json"];
export const seedRecordProblems = (root, files) => files.map((file) => file + ": stand-in problem");` })],
    },
    status: 1,
    stderr: /what the sanitisers drop:\n {2}planted\/seed\.json: stand-in problem\n$/,
  },
  {
    door: "seed-records.mjs",
    does: "with --scrub rewrites a capture and says so",
    options: { imports: [TSX], args: ["--scrub", captures] },
    prepare: dirtyCapture,
    status: 0,
    stdout: /^1 capture scrubbed under .*captures\n$/,
  },
  {
    door: "capture-runs.mjs",
    does: "says every capture script is a step of a run",
    options: { imports: [TSX] },
    status: 0,
    stdout: /^\d+ capture and build scripts, each a step of a run\n$/,
  },
  {
    door: "evidence-check.mjs",
    does: "with --staged refuses a staged evidence picture",
    options: { args: ["--staged"], cwd: staging.root },
    status: 1,
    stderr: /docs\/design\/rail\/stills\/shot\.png/,
  },
  {
    door: "gate.mjs",
    does: "with --help prints how to run the gate",
    options: { args: ["--help"] },
    status: 0,
    stdout: /^pnpm run gate \[--guidance\]\n/,
  },
  {
    door: "test.mjs",
    does: "with --help prints how to run the tests",
    options: { imports: [TSX], args: ["--help"] },
    status: 0,
    stdout: /pnpm run test --help +print this/,
  },
  {
    door: "held-story-tests.mjs",
    does: "runs the tests of the story file it is given and exits with the run's code",
    options: {
      imports: [TSX],
      args: [`--test-reporter=${pathToFileURL(resultsReporter).href}`, "--test-reporter-destination=stdout", heldStory],
      vars: { STORYTREE_TEST_PG_URL: "postgres://unused@127.0.0.1:1/postgres", TMPDIR: heldTemp, TMP: heldTemp, TEMP: heldTemp },
    },
    status: 1,
    stdout: /^passed 1\.1 boils\nfailed 1\.2 pours$/m,
  },
];

describe("a door program started through a linked folder", { concurrency: 3 }, () => {
  for (const { door, does, options, prepare = () => {}, status, stdout = /^$/, stderr = /^$/ } of CASES) {
    test(`13.12 · ${door} started through a linked folder ${does}, as by its real path`, async () => {
      prepare();
      const real = await start(ROOT, door, options);
      assert.equal(real.status, status, real.stdout + real.stderr);
      assert.match(real.stdout, stdout, real.stdout + real.stderr);
      assert.match(real.stderr, stderr);
      prepare();
      const through = await start(linked, door, options);
      assert.deepEqual(through, real);
    });
  }

  test("13.12 · every file in src/door/ is a program started through a linked folder here or a module with none", () => {
    const files = readdirSync(path.join(ROOT, DOOR)).filter((name) => /\.(mjs|ts)$/.test(name) && !/\.test\.(mjs|ts)$/.test(name));
    const started = new Set(CASES.map(({ door }) => door));
    assert.equal(started.size, 16);
    assert.deepEqual(files.filter((name) => !started.has(name) && !MODULES_WITH_NO_PROGRAM.includes(name)), [], "each of these is started through a linked folder by no test here");
  });
});
