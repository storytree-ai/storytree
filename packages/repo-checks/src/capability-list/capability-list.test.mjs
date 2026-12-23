import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp, waitUntil } from "@storytree/test-waits";
import { connect } from "@storytree/library";
import { dropTestDatabases } from "@storytree/local-postgres/testing";
import pg from "pg";

import * as capabilityList from "./capability-list.mjs";
import { branchTree, branchVerdict, capabilitiesOf, capabilityListFor, importRewritesOnly, incrementOfBranch, staleProblems, unlistedCapabilities } from "./capability-list.mjs";
import { runGate } from "@storytree/base-dev-loop";
import { gateSteps } from "../door/index.mjs";
import { HANDED, MINE, OTHERS_ONLY, RETAKEN, WHOLE_TAKEN, createLedger, seedLedger } from "../testing/review-ledger.mjs";

function repoWithManifests(t, files) {
  const root = mkdtempSync(path.join(tmpdir(), "capability-list-manifest-"));
  t.after(() => removeTemp(root));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root, stdio: "pipe" });
  const write = (each) => {
    for (const [file, text] of Object.entries(each)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
  };
  git("init", "-q", "-b", "main");
  write(files.base);
  git("add", "-A");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  write(files.branch ?? {});
  return root;
}

test("4.1 a package.json in the branch's working tree that is not valid JSON fails the import-rewrite read with an error naming its repo-relative path and saying it is not valid JSON, and is not skipped", (t) => {
  const root = repoWithManifests(t, {
    base: { "packages/till/package.json": JSON.stringify({ name: "@x/till" }), "packages/till/src/a.ts": "export const a = 1;\n" },
    branch: { "packages/broken/package.json": "{ \"name\": \"@x/broken\", ", "packages/till/src/a.ts": "export const a = 2;\n" },
  });
  assert.throws(() => importRewritesOnly(root, ["packages/till/src/a.ts"]), (error) => error instanceof Error && /packages\/broken\/package\.json/.test(error.message) && /not valid JSON/.test(error.message));
});

test("4.1 a package.json in the merge base's revision that is not valid JSON fails the import-rewrite read with an error naming its repo-relative path and saying it is not valid JSON, and is not skipped", (t) => {
  const root = repoWithManifests(t, {
    base: { "apps/broken/package.json": "{ not json", "packages/till/package.json": JSON.stringify({ name: "@x/till" }), "packages/till/src/a.ts": "export const a = 1;\n" },
    branch: { "apps/broken/package.json": JSON.stringify({ name: "@x/broken" }), "packages/till/src/a.ts": "export const a = 2;\n" },
  });
  assert.throws(() => importRewritesOnly(root, ["packages/till/src/a.ts"]), (error) => error instanceof Error && /apps\/broken\/package\.json/.test(error.message) && /not valid JSON/.test(error.message));
});

function checkout(t) {
  const root = mkdtempSync(path.join(tmpdir(), "capability-list-"));
  t.after(() => removeTemp(root));
  const files = {
    "packages/till/src/capability.json": JSON.stringify({ exceptions: { "drawer.ts": "1 · The drawer", "receipt.ts": "2 · Receipts" } }),
    "packages/till/src/drawer.ts": "export const drawer = 1;\n",
    "packages/till/src/receipt.ts": "export const receipt = 2;\n",
    "packages/till/src/receipt.test.ts": "import { test } from \"node:test\";\ntest(\"2.1 a receipt is printed\", () => {});\n",
    "packages/till/src/helper.ts": "export const helper = 3;\n",
    "README.md": "readme\n",
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
}

const tree = { stories: [{ id: "story-till", title: "The till", capabilities: [{ id: "cap-drawer", title: "1 · The drawer" }, { id: "cap-receipts", title: "2 · Receipts" }] }] };
const survey = async () => ({ "story-till": { files: [{ path: "src/helper.ts", capability: "cap-drawer" }] } });

test("4.1 a branch that changes a capability its increment does not list fails, naming the capability and its files", async (t) => {
  const root = checkout(t);
  const changed = ["packages/till/src/receipt.ts", "packages/till/src/receipt.test.ts", "packages/till/src/helper.ts", "README.md"];
  const owners = await capabilitiesOf(root, changed, tree, { survey });
  assert.deepEqual(Object.fromEntries(owners), {
    "packages/till/src/receipt.ts": "cap-receipts",
    "packages/till/src/receipt.test.ts": "cap-receipts",
    "packages/till/src/helper.ts": "cap-drawer",
  });
  const unlisted = unlistedCapabilities(owners, ["cap-drawer"], tree);
  assert.deepEqual(unlisted, [{ capability: "cap-receipts", title: "The till 2 · Receipts", files: ["packages/till/src/receipt.ts", "packages/till/src/receipt.test.ts"] }]);
  assert.deepEqual(unlistedCapabilities(owners, ["cap-drawer", "cap-receipts"], tree), [], "a branch inside its list passes");
  assert.equal(unlistedCapabilities(owners, [], tree).length, 2, "an empty list holds every capability the branch changes");
});

test("4.1 a changed capability.json whose text before the change is not given is held by every capability it names, as the edit hook places it, and each one the increment does not list fails with that file", async (t) => {
  const root = checkout(t);
  const json = "packages/till/src/capability.json";
  const receipt = "packages/till/src/receipt.ts";
  const owners = await capabilitiesOf(root, [json, receipt], tree, { survey });
  assert.deepEqual(Object.fromEntries(owners), { [json]: ["cap-drawer", "cap-receipts"], [receipt]: "cap-receipts" });
  assert.deepEqual(unlistedCapabilities(owners, ["cap-drawer"], tree), [{ capability: "cap-receipts", title: "The till 2 · Receipts", files: [json, receipt] }]);
  assert.deepEqual(unlistedCapabilities(owners, ["cap-receipts"], tree), [{ capability: "cap-drawer", title: "The till 1 · The drawer", files: [json] }]);
  assert.deepEqual(unlistedCapabilities(owners, ["cap-drawer", "cap-receipts"], tree), []);
  assert.deepEqual(unlistedCapabilities(owners, [], tree).map(({ capability, files }) => [capability, files]), [["cap-drawer", [json]], ["cap-receipts", [json, receipt]]]);
});

test("4.1 given a capability.json's text before the change, it is held only by the capabilities of the entries the change touched, old and new, so an increment listing just those passes and one that edits the default line is held by the default's owners", async (t) => {
  const root = checkout(t);
  const json = "packages/till/src/capability.json";
  const labels = { stories: [{ id: "story-till", title: "The till", capabilities: [{ id: "cap-drawer", title: "1 · The drawer" }, { id: "cap-receipts", title: "2 · Receipts" }, { id: "cap-labels", title: "3 · Labels" }] }] };
  const write = (declaration) => writeFileSync(path.join(root, json), JSON.stringify(declaration));
  const before = (declaration) => ({ readBase: (file) => (file === json ? JSON.stringify(declaration) : undefined) });

  write({ exceptions: { "drawer.ts": "1 · The drawer", "receipt.ts": "2 · Receipts", "label.ts": "3 · Labels" } });
  const renamed = await capabilitiesOf(root, [json], labels, { survey, ...before({ exceptions: { "drawer.ts": "1 · The drawer", "receipt.ts": "2 · Receipts", "label.ts": "2 · Receipts" } }) });
  assert.deepEqual(Object.fromEntries(renamed), { [json]: ["cap-receipts", "cap-labels"] }, "one exception's value changed: its old and new capability, not the drawer's unchanged entry");
  assert.deepEqual(unlistedCapabilities(renamed, ["cap-receipts", "cap-labels"], labels), [], "an increment listing only those passes");
  assert.deepEqual(unlistedCapabilities(renamed, ["cap-drawer"], labels).map(({ capability }) => capability), ["cap-receipts", "cap-labels"]);

  const unchanged = await capabilitiesOf(root, [json], labels, { survey, ...before({ exceptions: { "drawer.ts": "1 · The drawer", "receipt.ts": "2 · Receipts", "label.ts": "3 · Labels" } }) });
  assert.deepEqual(Object.fromEntries(unchanged), {}, "an edit that changes no entry places the file on no capability");

  const added = await capabilitiesOf(root, [json], labels, { survey, ...before({ exceptions: { "drawer.ts": "1 · The drawer", "receipt.ts": "2 · Receipts" } }) });
  assert.deepEqual(Object.fromEntries(added), { [json]: ["cap-labels"] }, "an exception added is held by its capability alone");

  write({ capability: "3 · Labels", exceptions: { "drawer.ts": "1 · The drawer", "receipt.ts": "2 · Receipts" } });
  const dropped = await capabilitiesOf(root, [json], labels, { survey, ...before({ capability: "3 · Labels", exceptions: { "drawer.ts": "1 · The drawer", "receipt.ts": "2 · Receipts", "label.ts": "2 · Receipts" } }) });
  assert.deepEqual(Object.fromEntries(dropped), { [json]: ["cap-receipts"] }, "an exception removed is held by its old capability alone, and the unchanged default line adds none");

  write({ capability: "2 · Receipts", exceptions: { "drawer.ts": "1 · The drawer" } });
  const redefaulted = await capabilitiesOf(root, [json], labels, { survey, ...before({ capability: "3 · Labels", exceptions: { "drawer.ts": "1 · The drawer" } }) });
  assert.deepEqual(Object.fromEntries(redefaulted), { [json]: ["cap-labels", "cap-receipts"] }, "the default line changed: the old and new default's capability");

  write({ capability: "2 · Receipts", exceptions: { "drawer.ts": "1 · The drawer" } });
  const created = await capabilitiesOf(root, [json], labels, { survey, readBase: () => undefined });
  assert.deepEqual(Object.fromEntries(created), { [json]: ["cap-receipts", "cap-drawer"] }, "a capability.json with no text before has every entry changed");
});

test("4.1 a file whose only change rewrites an import of a package the branch renames changes no capability", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "capability-list-rename-"));
  t.after(() => removeTemp(root));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root, stdio: "pipe" });
  const write = (files) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
  };
  git("init", "-q", "-b", "main");
  write({
    "packages/agent-link/package.json": JSON.stringify({ name: "@x/agent-link" }),
    "packages/till/src/drawer.ts": "import { link } from \"@x/agent-link/sessions\";\nexport const drawer = link;\n",
    "packages/till/src/receipt.ts": "import { link } from '@x/agent-link';\nexport const receipt = link;\n",
    "packages/till/src/helper.ts": "import { a } from \"./a\";\nexport const helper = a;\n",
    "packages/till/src/stamp.ts": "import { link } from \"@x/agent-link\";\nexport const stamp = link;\n",
  });
  git("add", "-A");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("mv", "packages/agent-link", "packages/session-management");
  write({
    "packages/session-management/package.json": JSON.stringify({ name: "@x/session-management" }),
    "packages/till/src/drawer.ts": "import { link } from \"@x/session-management/sessions\";\nexport const drawer = link;\n",
    "packages/till/src/receipt.ts": "import { link } from '@x/session-management';\nexport const receipt = link;\n",
    "packages/till/src/helper.ts": "import { a } from \"./b\";\nexport const helper = a;\n",
    "packages/till/src/stamp.ts": "import { link } from \"@x/session-management\";\nexport const stamp = link + 1;\n",
    "packages/till/src/new.ts": "import { link } from \"@x/session-management\";\n",
  });
  const changed = ["packages/till/src/drawer.ts", "packages/till/src/receipt.ts", "packages/till/src/helper.ts", "packages/till/src/stamp.ts", "packages/till/src/new.ts"];
  assert.deepEqual([...importRewritesOnly(root, changed)].sort(), ["packages/till/src/drawer.ts", "packages/till/src/receipt.ts"],
    "a rewritten import of an unrenamed module, a rewrite with another change, and a new file each still change their capability");
});

