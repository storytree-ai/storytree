import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { noteHookFailure } from "@storytree/session-management";
import { PROJECT_FILE, ROOT_MARKER_FILE } from "@storytree/project-and-caller";
import { buildBins } from "@storytree/app-setup/bins";
import { STARTER_PACK_VERSION } from "@storytree/app-setup/project";
import { withTempDir, writeMarker } from "@storytree/project-and-caller/testing/folders";
import { approveCheckout, dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { connect } from "@storytree/library";
import { beforeQuery, deleteDatabaseUnder } from "@storytree/library/testing/pg";
import { forgetTrunk } from "@storytree/project-and-caller";
import { claudeCode, withAgent } from "../testing/agent.js";
import { ANSWERED, throwawayHome, readJson, answered, role, productFolderIn, seedFactoryProjects, seedEdgeFactories } from "../testing/setup-world.js";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.resolve("@storytree/session-management"))), "hooks", "fixtures");

let bins: string;

let hookScript: string;

before(async () => {
  bins = mkdtempSync(path.join(tmpdir(), "storytree-link-bins-"));
  hookScript = (await buildBins(bins))["storytree-hook"]!;
});

after(() => {
  rmSync(bins, { recursive: true, force: true });
});

function fireHook(storytreeHome: string, harness: string, fixture: string, folder: string, session: string, changed: Record<string, unknown> = {}): Promise<void> {
  const input = { ...(readJson(path.join(FIXTURES, harness, `${fixture}.json`)) as object), cwd: folder, session_id: session, ...changed };
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [hookScript, harness], { env: { ...process.env, STORYTREE_HOME: storytreeHome }, stdio: ["pipe", "ignore", "ignore"] });
    child.on("error", reject);
    child.on("exit", () => resolve());
    child.stdin.end(JSON.stringify(input));
  });
}

test("12.8 · check_setup in a project whose folder declares packages no story stands for names each and says to call import_project before planning; once imported it says nothing of it (regression: checkbox planned without an import, 2026-11-04)", async () => {
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const name = uniqueProjectName();
    const storytree = await connect({ url: testServerUrl() });
    try {
      const folder = path.join(dir, name);
      mkdirSync(folder);
      await (await storytree.openProject(name)).close();
      writeMarker(folder, `${JSON.stringify({ project: name })}\n`);
      await approveCheckout(folder, name, home.storytreeHome);
      writeFileSync(path.join(folder, "pyproject.toml"), "[project]\nname = \"checkbox\"\nversion = \"0.1.0\"\n");
      const setup = { dataDir: path.join(home.storytreeHome, "pgdata"), setup: { ...ANSWERED, homes: home.homes, storytreeHome: home.storytreeHome } };
      await withAgent(folder, { client: "zed", env: { STORYTREE_SESSION_ID: "zed-chat-1" }, ...setup }, async (agent) => {
        const checked = await agent.call("check_setup");
        assert.equal(checked.data.tier, "connected");
        assert.match(checked.text, /not yet imported[^.]*"checkbox"/);
        assert.deepEqual(checked.data.unimported, ["checkbox"]);
      });
      await withAgent(folder, claudeCode("claude-1", setup), async (agent) => {
        const checked = await agent.call("check_setup");
        assert.equal(checked.isError, false, checked.text);
        assert.match(checked.text, /not yet imported[^.]*"checkbox"/);
        assert.match(checked.text, /call import_project[^.]*before you plan/i);
        assert.deepEqual(checked.data.unimported, ["checkbox"]);

        assert.equal((await agent.call("import_project", { folder: "." })).isError, false);
        const after = await agent.call("check_setup");
        assert.doesNotMatch(after.text, /not yet imported/);
        assert.deepEqual(after.data.unimported, []);
      });
    } finally {
      await storytree.close();
      await dropTestProjects([name]);
    }
  });
});

