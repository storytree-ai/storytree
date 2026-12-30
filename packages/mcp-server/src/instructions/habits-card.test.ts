import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";

import { createAgentTools } from "../index.js";
import { storyParts } from "@storytree/plugin-loader";
import { setupGuidance } from "@storytree/app-setup/setup";
import { decisionRights, readStandIns } from "@storytree/project-and-caller";
import { CONCEPTS } from "@storytree/shown-words";
import { CONTRACT_DEFINITION, habitsCard } from "./habits.js";

const ADOPTED_STORY_DEFINITION = "A story node owns one responsibility that you can state in one plain sentence, it has one reason to change, and every capability inside it serves that sentence and actually works with the others.";

async function sessionStart(harness = "claude-code", off?: readonly string[]): Promise<{ client: Client; harnessTools: readonly string[]; close(): Promise<void> }> {
  const folder = mkdtempSync(path.join(tmpdir(), "habits-card-"));
  if (off !== undefined) writeFileSync(path.join(folder, "settings.json"), JSON.stringify({ "modules-off": off }));
  const tools = createAgentTools({ folder, env: {}, setup: { storytreeHome: folder } });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await tools.server.connect(serverSide);
  const client = new Client({ name: harness, version: "test" });
  await client.connect(clientSide);
  return {
    client,
    harnessTools: tools.harnessTools,
    async close() {
      await client.close();
      await tools.close();
      rmSync(folder, { recursive: true, force: true });
    },
  };
}

test("7.1 the card names every tool the server has, and no tool the server lacks", async () => {
  const session = await sessionStart();
  try {
    const offered = (await session.client.listTools()).tools.map((tool) => tool.name).filter((tool) => !session.harnessTools.includes(tool)).sort();
    const taught = [...new Set([...habitsCard().matchAll(/`([^`]+)`/g)].map(([, name]) => name!))].sort();
    assert.deepEqual(taught, offered);
    for (const tool of ["list_own_runs", "list_all_runs", "stop_own_run", "clear_own_runs"]) assert.ok(taught.includes(tool), tool);
  } finally {
    await session.close();
  }
});

test("7.12 with a module switched off, the card handed at session start leaves out its section and those of the modules standing on it, names them switched off, and names no tool the server lacks", async () => {
  const session = await sessionStart("claude-code", ["arc-surface"]);
  try {
    const card = session.client.getInstructions() ?? "";
    const offered = (await session.client.listTools()).tools.map((tool) => tool.name).filter((tool) => !session.harnessTools.includes(tool)).sort();
    const taught = [...new Set([...card.matchAll(/`([^`]+)`/g)].map(([, name]) => name!))].sort();
    assert.deepEqual(taught.filter((tool) => !offered.includes(tool)), [], "every tool it teaches is served");
    assert.match(card, /Switched off on this computer, so not served here: app, arc-surface, forest, map-renderer\. The user switches one on with: storytree settings set module <module> on/);
    for (const section of setupGuidance) assert.ok(card.includes(section), `App setup's section stays: ${section.slice(0, 60)}`);
    for (const tool of ["check_setup", "set_up_project", "wire_pipeline"]) assert.ok(taught.includes(tool) && offered.includes(tool), `${tool} is still served and taught`);
  } finally {
    await session.close();
  }
});

