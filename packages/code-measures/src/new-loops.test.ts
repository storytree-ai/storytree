import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { newLoopsAt, newLoopsOf } from "./new-loops.js";
import { at, edges, flat } from "./testing/tree-score-fixtures.js";
import { planTreeOf, type Tree } from "./tree.js";
import type { Import } from "./tree-structure.js";

interface Side { readonly tree: Tree; readonly imports: Import[] }
interface Named { readonly id: string; readonly title: string }
interface Cut { readonly from: string; readonly to: string; readonly planned: boolean | null; readonly imports: readonly { readonly from: string; readonly to: string }[] }
interface NewLoop { readonly members: readonly string[]; readonly parent: string | null; readonly cut: readonly Cut[] }
type Plan = Parameters<typeof newLoopsAt>[0]["before"];

const byText = (a: string, b: string) => a.localeCompare(b);

const ordered = (loops: readonly NewLoop[]) => loops
  .map(({ members, parent, cut }) => ({
    members: [...members].sort(byText),
    parent,
    cut: cut
      .map(({ from, to, planned, imports }) => ({ from, to, planned, imports: imports.map((one) => ({ from: one.from, to: one.to })).sort((a, b) => byText(a.from, b.from) || byText(a.to, b.to)) }))
      .sort((a, b) => byText(a.from, b.from) || byText(a.to, b.to)),
  }))
  .sort((a, b) => byText(a.members.join(), b.members.join()));

const shapes = (loops: readonly NewLoop[]) => ordered(loops).map(({ parent, members }) => ({ parent, members }));

const OWNED = { A: ["a.ts"], B: ["b.ts"], C: ["c.ts"], D: ["d.ts"] };
const side = (pairs: readonly (readonly [string, string])[], tree: Tree = flat(OWNED)): Side => ({ tree, imports: edges(pairs) });

const UNDER_P: Tree = { ...flat({ P: [], ...OWNED }), nodes: [{ id: "P", title: "P" }, { id: "A", title: "A", parent: "P" }, { id: "B", title: "B", parent: "P" }, { id: "C", title: "C" }, { id: "D", title: "D" }] };

const AB = [["a.ts", "b.ts"], ["b.ts", "a.ts"]] as const;
const CD = [["c.ts", "d.ts"], ["d.ts", "c.ts"]] as const;

test("5.22 · a loop with the same members as one before, one that only lost members, and one whose siblings moved together under another parent are not new", async () => {
  assert.deepEqual(newLoopsOf(side(AB), side(AB)), [], "the same members");
  assert.deepEqual(newLoopsOf(side([["a.ts", "b.ts"], ["b.ts", "c.ts"], ["c.ts", "a.ts"]]), side(AB)), [], "C left the loop, though B now imports A, which it did not before");
  assert.deepEqual(newLoopsOf(side(AB), side(AB, UNDER_P)), [], "A and B both moved under P");
});

test("5.22 · a loop that gained a member, one that joins two loops, one beside a standing loop, one under a parent, and one in a story with no source before are new", async () => {
  assert.deepEqual(shapes(newLoopsOf(side(AB), side([...AB, ["b.ts", "c.ts"], ["c.ts", "a.ts"]]))), [{ parent: null, members: ["A", "B", "C"] }], "gained a member");
  assert.deepEqual(shapes(newLoopsOf(side([...AB, ...CD]), side([...AB, ...CD, ["b.ts", "c.ts"], ["d.ts", "a.ts"]]))), [{ parent: null, members: ["A", "B", "C", "D"] }], "joins two loops");
  assert.deepEqual(shapes(newLoopsOf(side(AB), side([...AB, ...CD]))), [{ parent: null, members: ["C", "D"] }], "only the loop main lacks");
  assert.deepEqual(shapes(newLoopsOf(side([["a.ts", "b.ts"]], UNDER_P), side(AB, UNDER_P))), [{ parent: "P", members: ["A", "B"] }], "under a parent");
  assert.deepEqual(shapes(newLoopsOf({ tree: { ...flat(OWNED), ownerOf: {} }, imports: [] }, side(AB))), [{ parent: null, members: ["A", "B"] }], "no source before");
});

function planned(dependsOn: Readonly<Record<string, readonly string[]>>): Tree {
  const capabilities = ["A", "B", "B1", "C"].map((id) => ({ id, title: id, dependsOn: dependsOn[id] ?? [], ...(id === "B1" ? { parent: "B" } : {}) }));
  const files = [["a.ts", "A"], ["a2.ts", "A"], ["b.ts", "B"], ["b1.ts", "B1"], ["c.ts", "C"]].map(([file, capability]) => ({ path: at(file!), capability: capability! }));
  return planTreeOf(capabilities, files);
}

