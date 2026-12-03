// Capability 5 · Claims
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { connect } from "@storytree/library";

import { openActivityLog } from "../activity/index.js";
import { declaredInTests } from "../testing/declared.js";
import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { claim, closed, release } from "./claims.js";
import { editRefusal, refusalMessage } from "./edit-gate.js";

test("5.31 an edit tool aimed at a capability its session's claimed increment does not list, or that another live session holds by claim or on its increment's list, is refused before the edit, naming the way through or the holder; a file that declares no capability, or a session's own listed capability, is never refused (ADR-0949 D3)", async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    await withTempDir(async (checkout) => {
      const library = await storytree.openProject(project);
      const story = await library.addStory({ title: "Visitor can sign up" });
      const form = (await library.addCapability({ title: "1 · Email form", story: story.id })).id;
      const reset = (await library.addCapability({ title: "2 · Password reset", story: story.id })).id;
      const arc = await library.createArc({ title: "Launch sign-up", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
      const park = async (title: string, capabilities: string[]) => (await library.addIncrement({ arc: arc.id, title, objective: title, body: title, capabilities })).id;
      const src = path.join(checkout, "packages", "visitor-can-sign-up", "src");
      mkdirSync(src, { recursive: true });
      writeFileSync(path.join(src, "form.ts"), "/**\n * Capability 1 · Email form: the form.\n */\nexport const form = 1;\n");
      writeFileSync(path.join(src, "reset.ts"), "/**\n * Capability 2 · Password reset: the link.\n */\nexport const reset = 1;\n");
      writeFileSync(path.join(src, "notes.ts"), "export const notes = 1;\n");
      const as = (session: string) => ({ log, library, project, session, harness: "claude-code", folder: checkout });
      const gate = (session: string, file: string, text?: string) => editRefusal(as(session), checkout, [{ path: path.join(src, file), ...(text === undefined ? {} : { text }) }], declaredInTests);

      const mine = await park("email form", [form]);
      assert.equal((await claim(as("A"), mine, "driving the email form")).ok, true);
      assert.equal(await gate("A", "form.ts"), undefined, "a capability on the session's own list");
      assert.equal(await gate("A", "notes.ts"), undefined, "a file that declares no capability");
      const unlisted = await gate("A", "reset.ts");
      assert.deepEqual(unlisted && { ...unlisted }, { refused: "unlisted", capability: reset, title: "2 · Password reset", file: "packages/visitor-can-sign-up/src/reset.ts", increment: mine, listed: [form] });
      assert.match(refusalMessage(unlisted!), new RegExp(`storytree arc increment edit ${mine} --capabilities ${form},${reset}`));
      assert.equal((await gate("A", "new.ts", "/**\n * Capability 2 · Password reset\n */\n"))?.refused, "unlisted", "a new file is read from the text the tool will write");
      const placedBy = (lookup: Map<string, string>) => async () => lookup;
      assert.equal(await editRefusal(as("A"), checkout, [{ path: path.join(src, "reset.ts") }], placedBy(new Map())), undefined, "a file is placed only by the lookup the gate is given");
      assert.equal((await editRefusal(as("A"), checkout, [{ path: path.join(src, "notes.ts") }], placedBy(new Map([["packages/visitor-can-sign-up/src/notes.ts", reset]]))))?.refused, "unlisted", "whatever the file's text says");
      const onEach = await editRefusal(as("A"), checkout, [{ path: path.join(src, "notes.ts") }], async () => new Map([["packages/visitor-can-sign-up/src/notes.ts", [form, reset]]]));
      assert.deepEqual(onEach && { ...onEach }, { refused: "unlisted", capability: reset, title: "2 · Password reset", file: "packages/visitor-can-sign-up/src/notes.ts", increment: mine, listed: [form] }, "an edit placed on several capabilities, as a capability.json's is, asks for each, the second included");

      const theirs = await park("password reset", [reset]);
      assert.equal((await claim(as("B"), theirs, "driving the reset")).ok, true);
      await library.editIncrement(mine, { capabilities: [form, reset] });
      const held = await gate("A", "reset.ts");
      assert.equal(held?.refused, "held");
      assert.equal(held?.refused === "held" ? [held.holder.session, held.on].join(" ") : undefined, `B ${theirs}`, "held on the list of B's increment");
      assert.match(refusalMessage(held!), /session B holds it on the capabilities list/);
      assert.equal((await gate("C", "reset.ts"))?.refused, "held", "a session holding no increment is still refused what another holds");
      const refusals = await log.lines(project, { kinds: ["claim-refused"] });
      assert.deepEqual(refusals.map((line) => line.kind === "claim-refused" && [line.session, line.capability, line.under]), [["A", reset, mine], ["C", reset, undefined]], "each refusal is in the activity log, under the increment its session drives (5.38)");

      assert.equal((await release(as("A"), mine)).ok, true);
      assert.equal((await claim(as("B"), form, "a quick fix to the form")).ok, true);
      assert.equal((await claim(as("A"), mine, "driving the email form")).ok, true);
      assert.equal((await gate("A", "form.ts"))?.refused, "held", "a capability another session claimed itself");
      assert.equal((await release(as("B"), form)).ok, true);

      await closed(as("B"), theirs, "withdrawn");
      assert.equal(await gate("A", "reset.ts"), undefined, "once B's increment closes, its list holds nothing");
    });
  } finally {
    try {
      await log.close();
      await storytree.close();
    } finally {
      await dropTestProjects([project]);
    }
  }
});