test("app-setup 8.26 in a project an earlier starter pack seeded, or a product project whose factory it seeded, the check names the seeded and current versions and offers take_starter_pack while it would add or replace something and the server serves it, taken into the factory for the product; once taken, or in a project never seeded, it offers nothing", async () => {
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const [earlier, never, factory, product] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
    const storytree = await connect({ url: testServerUrl() });
    try {
      const agentIn = (folder: string) => claudeCode(`claude-${path.basename(folder)}`, { dataDir: path.join(home.storytreeHome, "pgdata"), setup: { ...ANSWERED, homes: home.homes, storytreeHome: home.storytreeHome } });
      const projectFolder = (project: string) => productFolderIn(dir, home, project);
      const library = await storytree.openProject(earlier);
      const v1 = { title: "Minimum to green", description: "Build only what the next failing test needs.", statement: "Write the least code that passes.", why: "Less to fix.", howToApply: "Name the behaviour first." };
      await library.writeKnowledge("principle", v1, { actor: "storytree setup (starter pack v1)" });
      await library.close();
      await (await storytree.openProject(never)).close();
      const made = await storytree.openProject(factory);
      await made.markFactory();
      await made.writeKnowledge("principle", v1, { actor: "storytree setup (starter pack v1)" });
      await made.close();
      const built = await storytree.openProject(product);
      await built.recordFactory(factory);
      await built.close();

      const earlierFolder = await projectFolder(earlier);
      writeFileSync(path.join(home.storytreeHome, "settings.json"), JSON.stringify({ "parts-off": ["app-setup"] }));
      await withAgent(earlierFolder, agentIn(path.join(dir, earlier)), async (agent) => {
        const checked = await agent.call("check_setup");
        assert.deepEqual(checked.data.starterPack, { seeded: 1, current: STARTER_PACK_VERSION, offered: true });
        assert.doesNotMatch(answered(checked.text), /take_starter_pack/);
      });
      rmSync(path.join(home.storytreeHome, "settings.json"));
      await withAgent(earlierFolder, agentIn(path.join(dir, earlier)), async (agent) => {
        const offered = await agent.call("check_setup");
        assert.deepEqual(offered.data.starterPack, { seeded: 1, current: STARTER_PACK_VERSION, offered: true });
        assert.match(offered.text, new RegExp(`starter pack v1\\b.*v${STARTER_PACK_VERSION}\\b`));
        assert.match(answered(offered.text), /take_starter_pack/);
        const took = await agent.call("take_starter_pack");
        assert.equal(took.isError, false, took.text);
        assert.deepEqual((took.data.replaced as { title: string }[]).map(({ title }) => title), ["Minimum to green"]);
        const taken = await agent.call("check_setup");
        assert.deepEqual(taken.data.starterPack, { seeded: STARTER_PACK_VERSION, current: STARTER_PACK_VERSION, offered: false });
        assert.doesNotMatch(answered(taken.text), /take_starter_pack/);
      });
      await withAgent(await projectFolder(never), agentIn(path.join(dir, never)), async (agent) => {
        const checked = await agent.call("check_setup");
        assert.deepEqual(checked.data.starterPack, { seeded: null, current: STARTER_PACK_VERSION, offered: false });
        assert.doesNotMatch(answered(checked.text), /take_starter_pack/);
      });
      await withAgent(await projectFolder(product), agentIn(path.join(dir, product)), async (agent) => {
        const offered = await agent.call("check_setup");
        assert.deepEqual(offered.data.starterPack, { seeded: 1, current: STARTER_PACK_VERSION, offered: true, factory });
        assert.match(answered(offered.text), new RegExp(`factory "${factory}".*starter pack v1\\b.*take_starter_pack`));
        const took = await agent.call("take_starter_pack");
        assert.equal(took.isError, false, took.text);
        assert.equal(took.data.factory, factory);
        assert.match(took.text, new RegExp(`into the factory "${factory}"`));
        assert.deepEqual((took.data.replaced as { title: string }[]).map(({ title }) => title), ["Minimum to green"]);
        const taken = await agent.call("check_setup");
        assert.deepEqual(taken.data.starterPack, { seeded: STARTER_PACK_VERSION, current: STARTER_PACK_VERSION, offered: false, factory });
      });
    } finally {
      await storytree.close();
      await dropTestProjects([earlier, never, factory, product]);
    }
  });
});