const ring = (added: Parameters<typeof side>[0], standing: Parameters<typeof side>[0], tree: Tree) => ({ before: side(standing, tree), after: side([...standing, ...added], tree) });
const cutOf = (from: string, to: string, planned: boolean | null, imports: readonly (readonly [string, string])[]) => ({ from, to, planned, imports: imports.map(([one, other]) => ({ from: at(one), to: at(other) })) });

test("5.23 · a new loop names the edges the change added that the plan records no dependency for, each with every file-to-file import that makes it", async () => {
  const two = ring([["b.ts", "a.ts"], ["b1.ts", "a2.ts"]], [["a.ts", "b.ts"]], planned({ A: ["B"] }));
  assert.deepEqual(ordered(newLoopsOf(two.before, two.after)), [{ members: ["A", "B"], parent: null, cut: [cutOf("B", "A", false, [["b.ts", "a.ts"], ["b1.ts", "a2.ts"]])] }], "both imports of the edge, the one from a capability inside B included");

  const three = ring([["b.ts", "c.ts"], ["c.ts", "a.ts"]], [["a.ts", "b.ts"]], planned({ B: ["C"] }));
  assert.deepEqual(ordered(newLoopsOf(three.before, three.after)), [{ members: ["A", "B", "C"], parent: null, cut: [cutOf("C", "A", false, [["c.ts", "a.ts"]])] }], "not the added edge the plan records, nor the unrecorded one main already has");

  const silent = ring([["b.ts", "a.ts"]], [["a.ts", "b.ts"]], flat({ A: ["a.ts"], B: ["b.ts"] }));
  assert.deepEqual(ordered(newLoopsOf(silent.before, silent.after)), [{ members: ["A", "B"], parent: null, cut: [cutOf("B", "A", null, [["b.ts", "a.ts"]])] }], "a plan that cannot say records no dependency");
});

test("5.23 · when the plan records every added edge, the loop's other edges it records no dependency for are named, and when it records them all, the added edges", async () => {
  const standing = [["a.ts", "b.ts"], ["b.ts", "c.ts"]] as const;

  const wrongBefore = ring([["c.ts", "a.ts"]], standing, planned({ C: ["A"], A: ["B"] }));
  assert.deepEqual(ordered(newLoopsOf(wrongBefore.before, wrongBefore.after)), [{ members: ["A", "B", "C"], parent: null, cut: [cutOf("B", "C", false, [["b.ts", "c.ts"]])] }]);

  const allRecorded = ring([["c.ts", "a.ts"]], standing, planned({ A: ["B"], B: ["C"], C: ["A"] }));
  assert.deepEqual(ordered(newLoopsOf(allRecorded.before, allRecorded.after)), [{ members: ["A", "B", "C"], parent: null, cut: [cutOf("C", "A", true, [["c.ts", "a.ts"]])] }]);
});

const id = (story: string, number: number) => `capability_${story}_${number}`;

function storyOf(name: string, title: string, capabilities: readonly string[], changes: Readonly<Record<number, { parent?: number; dependsOn?: readonly number[] }>> = {}) {
  return {
    id: `story_${name}`,
    title,
    capabilities: capabilities.map((capability, index) => {
      const change = changes[index + 1];
      return { id: id(name, index + 1), title: `${index + 1} · ${capability}`, dependsOn: (change?.dependsOn ?? []).map((on) => id(name, on)), contracts: [], ...(change?.parent === undefined ? {} : { parent: id(name, change.parent) }) };
    }),
  };
}

function packageFiles(name: string, sources: Readonly<Record<string, readonly string[]>>, owns: readonly (readonly string[])[]): Record<string, string> {
  const src = `packages/${name}/src`;
  const imports = (files: readonly string[]) => files.map((file) => `import "./${file}.js";\n`).join("");
  return Object.fromEntries([
    ...Object.entries(sources).map(([file, imported]) => [`${src}/${file}.ts`, `${imports(imported)}export const ${file} = 1;\n`]),
    ...owns.map((files, index) => [`${src}/part${index + 1}.test.ts`, `import { test } from "node:test";\n${imports(files)}test("${index + 1}.1 · holds", () => {});\n`]),
  ]);
}

function repository(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "new-loops-"));
  t.after(() => removeTemp(root));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const write = (files: Readonly<Record<string, string>>) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
  };
  const state = () => ({
    head: git("rev-parse", "HEAD"),
    status: git("status", "--porcelain", "--untracked-files=all"),
    stashes: git("stash", "list"),
    worktrees: git("worktree", "list", "--porcelain"),
    files: readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && !path.relative(root, entry.parentPath).startsWith(".git"))
      .map((entry) => path.join(entry.parentPath, entry.name))
      .sort()
      .map((file) => [path.relative(root, file), readFileSync(file, "utf8")]),
  });
  git("init", "-q", "-b", "main");
  return { root, git, write, state };
}

