import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

import { setupToolParts } from "@storytree/app-setup/tools";
import { useStoryKinds } from "@storytree/library";
import { librarianToolParts } from "@storytree/library/librarian";
import { mapToolParts } from "@storytree/map/tools";
import { hookToolParts } from "@storytree/session-management";
import { frictionParts } from "@storytree/friction/closing";
import { sessionToolParts } from "@storytree/session-management/tools";
import { removeTemp } from "@storytree/test-waits";

import { approveCheckout } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";

import toolParts from "../parts/tools.js";
import { withAgent } from "../testing/agent.js";
import { withProject } from "../testing/tool-world.js";
import { createAgentTools, type ToolPart } from "./server.js";

const declared: readonly ToolPart[] = [...librarianToolParts, ...hookToolParts, ...sessionToolParts, ...mapToolParts, ...setupToolParts];

test("6.75 the tool server mounts the tool parts its story packages' manifests name: the librarian's, then Session management's hook event tool and its claim, landing, context and runs tools, then the map's, then App setup's, each given the project served and the server's tool names", () => {
  assert.equal(import.meta.resolve("#parts/tools"), new URL("../parts/tools.ts", import.meta.url).href, "the package's #parts/tools is its composing module");
  assert.deepEqual(toolParts.parts, declared);
  const tools = () => ["check_setup"];
  const served = (project: string | undefined) => toolParts.parts.map((part) => part({ project, tools, imports: async () => [], heldBack: () => undefined, pipelineJobs: [] }) !== undefined);
  assert.deepEqual(served("storytree"), [true, true, true, true, true], "storytree's own library gets the librarian's tools, Session management's, the map's and App setup's");
  assert.deepEqual(served("another-project"), [false, true, true, true, true], "another project gets all but the librarian's (ADR-0644 U1)");
});

test("6.109 · the MCP server's #parts/storyKinds is its composing module, gives exactly the record kinds its story dependencies declare under storyKinds: pool-policy, from Agent runner, escape and drill, from CI harvest, measure, from Code measures, friction and resteer, from Friction, pin, from Code map, and feedback, from Surface feedback, and hands Friction's closing step through useStoryKinds", async (t) => {
  assert.equal(import.meta.resolve("#parts/storyKinds"), new URL("../parts/story-kinds.ts", import.meta.url).href);
  const { default: storyKinds } = await import("#parts/storyKinds");
  const recordKinds = storyKinds.parts.flatMap((part, index) => "kind" in part ? [{ kind: part.kind, owner: storyKinds.owners[index] }] : []);
  assert.deepEqual(
    [recordKinds.map((part) => part.kind), recordKinds.map((part) => part.owner)],
    [["pool-policy", "escape", "drill", "measure", "friction", "resteer", "pin", "feedback"], ["agent-pool", "ci-harvest", "ci-harvest", "code-measures", "friction", "friction", "map", "surface-feedback"]],
  );
  const frictionClosing = frictionParts.find((part) => "remedies" in part)!;
  const closing = storyKinds.parts.flatMap((part, index) => part === frictionClosing ? [{ part, owner: storyKinds.owners[index] }] : []);
  assert.deepEqual(closing, [{ part: frictionClosing, owner: "friction" }], "the closing step is composed once, as Friction's");
  const handed = storyKinds.parts.flatMap((part, index) => frictionParts.includes(part as never) ? [storyKinds.owners[index]] : []);
  assert.deepEqual(handed, frictionParts.map(() => "friction"), "every part Friction hands, its two kinds and its closing step, is composed once, as its own");
  t.after(useStoryKinds(storyKinds.parts));
  await withProject(async ({ library }) => {
    const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors can sign up" });
    const remedy = await library.writeKnowledge("friction", { title: "The seed refused", description: "One line", statement: "It refused", evidence: "`pnpm seed` exit code 1", impact: "The seed waits" });
    const fix = await workRecords(library).addIncrement({ arc: arc.id, title: "Fix the seed", objective: "Fix it", body: "Red then green", remedies: [remedy.id] });
    await workRecords(library).closeIncrement(fix.id, { pr: "#1", disposition: "landed" });
    const fields = (await library.get(remedy.id))?.fields as { state?: unknown; dischargedBy?: unknown };
    assert.deepEqual([fields.state, fields.dischargedBy], ["resolved", "#1"], "the composed closing step was handed before the project opened");
  });
});

