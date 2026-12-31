import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { connect } from "@storytree/library";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "@storytree/library/testing/pg";
import { VerbRefusal } from "@storytree/library/verbs";
import { removeTemp } from "@storytree/test-waits";
import { workRecords } from "@storytree/work-records";

import { PLUGIN_INTERFACE } from "./factory.js";

const PLAN = {
  story: { title: "Talk to storytree by voice", description: "The owner reaches storytree by voice" },
  capabilities: [
    { title: "1 · The address and its guards", proposed: false, contracts: [{ title: "1.1 · A wrong path is answered 404" }, { title: "1.2 · A wrong method is answered 405" }] },
    { title: "2 · The read tools", proposed: false, contracts: [{ title: "2.1 · catch_up says what needs the owner" }] },
  ],
};

test("5.14 · A plugin's manifest names its plan file inside its folder: `plugin check` counts its capabilities, and `plugin import-plan` writes it into the project's plan, adopting a story the first time, saying what it added, edited, retired and kept; a plan outside the plugin's folder, or not JSON, is refused saying why", async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "storytree-home-"));
  const saved = process.env.STORYTREE_HOME;
  process.env.STORYTREE_HOME = home;
  t.after(() => {
    if (saved === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = saved;
    rmSync(home, { recursive: true, force: true });
  });
  const plugin = path.join(home, "your-factory", "plugins", "voice");
  mkdirSync(plugin, { recursive: true });
  const manifest = (plan: string) => writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ name: "voice", storytree: { interface: PLUGIN_INTERFACE, plan } }));
  manifest("./plan.json");
  writeFileSync(path.join(plugin, "plan.json"), JSON.stringify(PLAN));

  const { PLUGIN_FAMILIES } = await import("./verbs.js");
  const verb = (name: string) => PLUGIN_FAMILIES[0]!.verbs.find((each) => "name" in each.command && each.command.name === name)!;
  const words = { door: "command" as const, say: (step: { command?: string }) => `storytree ${step.command}` };
  assert.match((await verb("check").act({ plugin: "voice" } as never, { folder: home } as never, words)).text, /voice would load: it adds plan \(2\)/);

  const run = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    const library = await storytree.openProject(run);
    const story = await library.addStory({ title: "Voice" });
    const address = await library.addCapability({ title: "1 · The address and its guards", story: story.id, proposed: false });
    const kept = await library.addContract({ title: "1.1 · A wrong path is answered 404", capability: address.id });
    const importPlan = (inputs: Record<string, unknown>) => verb("import-plan").act(inputs as never, { folder: home, project: run, library, session: "test" } as never, words);

    const first = await importPlan({ plugin: "voice", adopt: story.id });
    assert.equal(first.text, `Imported voice's plan into ${story.id}: 3 added, 1 edited, 0 retired, 2 kept.`);
    const { stories } = await library.projectTree();
    const voice = stories.find(({ id }) => id === story.id)!;
    assert.equal(voice.plugin, "voice");
    assert.deepEqual(voice.capabilities.map(({ title, contracts }) => [title, contracts.map((contract) => contract.title)]), PLAN.capabilities.map(({ title, contracts }) => [title, contracts.map((contract) => contract.title)]));
    assert.equal(voice.capabilities[0]!.contracts[0]!.id, kept.id, "a promise already planned keeps its id, and so its health");
    assert.equal((await importPlan({ plugin: "voice" })).text, `Imported voice's plan into ${story.id}: 0 added, 0 edited, 0 retired, 6 kept.`);

    manifest("../plan.json");
    await assert.rejects(importPlan({ plugin: "voice" }), (error: unknown) => error instanceof VerbRefusal && /outside its own folder/.test(error.message));
    manifest("./plan.json");
    writeFileSync(path.join(plugin, "plan.json"), "{ not json");
    await assert.rejects(importPlan({ plugin: "voice" }), (error: unknown) => error instanceof VerbRefusal && /plan\.json is not JSON/.test(error.message));
  } finally {
    await storytree.close();
    await dropTestDatabases([`storytree_${run}`]);
  }
});