test("app-setup 8.48 in a product project whose factory is a factory, the check hands the agent the factory's session role whole, as its instructions over the card, and names the factory's other roles as its agents; the product's own same-titled role wins, and a project with no factory is handed neither", async () => {
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const [factory, product, plain, roleless, roleless2, gone, notFactory, notFactoryProduct] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName(), uniqueProjectName(), uniqueProjectName(), uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
    const storytree = await connect({ url: testServerUrl() });
    try {
      const agentIn = (folder: string) => claudeCode(`claude-${path.basename(folder)}`, { dataDir: path.join(home.storytreeHome, "pgdata"), setup: { ...ANSWERED, homes: home.homes, storytreeHome: home.storytreeHome } });
      const projectFolder = (project: string) => productFolderIn(dir, home, project);
      await seedFactoryProjects(storytree, { factory, product, plain });

      const productFolder = await projectFolder(product);
      await withAgent(productFolder, agentIn(productFolder), async (agent) => {
        const checked = await agent.call("check_setup");
        assert.equal(checked.isError, false, checked.text);
        assert.equal(checked.data.sessionRole, "session-orchestrator");
        assert.deepEqual(checked.data.agents, ["change-reviewer", "explorer"]);
        const text = answered(checked.text);
        assert.match(text, new RegExp(`factory "${factory}"`));
        for (const part of ["Factory's session role.", "Factory's session outcome.", "Factory's session workflow.", "Factory's session escalation."]) assert.ok(text.includes(part), part);
        assert.match(text, /where it differs from the card that follows, it wins/);
        assert.match(text, /change-reviewer and explorer/);
        assert.ok(!text.includes("Factory's review role."), "an agent is named, not handed whole");
      });
      const edited = await storytree.openProject(product);
      const inherited = (await edited.list("agent")).find((agent) => agent.fields.title === "session-orchestrator")!;
      await edited.editNote(inherited.id, { role: "Product's own session role." });
      await edited.close();
      await withAgent(productFolder, agentIn(productFolder), async (agent) => {
        const text = answered((await agent.call("check_setup")).text);
        assert.ok(text.includes("Product's own session role."), text);
        assert.ok(!text.includes("Factory's session role."), text);
      });
      await withAgent(productFolder, { client: "zed", env: { STORYTREE_SESSION_ID: "zed-chat-1" }, dataDir: path.join(home.storytreeHome, "pgdata"), setup: { ...ANSWERED, homes: home.homes, storytreeHome: home.storytreeHome } }, async (agent) => {
        const checked = await agent.call("check_setup");
        assert.equal(checked.data.tier, "connected");
        assert.equal(checked.data.sessionRole, "session-orchestrator");
        assert.deepEqual(checked.data.agents, ["change-reviewer", "explorer"]);
        assert.ok(answered(checked.text).includes("Product's own session role."));
      });
      const plainFolder = await projectFolder(plain);
      await withAgent(plainFolder, agentIn(plainFolder), async (agent) => {
        const checked = await agent.call("check_setup");
        assert.equal(checked.data.sessionRole, null);
        assert.deepEqual(checked.data.agents, []);
        assert.ok(!checked.text.includes("Plain session role."), "a project with no factory is handed no session role");
      });
      await seedEdgeFactories(storytree, { roleless, roleless2, gone, notFactory, notFactoryProduct });
      await withAgent(await projectFolder(roleless2), agentIn(path.join(dir, roleless2)), async (agent) => {
        const checked = await agent.call("check_setup");
        assert.equal(checked.data.sessionRole, null);
        assert.deepEqual(checked.data.agents, ["explorer"]);
        const text = answered(checked.text);
        assert.match(text, new RegExp(`built with the factory "${roleless}", and works its way\\. Its agents are the explorer roles`));
        assert.doesNotMatch(text, /is your instructions/);
      });
      for (const project of [`${gone}-p`, notFactoryProduct]) {
        await withAgent(await projectFolder(project), agentIn(path.join(dir, project)), async (agent) => {
          const checked = await agent.call("check_setup");
          assert.equal(checked.isError, false, checked.text);
          assert.equal(checked.data.sessionRole, null, project);
          assert.deepEqual(checked.data.agents, [], project);
          assert.doesNotMatch(checked.text, /built with the factory|Not a factory's session role/, project);
        });
      }
    } finally {
      await storytree.close();
      await dropTestProjects([factory, product, plain, roleless, roleless2, gone, `${gone}-p`, notFactory, notFactoryProduct]);
    }
  });
});