test("4.1 a file whose only change rewrites a relative import to follow a file the branch moves changes no capability", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "capability-list-move-"));
  t.after(() => removeTemp(root));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root, stdio: "pipe" });
  const write = (files) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
  };
  git("init", "-q", "-b", "main");
  write({
    "packages/till/src/decisions/supersede.test.ts": "import { librarian } from \"../librarian/index.js\";\nexport const supersede = librarian;\n",
    "packages/till/src/decisions/wrong.test.ts": "import { librarian } from \"../librarian/index.js\";\nexport const wrong = librarian;\n",
    "packages/till/src/librarian/index.ts": "export const librarian = 1;\n",
    "packages/till/src/librarian/other.ts": "export const other = 2;\n",
    "packages/till/src/a.ts": "export const a = 1;\n",
    "packages/till/src/b.ts": "export const b = 2;\n",
    "packages/till/src/c.ts": "export const c = 3;\n",
    "packages/till/src/follows.ts": "import { a } from \"./a.js\";\nexport const follows = a;\n",
    "packages/till/src/elsewhere.ts": "import { b } from \"./b.js\";\nexport const elsewhere = b;\n",
    "packages/till/src/extra.ts": "import { a } from \"./a.js\";\nexport const extra = a;\n",
  });
  git("add", "-A");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  mkdirSync(path.join(root, "packages/till/src/knowledge/decisions"), { recursive: true });
  mkdirSync(path.join(root, "packages/till/src/moved"), { recursive: true });
  git("mv", "packages/till/src/decisions/supersede.test.ts", "packages/till/src/knowledge/decisions/supersede.test.ts");
  git("mv", "packages/till/src/decisions/wrong.test.ts", "packages/till/src/knowledge/decisions/wrong.test.ts");
  git("mv", "packages/till/src/a.ts", "packages/till/src/moved/a.ts");
  write({
    "packages/till/src/knowledge/decisions/supersede.test.ts": "import { librarian } from \"../../librarian/index.js\";\nexport const supersede = librarian;\n",
    "packages/till/src/knowledge/decisions/wrong.test.ts": "import { librarian } from \"../../librarian/other.js\";\nexport const wrong = librarian;\n",
    "packages/till/src/follows.ts": "import { a } from \"./moved/a.js\";\nexport const follows = a;\n",
    "packages/till/src/elsewhere.ts": "import { b } from \"./c.js\";\nexport const elsewhere = b;\n",
    "packages/till/src/extra.ts": "import { a } from \"./moved/a.js\";\nexport const extra = a + 1;\n",
  });
  const changed = [
    "packages/till/src/knowledge/decisions/supersede.test.ts",
    "packages/till/src/knowledge/decisions/wrong.test.ts",
    "packages/till/src/follows.ts",
    "packages/till/src/elsewhere.ts",
    "packages/till/src/extra.ts",
  ];
  assert.deepEqual([...importRewritesOnly(root, changed)].sort(), ["packages/till/src/follows.ts", "packages/till/src/knowledge/decisions/supersede.test.ts"],
    "a moved importer and an unmoved importer of a moved file each change no capability; a specifier pointed at a file nothing moved to, and a rewrite with another change, still do");
});

