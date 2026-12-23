import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

import { commandInput } from "@storytree/library/command-input";
import { setLibrary } from "@storytree/project-and-caller";
import { removeTemp } from "@storytree/test-waits";

import * as loader from "../index.js";
import { mount, PLUGIN_INTERFACE, recordKinds, standIn } from "../index.js";
import { unnamedOwnerOf, unnamedPlugins } from "./factory.js";
import { PLUGIN_FAMILIES } from "./verbs.js";

function factory(t: TestContext, plugins: Readonly<Record<string, { manifest: object; exports: Record<string, string>; files: Record<string, string> }>>): string {
  const root = mkdtempSync(path.join(tmpdir(), "storytree-factory-"));
  t.after(() => removeTemp(root));
  for (const [name, plugin] of Object.entries(plugins)) {
    const dir = path.join(root, "plugins", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, type: "module", exports: plugin.exports, storytree: plugin.manifest }));
    for (const [file, text] of Object.entries(plugin.files)) writeFileSync(path.join(dir, file), text);
  }
  return root;
}

const holding = (said: string, manifest: object = {}) => ({
  exports: { "./verbs": "./verbs.js" },
  manifest: { interface: PLUGIN_INTERFACE, verbs: [{ from: "./verbs", export: "verbs" }], ...manifest },
  files: { "verbs.js": `export const verbs = [{ name: ${JSON.stringify(said)} }];\n` },
});

test("5.30 · Plugins in the checkout's own factory folder and in this computer's factory folder load side by side, and a plugin both hold loads from the checkout's own", (t) => {
  const note = (from: string) => ({ kind: `both.${from}`, version: 1, writers: ["storytree_both"], fields: { type: "object", properties: {} } });
  const own = factory(t, {
    both: holding("own", { recordKinds: [note("own")] }),
    "own-only": holding("own-only"),
    broken: holding("broken-own", { interface: PLUGIN_INTERFACE + 1 }),
  });
  const home = factory(t, {
    both: holding("older", { recordKinds: [note("older")] }),
    "home-only": holding("home-only"),
    broken: holding("broken-older"),
  });
  mkdirSync(path.join(own, "plugins", "home-only", "node_modules"), { recursive: true });
  const three = { parts: ["health", "globe", "pool"], owners: ["ci-health", "forest", "agent-pool"], graph: { "ci-health": [], forest: [], "agent-pool": [] } };
  const off = ["ci-health", "forest", "agent-pool"];
  const standIns = { folder: home, factories: [own, home], plugins: { "ci-health": "both", forest: "home-only", "agent-pool": "own-only" } };
  const said = (mounted: readonly unknown[]) => mounted.map((part) => (part as { name: string }).name);

  const composed = mount(standIn(three, "verbs", standIns), off);
  assert.deepEqual(said(composed.mounted), ["own", "home-only", "own-only"], JSON.stringify(composed.off));
  assert.deepEqual(recordKinds(three.graph, { ...standIns, plugins: { "ci-health": "both" } }, ["ci-health"]), { kinds: [note("own")], failed: {} });

  assert.equal(loader.pluginFolder(standIns, "both"), own);
  assert.equal(loader.pluginFolder(standIns, "own-only"), own);
  assert.equal(loader.pluginFolder(standIns, "home-only"), home, "a folder left in the checkout with no package.json is not the plugin");
  assert.equal(loader.pluginFolder(standIns, "missing"), home);
  assert.equal(loader.pluginFolder({ folder: home, plugins: {} }, "both"), home);
  assert.equal(loader.pluginFolder({ plugins: {} }, "both"), undefined);

  for (const [plugin, why] of [
    ["broken", new RegExp(`written for storytree's plugin interface ${PLUGIN_INTERFACE + 1}`)],
    ["missing", /no plugin called missing/],
  ] as const) {
    const result = mount(standIn(three, "verbs", { ...standIns, plugins: { "ci-health": plugin } }), ["ci-health"]);
    assert.deepEqual(said(result.mounted.filter((part) => typeof part !== "string")), [], plugin);
    assert.match(result.off[0]!.failed ?? "", why);
  }
});