test("app-setup 6.12 move_onto_factory, on the user's yes, drops the project's unedited copies its factory holds and keeps the ones the user edited, naming each", async () => {
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const [project, factory] = [uniqueProjectName(), uniqueProjectName()];
    const storytree = await connect({ url: testServerUrl() });
    try {
      const principle = (title: string, statement: string) => ({ title, description: "Build only what the next failing test needs.", statement, why: "Less to fix.", howToApply: "Name the behaviour first." });
      const made = await storytree.openProject(factory);
      await made.markFactory();
      const theirs = await made.writeKnowledge("principle", principle("Minimum to green", "The factory's statement."), { actor: "storytree setup (starter pack v5)" });
      await made.writeKnowledge("principle", principle("Edit before adding", "The factory's statement."), { actor: "storytree setup (starter pack v5)" });
      await made.close();
      const library = await storytree.openProject(project);
      await library.recordFactory(factory);
      const copy = await library.writeKnowledge("principle", principle("Minimum to green", "The copy's statement."), { actor: "storytree setup (starter pack v5)" });
      const edited = await library.writeKnowledge("principle", principle("Edit before adding", "The copy's statement."), { actor: "storytree setup (starter pack v5)" });
      await library.editNote(edited.id, { why: "Our own reason." }, { actor: "session:the-user" });
      await library.close();

      const folder = path.join(dir, project);
      mkdirSync(folder);
      writeMarker(folder, `${JSON.stringify({ project })}\n`);
      await approveCheckout(folder, project, home.storytreeHome);
      await withAgent(folder, claudeCode(`claude-${project}`, { dataDir: path.join(home.storytreeHome, "pgdata"), setup: { ...ANSWERED, homes: home.homes, storytreeHome: home.storytreeHome } }), async (agent) => {
        const moved = await agent.call("move_onto_factory");
        assert.equal(moved.isError, false, moved.text);
        assert.deepEqual({ factory: moved.data.factory, dropped: moved.data.dropped, kept: moved.data.kept }, {
          factory,
          dropped: [{ kind: "principle", title: "Minimum to green", id: copy.id }],
          kept: [{ kind: "principle", title: "Edit before adding", id: edited.id, why: "own" }],
        });
        assert.match(moved.text, new RegExp(`builds with the factory "${factory}": dropped 1 unedited copy.*Kept as this project's own: the principle "Edit before adding"\\.$`));
      });
      const after = await storytree.openProject(project, { create: false });
      assert.equal((await after.get(copy.id))?.id, theirs.id, "the dropped copy reads as the factory's");
      await after.close();
    } finally {
      await storytree.close();
      await dropTestProjects([project, factory]);
    }
  });
});

test("app-setup 8.20 once storytree has received the session's edit of the check file, the check deletes the file where the agent wrote it, in a worktree whose tool server runs in the project's folder and while the other hooks are still missing (regression: the laptop's worktree sessions, 2026-10-02)", async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const folder = path.join(dir, "site");
    const worktree = path.join(folder, ".claude", "worktrees", "a-worktree");
    mkdirSync(worktree, { recursive: true });
    writeMarker(folder, `${JSON.stringify({ project })}\n`);
    await approveCheckout(folder, project, home.storytreeHome);
    const setup = { dataDir: path.join(home.storytreeHome, "pgdata"), setup: { ...ANSWERED, homes: home.homes, storytreeHome: home.storytreeHome } };
    try {
      const server = await connect({ url: testServerUrl() });
      await (await server.openProject(project)).close().finally(() => server.close());
      const checkFile = path.join(worktree, "storytree-check-claude-1");
      writeFileSync(checkFile, "check");
      await fireHook(home.storytreeHome, "claude-code", "post-tool-use-write", worktree, "claude-1", { tool_input: { file_path: checkFile, content: "check" } });
      await withAgent(folder, claudeCode("claude-1", setup), async (agent) => {
        const { missing } = (await agent.call("check_setup")).data as { missing: string[] };
        assert.deepEqual(missing, ["session start", "storytree tool call", "command"]);
        assert.equal(existsSync(checkFile), false);
      });
    } finally {
      await dropTestProjects([project]);
    }
  });
});

test("app-setup 8.39 check_setup asks for the check file outside the project's folder, under the session's name, and deletes it there once its edit arrives, so the user's repository never holds it (regression: the interview rehearsals' .storytree-check, 2026-10-29)", async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const folder = path.join(dir, "site");
    mkdirSync(folder);
    writeMarker(folder, `${JSON.stringify({ project })}\n`);
    await approveCheckout(folder, project, home.storytreeHome);
    const setup = { dataDir: path.join(home.storytreeHome, "pgdata"), setup: { ...ANSWERED, homes: home.homes, storytreeHome: home.storytreeHome } };
    try {
      const server = await connect({ url: testServerUrl() });
      await (await server.openProject(project)).close().finally(() => server.close());
      await withAgent(folder, claudeCode("claude-1", setup), async (agent) => {
        const asked = await agent.call("check_setup");
        const { checkFile } = asked.data as { checkFile: string };
        assert.ok(path.isAbsolute(checkFile) && path.relative(folder, checkFile).startsWith(".."), checkFile);
        assert.match(path.basename(checkFile), /claude-1/);
        assert.ok(asked.text.includes(checkFile), asked.text);
        assert.doesNotMatch(asked.text, /\.storytree-check in this folder/);
        writeFileSync(checkFile, "check");
        await fireHook(home.storytreeHome, "claude-code", "post-tool-use-write", folder, "claude-1", { tool_input: { file_path: checkFile, content: "check" } });
        const theirs = path.join(folder, "notes.md");
        writeFileSync(theirs, "the user's");
        await fireHook(home.storytreeHome, "claude-code", "post-tool-use-write", folder, "claude-1", { tool_input: { file_path: theirs, content: "the user's" } });
        const { missing } = (await agent.call("check_setup")).data as { missing: string[] };
        assert.ok(!missing.includes("file edit"));
        assert.equal(existsSync(checkFile), false);
        assert.equal(existsSync(theirs), true);
      });
    } finally {
      await dropTestProjects([project]);
    }
  });
});