test("5.18 · `plugin import-plan <plugin> --from <folder>` reads the plugin's plan from that factory folder instead of this computer's, so a lane imports from its own factory worktree right after its push; a folder that is not there is refused saying so", async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "storytree-home-"));
  const saved = process.env.STORYTREE_HOME;
  process.env.STORYTREE_HOME = home;
  t.after(async () => {
    if (saved === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = saved;
    await removeTemp(home);
  });
  const worktree = path.join(home, "factory-worktree");
  const plugin = path.join(worktree, "plugins", "voice");
  mkdirSync(plugin, { recursive: true });
  writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ name: "voice", storytree: { interface: PLUGIN_INTERFACE, plan: "./plan.json" } }));
  writeFileSync(path.join(plugin, "plan.json"), JSON.stringify(PLAN));

  const { PLUGIN_FAMILIES } = await import("./verbs.js");
  const importVerb = PLUGIN_FAMILIES[0]!.verbs.find((each) => "name" in each.command && each.command.name === "import-plan")!;
  const words = { door: "command" as const, say: (step: { command?: string }) => `storytree ${step.command}` };
  const run = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    const library = await storytree.openProject(run);
    const importPlan = (inputs: Record<string, unknown>) => importVerb.act(inputs as never, { folder: home, project: run, library, session: "test" } as never, words);

    await assert.rejects(importPlan({ plugin: "voice" }), (error: unknown) => error instanceof VerbRefusal && /no plugin called voice/.test(error.message), "this computer's own factory folder holds no voice yet");
    const done = await importPlan({ plugin: "voice", from: worktree });
    assert.match(done.text, /^Imported voice's plan into story_\w+: 6 added, 0 edited, 0 retired, 0 kept\.$/);
    const { stories } = await library.projectTree();
    assert.deepEqual(stories.find(({ plugin: named }) => named === "voice")!.capabilities.map(({ title }) => title), PLAN.capabilities.map(({ title }) => title));

    const gone = path.join(home, "no-such-worktree");
    await assert.rejects(importPlan({ plugin: "voice", from: gone }), (error: unknown) => error instanceof VerbRefusal && error.message.includes(path.join(gone, "plugins", "voice")));
  } finally {
    await storytree.close();
    await dropTestDatabases([`storytree_${run}`]);
  }
});

test("5.23 · `plugin import-plan` from a git checkout retires only what a committed version of the plugin's plan in that checkout's history held, so a folder cut before another lane's landing leaves that lane's capabilities and contracts live, saying how many it left and to merge the factory's main; a re-import after the merge keeps their ids", async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "storytree-home-"));
  const saved = process.env.STORYTREE_HOME;
  process.env.STORYTREE_HOME = home;
  t.after(async () => {
    if (saved === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = saved;
    await removeTemp(home);
  });
  const factory = path.join(home, "factory");
  const stale = path.join(home, "stale-worktree");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=lane", "-c", "user.email=lane@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "pipe" });
  const writePlan = (folder: string, plan: unknown) => {
    const plugin = path.join(folder, "plugins", "voice");
    mkdirSync(plugin, { recursive: true });
    writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ name: "voice", storytree: { interface: PLUGIN_INTERFACE, plan: "./plan.json" } }));
    writeFileSync(path.join(plugin, "plan.json"), JSON.stringify(plan, null, 2));
  };
  const address = (contracts: string[]) => ({ story: { title: "Voice" }, capabilities: [{ title: "1 · The address", contracts: contracts.map((title) => ({ title })) }] });
  mkdirSync(factory);
  git(factory, "init", "-q", "-b", "main");
  writePlan(factory, address(["1.1 · A wrong path is answered 404"]));
  git(factory, "add", ".");
  git(factory, "commit", "-q", "-m", "voice's plan");
  git(factory, "worktree", "add", "-q", "-b", "lane", stale);
  writePlan(factory, address(["1.1 · A wrong path is answered 404", "1.2 · A wrong method is answered 405"]));
  git(factory, "commit", "-q", "-am", "1.2 lands");

  const { PLUGIN_FAMILIES } = await import("./verbs.js");
  const importVerb = PLUGIN_FAMILIES[0]!.verbs.find((each) => "name" in each.command && each.command.name === "import-plan")!;
  const words = { door: "command" as const, say: (step: { command?: string }) => `storytree ${step.command}` };
  const run = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    const library = await storytree.openProject(run);
    const importPlan = (from: string) => importVerb.act({ plugin: "voice", from } as never, { folder: home, project: run, library, session: "test" } as never, words);
    const contracts = async () => (await library.projectTree()).stories.find(({ plugin }) => plugin === "voice")!.capabilities[0]!.contracts.map(({ id, title }) => [title, id] as const).sort(([a], [b]) => a.localeCompare(b));

    await importPlan(factory);
    const landed = await contracts();
    assert.equal(landed.length, 2);
    const oneTwo = landed.find(([title]) => title.startsWith("1.2"))!;

    const left = await importPlan(stale);
    assert.match(left.text, /: 0 added, 0 edited, 0 retired, 3 kept, 1 left\n/, "the stale folder retires nothing another lane landed");
    assert.match(left.text, new RegExp(`${oneTwo[1]}.*merge the factory's main`));
    assert.deepEqual(await contracts(), landed, "1.2 stays live under its id");

    git(stale, "merge", "-q", "main");
    assert.match((await importPlan(stale)).text, /: 0 added, 0 edited, 0 retired, 4 kept\.$/);
    assert.deepEqual(await contracts(), landed, "a re-import after the merge keeps the ids");

    writeFileSync(path.join(stale, "plugins", "voice", "plan.json"), "{ not json");
    git(stale, "commit", "-q", "-am", "a broken plan");
    writePlan(stale, address(["1.1 · A wrong path is answered 404"]));
    git(stale, "commit", "-q", "-am", "1.2 goes");
    assert.match((await importPlan(stale)).text, /: 0 added, 0 edited, 1 retired, 3 kept\.$/);
  } finally {
    await storytree.close();
    await dropTestDatabases([`storytree_${run}`]);
  }
});

