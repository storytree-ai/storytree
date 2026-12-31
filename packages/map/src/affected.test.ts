import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import type { AnnotatedTree, HealthWorkItem, worklistWithHealth } from "./code-survey/plan-health.js";
import { changedOnMain, focusProject, healthWorklistAt, mapCommand } from "./read.js";
import { mapTools } from "./tools.js";

async function repository(t: TestContext) {
  const folder = await mkdtemp(path.join(tmpdir(), "map-affected-"));
  t.after(() => removeTemp(folder));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true }).trim();
  const write = async (name: string, text: string) => { await mkdir(path.dirname(path.join(folder, name)), { recursive: true }); await writeFile(path.join(folder, name), text); };
  const health = { reported: { state: "not-checked" }, verified: { state: "passing" } };
  const names = ["core", "importer", "downstream", "unrelated"];
  const plan = { arcs: [], stories: [{ id: "shop", title: "Shop", health, capabilities: names.map((name, i) => ({ id: name, title: `${i + 1} · ${name}`, health, dependsOn: name === "downstream" ? ["importer"] : [], contracts: [{ id: `${name}-promise`, title: `${i + 1}.1 ${name} works`, health }] })) }] } as unknown as AnnotatedTree;
  await write("packages/shop/package.json", '{"name":"@example/shop"}');
  for (const [i, name] of names.entries()) {
    await write(`packages/shop/src/${name}.ts`, name === "importer" ? 'import { core } from "./core.js";\nexport const importer = core;\n' : `export const ${name} = 1;\n`);
    await write(`packages/shop/src/${name}.test.ts`, `import { ${name} } from "./${name}.js";\ntest("${i + 1}.1 ${name} works", () => ${name});\n`);
  }
  git("init"); git("add", ".");
  const commit = (message: string) => git("-c", "user.name=Map test", "-c", "user.email=map@example.test", "-c", "commit.gpgsign=false", "commit", "-m", message);
  commit("baseline");
  const base = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/main", base);
  let reads = 0;
  const library = { projectTree: async () => { reads++; return plan; } };
  return { folder, git, write, commit, base, library, reads: () => reads };
}

test("4.1 working changes reach reverse importers, owners, promises and dependents while counts stay bounded", async t => {
  const repo = await repository(t);
  await repo.write("packages/shop/src/core.ts", "export const core = 2;\n");
  await repo.write("packages/shop/src/unclaimed.ts", "export const unclaimed = 1;\n");
  await repo.write("notes/new file.md", "An unsurveyed change.\n");
  const options = { select: "diff:origin/main", mode: "show" as const };
  const shown = await focusProject(repo.library, path.join(repo.folder, "packages/shop/src"), options);
  assert.equal(repo.reads(), 1, "both code readings use one current plan");
  const ids = shown.rows!.map(row => row.id);
  for (const id of ["core", "core-promise", "importer", "importer-promise", "downstream", "downstream-promise", "file:packages/shop/src/importer.ts", "test:packages/shop/src/downstream.test.ts"]) assert.ok(ids.includes(id), id);
  assert.ok(!ids.includes("unrelated"));
  assert.ok(!shown.rows!.some(row => row.kind === "story"));
  assert.equal(shown.rows!.find(row => row.id === "file:notes/new file.md")?.unresolved !== undefined, true);
  assert.equal(shown.rows!.find(row => row.id === "file:packages/shop/src/unclaimed.ts")?.unresolved !== undefined, true);
  assert.deepEqual(shown.selected, ["diff:origin/main"]);
  assert.equal(shown.diff?.changedPaths, 3);
  assert.equal(shown.diff?.unresolved, 2);
  assert.equal(shown.diff?.statuses.untracked, 2);
  assert.equal(shown.rows!.find(row => row.id === "core")?.snapshot, "both");
  for (const mode of ["counts", "dry_run"] as const) {
    const answer = await focusProject(repo.library, repo.folder, { ...options, mode });
    assert.equal(answer.rows, undefined);
    assert.equal(answer.rowCount, shown.rowCount);
    assert.equal(answer.estimatedTokens, shown.estimatedTokens);
  }
  const filtered = await focusProject(repo.library, repo.folder, { ...options, kind: ["capability"] });
  assert.deepEqual(filtered.rows!.map(row => row.id).sort(), ["core", "downstream", "importer"]);
  const shallow = await focusProject(repo.library, repo.folder, { ...options, down: 1 });
  assert.ok(shallow.rows!.some(row => row.id === "core"));
  assert.ok(!shallow.rows!.some(row => row.id === "importer"));
  const upstream = await focusProject(repo.library, repo.folder, { ...options, up: 1 });
  assert.ok(!upstream.rows!.some(row => row.id === "file:packages/shop/src/importer.ts"));
  assert.ok(upstream.rows!.some(row => row.id === "shop"), "explicit up follows ordinary dependency edges, including the containing story");
  assert.match(await mapCommand(repo.library, repo.folder, options), /untracked.*unresolved|unresolved.*untracked/);
});