test("5.24 · a checkout's new loops are read against a base commit, committed, edited and untracked files alike, each side under its own plan, for the stories the change touches or whose capability tree differs and no other, leaving the checkout as it was", async (t) => {
  const { root, git, write, state } = repository(t);
  write({
    ...packageFiles("till", { drawer: ["receipt"], receipt: [] }, [["drawer"], ["receipt"]]),
    ...packageFiles("shop", { shelf: ["aisle"], aisle: [] }, [["shelf"], ["aisle", "sign"]]),
    ...packageFiles("desk", { inbox: ["outbox"], outbox: [], tray: ["inbox"] }, [["inbox"], ["outbox"], ["tray"]]),
    ...packageFiles("kettle", { lid: ["spout"], spout: ["lid"] }, [["lid"], ["spout"]]),
    ...packageFiles("quiet", { hush: ["still"], still: ["hush"] }, [["hush"], ["still"]]),
  });
  git("add", "-A");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  write({ "packages/till/src/receipt.ts": 'import "./drawer.js";\nexport const receipt = 1;\n' });
  git("commit", "-qam", "receipts read the drawer");
  write({
    "packages/shop/src/sign.ts": 'import "./shelf.js";\nexport const sign = 1;\n',
    "packages/kettle/src/lid.ts": 'import "./spout.js";\nexport const lid = 2;\n',
    ...packageFiles("kiosk", { flap: ["hatch"], hatch: ["flap"] }, [["flap"], ["hatch"]]),
  });

  const stories = (after: boolean) => [
    storyOf("till", "Till", ["Drawer", "Receipts"]),
    storyOf("shop", "Shop", ["Shelves", "Aisles"], after ? { 2: { dependsOn: [1] } } : {}),
    storyOf("desk", "Desk", ["Inbox", "Outbox", "Trays"], after ? { 3: { parent: 2 } } : {}),
    storyOf("kettle", "Kettle", ["Lid", "Spout"]),
    storyOf("kiosk", "Kiosk", ["Flap", "Hatch"]),
    storyOf("quiet", "Quiet", ["Hush", "Still"]),
  ];
  const was = state();

  const reading = await newLoopsAt({ folder: root, base, before: { arcs: [], stories: stories(false) } as unknown as Plan, after: { arcs: [], stories: stories(true) } as unknown as Plan });

  assert.deepEqual(state(), was, "the checkout is left as it was");
  assert.deepEqual([...reading.read].sort((a, b) => byText(a.id, b.id)), [["desk", "Desk"], ["kettle", "Kettle"], ["kiosk", "Kiosk"], ["shop", "Shop"], ["till", "Till"]].map(([name, title]) => ({ id: `story_${name}`, title })));
  const loops = [...reading.loops].sort((a, b) => byText(a.story.id, b.story.id));
  assert.deepEqual(loops.map(({ story }) => story), [["desk", "Desk"], ["kiosk", "Kiosk"], ["shop", "Shop"], ["till", "Till"]].map(([name, title]) => ({ id: `story_${name}`, title })));

  const file = (story: string, from: string, to: string) => ({ from: `packages/${story}/src/${from}.ts`, to: `packages/${story}/src/${to}.ts` });
  const loop = (story: string, cut: readonly (readonly [number, number, string, string])[]) => [{ members: [id(story, 1), id(story, 2)], parent: null, cut: cut.map(([from, to, fromFile, toFile]) => ({ from: id(story, from), to: id(story, to), planned: false, imports: [file(story, fromFile, toFile)] })) }];
  const [desk, kiosk, shop, till] = loops.map((one) => ordered([one]));
  assert.deepEqual(desk, loop("desk", [[2, 1, "tray", "inbox"]]), "nesting Trays under Outbox makes the loop, with no code changed");
  assert.deepEqual(kiosk, loop("kiosk", [[1, 2, "flap", "hatch"], [2, 1, "hatch", "flap"]]), "a package the base commit lacks");
  assert.deepEqual(shop, loop("shop", [[1, 2, "shelf", "aisle"]]), "an untracked file adds the edge the plan records, so the other is cut");
  assert.deepEqual(till, loop("till", [[2, 1, "receipt", "drawer"]]), "committed since the base");

  for (const { story, members, titles } of loops) {
    const own = stories(true).find((one) => one.id === story.id)!.capabilities;
    assert.deepEqual(members.map((member) => titles[member]).sort(), members.map((member) => own.find((one) => one.id === member)!.title).sort(), story.title);
  }
});