test("5.24 · `plugin import-plan` from a git checkout edits a kept capability's or contract's text only from a value a committed version of the plugin's plan there held, so a folder cut before another lane retitled a contract leaves the new title, saying which it left and to merge the factory's main; after the merge its own edit is written", async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "storytree-home-"));
  const saved = process.env.STORYTREE_HOME;
  process.env.STORYTREE_HOME = home;
  t.after(async () => {
    if (saved === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = saved;
    await removeTemp(home);
  });
  const factory = path.join(home, "factory");
  const stale = path.join(home, "stale-worktree");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=lane", "-c", "user.email=lane@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "pipe" });
  const writePlan = (folder: string, contract: string, description: string) => {
    const plugin = path.join(folder, "plugins", "voice");
    mkdirSync(plugin, { recursive: true });
    writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ name: "voice", storytree: { interface: PLUGIN_INTERFACE, plan: "./plan.json" } }));
    writeFileSync(path.join(plugin, "plan.json"), JSON.stringify({ story: { title: "Voice" }, capabilities: [{ title: "1 · The address", description, contracts: [{ title: contract }] }] }, null, 2));
  };
  mkdirSync(factory);
  git(factory, "init", "-q", "-b", "main");
  writePlan(factory, "1.1 · A wrong path is answered 404", "Where it listens.");
  git(factory, "add", ".");
  git(factory, "commit", "-q", "-m", "voice's plan");
  git(factory, "worktree", "add", "-q", "-b", "lane", stale);
  writePlan(factory, "1.1 · A wrong path is answered 404 with its reason", "Where it listens.");
  git(factory, "commit", "-q", "-am", "1.1 retitled");

  const { PLUGIN_FAMILIES } = await import("./verbs.js");
  const importVerb = PLUGIN_FAMILIES[0]!.verbs.find((each) => "name" in each.command && each.command.name === "import-plan")!;
  const words = { door: "command" as const, say: (step: { command?: string }) => `storytree ${step.command}` };
  const run = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    const library = await storytree.openProject(run);
    const importPlan = (from: string) => importVerb.act({ plugin: "voice", from } as never, { folder: home, project: run, library, session: "test" } as never, words);
    const read = async () => {
      const capability = (await library.projectTree()).stories.find(({ plugin }) => plugin === "voice")!.capabilities[0]!;
      return { description: capability.description, contract: capability.contracts[0]! };
    };

    await importPlan(factory);
    const landed = await read();

    writePlan(stale, "1.1 · A wrong path is answered 404", "The port and path it listens on.");
    git(stale, "commit", "-q", "-am", "a clearer description");
    const stood = await importPlan(stale);
    assert.match(stood.text, /: 0 added, 1 edited, 0 retired, 2 kept, 1 stood\n/, "the stale folder writes back no title another lane changed");
    assert.match(stood.text, new RegExp(`${landed.contract.id}.*merge the factory's main`));
    assert.deepEqual(await read(), { description: "The port and path it listens on.", contract: landed.contract }, "its own edit is written, the retitle stands");

    git(stale, "merge", "-q", "main");
    assert.match((await importPlan(stale)).text, /: 0 added, 0 edited, 0 retired, 3 kept\.$/);
    writePlan(stale, "1.1 · A wrong path or method is answered 404", "The port and path it listens on.");
    git(stale, "commit", "-q", "-am", "1.1 retitled again");
    assert.match((await importPlan(stale)).text, /: 0 added, 1 edited, 0 retired, 2 kept\.$/, "after the merge its own retitle is written");
    assert.equal((await read()).contract.title, "1.1 · A wrong path or method is answered 404");
  } finally {
    await storytree.close();
    await dropTestDatabases([`storytree_${run}`]);
  }
});

