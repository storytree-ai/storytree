import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { connect } from "@storytree/library";
import { dropTestDatabases } from "@storytree/local-postgres/testing";
import { removeTemp, runNode } from "@storytree/test-waits";
import { workRecords } from "@storytree/work-records";
import pg from "pg";

import { withLibrary } from "../capability-list/library-reach.mjs";
import { checkout, cloudBranch, eventFile, personEvent } from "../capability-list/testing/fixtures.mjs";
import { plannedLibrary } from "../capability-list/testing/planned-library.mjs";
import { stallingLibrary } from "../capability-list/testing/stalling-library.mjs";
import { checkNewLoops } from "./new-loops.mjs";

const REPO = fileURLToPath(new URL("../../../..", import.meta.url));
const NAMED = "claude/increment-ca8ba53211b7-f8f424";
const NOT_JUDGED = /not judged/i;

const branchOf = (increment) => `claude/increment-${increment.slice("increment_".length)}-abc123`;
const said = ({ out, err }) => [...out, ...err].join("\n");
const importing = (name, ...files) => `${files.map((file) => `import "./${file}.js";\n`).join("")}export const ${name} = 1;\n`;
const proving = (number, ...files) => `import { test } from "node:test";\n${files.map((file) => `import "./${file}.js";\n`).join("")}test("${number}.1 · holds", () => {});\n`;

function repository(t, files, { main = true } = {}) {
  const root = checkout(t);
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: root, stdio: "pipe" });
  const write = (written) => {
    for (const [file, text] of Object.entries(written)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
  };
  const commit = (message) => {
    git("add", "-A");
    git("commit", "-qm", message);
  };
  write(files);
  git("init", "-q", "-b", "main");
  commit("base");
  if (main) git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("checkout", "-q", "-b", cloudBranch);
  return { root, git, write, commit };
}

const till = (sources) => Object.fromEntries(Object.entries(sources).map(([file, text]) => [`packages/till/src/${file}.ts`, text]));

const NESTABLE = till({
  drawer: importing("drawer", "receipt"),
  receipt: importing("receipt"),
  float: importing("float", "drawer"),
  "drawer.test": proving(1, "drawer"),
  "receipt.test": proving(2, "receipt"),
  "float.test": proving(3, "float"),
});

async function floatNestingPended(planned) {
  const float = await planned.library.addCapability({ title: "3 · The float", story: planned.drawer.fields.story });
  const increment = await planned.increment("Nest the float", [planned.drawer.id, planned.receipts.id, float.id]);
  await workRecords(planned.library).pendChange(increment, { record: float.id, fields: { parent: planned.receipts.id } }, { levels: ["packages/till/src/float"] });
  return increment;
}

test("16.1 · a branch that adds a sibling loop its merge base lacks is refused with exit 1, naming the story, the loop's capabilities, each edge to cut with its imports, and what to do", async (t) => {
  const planned = await plannedLibrary(t);
  const float = await planned.library.addCapability({ title: "3 · The float", story: planned.drawer.fields.story });
  const increment = await planned.increment("Printing", [planned.drawer.id, planned.receipts.id, float.id]);
  const { root, git, write, commit } = repository(t, till({
    drawer: importing("drawer", "receipt"),
    coins: importing("coins"),
    float: importing("float"),
    "drawer.test": proving(1, "drawer", "coins"),
    "receipt.test": proving(2, "receipt", "print", "stamp"),
    "float.test": proving(3, "float", "count"),
  }));
  git("checkout", "-q", "-b", branchOf(increment));
  write(till({ print: importing("print", "float"), stamp: importing("stamp", "float") }));
  commit("printing");
  write(till({ count: importing("count", "coins") }));

  const refused = await checkNewLoops({ root, env: {}, reach: withLibrary });

  assert.equal(refused.code, 1, said(refused));
  const err = refused.err.join("\n");
  for (const named of ["The till", "1 · The drawer", "2 · Receipts", "3 · The float"]) assert.ok(err.includes(named), `${named} in:\n${err}`);
  assert.match(err, /Receipts[^\n]*The float/, "the edge from Receipts to The float");
  assert.match(err, /The float[^\n]*The drawer/, "the edge from The float to The drawer");
  assert.match(err, /print\.ts[^\n]*float\.ts/);
  assert.match(err, /stamp\.ts[^\n]*float\.ts/);
  assert.match(err, /count\.ts[^\n]*coins\.ts/);
  assert.doesNotMatch(err, /drawer\.ts|receipt\.ts/, "the edge main already has is not one to cut");
  for (const todo of [/\bcut\b/i, /\bquestion\b/i, /\bowner\b/i, /\barc\b/i, /\bhold\b/i, /no session grants an exception/i]) assert.match(err, todo);
});

