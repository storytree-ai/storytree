import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";
import { connect } from "@storytree/library";
import { dropTestDatabases } from "@storytree/local-postgres/testing";
import pg from "pg";

import * as capabilityList from "./capability-list.mjs";
import { branchTree, branchVerdict, capabilitiesOf, capabilityListFor, importRewritesOnly, incrementOfBranch, staleProblems, unlistedCapabilities } from "./capability-list.mjs";
import { runGate } from "@storytree/base-dev-loop";
import { gateSteps } from "./gate-steps.mjs";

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
    const grants = readFileSync(new URL("../../library-host/src/plan-read-grants.sql", import.meta.url), "utf8")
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