test("4.1 a branch naming no increment leaves the check NOT RUN with its reason; the gate runs it on an increment's branch", async (t) => {
  assert.equal(incrementOfBranch("claude/increment-ca8ba53211b7-f8f424"), "increment_ca8ba53211b7");
  assert.equal(incrementOfBranch("claude/dazzling-jones-f96c61"), undefined);
  const root = mkdtempSync(path.join(tmpdir(), "capability-list-gate-"));
  t.after(() => removeTemp(root));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root, stdio: "pipe" });
  git("init", "-q", "-b", "claude/dazzling-jones-f96c61");
  writeFileSync(path.join(root, "README.md"), "readme\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  assert.deepEqual(capabilityListFor(root, { GITHUB_HEAD_REF: "claude/increment-ca8ba53211b7-f8f424" }), { run: true, reason: "claude/increment-ca8ba53211b7-f8f424 is increment_ca8ba53211b7's" }, "CI's pull request head names the branch");

  const gate = async () => {
    const calls = [];
    const output = [];
    const steps = async () => ({ parts: gateSteps, owners: gateSteps.map(() => "repo-checks"), graph: { "repo-checks": [] } });
    const code = await runGate({ root, steps, partsOff: () => [], run: async (step) => { calls.push(step); return step === "check:capability-list" ? 1 : 0; }, log: (line) => output.push(line) });
    return { code, calls, table: output.at(-1) };
  };
  const unnamed = await gate();
  assert.equal(unnamed.code, 0);
  assert.ok(!unnamed.calls.includes("check:capability-list"));
  assert.match(unnamed.table, /NOT RUN\s+check:capability-list.*names no increment/);

  git("checkout", "-q", "-b", "claude/increment-ca8ba53211b7-f8f424");
  const named = await gate();
  assert.equal(named.code, 1);
  assert.ok(named.calls.includes("check:capability-list"));
  assert.match(named.table, /FAIL\s+check:capability-list/);
});

function pullRequestEvent(t, body) {
  const dir = mkdtempSync(path.join(tmpdir(), "capability-list-event-"));
  t.after(() => removeTemp(dir));
  const file = path.join(dir, "event.json");
  writeFileSync(file, JSON.stringify({ pull_request: { body } }));
  return file;
}

const cloudBranch = "claude/compassionate-babbage-r9i7pv";

test("4.1 in CI a pull request whose head branch names no increment is the first increment its body names; the branch's own increment wins, and a body naming none leaves it undefined", (t) => {
  const body = "Fixes the handover.\n\nIncrement increment_d1c0285bed2d (and not increment_0123456789ab).";
  const env = { GITHUB_EVENT_PATH: pullRequestEvent(t, body) };
  assert.equal(capabilityList.incrementOf(cloudBranch, env), "increment_d1c0285bed2d");
  assert.equal(capabilityList.incrementOf("claude/increment-ca8ba53211b7-f8f424", env), "increment_ca8ba53211b7", "the branch's increment wins over the body's");
  assert.equal(capabilityList.incrementOf(cloudBranch, { GITHUB_EVENT_PATH: pullRequestEvent(t, "increment_d1c0285bed2 is too short, and so is nothing at all") }), undefined);
  assert.equal(capabilityList.incrementOf(cloudBranch, { GITHUB_EVENT_PATH: pullRequestEvent(t, null) }), undefined, "a pull request with no body");
  assert.equal(capabilityList.incrementOf(cloudBranch, {}), undefined, "no event payload");
  assert.equal(capabilityList.incrementOf(cloudBranch, { GITHUB_EVENT_PATH: path.join(tmpdir(), "capability-list-no-such-event.json") }), undefined, "an unreadable event payload");
});

function eventFile(t, payload) {
  const dir = mkdtempSync(path.join(tmpdir(), "capability-list-event-"));
  t.after(() => removeTemp(dir));
  const file = path.join(dir, "event.json");
  writeFileSync(file, JSON.stringify(payload));
  return file;
}

const dependabotEvent = { pull_request: { body: "Bumps a package.", user: { login: "dependabot[bot]" } } };
const personEvent = { pull_request: { body: "Fixes it.", user: { login: "a-person" } } };

test("4.1 a pull request is Dependabot's when its event payload's author is dependabot[bot], and no other payload, or none readable, says so", (t) => {
  assert.equal(capabilityList.dependabots({ GITHUB_EVENT_PATH: eventFile(t, dependabotEvent) }), true);
  assert.equal(capabilityList.dependabots({ GITHUB_EVENT_PATH: eventFile(t, personEvent) }), false);
  assert.equal(capabilityList.dependabots({ GITHUB_EVENT_PATH: eventFile(t, { pull_request: { body: "No author." } }) }), false);
  assert.equal(capabilityList.dependabots({ GITHUB_EVENT_PATH: eventFile(t, { merge_group: { head_commit: { message: "Merge pull request #1 from dependabot/npm/x" } } }) }), false);
  assert.equal(capabilityList.dependabots({}), false, "no event payload");
  assert.equal(capabilityList.dependabots({ GITHUB_EVENT_PATH: path.join(tmpdir(), "capability-list-no-such-event.json") }), false, "an unreadable event payload");
});

test("4.1 in CI a pull request naming no increment on its branch or body fails, saying every pull request must name one, unless Dependabot opened it", (t) => {
  const decision = { run: false, reason: `branch ${cloudBranch} names no increment` };
  const person = capabilityList.unnamedVerdict(decision, { GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: eventFile(t, personEvent) });
  assert.equal(person.fail, true);
  assert.match(person.reason, /pull request/);
  assert.match(person.reason, /increment/);
  assert.match(person.reason, /branch/);
  assert.match(person.reason, /body/);
  assert.equal(capabilityList.unnamedVerdict(decision, { GITHUB_EVENT_NAME: "pull_request" }).fail, true, "a pull request event with no readable payload is not Dependabot's");
  const bot = capabilityList.unnamedVerdict(decision, { GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: eventFile(t, dependabotEvent) });
  assert.equal(bot.fail, false);
  assert.match(bot.reason, /Dependabot/i);
});

test("4.1 a decision naming no increment fails nothing outside a pull request event: not the merge queue's, not a push, not a local gate", (t) => {
  const decision = { run: false, reason: `branch ${cloudBranch} names no increment` };
  for (const env of [{ GITHUB_EVENT_NAME: "merge_group", GITHUB_EVENT_PATH: eventFile(t, personEvent) }, { GITHUB_EVENT_NAME: "push" }, {}]) {
    const verdict = capabilityList.unnamedVerdict(decision, env);
    assert.equal(verdict.fail, false, JSON.stringify(env));
    assert.equal(typeof verdict.reason, "string");
  }
});