test("5.30 · a plugin no stand-in names is listed once, whichever folders hold it, and is read from the first folder holding it", (t) => {
  const own = factory(t, {
    both: holding("mine", { for: "agent-pool" }),
    "b-own": holding("b"),
    named: holding("named"),
  });
  const home = factory(t, {
    both: holding("older", { for: "forest" }),
    "a-home": holding("a"),
    named: holding("named-older"),
  });
  const standIns = { folder: home, factories: [own, home], plugins: { "ci-health": "named" } };
  assert.deepEqual(unnamedPlugins(standIns), [
    { plugin: "a-home", part: "a-home" },
    { plugin: "b-own", part: "b-own" },
    { plugin: "both", part: "agent-pool" },
  ]);
  assert.deepEqual(unnamedOwnerOf(standIns, "verbs", "mine"), { plugin: "both", part: "agent-pool" });
  assert.equal(unnamedOwnerOf(standIns, "verbs", "older"), undefined, "the copy the checkout shadows declares nothing");
  assert.deepEqual(unnamedOwnerOf(standIns, "verbs", "a"), { plugin: "a-home", part: "a-home" });
  assert.deepEqual(unnamedOwnerOf(standIns, "verbs", "b"), { plugin: "b-own", part: "b-own" });
});

function layOutCopies(own: string, computers: string, lane: string): void {
  const write = (folder: string, plugin: string, manifest: object, files: Record<string, string> = {}) => {
    const dir = path.join(folder, "plugins", plugin);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: plugin, type: "module", exports: { "./verbs": "./verbs.js" }, storytree: { interface: PLUGIN_INTERFACE, ...manifest } }));
    for (const [file, text] of Object.entries(files)) writeFileSync(path.join(dir, file), text);
  };
  const health = { family: "health", name: "worklist" };
  const family = (name: string, commands: readonly string[]) => ({
    "verbs.js": `export const verbs = [{ name: ${JSON.stringify(name)}, summary: "s", order: 40, verbs: ${JSON.stringify(commands)}.map((command) => ({ command: { family: "health", name: command, summary: "s" }, tool: { absent: "no" }, inputs: {}, async act() { return { text: command }; } })) }];\n`,
  });
  const verbs = { verbs: [{ from: "./verbs", export: "verbs" }] };
  const plan = (title: string) => ({ "plan.json": JSON.stringify({ story: { title }, capabilities: [] }) });
  const planned = { plan: "./plan.json" };
  write(own, "both", { ...verbs, ...planned }, { ...family("health", [health.name]), ...plan("the checkout's plan") });
  write(computers, "both", { ...verbs, ...planned }, { ...family("health", []), ...plan("the computer's plan") });
  write(lane, "both", planned, plan("the lane's plan"));
  write(own, "a-quiet", planned, plan("the checkout's only"));
  write(computers, "home-only", planned, plan("the computer's only"));
  write(own, "z-fenced", { recordKinds: [{ kind: "wrong.note", version: 1, writers: ["w"], fields: { type: "object" } }] });
  write(computers, "z-fenced", planned, plan("older"));
}

const runsTheVerbs = (verbsFile: string): string => `
import { PLUGIN_FAMILIES } from ${JSON.stringify(verbsFile)};
const lane = process.argv[2];
const words = { door: "command", say: (step) => step.command };
const imported = [];
const library = { importPluginPlan: async (plugin, plan) => { imported.push(plan.story.title); return { story: "story_1", added: [], edited: [], retired: [], kept: [], left: [], stood: [] }; } };
const hostVerbs = async () => ({ parts: [{ name: "health", verbs: [{ command: { family: "health", name: "worklist" }, tool: { absent: "no" } }] }], owners: ["ci-health"], graph: { "ci-health": [] } });
const said = async (name, inputs) => {
  const verb = PLUGIN_FAMILIES[0].verbs.find((each) => each.command.name === name);
  try {
    return (await verb.act(inputs, { folder: process.cwd(), project: "fixture", session: "test", library, hostVerbs }, words)).text;
  } catch (error) {
    return error.message;
  }
};
const answers = {
  checked: await said("check", { plugin: "both", for: "ci-health" }),
  checkedHomeOnly: await said("check", { plugin: "home-only" }),
  imported: await said("import-plan", { plugin: "both" }),
  importedOwnOnly: await said("import-plan", { plugin: "a-quiet" }),
  importedHomeOnly: await said("import-plan", { plugin: "home-only" }),
  importedFrom: await said("import-plan", { plugin: "both", from: lane }),
  importedFromWithout: await said("import-plan", { plugin: "a-quiet", from: lane }),
  fenced: await said("fence", {}),
};
console.log(JSON.stringify({ answers, plans: imported }));
`;

const verbsFile = path.join(path.dirname(fileURLToPath(import.meta.url)), "verbs.ts");