test("16.2 · a branch that adds no sibling loop passes with exit 0, saying how many stories it read, though its merge base has a loop that main has since cut", async (t) => {
  const planned = await plannedLibrary(t);
  const shop = await planned.library.addStory({ title: "Shop", description: "Selling." });
  await planned.library.addCapability({ title: "1 · Shelves", story: shop.id });
  const quiet = await planned.library.addStory({ title: "Quiet", description: "Untouched." });
  await planned.library.addCapability({ title: "1 · Hush", story: quiet.id });
  const increment = await planned.increment("Tidy");
  const { root, git, write, commit } = repository(t, {
    ...till({ drawer: importing("drawer", "receipt"), receipt: importing("receipt", "drawer"), "drawer.test": proving(1, "drawer"), "receipt.test": proving(2, "receipt") }),
    "packages/shop/src/shelf.ts": importing("shelf"),
    "packages/shop/src/shelf.test.ts": proving(1, "shelf"),
    "packages/quiet/src/hush.ts": importing("hush"),
    "packages/quiet/src/hush.test.ts": proving(1, "hush"),
  });
  git("checkout", "-q", "-b", branchOf(increment));
  write({ ...till({ drawer: `${importing("drawer", "receipt")}export const more = 2;\n` }), "packages/shop/src/shelf.ts": `${importing("shelf")}export const more = 2;\n` });
  commit("tidy");
  git("checkout", "-q", "main");
  write(till({ receipt: importing("receipt") }));
  commit("main cuts the loop");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("checkout", "-q", branchOf(increment));

  const passed = await checkNewLoops({ root, env: {}, reach: withLibrary });

  assert.equal(passed.code, 0, said(passed));
  assert.deepEqual(passed.err, []);
  assert.match(passed.out.join("\n"), /\b2 stories\b/);
});

test("16.3 · the checkout is judged under the pending changes of the increment its branch, claim, pull request body or merge queue message names, and main's side under the live plan", async (t) => {
  const planned = await plannedLibrary(t);
  const increment = await floatNestingPended(planned);
  await planned.claimOn(increment, cloudBranch);
  const { root, write, commit } = repository(t, NESTABLE);
  write(till({ float: `${importing("float", "drawer")}export const more = 2;\n` }));
  commit("float");

  const names = {
    branch: { GITHUB_HEAD_REF: branchOf(increment) },
    claim: {},
    "pull request body": { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "pull_request", GITHUB_HEAD_REF: cloudBranch, GITHUB_EVENT_PATH: eventFile(t, { pull_request: { body: `Increment: ${increment}`, user: { login: "a-person" } } }) },
    "merge queue message": { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "merge_group", GITHUB_EVENT_PATH: eventFile(t, { merge_group: { head_commit: { message: `Merge pull request #1 from storytree-ai/${branchOf(increment)}` } } }) },
  };
  for (const [name, env] of Object.entries(names)) {
    const refused = await checkNewLoops({ root, env, reach: withLibrary });
    assert.equal(refused.code, 1, `${name}: ${said(refused)}`);
    assert.match(refused.err.join("\n"), /float\.ts[^\n]*drawer\.ts/, name);
  }
});

test("16.3 · in CI a run naming no increment is still judged, under the live plan alone, whatever claim is on its branch", async (t) => {
  const planned = await plannedLibrary(t);
  await planned.claimOn(await floatNestingPended(planned), cloudBranch);
  const { root, write, commit } = repository(t, NESTABLE);
  write(till({ float: `${importing("float", "drawer")}export const more = 2;\n` }));
  commit("float");
  const env = { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "pull_request", GITHUB_HEAD_REF: cloudBranch, GITHUB_EVENT_PATH: eventFile(t, personEvent) };

  const passed = await checkNewLoops({ root, env, reach: withLibrary });
  assert.equal(passed.code, 0, said(passed));
  assert.match(passed.out.join("\n"), /\b1 stor(y|ies)\b/);

  write(till({ receipt: importing("receipt", "drawer") }));
  const refused = await checkNewLoops({ root, env, reach: withLibrary });
  assert.equal(refused.code, 1, said(refused));
  assert.match(refused.err.join("\n"), /receipt\.ts[^\n]*drawer\.ts/);
});