test("4.48 in the merge queue the increment is the one the head commit's merge message names on its first line, and undefined when it names none or the event is not the queue's", (t) => {
  const group = (message) => ({ GITHUB_EVENT_NAME: "merge_group", GITHUB_EVENT_PATH: eventFile(t, { merge_group: { head_commit: { message } } }) });
  assert.equal(capabilityList.incrementOfMergeGroup(group("Merge pull request #1694 from storytree-ai/claude/increment-190aa44077b0-58ce52\n\nSome title")), "increment_190aa44077b0");
  assert.equal(capabilityList.incrementOfMergeGroup(group("Merge pull request #1695 from storytree-ai/claude/dazzling-jones-f96c61\n\nIncrement increment_ca8ba53211b7.")), undefined, "only the branch on the first line names it");
  assert.equal(capabilityList.incrementOfMergeGroup(group("Merge pull request #1696 from storytree-ai/dependabot/npm_and_yarn/pg-8.1.0")), undefined);
  assert.equal(capabilityList.incrementOfMergeGroup({ GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: eventFile(t, { pull_request: { body: "increment_ca8ba53211b7", head: { ref: "claude/increment-ca8ba53211b7-f8f424" } } }) }), undefined);
  assert.equal(capabilityList.incrementOfMergeGroup({}), undefined, "no event payload");
});

test("4.1 the check runs on a cloud lane's pull request whose body names its increment, saying so, and is NOT RUN when the body names none", (t) => {
  const named = capabilityListFor("/nowhere", { GITHUB_HEAD_REF: cloudBranch, GITHUB_EVENT_PATH: pullRequestEvent(t, "Closes increment_d1c0285bed2d.") });
  assert.equal(named.run, true);
  assert.match(named.reason, /increment_d1c0285bed2d/);
  assert.match(named.reason, /body/);
  assert.deepEqual(capabilityListFor("/nowhere", { GITHUB_HEAD_REF: cloudBranch, GITHUB_EVENT_PATH: pullRequestEvent(t, "No increment here.") }), { run: false, reason: `branch ${cloudBranch} names no increment` });
  assert.deepEqual(capabilityListFor("/nowhere", { GITHUB_HEAD_REF: cloudBranch }), { run: false, reason: `branch ${cloudBranch} names no increment` });
});

test("4.1 a branch's checks lay over the pending changes of the increment its pull request's body names when the branch names none", async (t) => {
  const asked = [];
  const library = { projectTree: async (options) => (asked.push(options), tree) };
  const env = { GITHUB_EVENT_PATH: pullRequestEvent(t, "Increment increment_d1c0285bed2d.") };
  assert.equal(await branchTree(library, cloudBranch, env), tree);
  await branchTree(library, "claude/increment-ca8ba53211b7-f8f424", env);
  assert.deepEqual(asked, [{ pendingOf: "increment_d1c0285bed2d" }, { pendingOf: "increment_ca8ba53211b7" }]);
});

test("4.2 a branch's checks read the plan with its increment's pending changes laid over, and each pending change written against an older record is a problem naming both entries", async () => {
  const asked = [];
  const library = { projectTree: async (options) => (asked.push(options), tree) };
  assert.equal(await branchTree(library, "claude/increment-ca8ba53211b7-f8f424", {}), tree);
  await branchTree(library, "claude/dazzling-jones-f96c61", {});
  assert.deepEqual(asked, [{ pendingOf: "increment_ca8ba53211b7" }, { pendingOf: undefined }], "the branch's increment, or none");

  assert.deepEqual(staleProblems("increment_ca8ba53211b7", []), []);
  const [problem, ...rest] = staleProblems("increment_ca8ba53211b7", [
    { record: "contract_aaaaaaaaaaaa", type: "contract", base: 41, moved: { seq: 57, action: "updated", at: "2026-10-11T01:00:00.000Z", actor: "session:other" } },
  ]);
  assert.deepEqual(rest, []);
  assert.match(problem, /contract contract_aaaaaaaaaaaa/);
  assert.match(problem, /history entry 41.*entry 57 \(updated 2026-10-11T01:00:00\.000Z by session:other\)/);
});

async function query(url, sql, database) {
  const at = new URL(url);
  if (database !== undefined) at.pathname = `/${database}`;
  const client = new pg.Client({ connectionString: at.href });
  await client.connect();
  try {
    return await client.query(sql);
  } finally {
    await client.end();
  }
}

