import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { connect, type ImportedPluginPlan } from "@storytree/library";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "@storytree/library/testing/pg";
import { VerbRefusal } from "@storytree/library/verbs";
import { removeTemp } from "@storytree/test-waits";

import { PLUGIN_INTERFACE } from "./factory.js";

const A1 = "1.1 · A wrong path is answered 404";
const A2 = "1.2 · A wrong method is answered 405";
const A3 = "1.3 · A wrong host is answered 421";
const B1 = "2.1 · catch_up says what needs the owner";
const B1_NEWEST = "2.1 · catch_up says what needs the owner, newest first";
const B2 = "2.2 · find searches the library";
const B3 = "2.3 · open reads one record";
const B4 = "2.4 · map draws the plan";
const B5 = "2.5 · focus shows what depends on what";

async function factory(t: TestContext) {
  const home = mkdtempSync(path.join(tmpdir(), "storytree-home-"));
  const saved = process.env.STORYTREE_HOME;
  process.env.STORYTREE_HOME = home;
  const run = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  t.after(async () => {
    await storytree.close();
    await dropTestDatabases([`storytree_${run}`]);
    if (saved === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = saved;
    await removeTemp(home);
  });
  const library = await storytree.openProject(run);
  const { PLUGIN_FAMILIES } = await import("./verbs.js");
  const importVerb = PLUGIN_FAMILIES[0]!.verbs.find((each) => "name" in each.command && each.command.name === "import-plan")!;
  const words = { door: "command" as const, say: (step: { command?: string }) => `storytree ${step.command}` };
  const main = path.join(home, "factory");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=lane", "-c", "user.email=lane@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "pipe" }).toString().trim();
  const commit = (folder: string, address: string[], reads: string[]) => {
    const plugin = path.join(folder, "plugins", "voice");
    mkdirSync(plugin, { recursive: true });
    writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ name: "voice", storytree: { interface: PLUGIN_INTERFACE, plan: "./plan.json" } }));
    const contracts = (titles: string[]) => titles.map((title) => ({ title }));
    writeFileSync(path.join(plugin, "plan.json"), JSON.stringify({ story: { title: "Voice" }, capabilities: [{ title: "1 · The address", contracts: contracts(address) }, { title: "2 · The read tools", contracts: contracts(reads) }] }, null, 2));
    git(folder, "add", ".");
    git(folder, "commit", "-q", "-m", `${address.length} and ${reads.length}`);
    return git(folder, "rev-parse", "HEAD");
  };
  const publish = () => git(main, "update-ref", "refs/remotes/origin/main", "refs/heads/main");
  const lane = (folder = path.join(home, "lane-worktree")) => {
    git(main, "worktree", "add", "-q", "-b", "lane", folder, "main");
    return folder;
  };
  let claims: unknown[] = [];
  const importPlan = async (from?: string) => {
    const done = await importVerb.act({ plugin: "voice", ...(from === undefined ? {} : { from }) } as never, { folder: home, project: run, library, session: "lane", claims: async () => claims } as never, words);
    return { text: done.text, imported: (done.data as { imported: ImportedPluginPlan & { apart?: string[] } }).imported };
  };
  const tree = async () => (await library.projectTree()).stories.find(({ plugin }) => plugin === "voice")!;
  const titles = async () => (await tree()).capabilities.map(({ contracts }) => contracts.map(({ title }) => title).sort());
  const id = async (title: string) => (await tree()).capabilities.flatMap((capability) => [capability, ...capability.contracts]).find((record) => record.title === title)?.id ?? assert.fail(`nothing live is titled ${title}`);
  const holdReadTools = async () => {
    const capability = await id("2 · The read tools");
    claims = [{ session: "form-lane", capability, since: "2026-12-04T00:00:00.000Z", holder: "live" }];
    return capability;
  };

  mkdirSync(main);
  git(main, "init", "-q", "-b", "main");
  const importedMain = async (reads: string[]) => {
    commit(main, [A1], reads);
    publish();
    await importPlan(main);
  };
  return { home, main, git, commit, publish, lane, library, importPlan, importedMain, tree, titles, id, holdReadTools };
}

