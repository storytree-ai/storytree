import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { machineOf, recordImport } from "@storytree/project-and-caller";
import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { connect, type Library, type Storytree } from "@storytree/library";

import { setUpProject } from "../project/making.js";
import { setupToolParts } from "./tools.js";

type Tool = (args: Record<string, unknown>, call: never) => Promise<{ text: string; refused?: boolean }>;

function setupTools(host: Parameters<(typeof setupToolParts)[number]>[0] = {}): Record<string, Tool> {
  const tools: Record<string, Tool> = {};
  for (const part of setupToolParts) part(host).registerTools!((name, _description, _input, act) => { tools[name] = act as never; });
  return tools;
}

test("6.22 · the import_project tool answers a folder that does not exist with the refusal saying there is nothing to import, marked refused, reading nothing", async () => {
  const tools = setupTools();
  const unread = () => { throw new Error("read"); };
  const call = { library: new Proxy({}, { get: (_library, key) => (key === "name" ? "shop" : unread()) }), storytree: new Proxy({}, { get: unread }), project: "shop", folder: path.resolve("/nowhere-here") } as never;
  const answered = await tools.import_project!({ folder: "gone" }, call);
  assert.equal(answered.refused, true);
  assert.match(answered.text, /gone does not exist, so there is nothing to import\.$/);
});

test("6.27, 6.28 · import_project's reply on a folder it maps tells the agent to run `storytree health local` now, in its own shell, and says that run's reply names the capabilities left red, and asks for one arc fixing them, each increment naming its capability, with the user's own requests on it (ADR-1271)", async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const trunk = path.join(dir, "storytree-project");
    const shop = path.join(dir, "shop");
    mkdirSync(trunk);
    mkdirSync(shop);
    writeFileSync(path.join(shop, "package.json"), JSON.stringify({ name: "shop" }));
    const storytree = await connect({ url: testServerUrl() });
    try {
      await setUpProject({ folder: trunk, project, storytree, storytreeHome: path.join(dir, "home") });
      const library = await storytree.openProject(project);
      try {
        const answered = await setupTools().import_project!({ folder: "../shop" }, { library, storytree, project, folder: trunk } as never);
        assert.equal(answered.refused, undefined, answered.text);
        assert.match(answered.text, /Run `storytree health local` now, in your shell/);
        assert.match(answered.text, /names the capabilities it leaves red/);
        assert.match(answered.text, /plan one arc/);
        assert.match(answered.text, /capabilities list naming it/);
        assert.match(answered.text, /the user's own requests/);
      } finally {
        await library.close();
      }
    } finally {
      try {
        await storytree.close();
      } finally {
        await dropTestProjects([project]);
      }
    }
  });
});

test("6.20 · import_project's reply asks the agent to name and describe the capabilities storytree drew, never to merge, split or redraw them, and to map by reading only a story whose code storytree cannot read, naming it", async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const trunk = path.join(dir, "storytree-project");
    const shop = path.join(dir, "shop");
    mkdirSync(trunk);
    mkdirSync(path.join(shop, "packages", "cart"), { recursive: true });
    mkdirSync(path.join(shop, "packages", "tool"), { recursive: true });
    writeFileSync(path.join(shop, "package.json"), JSON.stringify({ workspaces: ["packages/*"] }));
    writeFileSync(path.join(shop, "packages", "cart", "package.json"), JSON.stringify({ name: "cart" }));
    writeFileSync(path.join(shop, "packages", "cart", "index.js"), "export const cart = 1;\n");
    writeFileSync(path.join(shop, "packages", "tool", "package.json"), JSON.stringify({ name: "tool" }));
    writeFileSync(path.join(shop, "packages", "tool", "main.go"), "package main\n");
    const storytree = await connect({ url: testServerUrl() });
    try {
      await setUpProject({ folder: trunk, project, storytree, storytreeHome: path.join(dir, "home") });
      const library = await storytree.openProject(project);
      try {
        const answered = await setupTools().import_project!({ folder: "../shop" }, { library, storytree, project, folder: trunk } as never);
        assert.equal(answered.refused, undefined, answered.text);
        const stories = await library.list("story");
        const id = (title: string) => stories.find((story) => story.fields.title === title)!.id;
        assert.ok(answered.text.includes(`: "cart" (${id("cart")}), capabilities drawn: 1`), answered.text);
        assert.match(answered.text, /Name and describe each capability storytree drew with edit_plan/);
        assert.match(answered.text, /Do not merge, split or redraw them/);
        assert.ok(answered.text.includes(`storytree cannot read the code of "tool" (${id("tool")}): map its capabilities by reading it`), answered.text);
        assert.ok(!answered.text.includes(`"cart" (${id("cart")}): map`), answered.text);
      } finally {
        await library.close();
      }
    } finally {
      try {
        await storytree.close();
      } finally {
        await dropTestProjects([project]);
      }
    }
  });
});