test("16.4 · a check run that cannot reach the library, or whose library stops answering past the deadline, exits 1 saying the branch was not judged", async (t) => {
  const { root } = repository(t, NESTABLE);
  const local = { GITHUB_HEAD_REF: NAMED };
  const inCi = { ...local, GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: eventFile(t, personEvent) };
  const unreachable = {
    "no library": async () => undefined,
    "a refused connection": async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
    },
  };
  for (const env of [local, inCi]) {
    for (const [name, reach] of Object.entries(unreachable)) {
      const failed = await checkNewLoops({ root, env, reach });
      assert.equal(failed.code, 1, `${name}: ${said(failed)}`);
      assert.match(failed.err.join("\n"), NOT_JUDGED, name);
    }
  }

  let asked = 0;
  const reach = () => {
    asked += 1;
    return new Promise(() => {});
  };
  const stalled = await checkNewLoops({ root, env: { ...local, STORYTREE_CAPABILITY_LIST_DEADLINE_MS: "20" }, reach });
  assert.deepEqual({ code: stalled.code, stalled: stalled.stalled, asked }, { code: 1, stalled: true, asked: 2 }, said(stalled));
  assert.match(stalled.err.join("\n"), NOT_JUDGED);
});

test("16.4 · when the first library read stalls and the second answers, the verdict is the second read's and is marked stalled, whether passed, refused, not reached or not checked", async (t) => {
  const { root, write } = repository(t, NESTABLE);
  write(till({ receipt: importing("receipt", "drawer") }));
  const capabilities = ["1 · The drawer", "2 · Receipts", "3 · The float"].map((title, index) => ({ id: `cap_${index + 1}`, title, dependsOn: [], contracts: [] }));
  const planning = (...stories) => (read) => read({ name: "storytree", projectTree: async () => ({ arcs: [], stories }) }, {});
  const named = { GITHUB_HEAD_REF: NAMED };
  const verdicts = [
    ["passed", named, planning(), 0],
    ["refused", named, planning({ id: "story_till", title: "The till", capabilities }), 1],
    ["not reached", named, async () => undefined, 1],
    ["not checked", {}, planning(), 0],
  ];
  const answered = [];
  for (const [name, env, second] of verdicts) {
    let asked = 0;
    const reach = (read, command) => (++asked === 1 ? new Promise(() => {}) : second(read, command));
    const { code, stalled, out, err } = await checkNewLoops({ root, env: { ...env, STORYTREE_CAPABILITY_LIST_DEADLINE_MS: "20" }, reach });
    answered.push({ name, code, stalled, asked, checked: !out.join("\n").startsWith("not checked"), stoppedAnswering: /stopped answering/i.test(err.join("\n")) });
  }

  assert.deepEqual(answered, verdicts.map(([name, , , code]) => ({ name, code, stalled: true, asked: 2, checked: name !== "not checked", stoppedAnswering: false })));
});

test("16.4 · a check run that cannot find the merge base exits 1 saying the branch was not judged, and outside CI a branch no increment is known for is not checked, exit 0, saying so", async (t) => {
  const planned = await plannedLibrary(t);
  const increment = await planned.increment("No main");
  const orphaned = repository(t, NESTABLE, { main: false });
  const local = { GITHUB_HEAD_REF: branchOf(increment) };
  for (const env of [local, { ...local, GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: eventFile(t, personEvent) }]) {
    const failed = await checkNewLoops({ root: orphaned.root, env, reach: withLibrary });
    assert.equal(failed.code, 1, said(failed));
    assert.match(failed.err.join("\n"), NOT_JUDGED);
  }

  const { root } = repository(t, NESTABLE);
  const unchecked = await checkNewLoops({ root, env: {}, reach: withLibrary });
  assert.equal(unchecked.code, 0, said(unchecked));
  assert.deepEqual(unchecked.err, []);
  assert.match(unchecked.out.join("\n"), /not checked.*names no increment/i);
});

