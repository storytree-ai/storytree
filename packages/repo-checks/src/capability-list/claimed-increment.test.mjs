import assert from "node:assert/strict";
import childProcess, { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, symlinkSync, unlinkSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { runGate } from "@storytree/base-dev-loop";
import { removeTemp } from "@storytree/test-waits";
import { workRecords } from "@storytree/work-records";

import * as capabilityList from "./capability-list.mjs";
import { withLibrary } from "./library-reach.mjs";
import { gateSteps } from "../door/index.mjs";
import { checkout, cloudBranch, eventFile, personEvent, survey } from "./testing/fixtures.mjs";
import { libraryHome, plannedLibrary, setEnv } from "./testing/planned-library.mjs";

const REPO = fileURLToPath(new URL("../../../..", import.meta.url));
const SCRIPT = fileURLToPath(new URL("../door/capability-list.mjs", import.meta.url));
const OTHER_CLOUD = "claude/dazzling-jones-f96c61";
const NAMED = "claude/increment-ca8ba53211b7-f8f424";
const DRAWER = "packages/till/src/drawer.ts";
const RECEIPT = "packages/till/src/receipt.ts";
const NO_CLAIM = `branch ${cloudBranch} names no increment, and no claim is held on it`;
const NOT_ASKED = `branch ${cloudBranch} names no increment, and the library could not be asked which increment's claim is on it`;

const reading = (project, read) => withLibrary(read, "pnpm check", project);

function exported(name) {
  assert.equal(typeof capabilityList[name], "function", `capability-list.mjs exports no ${name}(library, branch, env)`);
  return capabilityList[name];
}

const contractTitles = (tree) => tree.stories.flatMap((story) => story.capabilities).flatMap((capability) => capability.contracts).map((contract) => contract.title);

test("4.2 a cloud-named branch whose increment, claimed on it, has a pending contract edit reads the plan with the contract's edited title; in CI, and on a branch no claim is on, the plan is read with no edit laid over", async (t) => {
  const planned = await plannedLibrary(t);
  const increment = await planned.increment("Rename the drawer's opening");
  await workRecords(planned.library).pendChange(increment, { record: planned.contract.id, fields: { title: "1.1 · The cash drawer opens" } });
  await planned.claimOn(increment, cloudBranch);

  await reading(planned.project, async (library) => {
    assert.deepEqual(contractTitles(await capabilityList.branchTree(library, OTHER_CLOUD, {})), ["1.1 · The drawer opens"]);
    assert.deepEqual(contractTitles(await capabilityList.branchTree(library, cloudBranch, { GITHUB_ACTIONS: "true" })), ["1.1 · The drawer opens"]);
    assert.deepEqual(contractTitles(await capabilityList.branchTree(library, cloudBranch, {})), ["1.1 · The cash drawer opens"]);
  });
});

test("4.1 a branch that names no increment takes the increment whose standing claim is on it, whichever session holds it, and none from another branch's claim or once the claim is released", async (t) => {
  const planned = await plannedLibrary(t);
  const mine = await planned.increment("Mine");
  const theirs = await planned.increment("Theirs");
  await planned.claimOn(theirs, OTHER_CLOUD, "a-third-session");
  await planned.claimOn(mine, cloudBranch, "a-stranger");

  await reading(planned.project, async (library) => {
    const claimedIncrement = exported("claimedIncrement");
    assert.equal(await claimedIncrement(library, cloudBranch, {}), mine);
    assert.equal(await claimedIncrement(library, OTHER_CLOUD, {}), theirs);
    assert.equal(await claimedIncrement(library, "claude/nobody-claimed-this", {}), undefined);
    await planned.letGo(mine, "a-stranger");
    assert.equal(await claimedIncrement(library, cloudBranch, {}), undefined, "a released claim");
  });
});

test("4.1 a claim on a capability, not an increment, gives its branch no increment", async (t) => {
  const planned = await plannedLibrary(t);
  await planned.claimOn(planned.drawer.id, cloudBranch);

  await reading(planned.project, async (library) => {
    assert.equal(await exported("claimedIncrement")(library, cloudBranch, {}), undefined);
  });
});

test("4.1 a claim on main or master names no increment, and neither does a claim with no branch when Git names none", async (t) => {
  const planned = await plannedLibrary(t);
  await planned.claimOn(await planned.increment("On main"), "main");
  await planned.claimOn(await planned.increment("On master"), "master");
  await planned.claimOn(await planned.increment("On no branch"), undefined);

  await reading(planned.project, async (library) => {
    const claimedIncrement = exported("claimedIncrement");
    for (const branch of ["main", "master", undefined]) assert.equal(await claimedIncrement(library, branch, {}), undefined, `branch ${branch}`);
  });
});

test("4.1 in CI (GITHUB_ACTIONS true) a claimed cloud branch takes no increment from its claim, and the claims are never read", async (t) => {
  const planned = await plannedLibrary(t);
  const increment = await planned.increment("Claimed");
  await planned.claimOn(increment, cloudBranch);

  await reading(planned.project, async (library, { activityLog }) => {
    const claimedIncrement = exported("claimedIncrement");
    const read = t.mock.method(await activityLog(), "reading");
    assert.equal(await claimedIncrement(library, cloudBranch, { GITHUB_ACTIONS: "true" }), undefined);
    assert.equal(read.mock.callCount(), 0, "CI read the claims");
    assert.equal(await claimedIncrement(library, cloudBranch, {}), increment);
    assert.ok(read.mock.callCount() > 0, "outside CI the claims are read, so the count above would see a read");
  });
});

test("4.1 a branch that names an increment, and a readable pull request body naming one, each win over the claim on the branch", async (t) => {
  const planned = await plannedLibrary(t);
  const claimed = await planned.increment("Claimed on the cloud branch");
  await planned.claimOn(claimed, cloudBranch);
  await planned.claimOn(await planned.increment("Claimed on a named branch"), NAMED);
  const env = { GITHUB_EVENT_PATH: eventFile(t, { pull_request: { body: "Increment: increment_d1c0285bed2d" } }) };

  await reading(planned.project, async (library) => {
    const branchIncrement = exported("branchIncrement");
    assert.equal(await branchIncrement(library, NAMED, {}), "increment_ca8ba53211b7");
    assert.equal(await branchIncrement(library, cloudBranch, env), "increment_d1c0285bed2d");
    assert.equal(await branchIncrement(library, cloudBranch, {}), claimed);
  });
});

function branchRepo(t, branch) {
  const root = checkout(t);
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("checkout", "-q", "-b", branch);
  return root;
}

const check = (root, env, reach, changed = [DRAWER, RECEIPT]) => capabilityList.checkBranch({ root, env, reach, changedFiles: () => changed, options: { survey } });

test("4.1 outside CI, a cloud-named branch is judged as the increment claimed on it: a changed capability that increment does not list fails, naming it, and a change inside its list passes", async (t) => {
  const planned = await plannedLibrary(t);
  const mine = await planned.increment("Drawer only", [planned.drawer.id]);
  await planned.claimOn(await planned.increment("Receipts elsewhere", [planned.receipts.id]), OTHER_CLOUD, "a-third-session");
  await planned.claimOn(mine, cloudBranch);
  const root = branchRepo(t, cloudBranch);

  const refused = await check(root, {}, withLibrary);
  assert.equal(refused.code, 1, refused.out.join("\n"));
  assert.ok(refused.err.join("\n").startsWith(`This branch changes capabilities ${mine} does not list:\n  The till 2 · Receipts (${planned.receipts.id}): ${RECEIPT}\n`), refused.err.join("\n"));
  assert.deepEqual(await check(root, {}, withLibrary, [DRAWER]), {
    code: 0,
    out: [`every capability this branch changes (1 file placed) is on ${mine}'s list`, `not checked: ${mine}'s review standing is checked in CI`],
    err: [],
  });
});

test("4.1 outside CI, a cloud-named branch no claim is held on is not checked, code 0, saying it names no increment and no claim is held on it, whether or not a pull request event names a person", async (t) => {
  const planned = await plannedLibrary(t);
  await planned.claimOn(await planned.increment("Somewhere else"), OTHER_CLOUD);
  const root = branchRepo(t, cloudBranch);

  for (const env of [{}, { GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: eventFile(t, personEvent) }]) {
    assert.deepEqual(await check(root, env, withLibrary), { code: 0, out: [`not checked: ${NO_CLAIM}`], err: [] });
  }
});

test("4.1 outside CI, a cloud-named branch whose library throws or cannot be reached is not checked, code 0, saying the library could not be asked which increment's claim is on it", async (t) => {
  const root = branchRepo(t, cloudBranch);
  const cases = [
    ["throws", async () => { throw new Error("connect ECONNREFUSED 127.0.0.1:5432"); }],
    ["cannot be reached", async () => undefined],
  ];
  for (const [name, reach] of cases) {
    assert.deepEqual(await check(root, {}, reach), { code: 0, out: [`not checked: ${NOT_ASKED}`], err: [] }, name);
  }
});

test("4.1 outside CI, a checkout Git cannot name a branch for is not checked, code 0, with Git's own reason, and the library is never asked", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "capability-list-no-git-"));
  t.after(() => removeTemp(root));
  let asked = 0;
  const reach = async () => void (asked += 1);

  assert.deepEqual(await check(root, {}, reach), { code: 0, out: ["not checked: Git cannot say which branch this is"], err: [] });
  assert.equal(asked, 0, "the library was asked about a branch Git could not name");
});