const sorted = (values: readonly string[] | undefined) => (values === undefined ? undefined : [...values].sort());

test("5.32 · `plugin import-plan` from a branch writes its own added contract though another session holds a capability where main's plan and the library differ, naming what it left apart; a branch's change to the held capability is still refused", async (t) => {
  const { main, commit, publish, lane, library, importPlan, importedMain, tree, titles, id, holdReadTools } = await factory(t);
  await importedMain([B1, B2]);
  commit(main, [A1], [B1_NEWEST, B2, B3]);
  publish();
  const branch = lane();
  commit(branch, [A1, A2], [B1_NEWEST, B2, B3]);
  const held = await holdReadTools();

  const done = await importPlan(branch);

  assert.match(done.text, new RegExp(`^Imported voice's plan into ${(await tree()).id}: 1 added, 0 edited, 0 retired, \\d+ kept, 2 apart\\n`));
  const said = done.text.slice(done.text.indexOf("\n"));
  for (const part of [await id(B1), B3, "main's own checkout", "whole plan"]) assert.ok(said.includes(part), `the reply names ${part}: ${done.text}`);
  assert.deepEqual(done.imported.added, [await id(A2)]);
  assert.deepEqual(sorted(done.imported.apart), sorted([await id(B1), B3]));
  assert.deepEqual(await titles(), [[A1, A2], [B1, B2]]);

  commit(branch, [A1, A2], [B1_NEWEST, `${B2} by word`, B3]);
  const before = await library.projectTree();
  const searched = await id(B2);
  await assert.rejects(importPlan(branch), (error: unknown) => {
    assert.ok(error instanceof VerbRefusal, String(error));
    for (const part of [searched, held, "form-lane"]) assert.ok(error.message.includes(part), `the refusal names ${part}: ${error.message}`);
    return true;
  });
  assert.deepEqual(await library.projectTree(), before, "nothing was written");
});

test("5.32 · after a merge commit lands the branch on origin/main, with other main commits and merges around it, an import from the branch's checkout still writes only the branch's own change", async (t) => {
  const { main, git, commit, publish, lane, importPlan, importedMain, titles, id, holdReadTools } = await factory(t);
  await importedMain([B1]);
  commit(main, [A1], [B1, B2]);
  publish();
  const branch = lane();
  commit(branch, [A1, A2], [B1, B2]);
  commit(main, [A1], [B1, B2, B3]);
  git(main, "merge", "-q", "--no-ff", "-m", "land lane", "lane");
  git(main, "checkout", "-q", "-b", "other");
  commit(main, [A1, A2], [B1, B2, B3, B4]);
  git(main, "checkout", "-q", "main");
  git(main, "merge", "-q", "--no-ff", "-m", "land other", "other");
  commit(main, [A1, A2], [B1, B2, B3, B4, B5]);
  publish();
  await holdReadTools();

  const done = await importPlan(branch);

  assert.match(done.text, /: 1 added, 0 edited, 0 retired, \d+ kept, 1 apart\n/);
  assert.deepEqual(done.imported.added, [await id(A2)]);
  assert.deepEqual(done.imported.apart, [B2]);
  assert.deepEqual(await titles(), [[A1, A2], [B1]]);
});

test("5.32 · a contract the branch added and imported, then dropped in a later commit, is retired by the next import, and a title it changed and then put back is put back", async (t) => {
  const { main, commit, publish, lane, importPlan, importedMain, titles, id, holdReadTools } = await factory(t);
  await importedMain([B1]);
  commit(main, [A1], [B1, B2]);
  publish();
  const branch = lane();
  await holdReadTools();
  const first = await id(A1);
  commit(branch, [`${A1} with its reason`, A2], [B1, B2]);
  const added = await importPlan(branch);
  assert.deepEqual(await titles(), [[`${A1} with its reason`, A2], [B1]]);
  assert.deepEqual(added.imported.apart, [B2]);
  const dropped = await id(A2);

  commit(branch, [A1], [B1, B2]);
  const done = await importPlan(branch);

  assert.match(done.text, /: 0 added, 1 edited, 1 retired, \d+ kept, 1 apart\n/);
  assert.deepEqual([done.imported.edited, done.imported.retired, done.imported.apart], [[first], [dropped], [B2]]);
  assert.deepEqual(await titles(), [[A1], [B1]]);
  assert.equal(await id(A1), first, "the contract keeps its id");
});