test("5.29 · `plugin import-plan` that retires a capability its plan no longer holds retires every live edge from or to that capability in the same import, so no live edge names a retired capability, and leaves the edges between the capabilities it keeps live", async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "storytree-home-"));
  const saved = process.env.STORYTREE_HOME;
  process.env.STORYTREE_HOME = home;
  t.after(async () => {
    if (saved === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = saved;
    await removeTemp(home);
  });
  const plugin = path.join(home, "your-factory", "plugins", "voice");
  mkdirSync(plugin, { recursive: true });
  writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ name: "voice", storytree: { interface: PLUGIN_INTERFACE, plan: "./plan.json" } }));
  const capability = (number: number, title: string, dependsOn?: string[]) => ({ title: `${number} · ${title}`, proposed: false, ...(dependsOn === undefined ? {} : { dependsOn }), contracts: [{ title: `${number}.1 · ${title} holds` }] });
  const writePlan = (capabilities: unknown[]) => writeFileSync(path.join(plugin, "plan.json"), JSON.stringify({ story: { title: "Voice" }, capabilities }));

  const { PLUGIN_FAMILIES } = await import("./verbs.js");
  const importVerb = PLUGIN_FAMILIES[0]!.verbs.find((each) => "name" in each.command && each.command.name === "import-plan")!;
  const words = { door: "command" as const, say: (step: { command?: string }) => `storytree ${step.command}` };
  const run = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    const library = await storytree.openProject(run);
    const importPlan = () => importVerb.act({ plugin: "voice" } as never, { folder: home, project: run, library, session: "test" } as never, words);
    const capabilityIds = async () => new Map((await library.projectTree()).stories.find(({ plugin: named }) => named === "voice")!.capabilities.map(({ id, title }) => [Number.parseInt(title, 10), id] as const));
    const liveEdges = async () => (await library.list("edge")).map(({ fields }) => `${fields.from}>${fields.to}`).sort();

    writePlan([capability(1, "The address"), capability(2, "The tools"), capability(3, "The guards")]);
    await importPlan();
    const ids = await capabilityIds();
    const [one, two, three] = [ids.get(1)!, ids.get(2)!, ids.get(3)!];
    writePlan([capability(1, "The address", [two, three]), capability(2, "The tools", [three]), capability(3, "The guards")]);
    await importPlan();
    assert.deepEqual(await liveEdges(), [`${one}>${two}`, `${one}>${three}`, `${two}>${three}`].sort());

    writePlan([capability(1, "The address", [two, three]), capability(3, "The guards")]);
    const dropped = await importPlan();
    assert.match(dropped.text, /: 0 added, 0 edited, 4 retired, \d+ kept\.$/, "it retires the capability, its contract and the two edges");

    assert.deepEqual([...(await capabilityIds()).keys()].sort(), [1, 3], "capability 2 is retired");
    assert.deepEqual(await liveEdges(), [`${one}>${three}`], "the edge to 2 and the edge from 2 are retired with it; the edge between the kept capabilities stays");
  } finally {
    await storytree.close();
    await dropTestDatabases([`storytree_${run}`]);
  }
});