function whenOf(t, branch) {
  const result = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, "--when"], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, GITHUB_ACTIONS: "", GITHUB_EVENT_NAME: "", GITHUB_EVENT_PATH: "", GITHUB_HEAD_REF: branch },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^\{.*\}\n$/, `stdout is not one JSON object on one line:\n${result.stdout}${result.stderr}`);
  return JSON.parse(result.stdout);
}

test("4.1 capability-list.mjs --when prints one JSON object {run, reason} and nothing else on stdout: run true for a claimed cloud branch, naming its increment, and run false with the no-claim reason for one no claim is on", async (t) => {
  const planned = await plannedLibrary(t);
  const increment = await planned.increment("Claimed");
  await planned.claimOn(increment, cloudBranch);

  const claimed = whenOf(t, cloudBranch);
  assert.deepEqual(Object.keys(claimed).sort(), ["reason", "run"]);
  assert.equal(claimed.run, true, claimed.reason);
  assert.ok(claimed.reason.includes(increment) && claimed.reason.includes(cloudBranch), claimed.reason);
  assert.deepEqual(whenOf(t, OTHER_CLOUD), { run: false, reason: `branch ${OTHER_CLOUD} names no increment, and no claim is held on it` });
});

test("4.1 capability-list.mjs --when against a library it cannot read prints only the JSON saying the library could not be asked", (t) => {
  libraryHome(t);
  assert.deepEqual(whenOf(t, cloudBranch), { run: false, reason: NOT_ASKED });
});