test("5.24 · the app story's code under apps/desktop is read on both sides, so a loop added there is new and one already there is not", async (t) => {
  const { root, git, write } = repository(t);
  const desktop = packageFiles("desktop", { window: ["menu"], menu: [], dock: ["tray"], tray: ["dock"] }, [["window"], ["menu"], ["dock"], ["tray"]]);
  write(Object.fromEntries(Object.entries(desktop).map(([file, text]) => [file.replace("packages/", "apps/"), text])));
  git("add", "-A");
  git("commit", "-qm", "base");
  write({ "apps/desktop/src/menu.ts": 'import "./window.js";\nexport const menu = 1;\n' });
  const plan = { arcs: [], stories: [storyOf("app", "App", ["Window", "Menu", "Dock", "Tray"])] } as unknown as Plan;

  const reading = await newLoopsAt({ folder: root, base: git("rev-parse", "HEAD"), before: plan, after: plan });

  assert.deepEqual(reading.read, [{ id: "story_app", title: "App" }]);
  assert.deepEqual(ordered(reading.loops), [{ members: [id("app", 1), id("app", 2)], parent: null, cut: [{ from: id("app", 2), to: id("app", 1), planned: false, imports: [{ from: "apps/desktop/src/menu.ts", to: "apps/desktop/src/window.ts" }] }] }]);
});

test("5.24 · an imported story is left out of the reading, though its capability tree differs between the two plans", async (t) => {
  const { root, git, write } = repository(t);
  write(packageFiles("till", { drawer: ["receipt"], receipt: [] }, [["drawer"], ["receipt"]]));
  git("add", "-A");
  git("commit", "-qm", "base");
  write({ "packages/till/src/receipt.ts": 'import "./drawer.js";\nexport const receipt = 1;\n' });
  const till = storyOf("till", "Till", ["Drawer", "Receipts"]);
  const imported = { ...storyOf("vendor", "Vendor", ["Stock"]), mapped: { from: root, package: ".", folders: ["."] } };

  const reading = await newLoopsAt({ folder: root, base: git("rev-parse", "HEAD"), before: { arcs: [], stories: [till] } as unknown as Plan, after: { arcs: [], stories: [till, imported] } as unknown as Plan });

  assert.deepEqual(reading.read, [{ id: "story_till", title: "Till" }]);
  assert.deepEqual(reading.loops.map(({ story }) => story.id), ["story_till"]);
});

test("5.24 · with GIT_DIR and GIT_INDEX_FILE set, as a git hook in a linked worktree has them, the reading is the same and the checkout's repository is left as it was", async (t) => {
  const { root, git, write } = repository(t);
  write(packageFiles("till", { drawer: ["receipt"], receipt: [] }, [["drawer"], ["receipt"]]));
  git("add", "-A");
  git("commit", "-qm", "base");
  const holding = mkdtempSync(path.join(tmpdir(), "new-loops-worktree-"));
  t.after(() => removeTemp(holding));
  const work = path.join(holding, "work");
  git("worktree", "add", "-q", "-b", "work", work);
  writeFileSync(path.join(work, "packages/till/src/receipt.ts"), 'import "./drawer.js";\nexport const receipt = 1;\n');
  const gitDir = git("-C", work, "rev-parse", "--absolute-git-dir");
  const plan = { arcs: [], stories: [storyOf("till", "Till", ["Drawer", "Receipts"])] } as unknown as Plan;
  const base = git("rev-parse", "HEAD");
  const state = () => ({
    config: readFileSync(path.join(root, ".git", "config"), "utf8"),
    refs: git("for-each-ref"),
    head: git("-C", work, "rev-parse", "HEAD"),
    staged: git("-C", work, "ls-files", "--stage"),
    status: git("-C", work, "status", "--porcelain", "--untracked-files=all"),
    main: git("status", "--porcelain", "--untracked-files=all"),
  });
  const was = state();
  const before = ["GIT_DIR", "GIT_INDEX_FILE"].map((name) => [name, process.env[name]] as const);
  const restore = () => {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  t.after(restore);

  process.env.GIT_DIR = gitDir;
  process.env.GIT_INDEX_FILE = path.join(gitDir, "index");
  const reading = await newLoopsAt({ folder: work, base, before: plan, after: plan }).finally(restore);

  assert.deepEqual(state(), was, "the checkout's repository is left as it was");
  assert.deepEqual(reading.read, [{ id: "story_till", title: "Till" }]);
  assert.deepEqual(ordered(reading.loops), [{ members: [id("till", 1), id("till", 2)], parent: null, cut: [{ from: id("till", 2), to: id("till", 1), planned: false, imports: [{ from: "packages/till/src/receipt.ts", to: "packages/till/src/drawer.ts" }] }] }]);
});