test("6.95 the tool server serves no tool of a part this computer switches off, nor of one standing on it, and serves the rest", async (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), "parts-off-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const served = async (off: readonly string[]) => {
    writeFileSync(path.join(folder, "settings.json"), JSON.stringify({ "parts-off": off }));
    const tools = createAgentTools({ folder, env: {}, setup: { storytreeHome: folder } });
    try {
      return [...tools.tools, ...tools.harnessTools];
    } finally {
      await tools.close();
    }
  };
  const all = await served([]);
  assert.ok(all.includes("hook_event"), "Session management's hook tool is served with nothing off");
  const frictionTools = ["record_friction", "friction_drain", "route"];
  const declaredTools = ["name_session", "close_out", "file_owners"];
  for (const tool of [...frictionTools, ...declaredTools]) assert.ok(all.includes(tool), `${tool}, declared on a verb, is served with nothing off`);
  const partTools = ["claim", "release", "make_workspace", "attach_workspace", "stale_claims", "read_context", "list_own_runs", "list_all_runs", "stop_own_run", "clear_own_runs", "report", "land", "present_question"];
  for (const tool of partTools) assert.ok(all.includes(tool), `${tool}, Session management's tool part, is served with nothing off`);
  const sessionsOff = await served(["session-management"]);
  for (const tool of declaredTools) assert.ok(!sessionsOff.includes(tool), `${tool}, declared on Session management's verbs, goes with it`);
  for (const tool of partTools) assert.ok(!sessionsOff.includes(tool), `${tool}, in Session management's tool part, goes with it`);
  for (const tool of frictionTools) assert.ok(sessionsOff.includes(tool), `${tool}, declared on Friction's verbs, stays with Session management off`);
  assert.ok(!sessionsOff.includes("hook_event"), "its hook tool goes with it");
  assert.ok(sessionsOff.includes("check_setup"), "the server's own tools stay");
  const mapTools = ["focus", "health_worklist"];
  const setupTools = ["wire_pipeline", "import_project", "take_starter_pack", "move_onto_factory"];
  for (const tool of [...mapTools, ...setupTools]) assert.ok(all.includes(tool), `${tool} is served with nothing off`);
  const mapOff = await served(["map"]);
  for (const tool of mapTools) assert.ok(!mapOff.includes(tool), `${tool}, in the map's tool part, goes with it`);
  for (const tool of setupTools) assert.ok(!mapOff.includes(tool), `${tool}: App setup stands on the map, so its tools go with it`);
  assert.ok(mapOff.includes("show_plan") && mapOff.includes("plan_contract"), "the library's plan tools stay");
  const setupOff = await served(["app-setup"]);
  for (const tool of setupTools) assert.ok(!setupOff.includes(tool), `${tool}, in App setup's tool part, goes with it`);
  for (const tool of ["check_setup", "set_up_project", ...mapTools]) assert.ok(setupOff.includes(tool), `${tool} stays with App setup off`);
  assert.ok(all.includes("switch_factory"), "switch_factory, declared on the app's settings verbs, is served with nothing off");
  const appOff = await served(["app"]);
  assert.ok(!appOff.includes("switch_factory"), "switch_factory goes with the app part");
  for (const tool of ["check_setup", "set_up_project", "show_plan", ...mapTools, ...setupTools]) assert.ok(appOff.includes(tool), `${tool} stays with the app off`);
});