test("5.27 · `plugin import-plan` refuses, writing nothing, when any contract it would add, edit or retire is on a capability another live session holds (by claim, or on the capabilities list of the increment it holds), naming the contract, the capability, the holder and the wait to set, as `library edit` does; the importing session's own claims, and a person's import, are not refused", async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "storytree-home-"));
  const saved = process.env.STORYTREE_HOME;
  process.env.STORYTREE_HOME = home;
  t.after(async () => {
    if (saved === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = saved;
    await removeTemp(home);
  });
  const plugin = path.join(home, "your-factory", "plugins", "voice");
  mkdirSync(plugin, { recursive: true });
  writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ name: "voice", storytree: { interface: PLUGIN_INTERFACE, plan: "./plan.json" } }));
  const writePlan = (address: string[], reads: string[]) => writeFileSync(path.join(plugin, "plan.json"), JSON.stringify({
    story: { title: "Voice" },
    capabilities: [
      { title: "1 · The address", contracts: address.map((title) => ({ title })) },
      { title: "2 · The read tools", contracts: reads.map((title) => ({ title })) },
    ],
  }));
  writePlan(["1.1 · A wrong path is answered 404", "1.2 · A wrong method is answered 405"], ["2.1 · catch_up says what needs the owner"]);

  const { PLUGIN_FAMILIES } = await import("./verbs.js");
  const importVerb = PLUGIN_FAMILIES[0]!.verbs.find((each) => "name" in each.command && each.command.name === "import-plan")!;
  const words = { door: "command" as const, say: (step: { command?: string }) => `storytree ${step.command}` };
  const run = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    const library = await storytree.openProject(run);
    let claims: unknown[] = [];
    const importAs = (session: string) => importVerb.act({ plugin: "voice" } as never, { folder: home, project: run, library, session, claims: async () => claims } as never, words);
    await importAs("lane");
    const tree = async () => (await library.projectTree()).stories.find(({ plugin: named }) => named === "voice")!;
    const [address] = (await tree()).capabilities;
    const held = address!.contracts.find(({ title }) => title.startsWith("1.1"))!;
    const before = await library.projectTree();

    writePlan(["1.1 · A wrong path is answered 404 with its reason", "1.3 · A wrong host is answered 421"], ["2.1 · catch_up says what needs the owner, newest first"]);
    const names = (holder: string) => (error: unknown) =>
      error instanceof VerbRefusal && error.message.includes(held.id) && error.message.includes(address!.id) && error.message.includes(holder) && error.message.includes(`on: ${address!.id}`);

    claims = [{ session: "form-lane", capability: address!.id, since: "2026-12-04T00:00:00.000Z", holder: "live" }];
    await assert.rejects(importAs("lane"), names("form-lane"), "another session's claim on the capability refuses the import");
    assert.deepEqual(await library.projectTree(), before, "nothing was added, edited or retired, on the held capability or on the other");

    const arc = await workRecords(library).createArc({ title: "Voice", intent: "Talk", endState: "Talks" });
    const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "Address", objective: "Guard it", body: "Red then green", capabilities: [address!.id] });
    const listed = await library.projectTree();
    claims = [{ session: "listing-lane", increment: increment.id, since: "2026-12-04T00:00:00.000Z", branch: "claude/address", holder: "live" }];
    await assert.rejects(importAs("lane"), names("listing-lane"), "another session's increment listing the capability refuses the import");
    assert.deepEqual(await library.projectTree(), listed, "nothing was written");

    claims = [{ session: "lane", capability: address!.id, since: "2026-12-04T00:00:00.000Z", holder: "live" }];
    assert.match((await importAs("lane")).text, /: 1 added, 2 edited, 1 retired, 3 kept\.$/, "the importing session's own claim is not refused");
    assert.equal((await tree()).capabilities[1]!.contracts[0]!.title, "2.1 · catch_up says what needs the owner, newest first");

    writePlan(["1.1 · A wrong path is answered 404"], ["2.1 · catch_up says what needs the owner"]);
    claims = [{ session: "form-lane", capability: address!.id, since: "2026-12-04T00:00:00.000Z", holder: "live" }];
    assert.match((await importAs("person:owner")).text, /^Imported voice's plan into story_\w+: 0 added, 2 edited, 1 retired, 3 kept\.$/, "a person's import is not refused");
  } finally {
    await storytree.close();
    await dropTestDatabases([`storytree_${run}`]);
  }
});