async function runFromCheckout(checkout: string, home: string, script: string, args: readonly string[] = []): Promise<string> {
  const out = path.join(checkout, "dist");
  mkdirSync(out);
  const entry = path.join(out, "entry.ts");
  writeFileSync(entry, script);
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
  const { STORYTREE_FACTORY: _, ...env } = process.env;
  const ran = spawnSync(process.execPath, [path.join(out, "bundle.mjs"), ...args], { cwd: path.dirname(checkout), encoding: "utf8", env: { ...env, STORYTREE_HOME: home, NODE_OPTIONS: "" } });
  assert.equal(ran.status, 0, ran.stderr);
  return ran.stdout;
}

test("5.31 · `plugin check`, `plugin fence` and `plugin import-plan` with no --from read a plugin from the folder the hosts load it from, the checkout's own factory folder before this computer's", async (t) => {
  const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "storytree-checkout-")));
  t.after(() => removeTemp(root));
  const home = path.join(root, "home");
  const checkout = path.join(root, "checkout");
  const own = path.join(checkout, "factory");
  const computers = path.join(home, "your-factory");
  const lane = path.join(root, "lane");
  layOutCopies(own, computers, lane);
  writeFileSync(path.join(checkout, "package.json"), JSON.stringify({ name: "storytree", type: "module" }));
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ "stand-ins": { "ci-health": "a-quiet", forest: "z-fenced" } }));
  setLibrary(["postgres", "postgresql://nobody@127.0.0.1:1/none"], home);

  const printed = await runFromCheckout(checkout, home, runsTheVerbs(verbsFile), [lane]);
  const { answers, plans } = JSON.parse(printed) as { answers: Record<string, string>; plans: string[] };

  assert.match(answers.checked!, /^both would load: it adds verbs \(1\), plan \(0\)\.\nboth stands in for ci-health and provides every command and tool it does\.$/);
  assert.match(answers.checkedHomeOnly!, /^home-only would load: it adds plan \(0\)\./);
  assert.deepEqual(plans, ["the checkout's plan", "the checkout's only", "the computer's only", "the lane's plan"], JSON.stringify(answers));
  assert.match(answers.importedFromWithout!, /the factory has no plugin called a-quiet/, "--from reads only the folder it names");
  assert.equal(answers.fenced, `a-quiet declares no kinds of record, so no role to fence.\nz-fenced's roles were not fenced: z-fenced's record kind "wrong.note" is not named z-fenced.<kind>`);
});

const startsPlugins = (): string => `
import { PLUGIN_FAMILIES } from ${JSON.stringify(verbsFile)};
const verb = PLUGIN_FAMILIES[0].verbs.find((each) => each.command.name === "new");
const said = async (plugin) => {
  try {
    return (await verb.act({ plugin }, { folder: process.cwd() }, { door: "command", say: (step) => step.command })).text;
  } catch (error) {
    return error.message;
  }
};
console.log(JSON.stringify({ taken: await said("taken"), fresh: await said("fresh") }));
`;

test("5.5 · `plugin new <plugin>` run from a checkout whose own factory/ already holds the plugin is refused, naming that folder and writing nothing in this computer's factory folder; a name neither holds is still started there", async (t) => {
  const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "storytree-checkout-new-")));
  t.after(() => removeTemp(root));
  const home = path.join(root, "home");
  const checkout = path.join(root, "checkout");
  const held = path.join(checkout, "factory", "plugins", "taken");
  const computers = path.join(home, "your-factory", "plugins");
  mkdirSync(held, { recursive: true });
  mkdirSync(path.join(computers, "other"), { recursive: true });
  writeFileSync(path.join(held, "package.json"), JSON.stringify({ name: "taken" }));
  writeFileSync(path.join(checkout, "package.json"), JSON.stringify({ name: "storytree", type: "module" }));

  const { taken, fresh } = JSON.parse(await runFromCheckout(checkout, home, startsPlugins())) as { taken: string; fresh: string };

  assert.match(taken, /already/);
  assert.ok(taken.includes(held), taken);
  assert.match(fresh, /^Started fresh in /);
  assert.deepEqual(readdirSync(computers).sort(), ["fresh", "other"]);
  assert.deepEqual(readdirSync(held), ["package.json"]);
});

test("5.31 · `plugin import-plan <plugin>` is taken with no --from", () => {
  const importPlan = PLUGIN_FAMILIES[0]!.verbs.find((each) => "name" in each.command && each.command.name === "import-plan")!;
  const given = { word: (at: number) => ["both"][at], flag: () => undefined, flags: () => [], has: () => false, names: () => [] };
  assert.deepEqual(commandInput(importPlan, given), { plugin: "both", adopt: undefined, from: undefined });
});