test("5.31 an edit placed on several capabilities is refused in one message naming every one it lacks, each unlisted capability and each held one with its holder, with one command to list the unlisted ones beside the listed and one to claim them", async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    await withTempDir(async (checkout) => {
      const library = await storytree.openProject(project);
      const story = await library.addStory({ title: "Visitor can sign up" });
      const [form, reset, terms] = (await Promise.all(["1 · Email form", "2 · Password reset", "3 · Terms"].map(async (title) => (await library.addCapability({ title, story: story.id })).id))) as [string, string, string];
      const arc = await library.createArc({ title: "Launch sign-up", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
      const mine = (await library.addIncrement({ arc: arc.id, title: "email form", objective: "email form", body: "email form", capabilities: [form] })).id;
      const src = path.join(checkout, "packages", "visitor-can-sign-up", "src");
      mkdirSync(src, { recursive: true });
      writeFileSync(path.join(src, "capability.json"), "{}\n");
      const as = (session: string) => ({ log, library, project, session, harness: "claude-code", folder: checkout });
      const gate = async () => {
        const refusal = await editRefusal(as("A"), checkout, [{ path: path.join(src, "capability.json") }], async () => new Map([["packages/visitor-can-sign-up/src/capability.json", [form, reset, terms]]]));
        return refusalMessage(refusal!);
      };
      const times = (text: string, part: string) => text.split(part).length - 1;
      assert.equal((await claim(as("A"), mine, "driving the email form")).ok, true);

      const unlisted = await gate();
      assert.match(unlisted, /2 · Password reset/);
      assert.match(unlisted, /3 · Terms/);
      assert.equal(times(unlisted, "storytree arc increment edit"), 1, "one command to list them");
      assert.match(unlisted, new RegExp(`storytree arc increment edit ${mine} --capabilities ${form},${reset},${terms}(?![\\w,])`));
      assert.equal(times(unlisted, "storytree workspace claim"), 1, "one command to claim them");
      assert.match(unlisted, new RegExp(`storytree workspace claim ${reset} ${terms} --reason`));
      assert.equal(unlisted.includes("Back off"), false, "nothing is held, so nothing to back off from");

      assert.equal((await claim(as("B"), reset, "the reset link")).ok, true);
      const mixed = await gate();
      assert.match(mixed, /2 · Password reset/);
      assert.match(mixed, /session B/);
      assert.match(mixed, /3 · Terms/);
      assert.equal(times(mixed, "storytree arc increment edit"), 1);
      assert.match(mixed, new RegExp(`storytree arc increment edit ${mine} --capabilities ${form},${terms}(?![\\w,])`));
      assert.equal(times(mixed, "storytree workspace claim"), 1);
      assert.match(mixed, new RegExp(`storytree workspace claim ${terms} --reason`));
      assert.equal(mixed.includes("on the capabilities list of"), false, "a direct claim is not said to be held on a list");
      assert.match(mixed, /Back off from the held ones? \(ADR-0944 D3\)/);

      assert.equal((await claim(as("C"), terms, "the terms page")).ok, true);
      const held = await gate();
      assert.match(held, /2 · Password reset/);
      assert.match(held, /session B/);
      assert.match(held, /3 · Terms/);
      assert.match(held, /session C/);

      assert.equal((await release(as("B"), reset)).ok, true);
      assert.equal((await release(as("C"), terms)).ok, true);
      const theirs = (await library.addIncrement({ arc: arc.id, title: "password reset", objective: "password reset", body: "password reset", capabilities: [reset] })).id;
      assert.equal((await claim(as("D"), theirs, "driving the reset")).ok, true);
      const listed = await gate();
      assert.match(listed, new RegExp(`2 · Password reset.*session D on the capabilities list of ${theirs}`));
      assert.match(listed, /Back off from the held ones? \(ADR-0944 D3\)/);
      assert.match(listed, new RegExp(`storytree workspace claim ${terms} --reason`));
    });
  } finally {
    try {
      await log.close();
      await storytree.close();
    } finally {
      await dropTestProjects([project]);
    }
  }
});