test("19.1 · each App setup tool that writes a library, handed a library other than the folder's project, is refused naming the folder's project, reading and writing nothing (ADR-1348 D3)", async () => {
  const tools = setupTools();
  const unread = () => { throw new Error("read"); };
  const call = { library: new Proxy({}, { get: (_library, key) => (key === "name" ? "shops-factory" : unread()) }), storytree: new Proxy({}, { get: unread }), project: "shop", folder: path.resolve("/nowhere-here") } as never;
  const asked: Record<string, Record<string, unknown>> = { take_starter_pack: {}, move_onto_factory: {}, import_project: { folder: "." }, wire_pipeline: { test: "npm test" } };
  for (const [tool, args] of Object.entries(asked)) {
    const answered = await tools[tool]!(args, call);
    assert.equal(answered.refused, true, tool);
    assert.match(answered.text, /this folder's own project, "shop", not "shops-factory": name project "shop"/, tool);
  }
});

const WORKFLOW = ".github/workflows/storytree.yml";
const IN_A = "a".repeat(40);
const IN_B = "b".repeat(40);

interface Pair {
  readonly dir: string;
  readonly storytree: Storytree;
  readonly trunk: string;
  readonly trunkProject: string;
  readonly trunkLibrary: Library;
  readonly shop: string;
  readonly shopProject: string;
  readonly shopLibrary: Library;
  readonly scratch: string;
}

async function inTwoProjects(body: (pair: Pair) => Promise<void>): Promise<void> {
  const [trunkProject, shopProject] = [uniqueProjectName(), uniqueProjectName()];
  const was = process.env.STORYTREE_HOME;
  await withTempDir(async (dir) => {
    const home = path.join(dir, "home");
    process.env.STORYTREE_HOME = home;
    const [trunk, shop, scratch] = ["storytree-project", "shop", "scratch"].map((name) => path.join(dir, name)) as [string, string, string];
    for (const [folder, name] of [[trunk, "storytree-project"], [shop, "shop"], [scratch, "scratch"]] as const) {
      mkdirSync(folder);
      git(folder, "init", "-q");
      git(folder, "remote", "add", "origin", `https://github.com/someone/${name}.git`);
    }
    const storytree = await connect({ url: testServerUrl() });
    try {
      await setUpProject({ folder: trunk, project: trunkProject, storytree, storytreeHome: home });
      await setUpProject({ folder: shop, project: shopProject, storytree, storytreeHome: home });
      const machine = machineOf(home);
      const imported = (project: string, name: string, commit: string) => recordImport(storytree, { project, machine: machine.id, machineName: machine.name, folder: path.join(dir, name), repository: `https://github.com/someone/${name}.git`, commit });
      await imported(trunkProject, "viewer-a", IN_A);
      await imported(shopProject, "viewer-b", IN_B);
      const trunkLibrary = await storytree.openProject(trunkProject);
      const shopLibrary = await storytree.openProject(shopProject);
      try {
        await body({ dir, storytree, trunk, trunkProject, trunkLibrary, shop, shopProject, shopLibrary, scratch });
      } finally {
        await trunkLibrary.close();
        await shopLibrary.close();
      }
    } finally {
      if (was === undefined) delete process.env.STORYTREE_HOME;
      else process.env.STORYTREE_HOME = was;
      try {
        await storytree.close();
      } finally {
        await dropTestProjects([trunkProject, shopProject]);
      }
    }
  });
}

test("11.19 · wire_pipeline given a folder wires that checkout, resolved against the call's folder, not the call's own, fetching the imports of the project its marker names, and writes there what it writes when called from that folder", async () => {
  await inTwoProjects(async ({ storytree, trunk, trunkProject, trunkLibrary, shop, shopProject, shopLibrary }) => {
    const tools = setupTools({ protection: async () => "allowed" });
    const inputs = { test: "npm test", install: "npm ci", systems: ["linux", "windows"] };

    const named = await tools.wire_pipeline!({ ...inputs, folder: "../shop" }, { library: trunkLibrary, storytree, project: trunkProject, folder: trunk } as never);
    assert.equal(named.refused, undefined, named.text);
    assert.equal(existsSync(path.join(trunk, ".github")), false, "the call's own folder is not wired");
    assert.ok(existsSync(path.join(shop, WORKFLOW)), `the named folder's workflow was not written: ${named.text}`);
    const workflow = readFileSync(path.join(shop, WORKFLOW), "utf8");
    assert.ok(workflow.includes(JSON.stringify(`git clone --quiet --no-checkout https://github.com/someone/viewer-b.git "../viewer-b"`)), workflow);
    assert.ok(workflow.includes(JSON.stringify(`git -C "../viewer-b" checkout --quiet ${IN_B}`)), workflow);
    assert.ok(workflow.includes('- run: "npm ci"\n      - run: "npm test"'), workflow);
    assert.match(workflow, /os: \[ubuntu-latest, windows-latest\]/);
    assert.equal(workflow.includes(IN_A), false, "the calling project's imports are not fetched for a checkout whose marker names another project");
    assert.match(named.text, /Wrote storytree's workflow to \.github\/workflows\/storytree\.yml/);
    assert.ok(named.text.includes(IN_B.slice(0, 7)) && !named.text.includes(IN_A.slice(0, 7)), named.text);

    const from = await tools.wire_pipeline!(inputs, { library: shopLibrary, storytree, project: shopProject, folder: shop } as never);
    assert.equal(from.refused, undefined, from.text);
    assert.equal(readFileSync(path.join(shop, WORKFLOW), "utf8"), workflow, "called from the folder, it writes the same workflow");
    assert.equal(from.text, named.text);
  });
});

test("11.19 · wire_pipeline given a folder whose checkout names no project fetches the calling project's imports there, and wires none of the call's own folder", async () => {
  await inTwoProjects(async ({ storytree, trunk, trunkProject, trunkLibrary, scratch }) => {
    const answered = await setupTools({ protection: async () => "allowed" }).wire_pipeline!({ test: "npm test", folder: "../scratch" }, { library: trunkLibrary, storytree, project: trunkProject, folder: trunk } as never);
    assert.equal(answered.refused, undefined, answered.text);
    assert.equal(existsSync(path.join(trunk, ".github")), false, "the call's own folder is not wired");
    assert.ok(existsSync(path.join(scratch, WORKFLOW)), `the named folder's workflow was not written: ${answered.text}`);
    const workflow = readFileSync(path.join(scratch, WORKFLOW), "utf8");
    assert.ok(workflow.includes(JSON.stringify(`git -C "../viewer-a" checkout --quiet ${IN_A}`)), workflow);
    assert.equal(workflow.includes(IN_B), false, workflow);
  });
});