function gateRoot(t, branch) {
  const root = mkdtempSync(path.join(tmpdir(), "capability-list-when-"));
  const links = ["packages", "node_modules"].map((name) => [path.join(REPO, name), path.join(root, name)]);
  t.after(async () => {
    for (const [, link] of links) unlinkSync(link);
    await removeTemp(root);
  });
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root, stdio: "pipe" });
  git("init", "-q", "-b", branch);
  git("commit", "-q", "--allow-empty", "-m", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  for (const [target, link] of links) symlinkSync(target, link, "junction");
  return root;
}

async function gate(root) {
  const calls = [];
  const output = [];
  const steps = async () => ({ parts: gateSteps, owners: gateSteps.map(() => "repo-checks"), graph: { "repo-checks": [] } });
  await runGate({ root, steps, partsOff: () => [], run: async (step) => (calls.push(step), 0), log: (line) => output.push(line) });
  return { ran: calls.includes("check:capability-list"), table: output.at(-1) };
}

const row = (table) => table.split("\n").find((line) => line.includes("check:capability-list"))?.trim().replace(/\s+/g, " ");

test("4.1 the gate runs check:capability-list on a cloud branch an increment is claimed on, and leaves it NOT RUN, saying no claim is held, once the claim is released", async (t) => {
  const planned = await plannedLibrary(t);
  const increment = await planned.increment("Claimed");
  await planned.claimOn(increment, cloudBranch);
  setEnv(t, { GITHUB_ACTIONS: "", GITHUB_EVENT_NAME: "", GITHUB_EVENT_PATH: "", GITHUB_HEAD_REF: cloudBranch });
  const root = gateRoot(t, cloudBranch);

  const claimed = await gate(root);
  assert.equal(claimed.ran, true, claimed.table);
  assert.match(row(claimed.table), /^PASS check:capability-list\b/);

  await planned.letGo(increment);
  const unclaimed = await gate(root);
  assert.equal(unclaimed.ran, false, unclaimed.table);
  assert.equal(row(unclaimed.table), `NOT RUN check:capability-list — ${NO_CLAIM}`);
});

test("4.1 the gate's check:capability-list step asks capability-list.mjs --when for a cloud branch, and starts no such subprocess for a branch that names its increment", async (t) => {
  libraryHome(t);
  setEnv(t, { GITHUB_ACTIONS: "", GITHUB_EVENT_NAME: "", GITHUB_EVENT_PATH: "", GITHUB_HEAD_REF: cloudBranch });
  const cloud = gateRoot(t, cloudBranch);
  const named = gateRoot(t, NAMED);
  const spies = ["spawnSync", "execFileSync", "execSync", "spawn", "execFile"].map((name) => t.mock.method(childProcess, name));
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const asked = () => spies.flatMap((spy) => spy.mock.calls).filter((call) => JSON.stringify(call.arguments.slice(0, 2)).includes("--when")).length;
  const step = gateSteps.find(({ name }) => name === "check:capability-list");

  assert.deepEqual(step.when({ root: named }), { run: true, reason: `${NAMED} is increment_ca8ba53211b7's` });
  assert.equal(asked(), 0, "a branch naming its increment is answered without a subprocess");
  step.when({ root: cloud });
  assert.equal(asked(), 1, "a branch naming none is asked of capability-list.mjs --when");
});