test("5.32 · after the branch merges a newer origin/main in, `plugin import-plan` without --from writes only the branch's own change, not what main changed", async (t) => {
  const { home, main, git, commit, publish, lane, importPlan, importedMain, titles, id, holdReadTools } = await factory(t);
  await importedMain([B1]);
  commit(main, [A1], [B1, B2]);
  publish();
  const branch = lane(path.join(home, "your-factory"));
  commit(branch, [A1, A2], [B1, B2]);
  commit(main, [A1], [B1_NEWEST, B2, B3]);
  publish();
  git(branch, "merge", "-q", "--no-ff", "-m", "main in", "origin/main");
  await holdReadTools();

  const done = await importPlan();

  assert.match(done.text, /: 1 added, 0 edited, 0 retired, \d+ kept, 3 apart\n/);
  assert.deepEqual(done.imported.added, [await id(A2)]);
  assert.deepEqual(sorted(done.imported.apart), sorted([await id(B1), B2, B3]));
  assert.deepEqual(await titles(), [[A1, A2], [B1]]);
});

test("5.33 · `plugin import-plan` from a checkout of main with a commit past origin/main imports the whole plan, where another branch at its own commit writes only that commit's change", async (t) => {
  const { main, git, commit, publish, lane, importPlan, importedMain, titles, id } = await factory(t);
  await importedMain([B1]);
  commit(main, [A1], [B1, B2]);
  publish();
  commit(main, [A1, A2], [B1, B2]);
  const branch = lane();
  const own = await importPlan(branch);
  assert.deepEqual(own.imported.apart, [B2], "on a branch the same commit is narrowed");
  git(main, "worktree", "remove", "--force", branch);
  commit(main, [A1, A2, A3], [B1, B2]);

  const done = await importPlan(main);

  assert.equal(done.imported.apart, undefined);
  assert.doesNotMatch(done.text, /apart/);
  assert.deepEqual(sorted(done.imported.added), sorted([await id(A3), await id(B2)]));
  assert.deepEqual(await titles(), [[A1, A2, A3], [B1, B2]]);
});

test("5.33 · `plugin import-plan` from a checkout at a commit of main's own first-parent line, detached or on a branch, a merge commit included, imports the whole plan of that commit", async (t) => {
  const { main, git, commit, publish, lane, importPlan, importedMain, titles, id } = await factory(t);
  await importedMain([B1]);
  const plain = commit(main, [A1], [B1, B2]);
  publish();
  const branch = lane();
  commit(branch, [A1, A2], [B1, B2]);
  git(main, "checkout", "-q", "-b", "other");
  commit(main, [A1], [B1, B2, B3]);
  git(main, "checkout", "-q", "main");
  git(main, "merge", "-q", "--no-ff", "-m", "land other", "other");
  const merge = git(main, "rev-parse", "HEAD");
  commit(main, [A1], [B1, B2, B3, B4]);
  publish();
  const own = await importPlan(branch);
  assert.deepEqual(own.imported.apart, [B2], "a branch with its own commit is narrowed");

  git(branch, "checkout", "-q", "--detach", plain);
  const detached = await importPlan(branch);
  assert.equal(detached.imported.apart, undefined);
  assert.doesNotMatch(detached.text, /apart/);
  assert.deepEqual(detached.imported.added, [await id(B2)]);

  git(branch, "checkout", "-q", "-b", "at-a-merge", merge);
  const atMerge = await importPlan(branch);
  assert.equal(atMerge.imported.apart, undefined);
  assert.doesNotMatch(atMerge.text, /apart/);
  assert.deepEqual(atMerge.imported.added, [await id(B3)]);
  assert.deepEqual(await titles(), [[A1, A2], [B1, B2, B3]]);
});