test("5.28 · `plugin import-plan` from a git checkout refuses, writing nothing, while the plugin's plan file there is not committed as it stands (edited since its commit, or never committed), saying to commit it and land that commit on the factory's main; a committed plan imports as before", async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "storytree-home-"));
  const saved = process.env.STORYTREE_HOME;
  process.env.STORYTREE_HOME = home;
  t.after(async () => {
    if (saved === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = saved;
    await removeTemp(home);
  });
  const factory = path.join(home, "factory");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=lane", "-c", "user.email=lane@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "pipe" });
  const writeManifest = (plugin: string) => {
    const folder = path.join(factory, "plugins", plugin);
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, "package.json"), JSON.stringify({ name: plugin, storytree: { interface: PLUGIN_INTERFACE, plan: "./plan.json" } }));
  };
  const writePlan = (plugin: string, contracts: string[]) => {
    writeManifest(plugin);
    writeFileSync(path.join(factory, "plugins", plugin, "plan.json"), JSON.stringify({ story: { title: plugin }, capabilities: [{ title: "1 · The address", contracts: contracts.map((title) => ({ title })) }] }, null, 2));
  };
  mkdirSync(factory);
  git(factory, "init", "-q", "-b", "main");
  writePlan("voice", ["1.1 · A wrong path is answered 404"]);
  writeManifest("echo");
  git(factory, "add", ".");
  git(factory, "commit", "-q", "-m", "voice's plan, echo's manifest");

  const { PLUGIN_FAMILIES } = await import("./verbs.js");
  const importVerb = PLUGIN_FAMILIES[0]!.verbs.find((each) => "name" in each.command && each.command.name === "import-plan")!;
  const words = { door: "command" as const, say: (step: { command?: string }) => `storytree ${step.command}` };
  const run = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    const library = await storytree.openProject(run);
    const importPlan = (plugin: string) => importVerb.act({ plugin, from: factory } as never, { folder: home, project: run, library, session: "test" } as never, words);
    const titles = async (plugin: string) => (await library.projectTree()).stories.find(({ plugin: named }) => named === plugin)?.capabilities.flatMap(({ contracts }) => contracts.map(({ title }) => title)).sort();
    const refusedToCommit = (error: unknown) => error instanceof VerbRefusal && /commit/.test(error.message) && /plan\.json/.test(error.message) && /factory's main/.test(error.message);

    assert.match((await importPlan("voice")).text, /: 3 added, 0 edited, 0 retired, 0 kept\.$/);
    assert.deepEqual(await titles("voice"), ["1.1 · A wrong path is answered 404"]);

    writePlan("voice", ["1.1 · A wrong path is answered 404", "1.2 · A wrong method is answered 405"]);
    await assert.rejects(importPlan("voice"), refusedToCommit, "an edited, uncommitted plan is refused");
    assert.deepEqual(await titles("voice"), ["1.1 · A wrong path is answered 404"], "the refused import wrote nothing");

    writePlan("echo", ["1.1 · A wrong path is answered 404"]);
    await assert.rejects(importPlan("echo"), refusedToCommit, "a plan never committed is refused");
    assert.equal(await titles("echo"), undefined, "the refused import adopted no story");

    git(factory, "add", ".");
    git(factory, "commit", "-q", "-m", "1.2 and echo's plan");
    assert.match((await importPlan("voice")).text, /: 1 added, 0 edited, 0 retired, 3 kept\.$/);
    assert.deepEqual(await titles("voice"), ["1.1 · A wrong path is answered 404", "1.2 · A wrong method is answered 405"]);
    assert.match((await importPlan("echo")).text, /: 3 added, 0 edited, 0 retired, 0 kept\.$/);
    assert.deepEqual(await titles("echo"), ["1.1 · A wrong path is answered 404"]);
  } finally {
    await storytree.close();
    await dropTestDatabases([`storytree_${run}`]);
  }
});