test("5.80 an edit tool aimed at a file under plugins/<plugin>/ in the factory folder or a git worktree of it, declaring a capability of that plugin's story, is refused naming the holder or the way through as 5.31 refuses a storytree file; a session's own listed capability, a plugin file that declares none, and a folder that is no checkout of the factory are never refused", async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    await withTempDir(async (root) => {
      const checkout = path.join(root, "project");
      const factory = path.join(root, "factory");
      const lane = path.join(root, "factory-lane");
      const elsewhere = path.join(root, "elsewhere");
      const plugin = (folder: string) => {
        const src = path.join(folder, "plugins", "voice", "src");
        mkdirSync(src, { recursive: true });
        writeFileSync(path.join(src, "listen.ts"), "/**\n * Capability 1 · Listening: the microphone.\n */\nexport const listen = 1;\n");
        writeFileSync(path.join(src, "tools.ts"), "/**\n * Capability 2 · The read tools: what it reads.\n */\nexport const tools = 1;\n");
        writeFileSync(path.join(src, "plain.ts"), "export const plain = 1;\n");
      };
      mkdirSync(checkout, { recursive: true });
      for (const folder of [factory, elsewhere]) {
        mkdirSync(folder, { recursive: true });
        plugin(folder);
        git(folder, "init", "-q");
        git(folder, "add", ".");
        git(folder, "-c", "commit.gpgsign=false", "commit", "-q", "-m", "plugin");
      }
      git(factory, "worktree", "add", "-q", "--detach", lane, "HEAD");

      const library = await storytree.openProject(project);
      const imported = await library.importPluginPlan("voice", {
        story: { title: "Talk to storytree by voice" },
        capabilities: [{ title: "1 · Listening", proposed: false, contracts: [] }, { title: "2 · The read tools", proposed: false, contracts: [] }],
      });
      const voice = (await library.projectTree()).stories.find((story) => story.id === imported.story)!;
      const listen = voice.capabilities.find(({ title }) => title === "1 · Listening")!.id;
      const tools = voice.capabilities.find(({ title }) => title === "2 · The read tools")!.id;
      const arc = await library.createArc({ title: "Voice", intent: "Talk by voice", endState: "Voice reads", stories: [voice.id] });
      const park = async (title: string, capabilities: string[]) => (await library.addIncrement({ arc: arc.id, title, objective: title, body: title, capabilities })).id;
      const as = (session: string) => ({ log, library, project, session, harness: "claude-code", folder: checkout });
      const gate = (session: string, folder: string, file: string) =>
        editRefusal(as(session), checkout, [{ path: path.join(folder, "plugins", "voice", "src", file) }], declaredInTests, [], undefined, undefined, factory);

      const mine = await park("listening", [listen]);
      assert.equal((await claim(as("A"), mine, "driving listening")).ok, true);
      assert.equal(await gate("A", lane, "listen.ts"), undefined, "a capability on the session's own list");
      assert.equal(await gate("A", lane, "plain.ts"), undefined, "a plugin file that declares no capability");
      const unlisted = await gate("A", lane, "tools.ts");
      assert.deepEqual(unlisted && { ...unlisted }, { refused: "unlisted", capability: tools, title: "2 · The read tools", file: "plugins/voice/src/tools.ts", increment: mine, listed: [listen] }, "in a worktree of the factory, beside the session's checkout");
      const inFactory = await gate("A", factory, "tools.ts");
      assert.deepEqual(inFactory && { ...inFactory }, { refused: "unlisted", capability: tools, title: "2 · The read tools", file: "plugins/voice/src/tools.ts", increment: mine, listed: [listen] }, "in the factory folder itself");
      assert.equal(await gate("A", elsewhere, "tools.ts"), undefined, "a git repository that is no checkout of the factory");
      assert.equal(await editRefusal(as("A"), checkout, [{ path: path.join(lane, "plugins", "voice", "src", "tools.ts") }], declaredInTests, [], undefined, undefined), undefined, "no factory given");

      const theirs = await park("read tools", [tools]);
      assert.equal((await claim(as("B"), theirs, "driving the read tools")).ok, true);
      await library.editIncrement(mine, { capabilities: [listen, tools] });
      const held = await gate("A", lane, "tools.ts");
      assert.equal(held?.refused, "held");
      assert.equal(held?.refused === "held" ? [held.holder.session, held.on, held.file].join(" ") : undefined, `B ${theirs} plugins/voice/src/tools.ts`, "held on the list of B's increment");
      assert.match(refusalMessage(held!), /session B holds it on the capabilities list/);

      assert.equal((await release(as("A"), mine)).ok, true);
      assert.equal((await claim(as("B"), listen, "a quick fix to listening")).ok, true);
      assert.equal((await claim(as("A"), mine, "driving listening")).ok, true);
      const claimed = await gate("A", factory, "listen.ts");
      assert.deepEqual(claimed?.refused === "held" ? { session: claimed.holder.session, on: claimed.on, file: claimed.file } : claimed, { session: "B", on: undefined, file: "plugins/voice/src/listen.ts" }, "a capability another session claimed itself");
    });
  } finally {
    try {
      await log.close();
      await storytree.close();
    } finally {
      await dropTestProjects([project]);
    }
  }
});