test("4.3 CI's plan-read account, granted exactly packages/library-host/src/plan-read-grants.sql, reaches the check's verdict, stale pending changes included, as the owner does, and writes nothing", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run these tests through `pnpm test`, which starts a local Postgres");
  const admin = process.env.STORYTREE_TEST_PG_ADMIN_URL || url;
  const run = randomBytes(4).toString("hex");
  const [name, role, password] = [`t-${run}`, `ci_plan_read_${run}`, randomBytes(16).toString("hex")];
  const database = `storytree_${name}`;
  const root = checkout(t);
  const opened = [];
  try {
    const owner = await connect({ url });
    opened.push(owner);
    const library = await owner.openProject(name);
    opened.push(library);
    const story = await library.addStory({ title: "The till", description: "Taking payment." });
    const drawer = await library.addCapability({ title: "1 · The drawer", story: story.id });
    await library.addCapability({ title: "2 · Receipts", story: story.id });
    const arc = await library.createArc({ title: "Cash", intent: "Hold cash.", endState: "It is held." });
    const increment = await library.addIncrement({ arc: arc.id, title: "Rename the drawer", objective: "Rename it", body: "Rename.", capabilities: [drawer.id] });
    await library.advanceIncrement(increment.id, "active");
    await library.pendChange(increment.id, { record: drawer.id, fields: { title: "1 · The cash drawer" } });
    await library.editCapability(drawer.id, { title: "1 · The till drawer" });

    await query(admin, `CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
    const grants = readFileSync(new URL("../../../library-host/src/plan-read-grants.sql", import.meta.url), "utf8")
      .replaceAll("storytree_storytree", database).replaceAll("ci_plan_read", role);
    await query(url, grants, database);

    const asCi = new URL(url);
    [asCi.username, asCi.password] = [role, password];
    const ci = await connect({ url: asCi.href });
    opened.push(ci);
    const onCi = await ci.openProject(name);
    opened.push(onCi);

    const branch = `claude/increment-${increment.id.slice("increment_".length)}-a1b2c3`;
    const changed = ["packages/till/src/drawer.ts", "packages/till/src/receipt.ts"];
    const verdict = await branchVerdict(library, root, branch, changed, { survey });
    assert.deepEqual(verdict.unlisted.map(({ files }) => files), [["packages/till/src/receipt.ts"]]);
    assert.equal(verdict.stale.length, 1, "the pending change was read before the drawer changed");
    assert.deepEqual(await branchVerdict(onCi, root, branch, changed, { survey }), verdict, "CI reads what the owner reads");

    await assert.rejects(onCi.addStory({ title: "Refunds", description: "Written by CI?" }), /permission denied|row-level security/);
  } finally {
    for (const each of opened.reverse()) await each.close().catch(() => {});
    await dropTestDatabases([database]);
    await query(admin, `DROP ROLE IF EXISTS ${role}`);
  }
});

test("4.3 CI's review-read account, granted exactly packages/library-host/src/review-read-grants.sql, reaches the review verdict as the owner does, sees no other project's rows, reads no other column, and writes nothing", async (t) => {
  const { reviewVerdict } = await import("./review-standing.mjs");
  const ledger = await createLedger();
  const [role, password] = [`ci_plan_read_${randomBytes(4).toString("hex")}`, randomBytes(16).toString("hex")];
  let asCi;
  t.after(async () => {
    await asCi?.end().catch(() => {});
    await ledger.close();
    await query(ledger.admin, `DROP ROLE IF EXISTS ${role}`);
  });
  await seedLedger(ledger.owner);
  await query(ledger.admin, `CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
  const grants = readFileSync(new URL("../../../library-host/src/review-read-grants.sql", import.meta.url), "utf8")
    .replaceAll("storytree-quality", ledger.database).replaceAll("ci_plan_read", role);
  await query(ledger.url, grants, ledger.database);
  asCi = await ledger.as(role, password);

  const asked = { project: "storytree", increment: MINE, touched: ["code", "test"], handed: new Set() };
  const asOwner = await reviewVerdict(ledger.owner, asked);
  assert.ok(asOwner.standing.length > 0 && asOwner.unreviewed.length > 0, "the seeded ledger gives the check something to find");
  assert.deepEqual(await reviewVerdict(asCi, asked), asOwner, "CI reads what the owner reads");

  const seen = await asCi.query("SELECT DISTINCT project FROM quality_hits UNION SELECT DISTINCT project FROM quality_briefs ORDER BY 1");
  assert.deepEqual(seen.rows, [{ project: "storytree" }], "no other project's rows");
  const other = await reviewVerdict(asCi, { ...asked, project: "other" });
  assert.deepEqual(other, { standing: [], unreviewed: ["code", "test"] }, "another project's finding is not visible");

  await assert.rejects(asCi.query("INSERT INTO quality_hits (project, change, slice, check_id, file, line, found) VALUES ('storytree', 'x', 'whole', 'c', 'f', 1, 'forged')"), /permission denied/);
  await assert.rejects(asCi.query("UPDATE quality_hits SET answer = 'fixed' WHERE project = 'storytree'"), /permission denied/);
  await assert.rejects(asCi.query("INSERT INTO quality_briefs (project, change, iteration, taken_at) VALUES ('storytree', 'x', 1, now())"), /permission denied/);
  await assert.rejects(asCi.query("UPDATE quality_briefs SET taken_at = now() WHERE project = 'storytree'"), /permission denied/);
  await assert.rejects(asCi.query("SELECT reason FROM quality_hits"), /permission denied/, "a column the check does not read");
  await assert.rejects(asCi.query("SELECT brief FROM quality_briefs"), /permission denied/, "a column the check does not read");
  assert.deepEqual((await ledger.owner.query("SELECT count(*)::int AS forged FROM quality_hits WHERE found = 'forged'")).rows, [{ forged: 0 }]);
  assert.deepEqual((await reviewVerdict(ledger.owner, asked)).standing, asOwner.standing, "nothing CI tried changed the ledger");
});

let sharedLedger;

function seeded() {
  sharedLedger ??= createLedger().then(async (ledger) => {
    await seedLedger(ledger.owner);
    const { rows } = await ledger.owner.query("SELECT id::text AS id, found FROM quality_hits WHERE project = 'storytree' ORDER BY id");
    return { ledger, hits: rows };
  });
  return sharedLedger;
}

after(async () => {
  if (sharedLedger !== undefined) await (await sharedLedger).ledger.close();
});

function repo(t) {
  const root = checkout(t);
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  return root;
}

const branchOf = (increment) => `claude/increment-${increment.slice("increment_".length)}-abc123`;
const textOf = (lines) => lines.join("\n");
const DRAWER = "packages/till/src/drawer.ts";
const RECEIPT_TEST = "packages/till/src/receipt.test.ts";
const NOT_QUEUE = "not checked: the capability list is checked on the pull request, not in the merge queue";

function fakeLibrary({ id, name = "storytree", capabilities = ["cap-drawer", "cap-receipts"], missing = false, stale = [], others = [] }) {
  const asked = { trees: 0 };
  const record = { id, type: "increment", fields: { capabilities, links: [] } };
  return {
    name,
    asked,
    get: async (wanted) => (missing ? null : [record, ...others].find((each) => each.id === wanted) ?? null),
    list: async () => [record, ...others],
    projectTree: async () => (asked.trees += 1, tree),
    stalePending: async () => stale,
  };
}

async function run(t, { library, env, changed = [], reachable = true, root = repo(t) }) {
  const { ledger } = await seeded();
  const calls = { reach: 0, databases: [], changedRoots: [] };
  const reach = async (read) => {
    calls.reach += 1;
    if (!reachable) return undefined;
    return read(library, { activityLog: () => Promise.reject(new Error("not read")), ownDatabase: async (name) => (calls.databases.push(name), ledger.owner) });
  };
  const changedFiles = (where) => (calls.changedRoots.push(where), changed);
  const result = await capabilityList.checkBranch({ root, env, reach, changedFiles, options: { survey } });
  return { ...result, calls, root };
}

const inCi = (t, event, name, extra = {}) => ({ GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: eventFile(t, event), ...extra });
const queued = (t, increment) => inCi(t, { merge_group: { head_commit: { message: `Merge pull request #1 from storytree-ai/${branchOf(increment)}\n\nA title` } } }, "merge_group");

test("4.48 in the merge queue only the review of the increment the head commit's merge message names is checked, over no touched slice, saying the capability list is not checked there", async (t) => {
  const library = fakeLibrary({ id: RETAKEN });
  const clean = await run(t, { library, env: queued(t, RETAKEN), changed: [DRAWER, RECEIPT_TEST] });
  assert.deepEqual({ code: clean.code, out: textOf(clean.out), err: clean.err }, { code: 0, out: `${NOT_QUEUE}\n${RETAKEN} has no review finding standing`, err: [] });
  assert.deepEqual(clean.calls.databases, ["storytree-quality"], "the review ledger is the database storytree-quality");
  assert.equal(library.asked.trees, 0, "no capability check in the queue");
  assert.deepEqual(clean.calls.changedRoots, [], "the group's diff holds other pull requests' files, so it is not read");

  const { hits } = await seeded();
  const failed = await run(t, { library: fakeLibrary({ id: MINE }), env: queued(t, MINE), changed: [DRAWER, RECEIPT_TEST] });
  assert.equal(failed.code, 1);
  assert.deepEqual(failed.out, [NOT_QUEUE]);
  const text = textOf(failed.err);
  assert.ok(text.startsWith(`${MINE}'s review does not stand clear:`), text);
  for (const found of ["the drawer opens twice", "a test asserts nothing"]) assert.ok(text.includes(`${hits.find((each) => each.found === found).id}`), found);
  assert.ok(!text.includes("no review of it was taken"), "the queue checks standing findings only, a slice once reviewed stays reviewed");
});

test("4.48 a merge queue run whose library cannot be reached fails with code 1 and reports no review verdict", async (t) => {
  const result = await run(t, { library: fakeLibrary({ id: RETAKEN }), env: queued(t, RETAKEN), reachable: false });
  assert.equal(result.code, 1);
  assert.equal(result.calls.reach, 1);
  assert.ok(!textOf(result.out).includes("has no review finding standing"));
  assert.deepEqual(result.err, []);
});

test("4.1 in CI a pull request naming no increment fails with code 1 and says every pull request must name its increment, without opening the library", async (t) => {
  const library = fakeLibrary({ id: WHOLE_TAKEN });
  const result = await run(t, { library, env: inCi(t, personEvent, "pull_request", { GITHUB_HEAD_REF: cloudBranch }), changed: [DRAWER] });
  assert.equal(result.code, 1);
  assert.deepEqual(result.out, []);
  const text = textOf(result.err);
  assert.match(text, new RegExp(`branch ${cloudBranch} names no increment`));
  assert.match(text, /every pull request must name its increment/);
  assert.equal(result.calls.reach, 0);
});

test("4.1 in CI Dependabot's pull request, a push and a merge queue run naming no increment are not checked and fail nothing, outside CI none fails either", async (t) => {
  const cases = [
    ["Dependabot", inCi(t, dependabotEvent, "pull_request", { GITHUB_HEAD_REF: "dependabot/npm_and_yarn/pg-8.1.0" }), /^not checked: branch dependabot\/npm_and_yarn\/pg-8\.1\.0 names no increment: Dependabot's pull requests are exempt$/],
    ["a push", inCi(t, {}, "push", { GITHUB_HEAD_REF: cloudBranch }), new RegExp(`^not checked: branch ${cloudBranch} names no increment$`)],
    ["a merge queue run naming none", inCi(t, { merge_group: { head_commit: { message: "Merge pull request #2 from storytree-ai/dependabot/npm_and_yarn/pg-8.1.0" } } }, "merge_group", { GITHUB_HEAD_REF: cloudBranch }), new RegExp(`^not checked: branch ${cloudBranch} names no increment$`)],
    ["a local run", { GITHUB_HEAD_REF: cloudBranch }, new RegExp(`^not checked: branch ${cloudBranch} names no increment$`)],
    ["a local run with a pull request event", { GITHUB_HEAD_REF: cloudBranch, GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: eventFile(t, personEvent) }, new RegExp(`^not checked: branch ${cloudBranch} names no increment$`)],
  ];
  for (const [name, env, line] of cases) {
    const result = await run(t, { library: fakeLibrary({ id: WHOLE_TAKEN }), env, changed: [DRAWER] });
    assert.equal(result.code, 0, name);
    assert.equal(result.out.length, 1, `${name}: ${textOf(result.out)}`);
    assert.match(result.out[0], line, name);
    assert.deepEqual(result.err, [], name);
    assert.equal(result.calls.reach, 0, name);
  }
});

test("4.48 in CI a branch inside its capability list whose increment has no finding standing and its touched slices reviewed passes, saying it has no review finding standing", async (t) => {
  const library = fakeLibrary({ id: WHOLE_TAKEN });
  const result = await run(t, { library, env: inCi(t, personEvent, "pull_request", { GITHUB_HEAD_REF: branchOf(WHOLE_TAKEN) }), changed: [DRAWER, RECEIPT_TEST] });
  assert.deepEqual({ code: result.code, out: textOf(result.out), err: result.err }, {
    code: 0,
    out: `every capability this branch changes (2 files placed) is on ${WHOLE_TAKEN}'s list\n${WHOLE_TAKEN} has no review finding standing`,
    err: [],
  });
  assert.deepEqual(result.calls.databases, ["storytree-quality"]);
  assert.deepEqual(result.calls.changedRoots, [result.root]);
});

test("4.48 in CI a branch whose increment has a finding standing fails with code 1, naming each finding, its slice and what was found, and counts none another project's", async (t) => {
  const { hits } = await seeded();
  const env = inCi(t, personEvent, "pull_request", { GITHUB_HEAD_REF: branchOf(MINE) });
  const result = await run(t, { library: fakeLibrary({ id: MINE }), env, changed: [DRAWER] });
  assert.equal(result.code, 1);
  assert.equal(textOf(result.out), `every capability this branch changes (1 file placed) is on ${MINE}'s list`);
  const text = textOf(result.err);
  assert.ok(text.startsWith(`${MINE}'s review does not stand clear:`), text);
  const standing = ["the drawer opens twice", "a test asserts nothing", "the whole change forgot the till"];
  for (const found of standing) {
    const { id } = hits.find((each) => each.found === found);
    assert.ok(text.includes(`finding ${id} stands`) && text.includes(found), `${found}: ${text}`);
  }
  assert.ok(text.includes("code review") && text.includes("test review") && text.includes("whole review"), text);
  assert.ok(!text.includes("a fixed finding") && !text.includes("a rejection the reviewer accepted") && !text.includes("another project's finding"), text);
  assert.ok(!text.includes("no review of it was taken"), "the code slice's review was taken");

  const other = await run(t, { library: fakeLibrary({ id: MINE, name: "other" }), env, changed: [DRAWER] });
  assert.equal(other.code, 1);
  assert.ok(textOf(other.err).includes("another project's finding"), textOf(other.err));
  assert.ok(!textOf(other.err).includes("the drawer opens twice"));
});

test("4.48 a covering-test finding on a contract another open increment is handed does not stand for a branch, while another contract's does", async (t) => {
  const handing = { id: "increment_999999999999", type: "increment", fields: { status: "active", links: [MINE, HANDED] } };
  const env = inCi(t, personEvent, "pull_request", { GITHUB_HEAD_REF: branchOf(MINE) });
  const result = await run(t, { library: fakeLibrary({ id: MINE, others: [handing] }), env, changed: [DRAWER] });
  assert.equal(result.code, 1);
  const text = textOf(result.err);
  assert.ok(!text.includes(`contract ${HANDED} has no test that covers it`), text);
  assert.ok(text.includes("has no test that covers it"), "another contract's covering-test finding stands");
  assert.ok(text.includes(`contract ${HANDED} is read wrongly`), "another check's finding on the handed contract stands");
});

test("4.49 in CI a touched slice whose review was not taken fails with code 1, naming the slice and the command that reviews it, and an untouched slice is never named", async (t) => {
  const env = inCi(t, personEvent, "pull_request", { GITHUB_HEAD_REF: branchOf(RETAKEN) });
  const both = await run(t, { library: fakeLibrary({ id: RETAKEN }), env, changed: [DRAWER, RECEIPT_TEST] });
  assert.equal(both.code, 1);
  const text = textOf(both.err);
  assert.ok(text.startsWith(`${RETAKEN}'s review does not stand clear:`), text);
  assert.ok(text.includes(`storytree quality brief ${RETAKEN} --slice code`), text);
  assert.ok(!text.includes("--slice test"), "the test slice's review was taken in a later iteration");
  assert.ok(!text.includes("stands in"), "no finding stands");

  const testOnly = await run(t, { library: fakeLibrary({ id: RETAKEN }), env, changed: [RECEIPT_TEST] });
  assert.equal(testOnly.code, 0, textOf(testOnly.err));
  assert.ok(textOf(testOnly.out).endsWith(`${RETAKEN} has no review finding standing`));

  const others = await run(t, { library: fakeLibrary({ id: OTHERS_ONLY }), env: inCi(t, personEvent, "pull_request", { GITHUB_HEAD_REF: branchOf(OTHERS_ONLY) }), changed: [DRAWER, RECEIPT_TEST] });
  assert.equal(others.code, 1);
  assert.ok(textOf(others.err).includes(`storytree quality brief ${OTHERS_ONLY} --slice code`), textOf(others.err));
  assert.ok(textOf(others.err).includes("another increment's finding"), textOf(others.err));
});

test("4.48 outside CI a branch inside its capability list passes, saying its review standing is checked in CI, and never opens the review ledger", async (t) => {
  const library = fakeLibrary({ id: MINE });
  const result = await run(t, { library, env: { GITHUB_HEAD_REF: branchOf(MINE) }, changed: [DRAWER] });
  assert.deepEqual({ code: result.code, out: textOf(result.out), err: result.err }, {
    code: 0,
    out: `every capability this branch changes (1 file placed) is on ${MINE}'s list\nnot checked: ${MINE}'s review standing is checked in CI`,
    err: [],
  });
  assert.deepEqual(result.calls.databases, []);
  assert.equal(result.calls.reach, 1);
});

test("4.1 a branch changing a capability its increment does not list fails with code 1 naming the capability and its files, and a pending change made stale fails naming it, in CI or not", async (t) => {
  const stale = [{ record: "contract_aaaaaaaaaaaa", type: "contract", base: 41, moved: { seq: 57, action: "updated", at: "2026-10-11T01:00:00.000Z" } }];
  for (const env of [{ GITHUB_HEAD_REF: branchOf(WHOLE_TAKEN) }, inCi(t, personEvent, "pull_request", { GITHUB_HEAD_REF: branchOf(WHOLE_TAKEN) })]) {
    const unlisted = await run(t, { library: fakeLibrary({ id: WHOLE_TAKEN, capabilities: ["cap-drawer"], stale }), env, changed: [DRAWER, "packages/till/src/receipt.ts"] });
    assert.equal(unlisted.code, 1);
    const text = textOf(unlisted.err);
    assert.ok(text.includes(`This branch changes capabilities ${WHOLE_TAKEN} does not list:`) && text.includes("The till 2 · Receipts (cap-receipts): packages/till/src/receipt.ts"), text);
    assert.ok(text.includes("pending plan changes were written against records that have changed since") && text.includes("contract contract_aaaaaaaaaaaa"), text);
  }
});

test("4.1 a branch naming an increment the library does not hold fails with code 1, saying so, and a library that cannot be reached fails with code 1", async (t) => {
  const env = inCi(t, personEvent, "pull_request", { GITHUB_HEAD_REF: branchOf(WHOLE_TAKEN) });
  const missing = await run(t, { library: fakeLibrary({ id: WHOLE_TAKEN, missing: true }), env, changed: [DRAWER] });
  assert.equal(missing.code, 1);
  assert.equal(textOf(missing.err), `This branch names ${WHOLE_TAKEN}, which is not an increment in the library.`);
  assert.deepEqual(missing.calls.databases, []);
  const unreachable = await run(t, { library: fakeLibrary({ id: WHOLE_TAKEN }), env, changed: [DRAWER], reachable: false });
  assert.equal(unreachable.code, 1);
  assert.equal(unreachable.calls.reach, 1);
  assert.ok(!textOf(unreachable.out).includes("has no review finding standing"));
});

test("4.1 in CI a pull request whose branch names no increment but whose body does is checked as that increment", async (t) => {
  const event = { pull_request: { body: `Fixes it. ${WHOLE_TAKEN}`, user: { login: "a-person" } } };
  const result = await run(t, { library: fakeLibrary({ id: WHOLE_TAKEN }), env: inCi(t, event, "pull_request", { GITHUB_HEAD_REF: cloudBranch }), changed: [DRAWER] });
  assert.equal(result.code, 0, textOf(result.err));
  assert.ok(textOf(result.out).endsWith(`${WHOLE_TAKEN} has no review finding standing`), textOf(result.out));
  assert.ok(textOf(result.out).includes(`is on ${WHOLE_TAKEN}'s list`));
});

test("4.1 run as a script, a pull request naming no increment prints its refusal on stderr and nothing on stdout, and exits 1; a local run naming none prints its not-checked line on stdout and exits 0", () => {
  const script = fileURLToPath(new URL("../door/capability-list.mjs", import.meta.url));
  const cwd = path.resolve(path.dirname(script), "../../../..");
  const scripted = (extra) => spawnSync(process.execPath, ["--import", "tsx", script], { cwd, encoding: "utf8", env: { ...process.env, GITHUB_ACTIONS: "", GITHUB_EVENT_NAME: "", GITHUB_EVENT_PATH: "", GITHUB_HEAD_REF: "cloud/fix-the-till", ...extra } });

  const refused = scripted({ GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "pull_request" });
  assert.equal(refused.status, 1, refused.stderr);
  assert.equal(refused.stdout, "");
  assert.equal(refused.stderr.trimEnd().split("\n").length, 1, refused.stderr);
  assert.match(refused.stderr, /^branch cloud\/fix-the-till names no increment: every pull request must name its increment/);

  const skipped = scripted({});
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.equal(skipped.stdout, "not checked: branch cloud/fix-the-till names no increment\n");
  assert.equal(skipped.stderr, "");
});

const TILL_JSON = "packages/till/src/capability.json";
const writeDeclaration = (root, declaration) => writeFileSync(path.join(root, TILL_JSON), JSON.stringify(declaration));

test("4.1 the door's text reader gives a file as the working tree holds it, or as the merge base held it once the branch deleted it, and its base reader gives the merge base's text, or undefined for a file the merge base never held", (t) => {
  const root = repoWithManifests(t, { base: { "packages/till/kept.json": "kept at base", "packages/till/gone.json": "gone at base" }, branch: { "packages/till/kept.json": "kept on branch" } });
  rmSync(path.join(root, "packages/till/gone.json"));
  const text = capabilityList.textReader(root);
  assert.equal(text("packages/till/kept.json"), "kept on branch");
  assert.equal(text("packages/till/gone.json"), "gone at base");
  const base = capabilityList.baseReader(root);
  assert.equal(base("packages/till/kept.json"), "kept at base");
  assert.equal(base("packages/till/new.json"), undefined);
});

test("4.50 a changed capability.json's default line and exceptions naming a capability's number under another title are each stale, with the file, the entry's title and the library's; a title the library's begins, an unknown number, an unchanged file and a file that is no capability.json are not", async (t) => {
  const root = checkout(t);
  writeDeclaration(root, { capability: "2 · Receipt slips", exceptions: { "drawer.ts": "1 · Drawers", "receipt.ts": "2 · Receipts and refunds", "helper.ts": "9 · Nothing here" } });
  assert.deepEqual(await capabilityList.staleTitles(root, [TILL_JSON], tree), [
    { file: TILL_JSON, title: "2 · Receipt slips", library: "2 · Receipts" },
    { file: TILL_JSON, title: "1 · Drawers", library: "1 · The drawer" },
  ]);
  assert.deepEqual(await capabilityList.staleTitles(root, ["packages/till/src/receipt.ts", "README.md"], tree), [], "a capability.json the branch does not change is not read");
  writeDeclaration(root, { capability: "2 · Receipts", exceptions: { "drawer.ts": "1 · The drawer" } });
  assert.deepEqual(await capabilityList.staleTitles(root, [TILL_JSON], tree), [], "titles the library holds are not stale");
  assert.deepEqual(await capabilityList.staleTitles(root, [TILL_JSON], tree, { readText: () => JSON.stringify({ capability: "1 · Old name" }) }), [{ file: TILL_JSON, title: "1 · Old name", library: "1 · The drawer" }], "the text is read through readText when given");
});

test("4.50 a branch changing a capability.json whose entry is stale fails with code 1 naming the file, the entry's title and the library's, and one whose entries are current passes without naming it", async (t) => {
  const env = { GITHUB_HEAD_REF: branchOf(WHOLE_TAKEN) };
  const root = repo(t);
  writeDeclaration(root, { capability: "2 · Receipt slips" });
  const stale = await run(t, { library: fakeLibrary({ id: WHOLE_TAKEN, capabilities: ["cap-drawer", "cap-receipts"] }), env, changed: [TILL_JSON], root });
  assert.equal(stale.code, 1);
  const text = textOf(stale.err);
  assert.ok(text.includes(TILL_JSON) && text.includes("2 · Receipt slips") && text.includes("2 · Receipts"), text);

  writeDeclaration(root, { capability: "2 · Receipts" });
  const current = await run(t, { library: fakeLibrary({ id: WHOLE_TAKEN, capabilities: ["cap-drawer", "cap-receipts"] }), env, changed: [TILL_JSON], root });
  assert.equal(current.code, 0, textOf(current.err));
  assert.ok(!textOf(current.err).includes(TILL_JSON), textOf(current.err));
});

async function stallingLibrary(t, url) {
  const upstream = new URL(url);
  const sockets = new Set();
  const proxy = net.createServer((client) => {
    const server = net.connect(Number(upstream.port), upstream.hostname);
    for (const socket of [client, server]) {
      sockets.add(socket);
      socket.on("error", () => {});
    }
    client.pipe(server);
    client.on("close", () => server.destroy());
    let opened = false;
    let pending = Buffer.alloc(0);
    server.on("data", (chunk) => {
      if (opened) return;
      pending = Buffer.concat([pending, chunk]);
      let at = 0;
      while (!opened && pending.length >= at + 5 && pending.length >= at + 1 + pending.readUInt32BE(at + 1)) {
        opened = pending[at] === "Z".charCodeAt(0);
        at += 1 + pending.readUInt32BE(at + 1);
      }
      client.write(pending.subarray(0, at));
      pending = pending.subarray(at);
    });
  });
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    proxy.close();
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const address = new URL(url);
  address.password = "";
  address.hostname = "127.0.0.1";
  address.port = String(proxy.address().port);
  return { address: address.href, password: decodeURIComponent(upstream.password) };
}

test("4.52 · run as a script against a library that accepts the connection and then stops answering, the check exits 1 by itself on the deadline STORYTREE_CAPABILITY_LIST_DEADLINE_MS shortens, with one line on stderr saying the library stopped answering, could not be reached and the branch was not judged", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run these tests through `pnpm test`, which starts a local Postgres");
  const library = await stallingLibrary(t, url);
  const home = mkdtempSync(path.join(tmpdir(), "capability-list-stall-"));
  t.after(() => removeTemp(home));
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ library: { location: "postgres", address: library.address } }));

  const script = fileURLToPath(new URL("../door/capability-list.mjs", import.meta.url));
  const child = spawn(process.execPath, ["--import", "tsx", script], {
    cwd: path.resolve(path.dirname(script), "../../../.."),
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      ...queued(t, RETAKEN),
      GITHUB_HEAD_REF: branchOf(RETAKEN),
      STORYTREE_HOME: home,
      PGPASSWORD: library.password,
      STORYTREE_CAPABILITY_LIST_DEADLINE_MS: "5000",
    },
  });
  t.after(() => child.kill("SIGKILL"));
  let stderr = "";
  child.stdout.resume();
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  let ended;
  child.on("close", (code, signal) => (ended = { code, signal }));
  await waitUntil(() => ended, 30_000, "the check to exit by itself once its library stopped answering");

  assert.deepEqual(ended, { code: 1, signal: null }, stderr);
  assert.equal(stderr.trimEnd().split("\n").length, 1, stderr);
  assertStalledLine(stderr);
});