test("7.13 with code review a factory plugin's, the card storytree hands still tells the agent to record its work on the plan, and holds none of the build loop's stops", async () => {
  const session = await sessionStart("claude-code");
  try {
    const card = session.client.getInstructions() ?? "";
    const taught = new Set([...card.matchAll(/`([^`]+)`/g)].map(([, name]) => name!));
    for (const tool of ["report", "land", "mark_built", "read_context", "close_increment", "queue_increment", "close_out"]) assert.ok(taught.has(tool), `the card does not teach ${tool}`);
    assert.doesNotMatch(card, /STOP|Red, then green/, "a stop of the build loop is still on the card");
  } finally {
    await session.close();
  }
});

test("7.14 with a factory plugin standing in for a switched-off module, the card handed at session start carries the plugin's sections in the module's place, not the module's own, and does not name the module switched off; one that cannot be loaded adds nothing and the module is named off", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "habits-card-factory-"));
  try {
    const plugin = path.join(folder, "factory", "plugins", "my-setup");
    mkdirSync(plugin, { recursive: true });
    writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ name: "my-setup", type: "module", exports: { "./guidance": "./guidance.js" }, storytree: { interface: 1, guidance: [{ from: "./guidance", export: "guidance" }] } }));
    writeFileSync(path.join(plugin, "guidance.js"), `export const guidance = ["Review each change with the reviewer before the gate."];\n`);
    const settings = (standIn: string) => ({ factory: path.join(folder, "factory"), "modules-off": ["app-setup"], "stand-ins": { "app-setup": standIn } });
    const card = (off: readonly string[], standIn: string) => {
      const home = mkdtempSync(path.join(folder, "home-"));
      writeFileSync(path.join(home, "settings.json"), JSON.stringify(settings(standIn)));
      return habitsCard(off, readStandIns(home));
    };
    const stoodIn = card(["app-setup"], "my-setup");
    assert.ok(stoodIn.includes("Review each change with the reviewer before the gate."), "the plugin's section is on the card");
    for (const section of setupGuidance) assert.ok(!stoodIn.includes(section), `the module's own section is left out: ${section.slice(0, 60)}`);
    assert.doesNotMatch(stoodIn, /Switched off on this computer/, "a module stood in for is served, not named off");
    assert.ok(stoodIn.indexOf("Review each change") < stoodIn.indexOf("If storytree says it isn't running"), "before the closing line");
    const missing = card(["app-setup"], "no-such-plugin");
    assert.ok(!missing.includes("Review each change"), "a plugin that cannot be loaded adds nothing");
    assert.match(missing, /Switched off on this computer, so not served here: app-setup\./);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("7.3 the tool server hands the card to the agent at the start of every session", async () => {
  for (const session of ["claude-code", "codex-mcp-client"]) {
    const started = await sessionStart(session);
    try {
      assert.equal(started.client.getInstructions(), habitsCard(), `session ${session}`);
    } finally {
      await started.close();
    }
  }
});

test("7.5 the card handed at session start says who decides what, and what no file moves", async () => {
  const rights = decisionRights();
  for (const kinds of [rights.decides, rights.asks, rights.honesty]) assert.ok(kinds.length > 0);
  const session = await sessionStart();
  try {
    const served = session.client.getInstructions() ?? "";
    for (const line of [...rights.decides, ...rights.asks, rights.delegations, rights.override, ...rights.honesty]) {
      assert.ok(served.includes(line), `the served card lacks: ${line}`);
    }
    const decides = served.split("\n").find((line) => line.startsWith("- Decide yourself")) ?? "";
    for (const test of ["no trade-off", "same outputs", "no new dependency", "no contract or user-facing change", "reversible"]) {
      assert.ok(decides.includes(test), `the card's decides line names ${test}: ${decides}`);
    }
    const asks = served.split("\n").find((line) => line.startsWith("- Ask the owner before")) ?? "";
    assert.ok(asks.includes("trade-off"), `the card's asks line sends any trade-off to the owner: ${asks}`);
  } finally {
    await session.close();
  }
});

test("7.8 the card handed at session start says what one contract is: a behaviour seen from outside, in its inputs, outputs and errors", async () => {
  assert.equal(CONTRACT_DEFINITION.split(/(?<=\.) /).length, 2, "two sentences");
  for (const word of ["outside", "inputs", "outputs", "errors"]) assert.ok(CONTRACT_DEFINITION.includes(word), `the definition lacks: ${word}`);
  const session = await sessionStart();
  try {
    assert.ok((session.client.getInstructions() ?? "").includes(CONTRACT_DEFINITION));
  } finally {
    await session.close();
  }
});

test("7.10 the card handed at session start is composed from the guidance each story package the server mounts declares in its manifest, in the manifests' order, between the server's own opening and closing lines", async () => {
  const parts = storyParts(path.resolve(import.meta.dirname, "../.."), "guidance");
  for (const story of ["@storytree/app-setup", "@storytree/library", "@storytree/map", "@storytree/project-and-caller", "@storytree/session-management"]) {
    assert.ok(parts.some((part) => part.package === story), `${story} declares no guidance`);
  }
  const session = await sessionStart();
  try {
    const served = session.client.getInstructions() ?? "";
    assert.ok(served.startsWith("storytree keeps this project's plan"), "the server's own opening is not first");
    assert.ok(served.endsWith("If storytree says it isn't running, carry on without it."), "the server's own closing is not last");
    let after = 0;
    for (const part of parts) {
      const declared = ((await import(part.module)) as Record<string, readonly string[]>)[part.export]!;
      for (const section of declared) {
        const at = served.indexOf(section, after);
        assert.ok(at >= after, `the served card lacks ${part.module}'s ${part.export}, in its place: ${section.slice(0, 60)}`);
        after = at + section.length;
      }
    }
  } finally {
    await session.close();
  }
});

test("7.11 the part of the card Claude Code keeps, its first 2,048 characters, tells the agent to plan work the user asks for in storytree before building it, even when the user never mentions storytree and the work is small, and names a story, capabilities and contracts as what to plan (regression: the stable acceptance run's first builds planned nothing, 2026-10-16)", async () => {
  const session = await sessionStart();
  try {
    const kept = (session.client.getInstructions() ?? "").slice(0, 2048);
    for (const said of [
      "When the user asks you to build or change something, plan it in storytree before you build it",
      "even when they never mention storytree and the work is small",
    ]) assert.ok(kept.includes(said), `the card's first 2,048 characters lack: ${said}`);
    const toPlan = kept.split("the work is small")[1]!.split("`queue_increment`")[0]!;
    for (const noun of [/\bstory\b/i, /\bcapabilities\b|\bcapability\b/i, /\bcontracts\b/i]) assert.match(toPlan, noun, `the card's first 2,048 characters do not name what to plan, ${noun}: ${toPlan}`);
    assert.ok(!kept.includes("a story for what they will be able to do"), "the kept planning guidance retains the old user-only story definition");
  } finally {
    await session.close();
  }
});

test("7.15 the card handed at session start says the layout the map draws for Python as for JavaScript: a story's pyproject.toml package with its module under src, and a test carrying its contract number in its name", async () => {
  const session = await sessionStart();
  try {
    const served = session.client.getInstructions() ?? "";
    for (const said of ["packages/<story>/pyproject.toml", "src/<module>", "test_2_3_", "test_<package>_2_3_", "a docstring's number is for reading only"]) {
      assert.ok(served.includes(said), `the served card lacks: ${said}`);
    }
  } finally {
    await session.close();
  }
});

test("7.16 the card handed at session start says to park and claim a change's increment before building it, never afterwards, and to park a small fix that adds or changes no contract on the active arc that owns its part, or on a new arc of its own, titled after it and done once it has landed, with no new story, capability or contract, anything bigger on an arc of its own; plan_story's guidance quotes the adopted story definition", async () => {
  const session = await sessionStart();
  try {
    const served = session.client.getInstructions() ?? "";
    for (const said of [
      "Queue the change's increment with `queue_increment` and `claim` it before you build, never afterwards to record work already done",
      "A small fix, adding or changing no contract, is one increment with a one-line objective on an active arc that owns its part, else on its own new arc: title and intent the fix's title, end state \"this fix has landed\". It plans no story, capability or contract (it may name one it restores); anything bigger gets its own arc.",
    ]) assert.ok(served.includes(said), `the served card lacks: ${said}`);
    const planStory = served.split("\n").find((line) => line.startsWith("- Plan a story ")) ?? "";
    assert.ok(planStory.includes(ADOPTED_STORY_DEFINITION), `plan_story's served guidance lacks the adopted sentence: ${planStory}`);
    assert.ok(!planStory.includes("something a user can do"), `plan_story's served guidance retains the old user-only definition: ${planStory}`);
  } finally {
    await session.close();
  }
});

test("7.17 the card handed at session start says the packages/<story> layout is for new stories, that an existing repository's code is drawn in place once `import_project` maps it, and that the agent names and describes the capabilities storytree draws, never redrawing them (regression: an agent on an unimported flat repository told the user the map could not draw it, 2026-11-06)", async () => {
  const session = await sessionStart();
  try {
    const served = session.client.getInstructions() ?? "";
    for (const said of [
      "This is the layout for new stories",
      "An existing repository's code, whatever its layout, is drawn where it is once `import_project` maps it",
      "maps it: name and describe its capabilities, never redraw them",
    ]) assert.ok(served.includes(said), `the served card lacks: ${said}`);
  } finally {
    await session.close();
  }
});

test("7.18 · the card handed at session start says mapping an existing repository includes running its tests, in the agent's own shell (ADR-1275 D3)", async () => {
  const session = await sessionStart();
  try {
    const served = session.client.getInstructions() ?? "";
    assert.ok(served.includes("Mapping includes running the repository's tests in your shell"), "the served card says mapping runs the tests");
  } finally {
    await session.close();
  }
});

test("7.19 · the card handed at session start says that once an imported repository's tests have run, the agent plans one arc whose increments fix its red capabilities, each naming its capability, and carry the user's own requests (ADR-1271)", async () => {
  const session = await sessionStart();
  try {
    const served = session.client.getInstructions() ?? "";
    assert.ok(served.includes("planning one arc: an increment per red capability, naming it"), "the served card asks for the one fix arc");
    assert.ok(served.includes("naming it, and the user's own requests"), "the served card carries the user's requests on it");
  } finally {
    await session.close();
  }
});

test("7.20 · the card handed at session start and plan_contract's description say a contract goes on the part whose behaviour it pins, and a guarantee about what passes between two parts on their edge, even when every test drives the whole service through one entry point (regression: the sixth checkbox guided run planned all 21 contracts on its HTTP entry point, 2026-11-09)", async () => {
  const session = await sessionStart();
  try {
    const served = session.client.getInstructions() ?? "";
    const { tools } = await session.client.listTools();
    const planContract = tools.find((tool) => tool.name === "plan_contract")?.description ?? "";
    for (const [where, text] of [["the served card", served], ["plan_contract's description", planContract]] as const) {
      assert.ok(text.includes("A contract goes on the part whose behaviour it pins"), `${where} places a contract on the part it pins`);
      assert.ok(text.includes("even when every test drives the whole service through one entry point"), `${where} places it there though the tests enter elsewhere`);
      assert.ok(text.includes("a guarantee about what passes between two parts goes on their edge"), `${where} places a guarantee between two parts on their edge`);
    }
  } finally {
    await session.close();
  }
});

test("7.21 · the card handed at session start and plan_contract's description say to plan contracts from where each fault was found, not from the list of tests, so each part or link at fault gets a contract of its own (regression: the ninth checkbox guided run put all 15 planned contracts on its HTTP entry point, 2026-11-12)", async () => {
  const session = await sessionStart();
  try {
    const served = session.client.getInstructions() ?? "";
    const { tools } = await session.client.listTools();
    const planContract = tools.find((tool) => tool.name === "plan_contract")?.description ?? "";
    for (const [where, text] of [["the served card", served], ["plan_contract's description", planContract]] as const) {
      assert.ok(text.includes("plan from where you found each fault, not from the list of tests"), `${where} plans from the diagnosis, not the tests`);
      assert.ok(text.includes("so each part or link at fault gets a contract of its own"), `${where} gives each part or link at fault its own contract`);
    }
  } finally {
    await session.close();
  }
});

test("7.22 · the card handed at session start says the tools use the library's words for capability, arc and increment, and names the shown word the user sees for each, read from the one table of shown words (ADR-1318)", async () => {
  const session = await sessionStart();
  try {
    const served = session.client.getInstructions() ?? "";
    for (const concept of ["capability", "arc", "increment"] as const) {
      assert.ok(served.includes(`"${CONCEPTS[concept].one}" for ${concept}`), `the served card names no shown word for ${concept}`);
    }
  } finally {
    await session.close();
  }
});