test("app-setup 8.24 the check tells a session the hook failures this machine traced for it (how many, and the latest's event, stage and error), so a session whose lines went missing can capture why; a session with none is told nothing of them", async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const folder = path.join(dir, "site");
    mkdirSync(folder);
    writeMarker(folder, `${JSON.stringify({ project })}\n`);
    await approveCheckout(folder, project, home.storytreeHome);
    const setup = { dataDir: path.join(home.storytreeHome, "pgdata"), setup: { ...ANSWERED, homes: home.homes, storytreeHome: home.storytreeHome } };
    try {
      const server = await connect({ url: testServerUrl() });
      await (await server.openProject(project)).close().finally(() => server.close());
      const who = { harness: "claude-code", event: "PreToolUse", session: "claude-1", toolUseId: "toolu_1" };
      noteHookFailure(() => home.storytreeHome, who, "reach", new Error("timeout expired"));
      noteHookFailure(() => home.storytreeHome, { ...who, toolUseId: "toolu_2" }, "write", Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" }));
      await withAgent(folder, claudeCode("claude-1", setup), async (agent) => {
        const answer = await agent.call("check_setup");
        const failures = (answer.data.hookFailures as { toolUseId: string; stage: string }[]).map(({ toolUseId, stage }) => ({ toolUseId, stage }));
        assert.deepEqual(failures, [{ toolUseId: "toolu_1", stage: "reach" }, { toolUseId: "toolu_2", stage: "write" }]);
        assert.match(answer.text, /2 hook failures/);
        assert.match(answer.text, /EACCES: permission denied/);
      });
      await withAgent(folder, claudeCode("claude-2", setup), async (agent) => {
        const answer = await agent.call("check_setup");
        assert.deepEqual(answer.data.hookFailures, []);
        assert.doesNotMatch(answer.text, /hook failure/);
      });
      const lanePhrases = { "lane-import": "to load its lane messages", "lane-connect": "to reach the library for its lane messages", "lane-take": "to take its lane messages", "prompt-lookup": "to look up its prompt's definitions" } as const;
      for (const [stage, phrase] of Object.entries(lanePhrases) as [keyof typeof lanePhrases, string][]) {
        noteHookFailure(() => home.storytreeHome, { ...who, session: `claude-${stage}` }, stage, new Error(`${stage} broke`));
        await withAgent(folder, claudeCode(`claude-${stage}`, setup), async (agent) => {
          const answer = await agent.call("check_setup");
          assert.match(answer.text, new RegExp(`1 hook failure for this session; the latest, at \\S+, PreToolUse \\(toolu_1\\) failed ${phrase}: Error: ${stage} broke\\.`));
        });
      }
    } finally {
      await dropTestProjects([project]);
    }
  });
});

