import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

import { removeTemp } from "@storytree/test-waits";

import { contractHealth } from "@storytree/contract-health";
import { connect } from "@storytree/library";
import { mounted, type DoorWords, type VerbFamily } from "@storytree/library/verbs";

import { HEALTH_FAMILIES } from "../verbs.js";
import { recordPluginTests } from "./plugin-run.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

function verbOf(families: readonly VerbFamily[], name: string) {
  return families[0]!.verbs.find((one) => "name" in one.command && one.command.name === name)!;
}

function home(t: TestContext): string {
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-home-"));
  const before = process.env.STORYTREE_HOME;
  process.env.STORYTREE_HOME = folder;
  t.after(() => {
    if (before === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = before;
    return removeTemp(folder);
  });
  return path.join(folder, "your-factory");
}

test("4.1, 3.17 · `health plugin <plugin>`, on the command line only (no record_plugin_health tool), runs a freshly made plugin's own numbered test in this computer's factory and records it on its story's promise in the project: passing, then failing once the test fails; a plugin with no story, or no test command, writes nothing and says why", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const name = `t-${randomBytes(4).toString("hex")}`;
  const library = await storytree.openProject(name);
  t.after(async () => {
    try {
      await storytree.dropProject(name);
    } finally {
      await storytree.close();
    }
  });
  const factory = home(t);
  const { PLUGIN_FAMILIES } = await import("@storytree/plugin-loader/verbs");
  const start = (plugin: string) => verbOf(PLUGIN_FAMILIES, "new").act({ plugin } as never, { folder: factory } as never, WORDS);
  await start("my-health");
  const story = await library.addStory({ title: "my-health" });
  const capability = await library.addCapability({ story: story.id, title: "1 · Hello" });
  const contract = await library.addContract({ capability: capability.id, title: "1.1 · my-health's hello says it is mounted" });
  const nested = await library.addContract({ capability: capability.id, title: "1.2 · my-health's hello names the folder it is called in" });
  mkdirSync(path.join(factory, "plugins", "my-health", "test"));
  writeFileSync(
    path.join(factory, "plugins", "my-health", "test", "folder.test.js"),
    `import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { PLUGIN_FAMILIES } from "../verbs.js";\n` +
      `test("1.2 · my-health's hello names the folder it is called in", async () => {\n  assert.match((await PLUGIN_FAMILIES[0].verbs[0].act({}, { folder: "/here" })).text, /\\/here/);\n});\n` +
      `test("1.9 · my-health's promise no story makes", () => {});\n`,
  );

  const record = verbOf(HEALTH_FAMILIES, "plugin");
  assert.ok(!mounted(record.tool), "the MCP server offers no tool for it: it runs the user's test command, through the agent's shell");
  const place = { library, project: name, session: "test", folder: factory };
  const passing = await record.act({ plugin: "my-health" } as never, place as never, WORDS);
  assert.match(passing.text, /2 contracts verified passing, 0 failing, 0 not checked; 1 results named no contract of its story\./);
  assert.equal((await contractHealth(library).health(nested.id)).verified.state, "passing");
  const verified = (await contractHealth(library).health(contract.id)).verified;
  assert.equal(verified.state, "passing");
  assert.equal(verified.by, "factory plugin's tests");
  assert.equal(verified.source, "local", "verified locally");

  const tests = path.join(factory, "plugins", "my-health", "verbs.test.js");
  writeFileSync(tests, readFileSync(tests, "utf8").replace(/is mounted/g, "is not mounted"));
  const failing = await record.act({ plugin: "my-health" } as never, place as never, WORDS);
  assert.match(failing.text, /1 contracts verified passing, 1 failing, 0 not checked/);
  assert.equal((await contractHealth(library).health(contract.id)).verified.state, "failing");

  await start("stray");
  assert.match((await record.act({ plugin: "stray" } as never, place as never, WORDS)).text, /no story/i);
  const manifest = path.join(factory, "plugins", "stray", "package.json");
  const { scripts: _, ...bare } = JSON.parse(readFileSync(manifest, "utf8"));
  writeFileSync(manifest, JSON.stringify(bare));
  assert.match((await record.act({ plugin: "stray" } as never, place as never, WORDS)).text, /no test command/);
  assert.equal((await contractHealth(library).healthHistory(contract.id)).length, 2, "nothing more was written");
  assert.equal((await contractHealth(library).healthHistory(nested.id)).length, 1, "its second passing run repeated the first, so added no history entry (5.39)");
});