test("6.98 with a factory folder chosen and a factory plugin named to stand in for experiments, a part nothing stands on, the tool server serves the plugin's verb tools where experiments' were, and not once experiments is on again", async (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), "stand-in-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const plugin = path.join(folder, "factory", "plugins", "my-health");
  mkdirSync(plugin, { recursive: true });
  writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ name: "my-health", type: "module", exports: { "./verbs": "./verbs.js" }, storytree: { interface: 1, verbs: [{ from: "./verbs", export: "families" }] } }));
  writeFileSync(path.join(plugin, "verbs.js"), `const check = {
  command: { family: "health", name: "check", summary: "my own health check" },
  tool: { name: "my_health_check", description: "my own health check" },
  inputs: {},
  callerless: true,
  act: async () => ({ text: "my health is fine" }),
};
export const families = [{ name: "health", summary: "my own health", order: 18, verbs: [check] }];
`);
  const served = async (settings: object) => {
    writeFileSync(path.join(folder, "settings.json"), JSON.stringify({ factory: path.join(folder, "factory"), ...settings }));
    const tools = createAgentTools({ folder, env: {}, setup: { storytreeHome: folder } });
    try {
      return tools.tools;
    } finally {
      await tools.close();
    }
  };
  const standingIn = await served({ "parts-off": ["experiments"], "stand-ins": { experiments: "my-health" } });
  assert.ok(standingIn.includes("my_health_check"), "the plugin's tool is served");
  assert.ok(standingIn.includes("check_setup"), "the rest still are");
  const on = await served({ "parts-off": [], "stand-ins": {} });
  assert.ok(!on.includes("my_health_check"), "switched back on, the plugin's tool is not served");
});

test("6.105 a factory plugin mounted in a switched-off part's place writes its own kind of record through its tool, the server opening the project with the kinds the plugin declares; a plugin whose kinds cannot be read is named on the card, as a stand-in that failed is (ADR-1178 D3)", async () => {
  await withProject(async ({ folder, project, library }) => {
    const home = mkdtempSync(path.join(tmpdir(), "stand-in-kinds-"));
    try {
      await approveCheckout(folder, project, home);
      const plugin = path.join(home, "factory", "plugins", "my-health");
      mkdirSync(plugin, { recursive: true });
      const manifest = (kind: string) => JSON.stringify({ name: "my-health", type: "module", exports: { "./verbs": "./verbs.js" }, storytree: {
        interface: 1, verbs: [{ from: "./verbs", export: "families" }],
        recordKinds: [{ kind, version: 1, fields: { type: "object", properties: { words: { type: "string" } }, required: ["words"] }, writers: ["my_health"] }],
      } });
      writeFileSync(path.join(plugin, "package.json"), manifest("my-health.reading"));
      writeFileSync(path.join(plugin, "verbs.js"), `const note = {
  command: { family: "health", name: "note", summary: "keep a health reading" },
  tool: { name: "my_health_note", description: "keep a health reading" },
  inputs: { words: { kind: "text", word: 0, describe: "the reading" } },
  act: async ({ words }, { library, writer }) => ({ text: (await library.createPluginRecord("my-health.reading", { words }, writer)).id }),
};
export const families = [{ name: "health", summary: "my own health", order: 18, verbs: [note] }];
`);
      writeFileSync(path.join(home, "settings.json"), JSON.stringify({ factory: path.join(home, "factory"), "parts-off": ["experiments"], "stand-ins": { experiments: "my-health" } }));

      await withAgent(folder, { setup: { storytreeHome: home } }, async (agent) => {
        const noted = await agent.call("my_health_note", { words: "steady" });
        assert.equal(noted.isError, false, noted.text);
        const id = noted.text.trim().split("\n")[0]!;
        const kept = await library.get(id);
        assert.deepEqual([kept?.type, kept?.fields], ["my-health.reading", { words: "steady" }], "the server wrote the plugin's record");
        assert.doesNotMatch(agent.instructions() ?? "", /record kinds could not be read/);
      });

      writeFileSync(path.join(plugin, "package.json"), manifest("other.reading"));
      await withAgent(folder, { setup: { storytreeHome: home } }, async (agent) => {
        assert.match(agent.instructions() ?? "", /experiments is switched off on this computer, and its stand-in my-health's record kinds could not be read: my-health's record kind "other\.reading" is not named my-health\.<kind>\. Switch it on with: storytree settings set module experiments on/);
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

test("plugin-loader 5.15 · check_plugin, served by the tool server, is handed its command families: on a stand-in for the arc surface it lists the commands the arc surface provides that the plugin does not", async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "stand-in-check-"));
  const before = process.env.STORYTREE_HOME;
  process.env.STORYTREE_HOME = home;
  t.after(() => {
    if (before === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = before;
    return removeTemp(home);
  });
  const plugin = path.join(home, "factory", "plugins", "my-lab");
  mkdirSync(plugin, { recursive: true });
  writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ name: "my-lab", type: "module", exports: { "./verbs": "./verbs.js" }, storytree: { interface: 1, for: "arc-surface", verbs: [{ from: "./verbs", export: "families" }] } }));
  writeFileSync(path.join(plugin, "verbs.js"), `export const families = [{ name: "lab", summary: "my lab", order: 27, verbs: [{ command: { family: "lab", name: "run", summary: "s" }, tool: { absent: "no" }, inputs: {}, callerless: true, act: async () => ({ text: "ran" }) }] }];\n`);
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ factory: path.join(home, "factory") }));
  await withProject(async ({ folder }) => {
    await withAgent(folder, {}, async (agent) => {
      const checked = await agent.call("check_plugin", { plugin: "my-lab" });
      assert.equal(checked.isError, false, checked.text);
      assert.match(checked.text, /^my-lab stands in for arc-surface, which provides what my-lab does not: the commands arc show, arc list\b/m);
    });
  });
});