test("12.3 set_up_project in a folder in no git repository makes one whose first commit holds the .storytree folder, and says so, naming storytree health local for its verified health with no remote rather than calling that health unavailable, or with no git identity makes it with that folder staged and asks the user for a name and email; a folder already in one is left as it is, and joining makes none", async () => {
  const [fresh, inRepo, nameless, factory] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
  const identity = { GIT_AUTHOR_NAME: "A User", GIT_AUTHOR_EMAIL: "user@example.invalid", GIT_COMMITTER_NAME: "A User", GIT_COMMITTER_EMAIL: "user@example.invalid" };
  const before = Object.fromEntries([...Object.keys(identity), "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"].map((key) => [key, process.env[key]]));
  Object.assign(process.env, identity);
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const setup = { dataDir: path.join(home.storytreeHome, "pgdata"), setup: { ...ANSWERED, homes: home.homes, storytreeHome: home.storytreeHome, factory } };
    try {
      const empty = path.join(dir, fresh);
      mkdirSync(empty);
      await withAgent(empty, claudeCode(`claude-${fresh}`, setup), async (agent) => {
        const setUp = await agent.call("set_up_project", { name: fresh });
        assert.equal(setUp.isError, false, setUp.text);
        assert.match(setUp.text, /made it a git repository/);
        assert.deepEqual(setUp.data.repository, { state: "made" });
        assert.match(setUp.text, /git diff.*local commit/s, "the local route is named");
        assert.doesNotMatch(setUp.text, /git push|gh repo create/, "a remote is never proposed");
        assert.match(setUp.text, /storytree health local/);
        assert.doesNotMatch(setUp.text, /verified health[^.]*unavailable/);
      });
      assert.equal(path.resolve(git(empty, "rev-parse", "--show-toplevel")), empty, "git prints / on Windows too");
      assert.deepEqual(git(empty, "show", "--name-only", "--format=", "HEAD").split("\n"), [".storytree/.gitignore", PROJECT_FILE]);

      const repo = path.join(dir, `${inRepo}-repo`);
      const inside = path.join(repo, inRepo);
      mkdirSync(inside, { recursive: true });
      git(repo, "init", "-q");
      await withAgent(inside, claudeCode(`claude-${inRepo}`, setup), async (agent) => {
        const setUp = await agent.call("set_up_project", { name: inRepo });
        assert.equal(setUp.isError, false, setUp.text);
        assert.deepEqual(setUp.data.repository, { state: "already", root: repo });
        assert.doesNotMatch(setUp.text, /git repository/);
      });
      assert.equal(existsSync(path.join(inside, ".git")), false);
      assert.equal(git(repo, "rev-list", "--all", "--count"), "0", "storytree commits nothing in the user's own repository");

      rmSync(path.join(empty, ".git"), { recursive: true, force: true });
      await withAgent(empty, claudeCode(`claude-${fresh}-join`, setup), async (agent) => {
        const joined = await agent.call("set_up_project", { name: fresh, join: true });
        assert.equal(joined.isError, false, joined.text);
        assert.equal(joined.data.repository, undefined);
      });
      assert.equal(existsSync(path.join(empty, ".git")), false, "joining makes no repository");

      for (const key of Object.keys(identity)) delete process.env[key];
      const noConfig = path.join(dir, "no-gitconfig");
      writeFileSync(noConfig, "");
      Object.assign(process.env, { GIT_CONFIG_GLOBAL: noConfig, GIT_CONFIG_NOSYSTEM: "1" });
      const anonymous = path.join(dir, nameless);
      mkdirSync(anonymous);
      await withAgent(anonymous, claudeCode(`claude-${nameless}`, setup), async (agent) => {
        const setUp = await agent.call("set_up_project", { name: nameless });
        assert.equal(setUp.isError, false, setUp.text);
        assert.equal((setUp.data.repository as { state: string }).state, "no identity");
        assert.match(setUp.text, /made it one with its \.storytree folder staged/);
        assert.match(setUp.text, /ask the user for the name and email/);
        assert.match(setUp.text, /check_setup then makes the first commit/);
      });
      assert.equal(path.resolve(git(anonymous, "rev-parse", "--show-toplevel")), anonymous);
      assert.deepEqual(git(anonymous, "ls-files").split("\n"), [".storytree/.gitignore", PROJECT_FILE]);
    } finally {
      for (const [key, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await dropTestProjects([fresh, inRepo, nameless, factory]);
    }
  });
});

