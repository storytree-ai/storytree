import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const PACKAGE = fileURLToPath(new URL("../", import.meta.url));
const TSX = import.meta.resolve("tsx");

const temp = realpathSync.native(mkdtempSync(path.join(tmpdir(), "linked-pool-")));
const linked = path.join(temp, "linked");
symlinkSync(PACKAGE, linked, "junction");
after(async () => {
  unlinkSync(linked);
  await removeTemp(temp);
});

const home = path.join(temp, "home");
mkdirSync(path.join(home, ".storytree"), { recursive: true });
writeFileSync(path.join(home, ".storytree", "agent-pool.json"), JSON.stringify({ sessions: 1000 }));

const OWN = /^(?:STORYTREE_|AGENT_POOL_|LANES?_|WATCH_|CLAUDE_|CODEX_|NODE_TEST_CONTEXT$|(?:HTTPS?|ALL)_PROXY$)/i;
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !OWN.test(name))), HOME: home, USERPROFILE: home, NODE_NO_WARNINGS: "1" };

function start(folder, program, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", TSX, path.join(folder, "src", program), ...args], { cwd: temp, env, timeout: 60_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status, signal) => resolve({ status, signal, stdout, stderr }));
    child.stdin.end();
  });
}

const usage = (line) => ({ status: 2, stdout: `${line}\n` });
const complaint = (line) => ({ status: 2, stderr: `${line}\n` });

const CASES = [
  {
    contract: "9.10",
    program: "reclone.mjs",
    does: "prints its usage line and exits 2 on an unknown flag",
    args: ["--no-such-flag"],
    answers: usage("usage: reclone.mjs [--checkout <folder>] [--repo <git url>] [--lanes <folder>] [--apply]"),
  },
  {
    contract: "2.35",
    program: "feed.mjs",
    does: "prints its usage line and exits 2 when given no verb",
    args: [],
    answers: complaint('usage: feed.mjs reoffer <increment> [--project <name>] --reason "what was fixed"'),
  },
  {
    contract: "3.66",
    program: "launch.mjs",
    does: "prints its usage line and exits 2 on a verb it does not know",
    args: ["no-such-verb"],
    answers: complaint("usage: launch.mjs pool | slots | ready [project] [--drained] | probe [checkout] | stop | cloud"),
  },
  {
    contract: "3.66",
    program: "pause.mjs",
    does: "prints its usage line and exits 2 on a verb it does not know",
    args: ["no-such-verb"],
    answers: usage("usage: pause.mjs pause [--repo <owner/name>] [--wait-minutes <n>] | resume | status [--repo <owner/name>]"),
  },
  {
    contract: "3.66",
    program: "library-wait.mjs",
    does: "prints its usage line and exits 2 on an argument it does not know",
    args: ["--no-such-flag"],
    answers: usage("usage: node --import tsx packages/agent-pool/src/library-wait.mjs [--since <time, not in the future>]"),
  },
  {
    contract: "3.66",
    program: "lane-report.mjs",
    does: "prints its usage line and exits 2 on an argument it does not know",
    args: ["--no-such-flag"],
    answers: usage('usage: node --import tsx packages/agent-pool/src/lane-report.mjs --increment <increment id> --cause "<one line>" --error @<readable file> --doing @<readable file>'),
  },
  {
    contract: "1.37",
    program: "runner.mjs",
    does: "prints its usage line and exits 2 on arguments it does not know",
    args: ["no-such-verb"],
    answers: complaint("usage: runner.mjs run [--fix <pr>:<increment>:<key>] <brief-file> <log> <err> [add-dir ...] | status"),
  },
  {
    contract: "4.74",
    program: "watch.mjs",
    does: "prints its usage line and exits 2 on a verb it does not know",
    args: ["no-such-verb"],
    answers: usage("usage: watch.mjs handover <pr> <increment> [--keep-open] [--repo <owner/name>] | hand <pr> <increment> [--session <id>] [--keep-open] [--repo <owner/name>] [--refused [--holder <session>]] | verdict <pr> flake|elsewhere|fix|owner --summary <text> | release-fix --pr <n> | --wait <increment> | --question <id> | forget | run | status"),
  },
  {
    contract: "8.14",
    program: "health.mjs",
    does: "prints its concerns and exits 1 on a machine with a concern",
    args: [],
    answers: { status: 1, stdout: "concern: dispatcher not running, and no pool-stop says that is on purpose\n" },
  },
];

describe("a pool program started through a linked folder", { concurrency: 3 }, () => {
  for (const { contract, program, does, args, answers } of CASES) {
    test(`${contract} · ${program} started through a linked folder ${does}, as by its real path`, async () => {
      const real = await start(PACKAGE, program, args);
      assert.deepEqual(real, { signal: null, stdout: "", stderr: "", ...answers });
      assert.deepEqual(await start(linked, program, args), real);
    });
  }
});