test("4.1 historical ranges retain deleted and renamed proof, ignore dirty state, and reject bad refs", async t => {
  const repo = await repository(t);
  await rename(path.join(repo.folder, "packages/shop/src/core.ts"), path.join(repo.folder, "packages/shop/src/moved.ts"));
  await rm(path.join(repo.folder, "packages/shop/src/importer.test.ts"));
  repo.git("add", "-A"); repo.commit("rename and remove proof");
  const target = repo.git("rev-parse", "HEAD");
  await repo.write("packages/shop/src/unrelated.ts", "export const unrelated = 99;\n");
  await repo.write("not part of history.md", "dirty\n");
  for (const delimiter of ["..", "..."]) {
    const answer = await focusProject(repo.library, repo.folder, { select: `diff:${repo.base}${delimiter}${target}`, mode: "show" });
    assert.equal(answer.diff?.renames, 1);
    assert.equal(answer.diff?.changedPaths, 3);
    assert.ok(answer.rows!.some(row => row.id === "importer-promise"));
    assert.ok(!answer.rows!.some(row => row.id.includes("unrelated") || row.path === "not part of history.md"));
    assert.deepEqual(answer.rows!.find(row => row.path === "packages/shop/src/core.ts")?.changes, ["renamed-from"]);
    assert.equal(answer.rows!.find(row => row.path === "packages/shop/src/core.ts")?.snapshot, "base");
    assert.deepEqual(answer.rows!.find(row => row.path === "packages/shop/src/moved.ts")?.changes, ["renamed-to"]);
    assert.equal(answer.rows!.find(row => row.path === "packages/shop/src/moved.ts")?.snapshot, "target");
    assert.deepEqual(answer.rows!.find(row => row.path === "packages/shop/src/importer.test.ts")?.changes, ["deleted"]);
  }
  await assert.rejects(focusProject(repo.library, repo.folder, { select: "diff:no-such-ref" }), /ref|revision/i);
  const worktree = path.join(repo.folder, "linked");
  repo.git("worktree", "add", "--detach", worktree, "HEAD");
  await writeFile(path.join(worktree, "linked note.md"), "new\n");
  const linked = await focusProject(repo.library, path.join(worktree, "packages/shop"), { select: "diff:HEAD", mode: "show" });
  assert.deepEqual(linked.rows!.map(row => row.path), ["linked note.md"]);
});