test("12.3 · set_up_project in a folder already in a repository succeeds while another registered project on the server is deleted under it: the factory it takes, as the new project reads that factory's records; a registered product's factory, as the product is looked over for one; and a registered project that is no factory", async () => {
  const asking = /^SELECT key, value FROM library_meta/;
  const reading = /\bFROM record\b/;
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const storytree = await connect({ url: testServerUrl() });

    const meanwhile = async (dropped: "factory" | "product's factory" | "project that is no factory") => {
      const token = uniqueProjectName();
      const [other, fallback, behind, fresh] = [`0-z-a-${token}`, `0-z-b-${token}`, uniqueProjectName(), uniqueProjectName()];
      const taken = dropped === "factory" ? behind : fallback;
      const named = dropped === "factory" ? behind : uniqueProjectName();
      const registered = async (project: string) => {
        const checkout = path.join(dir, `${project}-checkout`);
        mkdirSync(checkout);
        await approveCheckout(checkout, project, home.storytreeHome);
      };
      try {
        if (dropped === "factory") {
          await (await storytree.openProject(behind)).markFactory();
          await registered(behind);
        } else {
          const first = await storytree.openProject(other);
          if (dropped === "product's factory") {
            await (await storytree.openProject(behind)).markFactory();
            await first.recordFactory(behind);
          }
          await (await storytree.openProject(fallback)).markFactory();
          await registered(other);
          await registered(fallback);
        }
        const folder = path.join(dir, fresh);
        mkdirSync(folder);
        execFileSync("git", ["init", "-q"], { cwd: folder });
        const setup = { dataDir: path.join(home.storytreeHome, "pgdata"), setup: { ...ANSWERED, homes: home.homes, storytreeHome: home.storytreeHome, factory: named } };
        const [target, at] = dropped === "factory" ? [behind, { query: reading }]
          : dropped === "product's factory" ? [behind, { query: asking }]
          : [other, { query: asking, nth: 2 }];
        let outcome = "";
        await withAgent(folder, claudeCode(`claude-${fresh}`, setup), async (agent) => {
          const setUp = await beforeQuery(`storytree_${target}`, at, (pool) => deleteDatabaseUnder(`storytree_${target}`, pool), () => agent.call("set_up_project", { name: fresh }));
          outcome = setUp.isError ? setUp.text : `set up, repository ${(setUp.data.repository as { state: string }).state}`;
        });
        if (outcome.startsWith("set up")) {
          const link = await (await storytree.openProject(fresh)).factory();
          outcome = `${outcome}, factory ${link.kind === "product" ? link.factory : link.kind}`;
        }
        return { dropped, outcome, expected: `set up, repository already, factory ${taken}` };
      } finally {
        for (const project of [other, fallback, behind, fresh]) await forgetTrunk(storytree, { project }, home.storytreeHome);
        await dropTestProjects([other, fallback, behind, fresh]);
      }
    };

    try {
      const met = [await meanwhile("factory"), await meanwhile("product's factory"), await meanwhile("project that is no factory")];
      assert.deepEqual(
        met.map(({ dropped, outcome }) => [dropped, outcome]),
        met.map(({ dropped, expected }) => [dropped, expected]),
      );
    } finally {
      await storytree.close();
    }
  });
});

test("12.5 set_up_project tells the user in one line to commit the .storytree folder, and why, unless the first commit it made already holds it", async () => {
  const [inRepo, fresh, factory] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
  const identity = { GIT_AUTHOR_NAME: "A User", GIT_AUTHOR_EMAIL: "user@example.invalid", GIT_COMMITTER_NAME: "A User", GIT_COMMITTER_EMAIL: "user@example.invalid" };
  const before = Object.fromEntries(Object.keys(identity).map((key) => [key, process.env[key]]));
  Object.assign(process.env, identity);
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const setup = { dataDir: path.join(home.storytreeHome, "pgdata"), setup: { ...ANSWERED, homes: home.homes, storytreeHome: home.storytreeHome, factory } };
    try {
      const repo = path.join(dir, inRepo);
      mkdirSync(repo);
      execFileSync("git", ["init", "-q"], { cwd: repo });
      await withAgent(repo, claudeCode(`claude-${inRepo}`, setup), async (agent) => {
        const setUp = await agent.call("set_up_project", { name: inRepo });
        assert.equal(setUp.isError, false, setUp.text);
        assert.match(setUp.text, /Commit the \.storytree folder: git worktrees and fresh clones of this repository find the project through it/);
      });
      const empty = path.join(dir, fresh);
      mkdirSync(empty);
      await withAgent(empty, claudeCode(`claude-${fresh}`, setup), async (agent) => {
        const setUp = await agent.call("set_up_project", { name: fresh });
        assert.deepEqual(setUp.data.repository, { state: "made" });
        assert.doesNotMatch(setUp.text, /Commit the \.storytree folder/, "its first commit holds it already");
      });
    } finally {
      for (const [key, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await dropTestProjects([inRepo, fresh, factory]);
    }
  });
});

