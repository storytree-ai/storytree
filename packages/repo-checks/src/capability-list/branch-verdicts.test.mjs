import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import * as capabilityList from "./capability-list.mjs";
import { HANDED, MINE, OTHERS_ONLY, RETAKEN, WHOLE_TAKEN, createLedger, seedLedger } from "../testing/review-ledger.mjs";
import { checkout, tree, survey, cloudBranch, eventFile, dependabotEvent, personEvent } from "./testing/fixtures.mjs";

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

test("4.50 a plugin story's capability.json under factory/plugins/<plugin>/ is held against that story's capability titles, apart from a package's story of the same folder name", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "capability-list-plugin-"));
  t.after(() => removeTemp(root));
  const plugin = "factory/plugins/megaphone/src/capability.json";
  const packaged = "packages/megaphone/src/capability.json";
  for (const [file, title] of [[plugin, "1 · Shouting"], [packaged, "1 · Echoing"]]) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), JSON.stringify({ capability: title }));
  }
  const stories = { stories: [
    { id: "story-megaphone", title: "Megaphone", capabilities: [{ id: "cap-echo", title: "1 · Echoing" }] },
    { id: "story-hailer", title: "Loud hailer", plugin: "megaphone", capabilities: [{ id: "cap-hail", title: "1 · Hailing" }] },
  ] };
  assert.deepEqual(await capabilityList.staleTitles(root, [plugin, packaged], stories), [{ file: plugin, title: "1 · Shouting", library: "1 · Hailing" }]);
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