test("4.2 · a factory plugin's run that skips a test for another platform than its own leaves that contract's earlier pass standing; one that skips it for its own platform marks the pass not re-run", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const name = `t-${randomBytes(4).toString("hex")}`;
  const library = await storytree.openProject(name);
  t.after(async () => {
    try {
      await storytree.dropProject(name);
    } finally {
      await storytree.close();
    }
  });
  const factory = mkdtempSync(path.join(tmpdir(), "factory-"));
  t.after(() => removeTemp(factory));
  const folder = path.join(factory, "plugins", "runner");
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, "package.json"), JSON.stringify({ name: "runner", type: "module", scripts: { test: "node --test" } }));
  const story = await library.addStory({ title: "runner" });
  const capability = await library.addCapability({ story: story.id, title: "1 · The box's git rides out a refusal" });
  const contract = await library.addContract({ capability: capability.id, title: "1.1 · The box's setup makes the retry git's ssh" });
  const run = (skip?: string) => {
    writeFileSync(path.join(folder, "setup.test.mjs"), `import { test } from "node:test";\ntest("1.1 · the box's setup makes the wrapper git's ssh", ${skip === undefined ? "" : `{ skip: ${JSON.stringify(`${skip}: the setup is the box's bash script`)} }, `}() => {});\n`);
  };
  const verified = async (platform: NodeJS.Platform) => {
    const reading = await recordPluginTests({ library, factory, plugin: "runner", platform });
    assert.ok(reading.written, JSON.stringify(reading));
    return (await contractHealth(library).health(contract.id)).verified;
  };

  run();
  assert.equal((await verified("linux")).state, "passing");
  run("platform:linux");
  assert.equal((await verified("win32")).state, "passing", "a Windows run cannot re-run a Linux-only test, so the box's pass stands");
  assert.equal((await verified("linux")).state, "not-checked", "a Linux run that skips it did not reproduce the pass");
  run();
  assert.equal((await verified("win32")).state, "passing");
  run("platform:win32");
  assert.equal((await verified("linux")).state, "passing", "the box cannot re-run a Windows-only test, so the laptop's pass stands");
});

function checkoutWithPlugins(t: TestContext) {
  const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "storytree-checkout-health-")));
  t.after(() => removeTemp(root));
  const home = path.join(root, "home");
  const checkout = path.join(root, "checkout");
  const own = path.join(checkout, "factory");
  const computers = path.join(home, "your-factory");
  const plugin = (factory: string, name: string, passes: boolean) => {
    const folder = path.join(factory, "plugins", name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, "package.json"), JSON.stringify({ name, type: "module", scripts: { test: "node --test" } }));
    writeFileSync(path.join(folder, "hello.test.mjs"), `import assert from "node:assert/strict";\nimport { test } from "node:test";\ntest("1.1 · ${name} says hello", () => assert.ok(${passes}));\n`);
  };
  plugin(own, "both", true);
  plugin(computers, "both", false);
  plugin(computers, "alone", true);
  mkdirSync(path.join(own, "plugins", "alone", "node_modules"), { recursive: true });
  writeFileSync(path.join(checkout, "package.json"), JSON.stringify({ name: "storytree", type: "module" }));
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true }).trim();
  const commit = (folder: string, message: string) => {
    git(folder, "init");
    git(folder, "add", "-A");
    git(folder, "-c", "user.name=Health test", "-c", "user.email=health@example.test", "-c", "commit.gpgsign=false", "commit", "-m", message);
    git(folder, "update-ref", "refs/remotes/origin/main", "HEAD");
    return git(folder, "rev-parse", "HEAD");
  };
  const ownHead = commit(checkout, "the checkout");
  const computerHead = commit(computers, "this computer's factory");

  const run = async <T>(script: string): Promise<T> => {
    const out = path.join(checkout, "dist");
    mkdirSync(out, { recursive: true });
    const entry = path.join(out, "entry.ts");
    writeFileSync(entry, `import { HEALTH_FAMILIES } from ${JSON.stringify(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "verbs.ts"))};\n${script}`);
    await build({
      entryPoints: { bundle: entry },
      outdir: out,
      outExtension: { ".js": ".mjs" },
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node24",
      logLevel: "silent",
      banner: { js: `import { createRequire as __storytreeRequire } from "node:module"; const require = __storytreeRequire(import.meta.url);` },
    });
    const { STORYTREE_FACTORY: _, NODE_TEST_CONTEXT: __, ...env } = process.env;
    const ran = spawnSync(process.execPath, [path.join(out, "bundle.mjs")], { cwd: checkout, encoding: "utf8", env: { ...env, STORYTREE_HOME: home, NODE_OPTIONS: "" } });
    assert.equal(ran.status, 0, ran.stderr);
    return JSON.parse(ran.stdout.trim().split("\n").at(-1)!) as T;
  };
  return { checkout, ownHead, computerHead, run };
}