test("12.10 · set_up_project has the agent tell the user once that storytree set up a library for the project and what it captures, with no consent step; joining a project set up elsewhere says none of it", async () => {
  const [fresh, factory] = [uniqueProjectName(), uniqueProjectName()];
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const setup = { dataDir: path.join(home.storytreeHome, "pgdata"), setup: { ...ANSWERED, homes: home.homes, storytreeHome: home.storytreeHome, factory } };
    try {
      const folder = path.join(dir, fresh);
      mkdirSync(folder);
      await withAgent(folder, claudeCode(`claude-${fresh}`, setup), async (agent) => {
        const setUp = await agent.call("set_up_project", { name: fresh });
        assert.equal(setUp.isError, false, setUp.text);
        assert.match(setUp.text, /Tell the user once, plainly, that storytree has set up a library for this project/);
        assert.match(setUp.text, /every session's transcript/);
      });
      await withAgent(folder, claudeCode(`claude-${fresh}-join`, setup), async (agent) => {
        const joined = await agent.call("set_up_project", { name: fresh, join: true });
        assert.equal(joined.isError, false, joined.text);
        assert.doesNotMatch(joined.text, /has set up a library for this project/, "a joined project's library was set up before");
      });
    } finally {
      await dropTestProjects([fresh, factory]);
    }
  });
});

test("12.7 · set_up_project on a folder whose code is only in languages the map cannot read says so in one sentence, naming them and what it reads, and what still works; a folder with code it reads hears none of it", async () => {
  const [other, readable, factory] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const setup = { dataDir: path.join(home.storytreeHome, "pgdata"), setup: { ...ANSWERED, homes: home.homes, storytreeHome: home.storytreeHome, factory } };
    try {
      const goRepo = path.join(dir, other);
      mkdirSync(path.join(goRepo, "cmd"), { recursive: true });
      writeFileSync(path.join(goRepo, "cmd/main.go"), "package main\n");
      execFileSync("git", ["init", "-q"], { cwd: goRepo });
      await withAgent(goRepo, claudeCode(`claude-${other}`, setup), async (agent) => {
        const setUp = await agent.call("set_up_project", { name: other });
        assert.equal(setUp.isError, false, setUp.text);
        assert.match(setUp.text, /storytree's map reads JavaScript, TypeScript and Python, and this folder's code is in Go/);
        assert.match(setUp.text, /planning by hand/);
        assert.deepEqual(setUp.data.unreadable, ["Go"]);
      });
      const tsRepo = path.join(dir, readable);
      mkdirSync(tsRepo);
      writeFileSync(path.join(tsRepo, "app.ts"), "export {};\n");
      writeFileSync(path.join(tsRepo, "schema.sql"), "select 1;\n");
      execFileSync("git", ["init", "-q"], { cwd: tsRepo });
      await withAgent(tsRepo, claudeCode(`claude-${readable}`, setup), async (agent) => {
        const setUp = await agent.call("set_up_project", { name: readable });
        assert.doesNotMatch(setUp.text, /storytree's map reads/);
        assert.equal(setUp.data.unreadable, undefined);
      });
    } finally {
      await dropTestProjects([other, readable, factory]);
    }
  });
});

test("12.6 check_setup reads a marker naming a project this computer's library lacks as missing, says set_up_project is called only on the user's yes, and set_up_project then sets the folder up, replacing the marker", async () => {
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const [name, factory] = [uniqueProjectName(), uniqueProjectName()];
    const folder = path.join(dir, "checkout");
    mkdirSync(folder);
    writeFileSync(path.join(folder, ROOT_MARKER_FILE), `${JSON.stringify({ project: name, identity: "19697429" })}\n`);
    const storytree = await connect({ url: testServerUrl() });
    try {
      await withAgent(folder, claudeCode("claude-1", { dataDir: path.join(home.storytreeHome, "pgdata"), setup: { ...ANSWERED, homes: home.homes, storytreeHome: home.storytreeHome, factory } }), async (agent) => {
        const checked = await agent.call("check_setup");
        assert.equal(checked.isError, false, checked.text);
        assert.deepEqual(checked.data.project, { status: "missing", name });
        assert.equal(checked.data.verified, false);
        assert.ok(checked.text.includes(`this computer's library has no project "${name}"`), checked.text);
        assert.match(checked.text, /set_up_project only after the user says yes/);

        const yes = await agent.call("set_up_project", { name });
        assert.equal(yes.isError, false, yes.text);
        assert.equal(yes.data.replaced, name);
        assert.equal(readJson(path.join(folder, PROJECT_FILE)).project, name);
        assert.equal(existsSync(path.join(folder, ROOT_MARKER_FILE)), false, "the old marker is replaced");
        assert.ok((await storytree.listProjects()).includes(name));
      });
    } finally {
      await storytree.close();
      await dropTestProjects([name, factory]);
    }
  });
});