test("4.1 a range of hundreds of thousands of dots is refused without stalling, and a range missing a ref on one side is refused", async t => {
  const repo = await repository(t);
  await t.test("4.1 the dots range is refused within the stall bound", { timeout: 20_000 }, async () => {
    await assert.rejects(focusProject(repo.library, repo.folder, { select: `diff:a${"..".repeat(200_000)}\n` }), /needs both refs/);
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  for (const range of ["main..", "..main"]) await assert.rejects(focusProject(repo.library, repo.folder, { select: `diff:${range}` }), /needs both refs/);
});

test("4.1 unsurveyed paths share the show ceiling and do not expand counts metadata", async t => {
  const repo = await repository(t);
  await Promise.all(Array.from({ length: 205 }, (_, i) => repo.write(`notes/${i}.md`, "new\n")));
  const answer = await focusProject(repo.library, repo.folder, { select: "diff:", mode: "show" });
  assert.equal(answer.refused, true);
  assert.equal(answer.rows, undefined);
  assert.equal(answer.rowCount, 205);
  assert.equal(answer.diff?.unresolved, 205);
  assert.deepEqual(answer.selected, ["diff:origin/main"]);
  assert.ok(JSON.stringify(answer).length < 2000, "counts metadata does not list every changed path");
});

test("4.1 diverged refs distinguish two-dot endpoints from merge-base and current-worktree comparisons", async t => {
  const repo = await repository(t);
  repo.git("checkout", "-b", "side");
  await repo.write("packages/shop/src/unrelated.ts", "export const unrelated = 7;\n");
  repo.git("add", "-A"); repo.commit("side changes unrelated");
  repo.git("checkout", "--detach", repo.base);
  await repo.write("packages/shop/src/core.ts", "export const core = 7;\n");
  repo.git("add", "-A"); repo.commit("head changes core");
  await repo.write("dirty.md", "working only\n");
  const endpoints = await focusProject(repo.library, repo.folder, { select: "diff:side..HEAD", mode: "show" });
  assert.ok(endpoints.rows!.some(row => row.id === "unrelated"));
  assert.equal(endpoints.diff?.changedPaths, 2);
  const branch = await focusProject(repo.library, repo.folder, { select: "diff:side...HEAD", mode: "show" });
  assert.equal(branch.diff?.base, repo.base);
  assert.equal(branch.diff?.changedPaths, 1);
  assert.ok(!branch.rows!.some(row => row.id === "unrelated" || row.path === "dirty.md"));
  const current = await focusProject(repo.library, repo.folder, { select: "diff:side", mode: "show" });
  assert.equal(current.diff?.base, repo.base);
  assert.equal(current.diff?.changedPaths, 2);
  assert.ok(current.rows!.some(row => row.path === "dirty.md"));
});

test("4.4 with no range given in a repository with no origin/main, the branch is read against its local default branch", async t => {
  const repo = await repository(t);
  repo.git("update-ref", "-d", "refs/remotes/origin/main");
  repo.git("branch", "-M", "trunk");
  repo.git("config", "init.defaultBranch", "trunk");
  repo.git("checkout", "-q", "-b", "feature");
  await repo.write("packages/shop/src/core.ts", "export const core = 2;\n");
  repo.git("add", ".");
  repo.commit("change core");
  const answer = await focusProject(repo.library, repo.folder, { select: "diff:", mode: "show" });
  assert.equal(answer.diff?.range, "trunk");
  assert.equal(answer.diff?.base, repo.base);
  assert.equal(answer.diff?.changedPaths, 1, "the branch's commit is the change");
  assert.ok(answer.rows!.some(row => row.id === "core-promise"));
});

test("4.2 each story whose package origin/main changed within the time asked has its newest such commit and when; the rest are absent, and with no origin/main there are none", async t => {
  const repo = await repository(t);
  const at = (when: Date, message: string) => execFileSync("git", ["-c", "user.name=Map test", "-c", "user.email=map@example.test", "-c", "commit.gpgsign=false", "commit", "-m", message], { cwd: repo.folder, env: { ...process.env, GIT_COMMITTER_DATE: when.toISOString(), GIT_AUTHOR_DATE: when.toISOString() }, stdio: "ignore" });
  const now = new Date();
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60 * 1000);
  await repo.write("packages/pantry/src/shelf.ts", "export const shelf = 1;\n");
  repo.git("add", "-A"); at(ago(3 * 24 * 60), "pantry, long ago");
  await repo.write("packages/shop/src/core.ts", "export const core = 2;\n");
  repo.git("add", "-A"); at(ago(50), "shop, earlier");
  const shop = repo.git("rev-parse", "HEAD");
  await repo.write("packages/till/src/drawer.ts", "export const drawer = 1;\n");
  repo.git("add", "-A"); at(ago(20), "till");
  const till = repo.git("rev-parse", "HEAD");
  await repo.write("notes/readme.md", "notes\n");
  repo.git("add", "-A"); at(ago(10), "no package");
  repo.git("update-ref", "refs/remotes/origin/main", "HEAD");
  await repo.write("packages/pantry/src/shelf.ts", "export const shelf = 2;\n");
  repo.git("add", "-A"); at(ago(5), "pantry, on this branch only");
  const stories = [{ id: "shop", title: "Shop" }, { id: "till", title: "The till" }, { id: "pantry", title: "Pantry" }];

  const changed = await changedOnMain(stories, repo.folder, { within: 24 * 60 * 60 * 1000, now });
  assert.deepEqual([...changed.keys()].sort(), ["shop", "till"], "a story its package's commits on main left untouched in the time, or touched only off main, is absent");
  assert.equal(changed.get("shop")!.commit, shop);
  assert.equal(Date.parse(changed.get("shop")!.at), Math.floor(ago(50).getTime() / 1000) * 1000);
  assert.equal(changed.get("till")!.commit, till);
  assert.deepEqual([...(await changedOnMain(stories, repo.folder, { within: 30 * 60 * 1000, now })).keys()], ["till"], "only commits within the time asked count");

  repo.git("update-ref", "-d", "refs/remotes/origin/main");
  assert.equal((await changedOnMain(stories, repo.folder, { within: 24 * 60 * 60 * 1000, now })).size, 0, "no origin/main: none");
});

test("4.3 the health worklist read at a checkout names to the library each contract carrying \"no test names it\" that a numbered test in its story's package on fetched origin/main names, with main's commit; a test only off main names nothing, and with no origin/main none is named", async t => {
  const folder = await mkdtemp(path.join(tmpdir(), "map-named-"));
  t.after(() => removeTemp(folder));
  const checkout = path.join(folder, "checkout");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true }).trim();
  const write = async (name: string, text: string) => { await mkdir(path.dirname(path.join(checkout, name)), { recursive: true }); await writeFile(path.join(checkout, name), text); };
  const commit = (message: string) => git(checkout, "-c", "user.name=Map test", "-c", "user.email=map@example.test", "-c", "commit.gpgsign=false", "commit", "-m", message);
  await write("packages/shop/package.json", '{"name":"@example/shop"}');
  await write("packages/shop/src/cart.ts", "export const cart = 1;\n");
  await write("packages/shop/src/cart.test.ts", 'import { cart } from "./cart.js";\ntest("1.1 · adds an item", () => cart);\n');
  await mkdir(checkout, { recursive: true });
  git(checkout, "init", "-b", "main"); git(checkout, "add", "."); commit("cart on main");
  const origin = path.join(folder, "origin.git");
  git(folder, "init", "--bare", origin);
  git(checkout, "remote", "add", "origin", origin);
  git(checkout, "push", "-q", "origin", "main");
  const main = git(checkout, "rev-parse", "HEAD");
  await write("packages/shop/src/cart.test.ts", 'import { cart } from "./cart.js";\ntest("1.1 · adds an item", () => cart);\ntest("1.2 · removes an item", () => cart);\n');
  git(checkout, "add", "."); commit("1.2 on this branch only");
  const health = { reported: { state: "not-checked" }, verified: { state: "not-checked" } };
  const contract = (id: string, title: string) => ({ id, title, health });
  const plan = { arcs: [], stories: [{ id: "shop", title: "Shop", health, capabilities: [
    { id: "cart", title: "1 · Cart", health, dependsOn: [], contracts: [contract("adds", "1.1 · Adds an item"), contract("removes", "1.2 · Removes an item")] },
    { id: "till", title: "2 · Till", health, dependsOn: [], contracts: [contract("pays", "2.1 · Takes payment")] },
  ] }] } as unknown as AnnotatedTree;
  const asked: Parameters<typeof worklistWithHealth>[1][] = [];
  const item = (capability: string, contracts: string[]) => ({ capability, title: capability, story: "shop", status: "untested", since: "", why: { reason: "no test names it", mover: "agent", contracts } }) as HealthWorkItem;
  const library = {
    projectTree: async () => plan,
    healthWorklist: async (options?: Parameters<typeof worklistWithHealth>[1]) => { asked.push(options); return [item("cart", ["adds", "removes"]), item("till", ["pays"])]; },
  };

  await healthWorklistAt(library, checkout);
  const named = asked.at(-1)?.named;
  assert.deepEqual(named?.contracts, ["adds"], "1.1's test is on main; 1.2's only on this branch, and 2.1 has none");
  assert.equal(named?.commit, main, "main's commit");
  assert.equal(Date.parse(named!.at), Date.parse(git(checkout, "log", "-1", "--format=%cI", main)));

  asked.length = 0;
  git(checkout, "remote", "remove", "origin");
  git(checkout, "update-ref", "-d", "refs/remotes/origin/main");
  await healthWorklistAt(library, checkout);
  assert.ok(asked.every(options => options?.named === undefined), "no origin/main: nothing named");
});