test("5.33 · `plugin import-plan` from a checkout with no origin/main imports the whole plan, where the same checkout with origin/main writes only the branch's own change", async (t) => {
  const { main, git, commit, publish, lane, importPlan, importedMain, titles, id } = await factory(t);
  await importedMain([B1]);
  commit(main, [A1], [B1, B2]);
  publish();
  const branch = lane();
  commit(branch, [A1, A2], [B1, B2]);
  const own = await importPlan(branch);
  assert.deepEqual(own.imported.apart, [B2], "with origin/main the branch is narrowed");
  git(main, "update-ref", "-d", "refs/remotes/origin/main");

  const done = await importPlan(branch);

  assert.equal(done.imported.apart, undefined);
  assert.doesNotMatch(done.text, /apart/);
  assert.deepEqual(done.imported.added, [await id(B2)]);
  assert.deepEqual(await titles(), [[A1, A2], [B1, B2]]);
});

test("5.33 · `plugin import-plan` from a checkout at origin/main's tip itself, on another branch or detached, imports the whole plan", async (t) => {
  const { main, git, commit, publish, lane, importPlan, importedMain, titles, id } = await factory(t);
  await importedMain([B1]);
  commit(main, [A1], [B1, B2]);
  publish();
  const branch = lane();
  const named = await importPlan(branch);
  assert.equal(named.imported.apart, undefined);
  assert.doesNotMatch(named.text, /apart/);
  assert.deepEqual(named.imported.added, [await id(B2)]);

  commit(main, [A1], [B1, B2, B3]);
  publish();
  git(branch, "checkout", "-q", "--detach", "refs/remotes/origin/main");
  const detached = await importPlan(branch);
  assert.equal(detached.imported.apart, undefined);
  assert.doesNotMatch(detached.text, /apart/);
  assert.deepEqual(detached.imported.added, [await id(B3)]);
  assert.deepEqual(await titles(), [[A1], [B1, B2, B3]]);
});

test("5.32 · a branch that added the plugin's plan file, its base holding none, writes what its file holds and what a later commit of it changed and dropped, once the story exists", async (t) => {
  const { home, main, git, commit, publish, lane, importPlan, titles, id } = await factory(t);
  writeFileSync(path.join(main, "README.md"), "the factory\n");
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "no plan yet");
  publish();
  const draft = path.join(home, "draft");
  const plugin = path.join(draft, "plugins", "voice");
  mkdirSync(plugin, { recursive: true });
  writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ name: "voice", storytree: { interface: PLUGIN_INTERFACE, plan: "./plan.json" } }));
  writeFileSync(path.join(plugin, "plan.json"), JSON.stringify({ story: { title: "Voice" }, capabilities: [{ title: "1 · The address", contracts: [{ title: A1 }, { title: A3 }] }, { title: "2 · The read tools", contracts: [{ title: B1 }] }] }));
  await importPlan(draft);
  const [first, dropped] = [await id(A1), await id(A3)];
  const branch = lane();
  commit(branch, [A1, A3], [B1, B2]);
  commit(branch, [`${A1} with its reason`], [B1, B2]);

  const done = await importPlan(branch);

  assert.match(done.text, /: 1 added, 1 edited, 1 retired, \d+ kept\.$/);
  assert.deepEqual([done.imported.added, done.imported.edited, done.imported.retired], [[await id(B2)], [first], [dropped]]);
  assert.deepEqual(done.imported.apart, []);
  assert.deepEqual(await titles(), [[`${A1} with its reason`], [B1, B2]]);
});

test("5.32 · a branch commit holding a plan.json that is not JSON, fixed by a later commit, leaves the import writing the branch's own change and leaving an untouched difference apart", async (t) => {
  const { main, git, commit, publish, lane, importPlan, importedMain, titles, id } = await factory(t);
  await importedMain([B1]);
  commit(main, [A1], [B1, B2]);
  publish();
  const branch = lane();
  writeFileSync(path.join(branch, "plugins", "voice", "plan.json"), "{ not json");
  git(branch, "commit", "-q", "-am", "a broken plan");
  commit(branch, [A1, A2], [B1, B2]);

  const done = await importPlan(branch);

  assert.match(done.text, /: 1 added, 0 edited, 0 retired, \d+ kept, 1 apart\n/);
  assert.deepEqual(done.imported.added, [await id(A2)]);
  assert.deepEqual(done.imported.apart, [B2]);
  assert.deepEqual(await titles(), [[A1, A2], [B1]]);
});
