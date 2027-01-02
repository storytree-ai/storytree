import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { connect } from "@storytree/library";

import { openActivityLog } from "../activity/index.js";
import { patchEdits } from "../hooks/patch-files.js";
import { declaredInTests } from "../testing/declared.js";
import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";
import { claim, closed, release, releaseFor } from "./claims.js";
import { editRefusal, refusalMessage, shellEditRefusals, type EditRefusal } from "./edit-gate.js";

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
      const arc = await workRecords(library).createArc({ title: "Launch sign-up", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
      const park = async (title: string, capabilities: string[]) => (await workRecords(library).addIncrement({ arc: arc.id, title, objective: title, body: title, capabilities })).id;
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
      await workRecords(library).editIncrement(mine, { capabilities: [form, reset] }, { read: { capabilities: [form] } });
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
      const arc = await workRecords(library).createArc({ title: "Launch sign-up", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
      const mine = (await workRecords(library).addIncrement({ arc: arc.id, title: "email form", objective: "email form", body: "email form", capabilities: [form] })).id;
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
      const theirs = (await workRecords(library).addIncrement({ arc: arc.id, title: "password reset", objective: "password reset", body: "password reset", capabilities: [reset] })).id;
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

test("5.116 · an edit the gate refuses because another live session's held increment lists the capability records through (the listed capability) and listedOn (that increment) on its claim-refused line, while an edit refused because the capability itself is claimed directly carries neither", async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    await withTempDir(async (checkout) => {
      const library = await storytree.openProject(project);
      const story = await library.addStory({ title: "Visitor can sign up" });
      const reset = (await library.addCapability({ title: "2 · Password reset", story: story.id })).id;
      const arc = await workRecords(library).createArc({ title: "Launch sign-up", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
      const driving = (await workRecords(library).addIncrement({ arc: arc.id, title: "password reset", objective: "password reset", body: "password reset", capabilities: [reset] })).id;
      const src = path.join(checkout, "packages", "visitor-can-sign-up", "src");
      mkdirSync(src, { recursive: true });
      writeFileSync(path.join(src, "reset.ts"), "/**\n * Capability 2 · Password reset: the link.\n */\nexport const reset = 1;\n");
      const as = (session: string) => ({ log, library, project, session, harness: "claude-code", folder: checkout });
      const gate = (session: string) => editRefusal(as(session), checkout, [{ path: path.join(src, "reset.ts") }], declaredInTests);
      const fields = async () => (await log.lines(project, { kinds: ["claim-refused"] })).map((line) => Object.fromEntries(Object.entries(line).filter(([key]) => ["session", "capability", "holder", "through", "listedOn"].includes(key))));

      assert.equal((await claim(as("A"), driving, "driving the password reset")).ok, true);
      assert.equal((await gate("B"))?.refused, "held", "refused because A's increment lists the capability");
      assert.deepEqual(await fields(), [{ session: "B", capability: reset, holder: "A", through: reset, listedOn: driving }], "the line names the listed capability and the increment that lists it");

      assert.equal((await release(as("A"), driving)).ok, true);
      assert.equal((await claim(as("A"), reset, "a quick fix to the reset")).ok, true);
      assert.equal((await gate("B"))?.refused, "held", "refused because A claimed the capability itself");
      assert.deepEqual((await fields()).at(-1), { session: "B", capability: reset, holder: "A" }, "the line of a directly claimed capability names neither");
      assert.equal((await fields()).length, 2);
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

function factoryCheckouts(root: string) {
  const checkout = path.join(root, "project");
  const factory = path.join(root, "factory");
  const lane = path.join(root, "factory-lane");
  const elsewhere = path.join(root, "elsewhere");
  const nested = path.join(checkout, ".claude", "worktrees", "factory-increment-voice-a1b2c3");
  const nestedElsewhere = path.join(checkout, ".claude", "worktrees", "elsewhere-lane");
  const plugin = (folder: string) => {
    const src = path.join(folder, "plugins", "voice", "src");
    mkdirSync(src, { recursive: true });
    writeFileSync(path.join(src, "listen.ts"), "/**\n * Capability 1 · Listening: the microphone.\n */\nexport const listen = 1;\n");
    writeFileSync(path.join(src, "tools.ts"), "/**\n * Capability 2 · The read tools: what it reads.\n */\nexport const tools = 1;\n");
    writeFileSync(path.join(src, "plain.ts"), "export const plain = 1;\n");
  };
  mkdirSync(checkout, { recursive: true });
  writeFileSync(path.join(checkout, ".gitignore"), ".claude/worktrees/\n");
  git(checkout, "init", "-q");
  git(checkout, "add", ".");
  git(checkout, "-c", "commit.gpgsign=false", "commit", "-q", "-m", "project");
  for (const folder of [factory, elsewhere]) {
    mkdirSync(folder, { recursive: true });
    plugin(folder);
    git(folder, "init", "-q");
    git(folder, "add", ".");
    git(folder, "-c", "commit.gpgsign=false", "commit", "-q", "-m", "plugin");
  }
  git(factory, "worktree", "add", "-q", "--detach", lane, "HEAD");
  git(factory, "worktree", "add", "-q", "--detach", nested, "HEAD");
  git(elsewhere, "worktree", "add", "-q", "--detach", nestedElsewhere, "HEAD");
  return { checkout, factory, lane, elsewhere, nested, nestedElsewhere };
}

test("5.80 an edit tool aimed at a file under plugins/<plugin>/ in the factory folder or a git worktree of it, inside the session's checkout or outside it, declaring a capability of that plugin's story, is refused naming the holder or the way through as 5.31 refuses a storytree file; a session's own listed capability, a plugin file that declares none, and a folder that is no checkout of the factory are never refused", async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    await withTempDir(async (root) => {
      const { checkout, factory, lane, elsewhere, nested, nestedElsewhere } = factoryCheckouts(root);

      const library = await storytree.openProject(project);
      const imported = await library.importPluginPlan("voice", {
        story: { title: "Talk to storytree by voice" },
        capabilities: [{ title: "1 · Listening", proposed: false, contracts: [] }, { title: "2 · The read tools", proposed: false, contracts: [] }],
      });
      const voice = (await library.projectTree()).stories.find((story) => story.id === imported.story)!;
      const listen = voice.capabilities.find(({ title }) => title === "1 · Listening")!.id;
      const tools = voice.capabilities.find(({ title }) => title === "2 · The read tools")!.id;
      const arc = await workRecords(library).createArc({ title: "Voice", intent: "Talk by voice", endState: "Voice reads", stories: [voice.id] });
      const park = async (title: string, capabilities: string[]) => (await workRecords(library).addIncrement({ arc: arc.id, title, objective: title, body: title, capabilities })).id;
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
      assert.equal(await gate("A", nested, "listen.ts"), undefined, "in a worktree of the factory inside the session's checkout, a capability on the session's own list");
      assert.equal(await gate("A", nested, "plain.ts"), undefined, "inside the session's checkout, a plugin file that declares no capability");
      const inNested = await gate("A", nested, "tools.ts");
      assert.deepEqual(inNested && { ...inNested }, { refused: "unlisted", capability: tools, title: "2 · The read tools", file: "plugins/voice/src/tools.ts", increment: mine, listed: [listen] }, "in a worktree of the factory inside the session's checkout");
      assert.equal(await gate("A", nestedElsewhere, "tools.ts"), undefined, "a worktree inside the session's checkout of a repository that is not the factory");
      assert.equal(await gate("A", elsewhere, "tools.ts"), undefined, "a git repository that is no checkout of the factory");
      assert.equal(await editRefusal(as("A"), checkout, [{ path: path.join(lane, "plugins", "voice", "src", "tools.ts") }], declaredInTests, [], undefined, undefined), undefined, "no factory given");

      const theirs = await park("read tools", [tools]);
      assert.equal((await claim(as("B"), theirs, "driving the read tools")).ok, true);
      await workRecords(library).editIncrement(mine, { capabilities: [listen, tools] }, { read: { capabilities: [listen] } });
      const held = await gate("A", lane, "tools.ts");
      assert.equal(held?.refused, "held");
      assert.equal(held?.refused === "held" ? [held.holder.session, held.on, held.file].join(" ") : undefined, `B ${theirs} plugins/voice/src/tools.ts`, "held on the list of B's increment");
      assert.match(refusalMessage(held!), /session B holds it on the capabilities list/);
      const heldNested = await gate("A", nested, "tools.ts");
      assert.deepEqual(heldNested && { ...heldNested }, { ...held! }, "held in the worktree inside the session's checkout as in the one outside");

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

test("5.80 · an edit tool aimed at a file under factory/plugins/<plugin>/ in the session's checkout or another git worktree of its repository, declaring a capability of that plugin's story, is refused unlisted or held, its path relative to its own checkout; a session's own listed capability, and the same path in another repository, are never refused", async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    await withTempDir(async (root) => {
      const main = path.join(root, "main");
      const lane = path.join(root, "lane");
      const elsewhere = path.join(root, "elsewhere");
      const src = (folder: string, file: string) => path.join(folder, "factory", "plugins", "voice", "src", file);
      for (const folder of [main, elsewhere]) {
        mkdirSync(path.dirname(src(folder, "listen.ts")), { recursive: true });
        writeFileSync(src(folder, "listen.ts"), "/**\n * Capability 1 · Listening: the microphone.\n */\nexport const listen = 1;\n");
        writeFileSync(src(folder, "tools.ts"), "/**\n * Capability 2 · The read tools: what it reads.\n */\nexport const tools = 1;\n");
        git(folder, "init", "-q");
        git(folder, "add", ".");
        git(folder, "-c", "commit.gpgsign=false", "commit", "-q", "-m", "plugin");
      }
      git(main, "worktree", "add", "-q", "--detach", lane, "HEAD");

      const library = await storytree.openProject(project);
      const imported = await library.importPluginPlan("voice", {
        story: { title: "Talk to storytree by voice" },
        capabilities: [{ title: "1 · Listening", proposed: false, contracts: [] }, { title: "2 · The read tools", proposed: false, contracts: [] }],
      });
      const voice = (await library.projectTree()).stories.find((story) => story.id === imported.story)!;
      const listen = voice.capabilities.find(({ title }) => title === "1 · Listening")!.id;
      const tools = voice.capabilities.find(({ title }) => title === "2 · The read tools")!.id;
      const arc = await workRecords(library).createArc({ title: "Voice", intent: "Talk by voice", endState: "Voice reads", stories: [voice.id] });
      const park = async (title: string, capabilities: string[]) => (await workRecords(library).addIncrement({ arc: arc.id, title, objective: title, body: title, capabilities })).id;
      const as = (session: string) => ({ log, library, project, session, harness: "claude-code", folder: main });
      const gate = (session: string, folder: string, file: string) => editRefusal(as(session), main, [{ path: src(folder, file) }], declaredInTests);
      const unlisted = { refused: "unlisted", capability: tools, title: "2 · The read tools", file: "factory/plugins/voice/src/tools.ts", listed: [listen] };

      const mine = await park("listening", [listen]);
      assert.equal((await claim(as("A"), mine, "driving listening")).ok, true);
      assert.deepEqual(shown(await gate("A", main, "tools.ts")), { ...unlisted, increment: mine }, "in the session's checkout");
      assert.deepEqual(shown(await gate("A", lane, "tools.ts")), { ...unlisted, increment: mine }, "in another worktree of the repository");
      assert.equal(await gate("A", main, "listen.ts"), undefined, "a capability on the session's own list, in the checkout");
      assert.equal(await gate("A", lane, "listen.ts"), undefined, "a capability on the session's own list, in the other worktree");
      assert.equal(await gate("A", elsewhere, "tools.ts"), undefined, "a git repository that is no checkout of the session's");

      const theirs = await park("read tools", [tools]);
      assert.equal((await claim(as("B"), theirs, "driving the read tools")).ok, true);
      await workRecords(library).editIncrement(mine, { capabilities: [listen, tools] }, { read: { capabilities: [listen] } });
      for (const folder of [main, lane]) {
        const held = await gate("A", folder, "tools.ts");
        assert.deepEqual(held?.refused === "held" ? [held.holder.session, held.on, held.file] : held, ["B", theirs, "factory/plugins/voice/src/tools.ts"], `held on the list of B's increment, in ${path.basename(folder)}`);
      }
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
      const arc = await workRecords(library).createArc({ title: "Fold", intent: "Move the pool", endState: "Agent runner holds the pool", stories: [loop.id, runner.id] });
      const fold = (await workRecords(library).addIncrement({ arc: arc.id, title: "The pool is its own story", objective: "o", body: "b", capabilities: [engine] })).id;
      const as = (session: string) => ({ log, library, project, session, harness: "claude-code", folder: checkout });
      assert.equal((await claim(as("A"), fold, "driving the fold")).ok, true);
      await workRecords(library).pendChange(fold, { record: engine, fields: { story: runner.id, title: "1 · Pool engine" } });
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

test("5.70 a session whose claims lapsed without its asking (the session manager released them, or another session took them over while its process was stopped) and that has claimed nothing since is told so by its next refused edit: which work, when, why or who took it, and the claim that takes it again; work it released itself is not called lapsed", async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    await withTempDir(async (root) => {
      const checkout = path.join(root, "project");
      const viewer = path.join(root, "viewer");
      mkdirSync(path.join(viewer, "app", "stats"), { recursive: true });
      const library = await storytree.openProject(project);
      const { added: [mapped] } = await library.mapStories("https://github.com/someone/viewer.git", [{ package: ".", title: "viewer", folders: ["."] }]);
      const stats = (await library.addCapability({ title: "Stats page", story: mapped!.id, covers: ["app/stats"] })).id;
      const arc = await workRecords(library).createArc({ title: "Stats", intent: "A stats page", endState: "Stats shown", stories: [mapped!.id] });
      const mine = (await workRecords(library).addIncrement({ arc: arc.id, title: "stats page", objective: "stats page", body: "stats page", capabilities: [stats] })).id;
      const imports = [{ folder: viewer, repository: "https://github.com/someone/viewer.git" }];
      const as = (session: string, more: { quietMs?: number } = {}) => ({ log, library, project, session, harness: "claude-code", folder: checkout, ...more });
      const gate = () => editRefusal(as("A"), checkout, [{ path: path.join(viewer, "app/stats/page.tsx") }], declaredInTests, imports);

      assert.equal((await claim(as("A"), mine, "driving the stats page")).ok, true);
      assert.equal((await claim(as("A"), stats, "the stats page itself")).ok, true);
      assert.equal((await gate())?.refused, "ask", "while A holds the increment, the edit is the user's to allow");
      assert.equal((await gate())?.lapsed, undefined, "nothing lapsed while A holds its work");

      await log.append(project, { session: "A", harness: "claude-code", source: "hook", folder: checkout, kind: "session-ended", reason: "other" });
      assert.deepEqual([(await gate())?.refused, (await gate())?.lapsed], ["ask", undefined], "A still holds its work, so nothing lapsed");

      const lapse = () => releaseFor(as("manager", { quietMs: 0 }), mine, "A", "quiet for an hour");
      assert.equal((await lapse()).ok, true);
      const lapsed = await gate();
      assert.equal(lapsed?.refused, "imported", "holding nothing now, A is refused");
      const at = lapsed?.lapsed?.[0]?.at ?? "";
      assert.deepEqual(lapsed?.lapsed, [{ by: "manager", at, reason: "quiet for an hour", increment: mine, capabilities: [stats] }]);
      const told = refusalMessage(lapsed!);
      assert.match(told, new RegExp(`Your claim on ${mine}, with ${stats} under it, lapsed at ${at}`), "says what lapsed and when");
      assert.match(told, /the session manager released it \(quiet for an hour\)/, "and why");
      assert.match(told, new RegExp(`storytree workspace claim ${mine} ${stats} --reason`), "and the claim that takes it again");
      assert.ok(told.indexOf("lapsed") < told.indexOf("list it on an increment"), "the lapse comes before the general way on");

      assert.equal((await claim(as("A"), mine, "driving the stats page again")).ok, true);
      assert.equal((await gate())?.lapsed, undefined, "claiming again ends the notice");

      assert.equal((await claim(as("A"), mine, "driving it once more")).ok, true);
      assert.equal((await release(as("A"), mine)).ok, true);
      const own = await gate();
      assert.equal(own?.refused, "imported");
      assert.equal(own?.lapsed, undefined, "work A released itself did not lapse");

      assert.equal((await claim(as("A"), mine, "driving it again")).ok, true);
      await lapse();
      assert.equal((await claim(as("B"), mine, "taking up the stats page")).ok, true);
      const taken = await gate();
      assert.equal(taken?.refused === "held" ? taken.holder.session : taken?.refused, "B", "work another session claimed since is refused naming that holder");
      assert.equal(taken?.lapsed, undefined, "and is not called A's lapse");
      assert.equal((await release(as("B"), mine)).ok, true);

      assert.equal((await claim(as("A"), mine, "driving it again")).ok, true);
      await log.append(project, { session: "watcher", source: "tool", kind: "merged", increment: mine, holder: "A", branch: "claude/stats", pr: 7 });
      assert.equal((await gate())?.lapsed, undefined, "work a merge ended is not lapsed");

      assert.equal((await claim(as("A"), mine, "driving it again")).ok, true);
      await lapse();
      await closed(as("B"), mine, "withdrawn");
      assert.equal((await gate())?.lapsed, undefined, "work closed after it lapsed is not offered to claim again");

      const next = (await workRecords(library).addIncrement({ arc: arc.id, title: "stats chart", objective: "stats chart", body: "stats chart" })).id;
      assert.equal((await claim(as("A"), next, "driving the stats chart")).ok, true);
      assert.equal((await claim(as("A"), stats, "the stats chart itself")).ok, true);
      await log.append(project, { session: "A", harness: "claude-code", source: "hook", folder: checkout, kind: "session-ended", reason: "other" });
      const takeover = await claim({ ...as("B"), harness: "codex" }, next, "taking up the stats chart");
      assert.equal(takeover.ok && takeover.takenOverFrom?.session, "A");
      assert.equal((await claim({ ...as("B"), harness: "codex" }, stats, "the stats chart itself")).ok, true);
      const resumed = await gate();
      const takenAt = resumed?.lapsed?.[0]?.at ?? "";
      assert.deepEqual(resumed?.lapsed, [{ by: "takeover", at: takenAt, taker: "B", label: "Codex", increment: next, capabilities: [stats] }], "the work B holds now is A's lapse, taken over");
      assert.match(refusalMessage(resumed!), new RegExp(`Your claim on ${next}, with ${stats} under it, lapsed at ${takenAt}: Codex session B took it over while your session was stopped`), "says who took it");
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

const seeded = async <T>(body: (where: { main: string; lane: string; elsewhere: string; plain: string; src: (folder: string, file: string) => string; as: (session: string) => { log: Awaited<ReturnType<typeof openActivityLog>>; library: Awaited<ReturnType<Awaited<ReturnType<typeof connect>>["openProject"]>>; project: string; session: string; harness: string; folder: string }; mine: string; claimIncrement: () => Promise<void>; ids: { form: string; reset: string; terms: string } }) => Promise<T>): Promise<T> => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    return await withTempDir(async (root) => {
      const main = path.join(root, "main");
      const lane = path.join(root, "lane");
      const elsewhere = path.join(root, "elsewhere");
      const plain = path.join(root, "plain");
      const seed = (folder: string) => {
        const dir = path.join(folder, "packages", "visitor-can-sign-up", "src");
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, "form.ts"), "/**\n * Capability 1 · Email form: the form.\n */\nexport const form = 1;\n");
        writeFileSync(path.join(dir, "reset.ts"), "/**\n * Capability 2 · Password reset: the link.\n */\nexport const reset = 1;\n");
        writeFileSync(path.join(dir, "terms.ts"), "/**\n * Capability 3 · Terms: the page.\n */\nexport const terms = 1;\n");
        writeFileSync(path.join(dir, "notes.ts"), "export const notes = 1;\n");
      };
      for (const folder of [main, elsewhere]) {
        seed(folder);
        git(folder, "init", "-q");
        git(folder, "add", ".");
        git(folder, "-c", "commit.gpgsign=false", "commit", "-q", "-m", "seed");
      }
      seed(plain);
      git(main, "worktree", "add", "-q", "--detach", lane, "HEAD");

      const library = await storytree.openProject(project);
      const story = await library.addStory({ title: "Visitor can sign up" });
      const [form, reset, terms] = (await Promise.all(["1 · Email form", "2 · Password reset", "3 · Terms"].map(async (title) => (await library.addCapability({ title, story: story.id })).id))) as [string, string, string];
      const arc = await workRecords(library).createArc({ title: "Launch sign-up", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
      const mine = (await workRecords(library).addIncrement({ arc: arc.id, title: "email form", objective: "email form", body: "email form", capabilities: [form] })).id;
      const as = (session: string) => ({ log, library, project, session, harness: "claude-code", folder: main });
      const claimIncrement = async () => {
        assert.equal((await claim(as("A"), mine, "driving the email form")).ok, true);
      };
      return await body({ main, lane, elsewhere, plain, src: (folder, file) => path.join(folder, "packages", "visitor-can-sign-up", "src", file), as, mine, claimIncrement, ids: { form, reset, terms } });
    });
  } finally {
    try {
      await log.close();
      await storytree.close();
    } finally {
      await dropTestProjects([project]);
    }
  }
};

const shown = (refusal: EditRefusal | undefined) => refusal === undefined ? undefined : { ...refusal };

test("5.31 an edit tool's refusal is the same whichever checkout of the project's repository the session's folder is in: a file in another git worktree is refused unlisted, its path relative to its own worktree, claimed by the session directly or not, while a file in a folder that is no checkout of that repository is never refused", async () => {
  await seeded(async ({ main, lane, elsewhere, plain, src, as, mine, claimIncrement, ids }) => {
    await claimIncrement();
    assert.equal((await claim(as("A"), ids.terms, "a quick fix to the terms")).ok, true, "the session also claims one unlisted capability directly");
    const gate = (checkout: string, folder: string, file: string) => editRefusal(as("A"), checkout, [{ path: src(folder, file) }], declaredInTests);
    const unlisted = (capability: string, title: string, file: string) => ({ refused: "unlisted", capability, title, file: `packages/visitor-can-sign-up/src/${file}`, increment: mine, listed: [ids.form] });

    assert.deepEqual(shown(await gate(lane, lane, "reset.ts")), unlisted(ids.reset, "2 · Password reset", "reset.ts"), "the baseline: the same file from its own worktree");
    assert.deepEqual(shown(await gate(main, lane, "reset.ts")), unlisted(ids.reset, "2 · Password reset", "reset.ts"), "an unclaimed unlisted capability, the file in a sibling worktree");
    assert.deepEqual(shown(await gate(main, lane, "terms.ts")), unlisted(ids.terms, "3 · Terms", "terms.ts"), "an unlisted capability the session claimed directly, the file in a sibling worktree");
    assert.equal(await gate(main, lane, "form.ts"), undefined, "a listed capability in a sibling worktree");
    assert.equal(await gate(main, lane, "notes.ts"), undefined, "a file declaring no capability in a sibling worktree");
    assert.deepEqual(shown(await gate(lane, main, "reset.ts")), unlisted(ids.reset, "2 · Password reset", "reset.ts"), "the session's folder in the sibling worktree, the file in the first");
    assert.equal(await gate(main, elsewhere, "reset.ts"), undefined, "a git repository that is no checkout of the session's");
    assert.equal(await gate(main, plain, "reset.ts"), undefined, "a folder that is no git repository at all");
  });
});

test("3.36 the shell hook and the edit tool agree on a file in another git worktree of the project's repository: the refusal the shell hook gives run from the file's own worktree is the one the edit tool gives with the session's folder in a different worktree, claimed unlisted or unclaimed, and a listed capability gets none from either", async () => {
  await seeded(async ({ main, lane, src, as, claimIncrement, ids }) => {
    await claimIncrement();
    assert.equal((await claim(as("A"), ids.terms, "a quick fix to the terms")).ok, true);
    for (const file of ["reset.ts", "terms.ts", "form.ts", "notes.ts"]) {
      const files = [{ path: src(lane, file) }];
      const byShell = (await shellEditRefusals(as("A"), lane, files, declaredInTests)).map(shown);
      const byEdit = await editRefusal(as("A"), main, files, declaredInTests);
      assert.deepEqual([shown(byEdit)].filter((one) => one !== undefined), byShell, `${file}: the edit tool run from another worktree answers as the shell hook does`);
      assert.equal(byShell.length, file === "reset.ts" || file === "terms.ts" ? 1 : 0, `${file}: refused as unlisted only when it declares an unlisted capability`);
    }
  });
});

test("5.31 an edit tool's refusal for a file in a git worktree nested inside the session's own main checkout is the one given with the session's folder in that worktree: unlisted, its path relative to the nested worktree, while a file in the main checkout outside packages/ and outside any nested worktree is never refused", async () => {
  await seeded(async ({ main, src, as, mine, claimIncrement, ids }) => {
    await claimIncrement();
    const nested = path.join(main, ".claude", "worktrees", "lane");
    git(main, "worktree", "add", "-q", "--detach", nested, "HEAD");
    mkdirSync(path.join(main, "docs"), { recursive: true });
    writeFileSync(path.join(main, "docs", "guide.md"), "Capability 2 · Password reset\n");
    const gate = (checkout: string, file: string) => editRefusal(as("A"), checkout, [{ path: file }], declaredInTests);
    const unlisted = { refused: "unlisted", capability: ids.reset, title: "2 · Password reset", file: "packages/visitor-can-sign-up/src/reset.ts", increment: mine, listed: [ids.form] };

    assert.deepEqual(shown(await gate(nested, src(nested, "reset.ts"))), unlisted, "the baseline: the file from its own nested worktree");
    assert.deepEqual(shown(await gate(main, src(nested, "reset.ts"))), unlisted, "the session's folder the main checkout, the file in a worktree nested inside it");
    assert.equal(await gate(main, src(nested, "form.ts")), undefined, "a listed capability in the nested worktree");
    assert.equal(await gate(main, src(nested, "notes.ts")), undefined, "a file declaring no capability in the nested worktree");
    assert.equal(await gate(main, path.join(main, "docs", "guide.md")), undefined, "a file in the main checkout outside packages/ and any nested worktree");
  });
});

test("5.113 a Codex apply_patch to a capability.json is refused only for the capabilities the patch's changed lines name, old value and new, never for one a line it leaves as it was names: an added entry asks for its own capability alone, and a session listing that one passes though another session holds a capability the map already names", async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    await withTempDir(async (checkout) => {
      const library = await storytree.openProject(project);
      const story = await library.addStory({ title: "Visitor can sign up" });
      const [form, reset, terms] = (await Promise.all(["1 · Email form", "2 · Password reset", "3 · Terms"].map(async (title) => (await library.addCapability({ title, story: story.id })).id))) as [string, string, string];
      const arc = await workRecords(library).createArc({ title: "Launch sign-up", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
      const mine = (await workRecords(library).addIncrement({ arc: arc.id, title: "email form", objective: "email form", body: "email form", capabilities: [form] })).id;
      const src = path.join(checkout, "packages", "visitor-can-sign-up", "src");
      mkdirSync(src, { recursive: true });
      const json = path.join(src, "capability.json");
      writeFileSync(json, ["{", '  "exceptions": {', '    "form.ts": "1 · Email form",', '    "reset.ts": "2 · Password reset"', "  }", "}", ""].join("\n"));
      const as = (session: string) => ({ log, library, project, session, harness: "codex", folder: checkout });
      const patch = (...hunk: string[]) => ["*** Begin Patch", `*** Update File: ${json}`, "@@", ...hunk, "*** End Patch"].join("\n");
      const gate = (session: string, text: string) => editRefusal(as(session), checkout, patchEdits(text), declaredInTests);
      const adding = patch('   "exceptions": {', '+    "terms.ts": "3 · Terms",', '     "form.ts": "1 · Email form",');
      const changing = patch('     "form.ts": "1 · Email form",', '-    "reset.ts": "2 · Password reset"', '+    "reset.ts": "3 · Terms"');
      assert.equal((await claim(as("A"), mine, "driving the email form")).ok, true);

      const added = await gate("A", adding);
      assert.equal(added?.refused, "unlisted");
      assert.equal(added?.refused === "unlisted" ? added.capability : undefined, terms, "the capability the added line names");
      const said = refusalMessage(added!);
      assert.match(said, /3 · Terms/);
      assert.doesNotMatch(said, /2 · Password reset/, "the entry the patch leaves as it was is not asked for");
      assert.match(said, new RegExp(`storytree arc increment edit ${mine} --capabilities ${form},${terms}(?![\\w,])`));

      await workRecords(library).editIncrement(mine, { capabilities: [form, terms] }, { read: { capabilities: [form] } });
      assert.equal((await claim(as("B"), reset, "the reset link")).ok, true);
      assert.equal(await gate("A", adding), undefined, "terms is listed; reset, held by B, is named only by an entry the patch leaves as it was");

      const replaced = await gate("A", changing);
      assert.equal(replaced?.refused, "held", "the value the patch replaced is asked for too");
      assert.match(refusalMessage(replaced!), /2 · Password reset.*session B/);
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

test("5.114 a shell change to a capability.json is refused only for the capabilities its changed entries name, its base the file at HEAD in its git checkout: an added entry asks for its own capability alone, while a capability.json with no HEAD copy names every entry it holds", async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    await withTempDir(async (checkout) => {
      const library = await storytree.openProject(project);
      const story = await library.addStory({ title: "Visitor can sign up" });
      const [form, reset, terms] = (await Promise.all(["1 · Email form", "2 · Password reset", "3 · Terms"].map(async (title) => (await library.addCapability({ title, story: story.id })).id))) as [string, string, string];
      const arc = await workRecords(library).createArc({ title: "Launch sign-up", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
      const mine = (await workRecords(library).addIncrement({ arc: arc.id, title: "email form", objective: "email form", body: "email form", capabilities: [form] })).id;
      const as = { log, library, project, session: "A", harness: "claude-code", folder: checkout };
      const json = path.join(checkout, "packages", "visitor-can-sign-up", "src", "capability.json");
      const fresh = path.join(checkout, "packages", "visitor-can-sign-up", "docs", "capability.json");
      const entries = (...lines: string[]) => ["{", '  "exceptions": {', lines.join(",\n"), "  }", "}", ""].join("\n");
      mkdirSync(path.dirname(json), { recursive: true });
      writeFileSync(json, entries('    "form.ts": "1 · Email form"', '    "reset.ts": "2 · Password reset"'));
      git(checkout, "init", "-q");
      git(checkout, "add", ".");
      git(checkout, "-c", "commit.gpgsign=false", "commit", "-q", "-m", "seed");
      assert.equal((await claim(as, mine, "driving the email form")).ok, true);

      writeFileSync(json, entries('    "form.ts": "1 · Email form"', '    "reset.ts": "2 · Password reset"', '    "terms.ts": "3 · Terms"'));
      const added = await shellEditRefusals(as, checkout, [{ path: json }], declaredInTests);
      assert.deepEqual(added.map((one) => one.refused === "unlisted" ? one.capability : one.refused), [terms], "only the added entry's capability is asked for, not Password reset");
      assert.doesNotMatch(refusalMessage(added[0]!), /2 · Password reset/);

      assert.equal((await claim({ ...as, session: "B" }, terms, "the terms page")).ok, true);
      const heldByShell = await shellEditRefusals(as, checkout, [{ path: json }], declaredInTests);
      assert.deepEqual(heldByShell.map((one) => one.refused === "held" ? one.capability : one.refused), [terms], "the capability another session holds is refused after the fact");
      assert.deepEqual(await log.lines(project, { kinds: ["claim-refused"] }), [], "the shell guard, checking after the change, appends no claim-refused line");
      assert.equal((await editRefusal(as, checkout, [{ path: json, text: entries('    "form.ts": "1 · Email form"', '    "reset.ts": "2 · Password reset"', '    "terms.tsx": "3 · Terms"') }], declaredInTests))?.refused, "held", "the edit tool refuses the same capability before the edit");
      assert.equal((await log.lines(project, { kinds: ["claim-refused"] })).length, 1, "the edit tool's refusal is noted in the activity log");

      mkdirSync(path.dirname(fresh), { recursive: true });
      writeFileSync(fresh, entries('    "form.ts": "1 · Email form"', '    "reset.ts": "2 · Password reset"'));
      const untracked = await shellEditRefusals(as, checkout, [{ path: fresh }], declaredInTests);
      assert.deepEqual(untracked.map((one) => one.refused === "unlisted" ? one.capability : one.refused), [reset], "a capability.json with no HEAD copy names every entry it holds that the session has not listed");

      writeFileSync(json, entries('    "form.ts": "1 · Email form"', '    "reset.ts": "2 · Password reset"'));
      const bare = await editRefusal(as, checkout, [{ path: json }], declaredInTests);
      assert.equal(bare?.refused, "unlisted", "the edit tool's bare path on a committed, unchanged capability.json is not placed on no capability");
      assert.equal(bare?.refused === "unlisted" ? bare.capability : undefined, reset, "the edit tool still names the unlisted capability an entry names, its path unchanged");

      writeFileSync(json, entries('    "form.ts": "1 · Email form"', '    "reset.ts": "2 · Password reset"', '    "terms.ts": "3 · Terms"'));
      const renamed = await editRefusal(as, checkout, [{ path: json, replacements: [{ old_string: '"form.ts": "1 · Email form"', new_string: '"form.tsx": "1 · Email form"' }] }], declaredInTests);
      assert.equal(renamed, undefined, "the edit tool's base is the file on disk, so an entry already on disk but not at HEAD is not asked for by an edit that leaves it as it was");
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