test("4.5 the health worklist read at a checkout with a factory folder gives the library, for each story a plugin owns, the newest commit on the factory's fetched origin/main that changed plugins/<plugin>/, with its time and the plugin's name; with no factory folder, no such plugin folder or no origin/main there, that story has none", async t => {
  const repo = await repository(t);
  const factory = await mkdtemp(path.join(tmpdir(), "map-factory-"));
  t.after(() => removeTemp(factory));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: factory, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true }).trim();
  const write = async (name: string, text: string) => { await mkdir(path.dirname(path.join(factory, name)), { recursive: true }); await writeFile(path.join(factory, name), text); };
  const at = (when: Date, message: string) => execFileSync("git", ["-c", "user.name=Map test", "-c", "user.email=map@example.test", "-c", "commit.gpgsign=false", "commit", "-m", message], { cwd: factory, env: { ...process.env, GIT_COMMITTER_DATE: when.toISOString(), GIT_AUTHOR_DATE: when.toISOString() }, stdio: "ignore" });
  const now = Date.now();
  const daysAgo = (days: number) => new Date(now - days * 24 * 60 * 60 * 1000);
  git("init");
  await write("plugins/micks-dev-loop/index.mjs", "export const loop = 1;\n");
  git("add", "-A"); at(daysAgo(9), "loop, first");
  await write("plugins/micks-dev-loop/index.mjs", "export const loop = 2;\n");
  git("add", "-A"); at(daysAgo(3), "loop, newest on main");
  const loop = git("rev-parse", "HEAD");
  await write("plugins/micks-dev-loop-extra/index.mjs", "export const extra = 1;\n");
  await write("plugins/other/index.mjs", "export const other = 1;\n");
  git("add", "-A"); at(daysAgo(1), "a plugin no story owns, and a folder whose name only starts with the plugin's");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  await write("plugins/micks-dev-loop/index.mjs", "export const loop = 3;\n");
  git("add", "-A"); at(daysAgo(0), "loop, off main");

  const health = { reported: { state: "not-checked" }, verified: { state: "passing" } };
  const plan = { arcs: [], stories: [
    { id: "loop", title: "Mick's dev loop", plugin: "micks-dev-loop", health, capabilities: [] },
    { id: "missing", title: "A plugin with no folder", plugin: "never-made", health, capabilities: [] },
    { id: "shop", title: "Shop", health, capabilities: [] },
  ] } as unknown as AnnotatedTree;
  const asked: Parameters<typeof worklistWithHealth>[1][] = [];
  const library = {
    projectTree: async () => plan,
    healthWorklist: async (options?: Parameters<typeof worklistWithHealth>[1]) => { asked.push(options); return []; },
  };
  const plugins = () => asked.at(-1)?.plugins as ReadonlyMap<string, { plugin: string; commit: string; at: string }> | undefined;

  await healthWorklistAt(library, repo.folder, () => factory);
  assert.deepEqual([...(plugins()?.keys() ?? [])], ["loop"], "only the story whose plugin's folder main changed; a plugin with no folder and a story no plugin owns have none");
  const read = plugins()!.get("loop")!;
  assert.equal(read.plugin, "micks-dev-loop");
  assert.equal(read.commit, loop, "the newest commit on origin/main that changed its folder, not a later one off main or one in another folder");
  assert.equal(Date.parse(read.at), Math.floor(daysAgo(3).getTime() / 1000) * 1000);

  asked.length = 0;
  await healthWorklistAt(library, repo.folder);
  assert.ok(asked.length > 0 && asked.every(options => (options?.plugins?.size ?? 0) === 0), "no factory folder: none");

  asked.length = 0;
  git("update-ref", "-d", "refs/remotes/origin/main");
  await healthWorklistAt(library, repo.folder, () => factory);
  assert.ok(asked.length > 0 && asked.every(options => (options?.plugins?.size ?? 0) === 0), "no origin/main in the factory: none");
});