test("16.4 · the door program, run against a library that accepts each connection and then stops answering, exits 1 by itself once both reads pass the deadline, saying the branch was not judged", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run these tests through `pnpm test`, which starts a local Postgres");
  const library = await stallingLibrary(t, url);
  const home = mkdtempSync(path.join(tmpdir(), "new-loops-home-"));
  t.after(() => removeTemp(home));
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ library: { location: "postgres", address: library.address } }));
  const env = { ...process.env, GITHUB_ACTIONS: "", GITHUB_EVENT_NAME: "", GITHUB_EVENT_PATH: "", GITHUB_HEAD_REF: NAMED, STORYTREE_HOME: home, PGPASSWORD: library.password, STORYTREE_CAPABILITY_LIST_DEADLINE_MS: "5000" };

  const ran = await runNode(["--import", "tsx", "packages/repo-checks/src/door/new-loops.mjs"], { cwd: REPO, env, timeout: 30_000 });

  assert.deepEqual({ status: ran.status, signal: ran.signal, stdout: ran.stdout }, { status: 1, signal: null, stdout: "" }, ran.stderr);
  assert.match(ran.stderr, /stopped answering/i);
  assert.match(ran.stderr, NOT_JUDGED);
  assert.equal(library.connections(), 2, "the library is reached twice, no more");
});

async function query(url, sql, database) {
  const address = new URL(url);
  if (database !== undefined) address.pathname = `/${database}`;
  const client = new pg.Client({ connectionString: address.href });
  client.on("error", () => {});
  await client.connect();
  try {
    return await client.query(sql);
  } finally {
    await client.end();
  }
}

test("16.5 · CI's plan-read account, granted exactly packages/library-host/src/plan-read-grants.sql, reaches the same verdict as the owner, pending changes included", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run these tests through `pnpm test`, which starts a local Postgres");
  const admin = process.env.STORYTREE_TEST_PG_ADMIN_URL || url;
  const run = randomBytes(4).toString("hex");
  const [name, role, password] = [`t-${run}`, `ci_plan_read_${run}`, randomBytes(16).toString("hex")];
  const database = `storytree_${name}`;
  const opened = [];
  t.after(async () => {
    for (const each of opened.reverse()) await each.close().catch(() => {});
    await dropTestDatabases([database]);
    await query(admin, `DROP ROLE IF EXISTS ${role}`);
  });

  const owner = await connect({ url });
  opened.push(owner);
  const library = await owner.openProject(name);
  opened.push(library);
  const story = await library.addStory({ title: "The till", description: "Taking payment." });
  const drawer = await library.addCapability({ title: "1 · The drawer", story: story.id });
  const receipts = await library.addCapability({ title: "2 · Receipts", story: story.id });
  const float = await library.addCapability({ title: "3 · The float", story: story.id });
  const arc = await workRecords(library).createArc({ title: "Cash", intent: "Hold cash.", endState: "It is held." });
  const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "Nest the float", objective: "Nest it", body: "Nest.", capabilities: [drawer.id, float.id] });
  await workRecords(library).advanceIncrement(increment.id, "active");
  await workRecords(library).pendChange(increment.id, { record: float.id, fields: { parent: receipts.id } }, { levels: ["packages/till/src/float"] });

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

  const { root, write, commit } = repository(t, NESTABLE);
  write(till({ float: `${importing("float", "drawer")}export const more = 2;\n` }));
  commit("float");
  const env = { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "pull_request", GITHUB_HEAD_REF: branchOf(increment.id), GITHUB_EVENT_PATH: eventFile(t, personEvent) };
  const judgedBy = (reader) => checkNewLoops({ root, env, reach: (read) => read(reader, {}) });

  const asOwner = await judgedBy(library);
  assert.equal(asOwner.code, 1, said(asOwner));
  assert.match(asOwner.err.join("\n"), /float\.ts[^\n]*drawer\.ts/, "the loop only the pending change makes");
  assert.deepEqual(await judgedBy(onCi), asOwner, "CI reads what the owner reads");
});