test("4.3 · `health plugin <name>` run from a checkout runs and records the checkout's own factory/ copy of a plugin that it and this computer's factory folder both hold, and this computer's copy of one its factory/ holds no package of, each under that copy's commit", async (t) => {
  const world = checkoutWithPlugins(t);
  const { texts, runs, recorded } = await world.run<{ texts: string[]; runs: string[]; recorded: string[][] }>(`
const runs = [];
const recorded = [];
const story = (name) => ({ id: "story-" + name, title: name, plugin: name, capabilities: [{ id: "cap-" + name, title: "1 · Hello", contracts: [{ id: "contract-" + name, title: "1.1 · " + name + " says hello" }] }] });
const library = {
  projectTree: async () => ({ arcs: [], stories: [story("both"), story("alone")] }),
  recordVerifiedAll: async (entries) => { recorded.push(...entries.map((one) => [one.contractId, one.state])); return entries.map(() => true); },
  recordHealthRun: async (run) => { runs.push(run.commit); },
};
const plugin = HEALTH_FAMILIES[0].verbs.find((one) => one.command.name === "plugin");
const texts = [];
for (const name of ["both", "alone"]) texts.push((await plugin.act({ plugin: name }, { library, folder: process.cwd(), project: "fixture", session: "test" }, { door: "command", say: (step) => step.command })).text);
console.log(JSON.stringify({ texts, runs, recorded }));
`);
  assert.deepEqual(recorded, [["contract-both", "passing"], ["contract-alone", "passing"]], texts.join("\n"));
  assert.deepEqual(runs, [world.ownHead.slice(0, 12), world.computerHead.slice(0, 12)]);
});

test("map 4.6: `health worklist` run from a checkout reads a plugin's latest main commit from the checkout's own factory/ when it holds the plugin, else from this computer's factory folder", async (t) => {
  const world = checkoutWithPlugins(t);
  const { text, plugins } = await world.run<{ text: string; plugins: [string, { commit: string }][] }>(`
let plugins = [];
const story = (name) => ({ id: "story-" + name, title: name, plugin: name, capabilities: [] });
const library = {
  projectTree: async () => ({ arcs: [], stories: [story("both"), story("alone")] }),
  healthWorklist: async (options) => { plugins = [...options.plugins]; return []; },
};
const worklist = HEALTH_FAMILIES[0].verbs.find((one) => one.command.name === "worklist");
const { text } = await worklist.act({}, { library, folder: process.cwd(), project: "fixture", session: "test" }, { door: "command", say: (step) => step.command });
console.log(JSON.stringify({ text, plugins }));
`);
  assert.deepEqual(plugins.map(([story, { commit }]) => [story, commit]), [["story-both", world.ownHead], ["story-alone", world.computerHead]], text);
});