test("4.7 · a commit on fetched origin/main that changes a file under factory/plugins/<plugin>/ reads as a change to that plugin's story, and one under factory/plugins/ of a longer name or of no plugin story does not", async t => {
  const repo = await repository(t);
  const now = new Date();
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60 * 1000);
  const at = (when: Date, message: string) => execFileSync("git", ["-c", "user.name=Map test", "-c", "user.email=map@example.test", "-c", "commit.gpgsign=false", "commit", "-m", message], { cwd: repo.folder, env: { ...process.env, GIT_COMMITTER_DATE: when.toISOString(), GIT_AUTHOR_DATE: when.toISOString() }, stdio: "ignore" });
  await repo.write("factory/plugins/voice/src/listen.ts", "export const listen = 1;\n");
  repo.git("add", "-A"); at(ago(50), "voice");
  const voice = repo.git("rev-parse", "HEAD");
  await repo.write("factory/plugins/voicemail/src/take.ts", "export const take = 1;\n");
  await repo.write("factory/plugins/pantry/src/shelf.ts", "export const shelf = 1;\n");
  repo.git("add", "-A"); at(ago(10), "other folders under factory/plugins");
  repo.git("update-ref", "refs/remotes/origin/main", "HEAD");
  const stories = [{ id: "voice", title: "Talk to storytree by voice", plugin: "voice" }, { id: "pantry", title: "Pantry" }];

  const changed = await changedOnMain(stories, repo.folder, { within: 24 * 60 * 60 * 1000, now });
  assert.deepEqual([...changed], [["voice", { commit: voice, at: new Date(Math.floor(ago(50).getTime() / 1000) * 1000).toISOString() }]]);
});