test("5.52 a file is placed by its session's increment's pending moves before the live plan: a capability the increment moves or renumbers answers to its new number in its new story and in its old one, whose packages may still hold its code, so a fold is asked for no capability it never touches (ADR-0966)", async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    await withTempDir(async (checkout) => {
      const library = await storytree.openProject(project);
      const loop = await library.addStory({ title: "Dev loop" });
      const runner = await library.addStory({ title: "Agent runner" });
      await library.addCapability({ title: "1 · Test scoping", story: loop.id });
      const guidance = (await library.addCapability({ title: "2 · Guidance", story: loop.id })).id;
      const engine = (await library.addCapability({ title: "10 · Pool engine", story: loop.id })).id;
      const arc = await library.createArc({ title: "Fold", intent: "Move the pool", endState: "Agent runner holds the pool", stories: [loop.id, runner.id] });
      const fold = (await library.addIncrement({ arc: arc.id, title: "The pool is its own story", objective: "o", body: "b", capabilities: [engine] })).id;
      const as = (session: string) => ({ log, library, project, session, harness: "claude-code", folder: checkout });
      assert.equal((await claim(as("A"), fold, "driving the fold")).ok, true);
      await library.pendChange(fold, { record: engine, fields: { story: runner.id, title: "1 · Pool engine" } });
      const header = (number: number) => `/**\n * Capability ${number} · the pool.\n */\n`;
      const gate = (file: string, number: number) => editRefusal(as("A"), checkout, [{ path: path.join(checkout, file), text: header(number) }], declaredInTests);

      assert.equal(await gate("packages/dev-loop/src/engine.ts", 1), undefined, "a renumbered file in the old story's package is the moved capability's, not the live 1 · Test scoping");
      assert.equal(await gate("packages/agent-runner/src/engine.ts", 1), undefined, "and in the new story's package");
      assert.equal(await gate("packages/dev-loop/src/engine.ts", 10), undefined, "a file not yet renumbered is still placed by the live plan");
      const live = await gate("packages/dev-loop/src/guide.ts", 2);
      assert.deepEqual(live?.refused === "unlisted" ? [live.capability, live.title] : live, [guidance, "2 · Guidance"], "a number the pending moves do not carry is placed by the live plan");
    });
  } finally {
    try {
      await log.close();
      await storytree.close();
    } finally {
      await dropTestProjects([project]);
    }
  }
});