test("map 4.6: the MCP server hands its tool parts, for each plugin, the factory folder the plugin loader takes it from: the checkout's own factory/ when it holds the plugin, else this computer's factory folder", async (t) => {
  const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "storytree-checkout-mcp-")));
  t.after(() => removeTemp(root));
  const home = path.join(root, "home");
  const checkout = path.join(root, "checkout");
  const own = path.join(checkout, "factory");
  const computers = path.join(home, "your-factory");
  const plugin = (factory: string, name: string, manifest: object, files: Record<string, string> = {}) => {
    const folder = path.join(factory, "plugins", name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, "package.json"), JSON.stringify({ name, type: "module", ...manifest }));
    for (const [file, text] of Object.entries(files)) writeFileSync(path.join(folder, file), text);
  };
  plugin(own, "both", {});
  plugin(computers, "both", {});
  plugin(computers, "alone", {});
  mkdirSync(path.join(own, "plugins", "alone", "node_modules"), { recursive: true });
  plugin(computers, "my-probe", { exports: { "./tools": "./tools.js" }, storytree: { interface: 1, tools: [{ from: "./tools", export: "tools" }] } }, {
    "tools.js": `export const tools = [(host) => { globalThis.handed = ["both", "alone", "never-made"].map((name) => host.factory?.(name)); return undefined; }];\n`,
  });
  writeFileSync(path.join(checkout, "package.json"), JSON.stringify({ name: "storytree", type: "module" }));
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ "parts-off": ["experiments"], "stand-ins": { experiments: "my-probe" } }));

  const out = path.join(checkout, "dist");
  mkdirSync(out);
  const entry = path.join(out, "entry.ts");
  writeFileSync(entry, `import { createAgentTools } from ${JSON.stringify(path.join(path.dirname(fileURLToPath(import.meta.url)), "server.ts"))};
const served = createAgentTools({ folder: ${JSON.stringify(checkout)}, setup: { storytreeHome: ${JSON.stringify(home)} } });
console.log(JSON.stringify(globalThis.handed ?? "no tool part was handed a host"));
await served.close();
`);
  await build({
    entryPoints: { bundle: entry },
    outdir: out,
    outExtension: { ".js": ".mjs" },
    bundle: true,
    platform: "node",
    format: "esm",
    splitting: true,
    chunkNames: "chunks/[name]-[hash]",
    target: "node24",
    logLevel: "silent",
    banner: { js: `import { createRequire as __storytreeRequire } from "node:module"; const require = __storytreeRequire(import.meta.url);` },
  });
  const { STORYTREE_FACTORY: _, NODE_TEST_CONTEXT: __, ...env } = process.env;
  const ran = spawnSync(process.execPath, [path.join(out, "bundle.mjs")], { cwd: checkout, encoding: "utf8", env: { ...env, STORYTREE_HOME: home, NODE_OPTIONS: "" } });
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(JSON.parse(ran.stdout.trim().split("\n").at(-1)!), [own, computers, computers], ran.stderr);
});