test("4.6 · the health worklist reads each plugin's latest main commit from the factory folder given for that plugin, a checkout's own factory/ within its repository for one and another repository for another, through healthWorklistAt and the health_worklist tool", async t => {
  const repo = await repository(t);
  const computer = await mkdtemp(path.join(tmpdir(), "map-computer-factory-"));
  t.after(() => removeTemp(computer));
  const now = Date.now();
  const daysAgo = (days: number) => new Date(now - days * 24 * 60 * 60 * 1000);
  const seconds = (when: Date) => new Date(Math.floor(when.getTime() / 1000) * 1000).toISOString();
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true }).trim();
  const commit = async (cwd: string, file: string, text: string, days: number) => {
    await mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
    await writeFile(path.join(cwd, file), text);
    git(cwd, "add", "-A");
    execFileSync("git", ["-c", "user.name=Map test", "-c", "user.email=map@example.test", "-c", "commit.gpgsign=false", "commit", "-m", file], { cwd, env: { ...process.env, GIT_COMMITTER_DATE: daysAgo(days).toISOString(), GIT_AUTHOR_DATE: daysAgo(days).toISOString() }, stdio: "ignore" });
    return git(cwd, "rev-parse", "HEAD");
  };
  const inside = await commit(repo.folder, "factory/plugins/inside/index.mjs", "export const inside = 1;\n", 5);
  await commit(repo.folder, "plugins/inside/index.mjs", "export const elsewhere = 1;\n", 2);
  git(repo.folder, "update-ref", "refs/remotes/origin/main", "HEAD");
  await commit(repo.folder, "factory/plugins/inside/index.mjs", "export const inside = 2;\n", 0);
  git(computer, "init");
  const outside = await commit(computer, "plugins/outside/index.mjs", "export const outside = 1;\n", 4);
  await commit(computer, "plugins/inside/index.mjs", "export const stale = 1;\n", 1);
  git(computer, "update-ref", "refs/remotes/origin/main", "HEAD");

  const health = { reported: { state: "not-checked" }, verified: { state: "passing" } };
  const plan = { arcs: [], stories: ["inside", "outside", "unheld"].map(name => ({ id: name, title: name, plugin: name, health, capabilities: [] })) } as unknown as AnnotatedTree;
  const asked: Parameters<typeof worklistWithHealth>[1][] = [];
  const library = {
    projectTree: async () => plan,
    healthWorklist: async (options?: Parameters<typeof worklistWithHealth>[1]) => { asked.push(options); return []; },
  };
  const factories: Record<string, string> = { inside: path.join(repo.folder, "factory"), outside: computer };
  const factoryOf = (plugin: string) => factories[plugin];
  const expected = [["inside", { plugin: "inside", commit: inside, at: seconds(daysAgo(5)) }], ["outside", { plugin: "outside", commit: outside, at: seconds(daysAgo(4)) }]];

  await healthWorklistAt(library, repo.folder, factoryOf);
  assert.deepEqual([...asked.at(-1)?.plugins ?? []], expected);

  asked.length = 0;
  let tool: ((args: never, call: never) => Promise<unknown>) | undefined;
  mapTools({ imports: async () => [], heldBack: () => undefined, factory: factoryOf }).registerTools!((name, _description, _input, act) => {
    if (name === "health_worklist") tool = act as typeof tool;
  });
  await tool!({} as never, { library, folder: repo.folder } as never);
  assert.deepEqual([...asked.at(-1)?.plugins ?? []], expected, "the health_worklist tool reads the same folders");
});