function assertStalledLine(line) {
  assert.match(line, /stopped answering/i);
  assert.match(line, /could not be reached/i);
  assert.match(line, /not judged/i);
}

const turn = () => new Promise((resolve) => setImmediate(resolve));

async function assertGivesUpAtSixtySeconds(t, env) {
  const root = repo(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let asked = 0;
  let answer;
  const reach = () => {
    asked += 1;
    return new Promise(() => {});
  };
  capabilityList.checkBranch({ root, env, reach, changedFiles: () => [DRAWER], options: { survey } }).then((result) => (answer = result));
  await turn();
  assert.equal(asked, 1, "the library was asked");

  t.mock.timers.tick(59_999);
  await turn();
  assert.equal(answer, undefined, "the check gave up before 60 seconds");

  t.mock.timers.tick(1);
  await turn();
  assert.ok(answer !== undefined, "the check is still waiting on the library after 60 seconds");
  assert.deepEqual({ code: answer.code, stalled: answer.stalled, errLines: answer.err.length }, { code: 1, stalled: true, errLines: 1 }, textOf(answer.err));
  assertStalledLine(answer.err[0]);
  assert.ok(!answer.err[0].includes("\n"), answer.err[0]);
}

test("4.52 · a pull request's check whose library never answers is still waiting just before 60 seconds, and at 60 seconds answers code 1, stalled, with one line saying the library stopped answering, could not be reached and the branch was not judged", async (t) => {
  await assertGivesUpAtSixtySeconds(t, inCi(t, personEvent, "pull_request", { GITHUB_HEAD_REF: branchOf(WHOLE_TAKEN) }));
});

test("4.52 · a merge queue check whose library never answers is still waiting just before 60 seconds, and at 60 seconds answers code 1, stalled, with one line saying the library stopped answering, could not be reached and the branch was not judged", async (t) => {
  await assertGivesUpAtSixtySeconds(t, queued(t, RETAKEN));
});

function ending(t, stop) {
  assert.equal(typeof capabilityList.endStalled, "function", "capability-list.mjs exports no endStalled(code, { stop, exit })");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const exits = [];
  capabilityList.endStalled(2, { stop, exit: (code) => exits.push(code) });
  return exits;
}

test("4.52 · a stalled check waits for the library it started to stop, then exits once with its code", async (t) => {
  let stopped;
  const exits = ending(t, () => new Promise((resolve) => (stopped = resolve)));
  await turn();
  assert.deepEqual(exits, [], "it exited before the library had stopped");
  stopped();
  await turn();
  assert.deepEqual(exits, [2]);
  t.mock.timers.tick(3_000);
  await turn();
  assert.deepEqual(exits, [2]);
});

test("4.52 · a stalled check whose library fails to stop still exits with its code", async (t) => {
  const exits = ending(t, () => Promise.reject(new Error("the server would not stop")));
  await turn();
  assert.deepEqual(exits, [2]);
});

test("4.52 · a stalled check whose library never finishes stopping is still waiting just before 3 seconds and exits with its code at 3 seconds", async (t) => {
  const exits = ending(t, () => new Promise(() => {}));
  await turn();
  t.mock.timers.tick(2_999);
  await turn();
  assert.deepEqual(exits, [], "it gave the stop less than 3 seconds");
  t.mock.timers.tick(1);
  await turn();
  assert.deepEqual(exits, [2]);
});

test("4.52 · a check whose library answers, or throws, before the deadline clears its 60 second timer", async (t) => {
  const set = t.mock.method(globalThis, "setTimeout");
  const cleared = t.mock.method(globalThis, "clearTimeout");
  const check = (reach) => capabilityList.checkBranch({ root: checkout(t), env: queued(t, RETAKEN), reach });
  const assertCleared = (when) => {
    const deadlines = set.mock.calls.filter((call) => call.arguments[1] === 60_000).map((call) => call.result);
    const gone = new Set(cleared.mock.calls.map((call) => call.arguments[0]));
    assert.ok(deadlines.length > 0, `no 60 second timer was set ${when}`);
    assert.deepEqual(deadlines.filter((timer) => !gone.has(timer)).length, 0, `the 60 second timer is still running ${when}`);
    set.mock.resetCalls();
  };

  assert.equal((await check(async () => [])).code, 0);
  assertCleared("after the library answered");
  await assert.rejects(check(async () => { throw new Error("the read failed"); }), /the read failed/);
  assertCleared("after the library threw");
});