test("4.8 · a diff selection reads a plugin story's files under factory/plugins/<plugin>/ in both code readings, so one deleted or renamed there is placed by the base reading", async t => {
  const repo = await repository(t);
  const at = (file: string) => `factory/plugins/voice/${file}`;
  await repo.write(at("package.json"), JSON.stringify({ name: "@x/voice", exports: { "./hush": "./src/hush.ts" } }));
  await repo.write(at("survey-coverage.json"), JSON.stringify({ "src/loud.ts": { "2": 1 } }));
  await repo.write(at("src/listen.ts"), "export const listen = 1;\n");
  await repo.write(at("src/listen.test.ts"), 'import { listen } from "./listen.js";\ntest("1.1 listens", () => listen);\n');
  await repo.write(at("src/hush.ts"), "export const hush = 1;\n");
  await repo.write(at("src/hush.test.ts"), 'import { hush } from "@x/voice/hush";\ntest("2.1 hushes", () => hush);\n');
  await repo.write(at("src/loud.ts"), "export const loud = 1;\n");
  await repo.write(at("src/tune.ts"), "export const tune = 1;\n");
  await repo.write(at("src/tune.test.ts"), 'import { tune } from "./tune.js";\ntest("3.1 tunes", () => tune);\n');
  repo.git("add", "-A"); repo.commit("voice");
  const base = repo.git("rev-parse", "HEAD");
  await repo.write(at("src/listen.ts"), "export const listen = 2;\n");
  repo.git("rm", "-q", at("src/hush.ts"), at("src/hush.test.ts"), at("src/loud.ts"));
  repo.git("mv", at("src/tune.ts"), at("src/pitch.ts"));
  await repo.write(at("src/tune.test.ts"), 'import { tune } from "./pitch.js";\ntest("3.1 tunes", () => tune);\n');
  repo.git("add", "-A"); repo.commit("voice, reshaped");

  const health = { reported: { state: "not-checked" }, verified: { state: "passing" } };
  const plan = { arcs: [], stories: [{ id: "voice", title: "Talk to storytree by voice", plugin: "voice", health, capabilities: ["listening", "hushing", "tuning"].map((id, i) => ({ id, title: `${i + 1} · ${id}`, health, dependsOn: [], contracts: [{ id: `${id}-proof`, title: `${i + 1}.1 ${id} works`, health }] })) }] } as unknown as AnnotatedTree;
  const answer = await focusProject({ projectTree: async () => plan }, repo.folder, { select: `diff:${base}..HEAD`, mode: "show" });

  const changed = (answer.rows ?? []).filter(row => row.id.includes("factory/plugins/")).map(row => [row.id, row.snapshot, row.unresolved]).sort();
  assert.deepEqual(changed, [
    [`file:${at("src/hush.ts")}`, "base", undefined],
    [`file:${at("src/listen.ts")}`, "both", undefined],
    [`file:${at("src/loud.ts")}`, "base", undefined],
    [`file:${at("src/pitch.ts")}`, "target", undefined],
    [`file:${at("src/tune.ts")}`, "base", undefined],
    [`test:${at("src/hush.test.ts")}`, "base", undefined],
    [`test:${at("src/listen.test.ts")}`, "both", undefined],
    [`test:${at("src/tune.test.ts")}`, "both", undefined],
  ]);
  assert.equal(answer.diff?.unresolved, 0);
  assert.deepEqual((answer.rows ?? []).filter(row => row.kind === "capability").map(row => row.id).sort(), ["hushing", "listening", "tuning"]);
});
