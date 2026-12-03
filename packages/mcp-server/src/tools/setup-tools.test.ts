// Capability 12 · Setup tools
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { noteCodexHookRan } from "@storytree/session-management";
import { PROJECT_FILE } from "@storytree/project-and-caller";
import { registerHooks, type GhState, type HookCommand } from "@storytree/app-setup/setup";
import { buildBins } from "@storytree/app-setup/bins";
import { withTempDir, writeMarker } from "@storytree/project-and-caller/testing/folders";
import { approveCheckout, dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { connect } from "@storytree/library";
import { MAPPED_CODE_GUIDANCE } from "@storytree/map";
import { habitsCard } from "../instructions/habits.js";
import { claudeCode, codex, withAgent } from "../testing/agent.js";
import { ownFactory, ANSWERED, throwawayHome, readJson, role } from "../testing/setup-world.js";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.resolve("@storytree/session-management"))), "hooks", "fixtures");

const HOOK: HookCommand = { node: process.execPath, script: path.join(tmpdir(), "storytree", "dist", "storytree-hook.mjs") };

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

test("app-setup 8.4 setup records the chosen project only after a successful yes, never on an existing-project check", async () => {
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const [name, factory] = [uniqueProjectName(), uniqueProjectName()];
    const folder = path.join(dir, name);
    mkdirSync(folder);
    const storytree = await connect({ url: testServerUrl() });
    try {
      await ownFactory(factory);
      const choice = path.join(home.storytreeHome, "project-choice.json");
      await withAgent(folder, claudeCode("claude-1", { dataDir: path.join(home.storytreeHome, "pgdata"), setup: { homes: home.homes, storytreeHome: home.storytreeHome, factory } }), async (agent) => {
        const checked = await agent.call("check_setup");
        assert.equal(checked.isError, false, checked.text);
        assert.deepEqual(checked.data.project, { status: "ask", suggestion: name });
        assert.match(checked.text, /not a storytree project/);
        assert.match(checked.text, /Add a project… in the storytree app/, "the app's control by its shown word (ADR-1315 D1)");
        assert.match(checked.text, /storytree doctor --set-up/);
        assert.doesNotMatch(checked.text, /[Aa]sk the user|set_up_project/, "the agent is not told to offer setup (ADR-0752 D3)");
        assert.equal(existsSync(path.join(folder, PROJECT_FILE)), false, "no marker before a yes");
        assert.equal((await storytree.listProjects()).includes(name), false, "no project before a yes");
        assert.equal(existsSync(choice), false, "no choice before a yes");
        const refused = await agent.call("set_up_project", { name: "Invalid Name" });
        assert.equal(refused.isError, true);
        assert.equal(existsSync(choice), false, "a refused setup records no choice");

        mkdirSync(choice);
        const unsaved = await agent.call("set_up_project", { name });
        assert.equal(unsaved.isError, true, "setup cannot report success without saving the choice");
        assert.equal(existsSync(path.join(folder, PROJECT_FILE)), false, "a failed choice write leaves setup retryable");
        rmSync(choice, { recursive: true });

        const yes = await agent.call("set_up_project", { name });
        assert.equal(yes.isError, false, yes.text);
        assert.equal(readJson(path.join(folder, PROJECT_FILE)).project, name);
        assert.ok((await storytree.listProjects()).includes(name), "the project, once the user said yes");
        assert.equal(readJson(choice).current, name, "yes records the choice in the app's home");
        writeFileSync(choice, JSON.stringify({ current: "another-project" }));
        const rechecked = await agent.call("check_setup");
        assert.equal(rechecked.isError, false, rechecked.text);
        assert.deepEqual(rechecked.data.project, { status: "set up", name });
        const repeated = await agent.call("set_up_project", { name });
        assert.equal(repeated.isError, false, repeated.text);
        assert.equal(readJson(choice).current, "another-project", "neither an existing-project check nor a repeated tool call chooses it");
      });
      await withAgent(folder, claudeCode("claude-2", { dataDir: path.join(home.storytreeHome, "pgdata"), setup: { homes: home.homes, storytreeHome: home.storytreeHome } }), async (agent) => {
        const second = await agent.call("check_setup");
        assert.equal(second.isError, false, second.text);
        assert.equal(readJson(choice).current, "another-project", "an ordinary new agent session records no choice");
      });
    } finally {
      await storytree.close();
      await dropTestProjects([name, factory]);
    }
  });
});

test("app-setup 8.5 the agent fires a test of each hook, and the connection shows as verified only when storytree has received every one; until then it names the missing hook and the fix", async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const folder = path.join(dir, "site");
    mkdirSync(folder);
    writeMarker(folder, `${JSON.stringify({ project })}\n`);
    await approveCheckout(folder, project, home.storytreeHome);
    const setup = {
      dataDir: path.join(home.storytreeHome, "pgdata"),
      setup: { ...ANSWERED, homes: home.homes, storytreeHome: home.storytreeHome },
    };
    try {
      const server = await connect({ url: testServerUrl() });
      await (await server.openProject(project)).close().finally(() => server.close());
      await withAgent(folder, claudeCode("claude-1", setup), async (agent) => {
        const check = async () => {
          const { verified, missing, fixes } = (await agent.call("check_setup")).data as { verified: boolean; missing: string[]; fixes: string[] };
          return { verified, missing, fixes };
        };
        assert.deepEqual(await check(), {
          verified: false,
          missing: ["session start", "storytree tool call", "file edit", "command"],
          fixes: ["new-session", "edit-check-file", "run-check-command"],
        });

        await fireHook(home.storytreeHome, "claude-code", "session-start-startup", folder, "claude-1");
        assert.deepEqual((await check()).missing, ["storytree tool call", "file edit", "command"]);
        await fireHook(home.storytreeHome, "claude-code", "pre-tool-use-storytree", folder, "claude-1");
        assert.deepEqual((await check()).missing, ["file edit", "command"]);
        await fireHook(home.storytreeHome, "claude-code", "post-tool-use-write", folder, "claude-1");
        assert.deepEqual((await check()).missing, ["command"]);
        await fireHook(home.storytreeHome, "claude-code", "post-tool-use-bash", folder, "claude-1");
        assert.deepEqual(await check(), { verified: true, missing: [], fixes: [] });
      });

      await withAgent(folder, codex("codex-1", setup), async (agent) => {
        const answer = await agent.call("check_setup");
        const { verified, missing, fixes } = answer.data as { verified: boolean; missing: string[]; fixes: string[] };
        assert.deepEqual({ verified, missing, fixes }, { verified: false, missing: ["session start", "storytree tool call", "file edit", "command"], fixes: ["codex-approval"] });
        assert.doesNotMatch(answer.text, /storytree-check/);
      });
    } finally {
      await dropTestProjects([project]);
    }
  });
});

test("app-setup 8.43 check_setup registers the hooks of the agent whose session calls it and no other's: a Codex never connected keeps no hooks file, and the answer tells the agent nothing of connecting it (regression: the old test laptop's Codex wired from a Claude Code session, 2026-11-03)", async () => {
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const setup = { dataDir: path.join(home.storytreeHome, "pgdata"), setup: { ...ANSWERED, hook: HOOK, homes: home.homes, storytreeHome: home.storytreeHome } };
    await withAgent(dir, claudeCode("claude-1", setup), async (agent) => {
      const answer = await agent.call("check_setup");
      const hooks = answer.data.hooks as Record<string, string>;
      assert.deepEqual([hooks["claude-code"], hooks.codex], ["registered", "not connected"]);
      assert.equal(existsSync(home.codexHooks), false, "nothing is written for Codex");
      assert.doesNotMatch(answer.text, /not connected|Connect Codex|setup connect/, "the note is not work for the agent");
    });
    await withAgent(dir, codex("codex-1", setup), async (agent) => {
      const hooks = (await agent.call("check_setup")).data.hooks as Record<string, string>;
      assert.deepEqual([hooks["claude-code"], hooks.codex], ["already registered", "registered"], "a Codex session connects Codex");
    });
  });
});

test("12.2 check_setup from an MCP client storytree has no hooks for passes as connected, says what storytree does not do for it and names the session id for its shells; a watched harness whose hooks are missing still needs attention", async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const folder = path.join(dir, "site");
    mkdirSync(folder);
    writeMarker(folder, `${JSON.stringify({ project })}\n`);
    for (const args of [["init", "-q"], ["remote", "add", "origin", "https://github.com/someone/site.git"]]) execFileSync("git", args, { cwd: folder, stdio: "ignore" });
    await approveCheckout(folder, project, home.storytreeHome);
    const missing = async () => ({ claude: "missing", codex: "missing", git: "present", node: { state: "ok", version: "v24.1.0" }, waitMs: 5_000 }) as const;
    const setup = { dataDir: path.join(home.storytreeHome, "pgdata"), setup: { ...ANSWERED, machine: missing, homes: home.homes, storytreeHome: home.storytreeHome } };
    try {
      const server = await connect({ url: testServerUrl() });
      await (await server.openProject(project)).close().finally(() => server.close());
      await withAgent(folder, { client: "zed", env: { STORYTREE_SESSION_ID: "zed-chat-1" }, ...setup }, async (agent) => {
        const answer = await agent.call("check_setup");
        assert.equal(answer.isError, false, answer.text);
        assert.equal(answer.data.tier, "connected");
        assert.equal(answer.data.passed, true);
        assert.equal(answer.data.verified, false);
        assert.deepEqual(answer.data.fixes, []);
        assert.equal((answer.data.lines as { state: string }[]).some((line) => line.state === "needs-attention"), false, JSON.stringify(answer.data.lines));
        for (const unseen of [/edits/, /commands/, /refuse an edit/, /context reading/, /transcript/]) assert.match(answer.text, unseen);
        assert.match(answer.text, /STORYTREE_SESSION_ID=zed-chat-1/);
        assert.doesNotMatch(answer.text, /Not verified yet/);
      });
      await withAgent(folder, claudeCode("claude-1", setup), async (agent) => {
        const answer = await agent.call("check_setup");
        assert.equal(answer.data.tier, "watched");
        assert.equal(answer.data.passed, false);
        assert.match(answer.text, /Not verified yet/);
      });
    } finally {
      await dropTestProjects([project]);
    }
  });
});

test("app-setup 13.5: the hooks-verified milestone is reported only once check_setup verifies all four of the current session's hooks; incomplete evidence, or another session's, reports none", async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const folder = path.join(dir, "site");
    mkdirSync(folder);
    writeMarker(folder, `${JSON.stringify({ project })}\n`);
    await approveCheckout(folder, project, home.storytreeHome);
    let milestones = 0;
    const setup = {
      dataDir: path.join(home.storytreeHome, "pgdata"),
      setup: { ...ANSWERED, homes: home.homes, storytreeHome: home.storytreeHome },
      journey: { hooksVerified: () => { milestones++; } },
    };
    try {
      const server = await connect({ url: testServerUrl() });
      await (await server.openProject(project)).close().finally(() => server.close());
      await withAgent(folder, claudeCode("claude-1", setup), async (agent) => {
        await fireHook(home.storytreeHome, "claude-code", "session-start-startup", folder, "claude-1");
        await fireHook(home.storytreeHome, "claude-code", "pre-tool-use-storytree", folder, "claude-1");
        await fireHook(home.storytreeHome, "claude-code", "post-tool-use-write", folder, "claude-1");
        await agent.call("check_setup");
        assert.equal(milestones, 0, "three of four hooks report nothing");
        await fireHook(home.storytreeHome, "claude-code", "post-tool-use-bash", folder, "claude-1");
        await agent.call("check_setup");
        assert.equal(milestones, 1);
      });
      await withAgent(folder, claudeCode("claude-2", setup), async (agent) => {
        assert.equal(((await agent.call("check_setup")).data as { verified: boolean }).verified, false);
        assert.equal(milestones, 1, "another session's evidence reports nothing");
      });
    } finally {
      await dropTestProjects([project]);
    }
  });
});

test("app-setup 8.21 a Codex session that set its project up during the session, while Codex's hooks are known to run, is told what Claude Code is told: start a new session here and check again; never the trust step, which stays for a Codex whose hooks have never run (regression: Conduit 1 on the reset laptop, 2026-10-01)", async () => {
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
      registerHooks(home.homes, HOOK);
      noteCodexHookRan({ storytreeHome: home.storytreeHome, codexHome: home.homes.codex });
      await withAgent(folder, codex("codex-1", setup), async (agent) => {
        const answer = await agent.call("check_setup");
        assert.deepEqual((answer.data as { fixes: string[] }).fixes, ["new-session", "edit-check-file", "run-check-command"]);
        assert.match(answer.text, /start a new session here/);
        assert.doesNotMatch(answer.text, /type \/hooks/);
      });
    } finally {
      await dropTestProjects([project]);
    }
  });
});

test("7.7 set_up_project's answer and check_setup's in a project carry the whole habits card, so an agent whose harness keeps only the start of the server's instructions still gets all of it (regression: Claude Code kept 2,048 characters in the shop's first session, 2026-10-04)", async () => {
  const [name, factory] = [uniqueProjectName(), uniqueProjectName()];
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const folder = path.join(dir, name);
    mkdirSync(folder);
    try {
      await ownFactory(factory);
      await withAgent(folder, claudeCode(`claude-${name}`, { dataDir: path.join(home.storytreeHome, "pgdata"), setup: { ...ANSWERED, homes: home.homes, storytreeHome: home.storytreeHome, factory } }), async (agent) => {
        const setUp = await agent.call("set_up_project", { name });
        assert.equal(setUp.isError, false, setUp.text);
        assert.ok(setUp.text.includes(habitsCard()), "set_up_project's answer lacks the card");
        const checked = await agent.call("check_setup");
        assert.equal(checked.isError, false, checked.text);
        assert.ok(checked.text.includes(habitsCard()), "check_setup's answer lacks the card");
      });
    } finally {
      await dropTestProjects([name, factory]);
    }
  });
});

test("app-setup 8.22 a session that sets its project up finishes the setup in that answer: the starter roles and a new session to verify its hooks, or Codex's trust step, never a second check_setup in this session (regression: Codex's approval review refused the second check, 2026-10-01)", async () => {
  const [claudes, codexes, waiting, factory] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const setup = { dataDir: path.join(home.storytreeHome, "pgdata"), setup: { ...ANSWERED, homes: home.homes, storytreeHome: home.storytreeHome, factory } };
    const setUp = async (name: string, agentFor: typeof claudeCode) => {
      const folder = path.join(dir, name);
      mkdirSync(folder);
      let answer: { isError: boolean; text: string; data: Record<string, unknown> } | undefined;
      await withAgent(folder, agentFor(`agent-${name}`, setup), async (agent) => {
        answer = await agent.call("set_up_project", { name });
      });
      return answer!;
    };
    try {
      await ownFactory(factory);
      registerHooks(home.homes, HOOK);
      const untrusted = await setUp(waiting, codex);
      assert.equal(untrusted.isError, false, untrusted.text);
      assert.deepEqual(untrusted.data.fixes, ["codex-approval"]);
      assert.match(untrusted.text, /type \/hooks/);

      noteCodexHookRan({ storytreeHome: home.storytreeHome, codexHome: home.homes.codex });
      for (const [name, agentFor] of [[claudes, claudeCode], [codexes, codex]] as const) {
        const answer = await setUp(name, agentFor);
        assert.equal(answer.isError, false, answer.text);
        assert.deepEqual(answer.data.starterRoles, [], "the bare bones hold no role (ADR-1094 D1)");
        assert.deepEqual(answer.data.fixes, ["new-session"], "no edit or command test, which only a session started in the project could complete");
        assert.match(answer.text, /new session/);
        assert.doesNotMatch(answer.text, /type \/hooks/);
      }
    } finally {
      await dropTestProjects([claudes, codexes, waiting, factory]);
    }
  });
});

test("app-setup 8.8 with gh missing, signed out or signed in, the agent is never asked to install or sign in to it, in check_setup's text or its data", async () => {
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const said = async (gh: GhState): Promise<string> => {
      let text = "";
      const setup = { ...ANSWERED, homes: home.homes, storytreeHome: home.storytreeHome, gh: async () => gh };
      await withAgent(dir, claudeCode("claude-1", { dataDir: path.join(home.storytreeHome, "pgdata"), setup }), async (agent) => {
        const checked = await agent.call("check_setup");
        text = `${checked.text} ${JSON.stringify(checked.data)}`;
      });
      return text;
    };
    for (const gh of ["missing", "signed out", "signed in"] as const) {
      const text = await said(gh);
      assert.doesNotMatch(text, /\bgh\b/, `${gh}: ${text}`);
    }
  });
});

test("app-setup 8.45 check_setup names each plugin in this computer's factory that no part setting names, with the command that names it (the part its manifest's `for` names, else its own name), and none the setting names (regression: the Surface Pro's missing quality family, friction_f1d8f14c01e2)", async () => {
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const plugins = path.join(dir, ".storytree", "your-factory", "plugins");
    const plugin = (name: string, manifest: Record<string, unknown>) => {
      mkdirSync(path.join(plugins, name), { recursive: true });
      writeFileSync(path.join(plugins, name, "package.json"), JSON.stringify({ name, storytree: { interface: 1, verbs: [{ from: "./verbs", export: "PLUGIN_FAMILIES" }], ...manifest } }));
    };
    plugin("micks-dev-loop", {});
    plugin("my-runner", { for: "agent-pool" });
    plugin("ci-health", {});
    writeFileSync(path.join(home.storytreeHome, "settings.json"), JSON.stringify({ "stand-ins": { "ci-health": "ci-health" } }));
    const setup = { ...ANSWERED, homes: home.homes, storytreeHome: home.storytreeHome };
    await withAgent(dir, claudeCode("claude-1", { dataDir: path.join(home.storytreeHome, "pgdata"), setup }), async (agent) => {
      const checked = await agent.call("check_setup");
      const factory = (checked.data.lines as { check: string; message: string; fix?: string }[]).filter((line) => line.check === "factory");
      assert.equal(factory.length, 2, JSON.stringify(checked.data.lines));
      assert.match(checked.text, /micks-dev-loop.*`storytree settings set module micks-dev-loop plugin micks-dev-loop`/);
      assert.match(checked.text, /my-runner.*`storytree settings set module agent-pool plugin my-runner`/);
      assert.doesNotMatch(checked.text, /ci-health/);
    });
  });
});

test("app-setup 8.11 a Claude Code or Codex session calling check_setup is signed in to its own harness, though the tool server's ask says signed out (a CLAUDE_CODE_OAUTH_TOKEN sign-in it never sees)", async () => {
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const agentLine = async (agent: typeof claudeCode, signedOut: "claude" | "codex") => {
      const other = signedOut === "claude" ? "codex" : "claude";
      const machine = async () => ({ ...(await ANSWERED.machine()), [signedOut]: "signed out", [other]: "missing" }) as const;
      const setup = { ...ANSWERED, machine, homes: home.homes, storytreeHome: home.storytreeHome };
      let line: unknown;
      await withAgent(dir, agent(`${signedOut}-1`, { dataDir: path.join(home.storytreeHome, "pgdata"), setup }), async (session) => {
        const checked = await session.call("check_setup");
        line = (checked.data.lines as { check: string }[]).find((each) => each.check === "agent-cli");
      });
      return line as { state: string; message: string };
    };
    const claudeLine = await agentLine(claudeCode, "claude");
    assert.equal(claudeLine.state, "ok", JSON.stringify(claudeLine));
    assert.match(claudeLine.message, /Claude Code is installed and signed in/);
    const codexLine = await agentLine(codex, "codex");
    assert.equal(codexLine.state, "ok", JSON.stringify(codexLine));
    assert.match(codexLine.message, /Codex is installed and signed in/);
  });
});

test("app-setup 8.19 in a project whose library holds the starter roles, the check names them for the agent to open; a project without them, a new one on the bare bones included, is told of none", async () => {
  await withTempDir(async (dir) => {
    const home = throwawayHome(dir);
    const [seeded, older, factory] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
    const storytree = await connect({ url: testServerUrl() });
    try {
      await ownFactory(factory);
      const agentIn = (folder: string) => claudeCode(`claude-${path.basename(folder)}`, { dataDir: path.join(home.storytreeHome, "pgdata"), setup: { homes: home.homes, storytreeHome: home.storytreeHome, factory } });
      const newFolder = path.join(dir, seeded);
      mkdirSync(newFolder);
      await withAgent(newFolder, agentIn(newFolder), async (agent) => {
        assert.equal((await agent.call("set_up_project", { name: seeded })).isError, false);
        assert.deepEqual((await agent.call("check_setup")).data.starterRoles, [], "the bare bones hold no role");
        const took = await agent.call("take_starter_pack", { include: ["change-reviewer", "orchestrator", "librarian"] });
        assert.equal(took.isError, false, took.text);
        const checked = await agent.call("check_setup");
        assert.deepEqual(checked.data.starterRoles, ["orchestrator", "librarian", "change-reviewer"]);
        assert.equal(checked.data.sessionRole, "orchestrator");
        assert.match(checked.text, /Its agents are the change-reviewer and librarian roles/);
        const refused = await agent.call("take_starter_pack", { include: ["tester"] });
        assert.equal(refused.isError, true);
        assert.match(refused.text, /"tester" is no part of the starter pack/);
      });
      const holding = `${seeded}-own`;
      const own = await storytree.openProject(holding);
      const reading = await own.writeKnowledge("principle", { title: "Read first", description: "Read first.", statement: "Read before you act.", why: "Less to undo.", howToApply: "Open it." });
      await own.writeKnowledge("agent", { title: "orchestrator", description: "The session.", oneLine: "Runs the session.", role: "Run it.", outcome: "Run.", context: [reading.id], tools: "All", workflow: "Run it." });
      await own.close();
      const holdingFolder = path.join(dir, holding);
      mkdirSync(holdingFolder);
      writeMarker(holdingFolder, `${JSON.stringify({ project: holding })}\n`);
      await approveCheckout(holdingFolder, holding, home.storytreeHome);
      await withAgent(holdingFolder, agentIn(holdingFolder), async (agent) => {
        const checked = await agent.call("check_setup");
        assert.deepEqual(checked.data.starterRoles, ["orchestrator"]);
        assert.equal(checked.data.sessionRole, null);
        assert.match(checked.text, /Its library holds the orchestrator roles, which say how to work in this project: find each with search_notes/);
      });
      const oldFolder = path.join(dir, older);
      mkdirSync(oldFolder);
      await (await storytree.openProject(older)).close();
      writeMarker(oldFolder, `${JSON.stringify({ project: older })}\n`);
      await approveCheckout(oldFolder, older, home.storytreeHome);
      await withAgent(oldFolder, agentIn(oldFolder), async (agent) => {
        const checked = await agent.call("check_setup");
        assert.deepEqual(checked.data.starterRoles, []);
        assert.doesNotMatch(checked.text, /orchestrator|librarian/);
      });
    } finally {
      await storytree.close();
      await dropTestProjects([seeded, `${seeded}-own`, older, factory]);
    }
  });
});

test("7.9 how to build beside imported code is handed on demand, never on the card: check_setup's answer carries it after the card only in a project with imported stories, and import_project's answer carries it, saying only imported code is asked about and a README, docs or config file is the agent's to change", async () => {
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
      assert.ok(!habitsCard().includes(MAPPED_CODE_GUIDANCE), "the card handed at session start still carries the section");
      await withAgent(folder, claudeCode("claude-1", setup), async (agent) => {
        const before = await agent.call("check_setup");
        assert.equal(before.isError, false, before.text);
        assert.ok(!before.text.includes(MAPPED_CODE_GUIDANCE), "a project with no imported stories is handed the section");

        const imported = await agent.call("import_project", { folder: "." });
        assert.equal(imported.isError, false, imported.text);
        const after = await agent.call("check_setup");
        assert.ok(after.text.indexOf(MAPPED_CODE_GUIDANCE) > after.text.indexOf(habitsCard()), "check_setup in a project with imported stories lacks the section after the card");
        for (const answer of [imported.text, after.text]) {
          for (const said of [
            "Before changing or deleting imported code",
            "a file in a language storytree's code survey knows",
            "stop and ask the user, even when an increment names the change",
            "A README, docs or config file in the imported folder is yours to change with no yes asked",
            "change it there, bring that part into this project, retire it, or leave it and build on top",
            "Do what the user says",
            "do not watch the old project for changes",
            "import it again only when the user asks",
            "depending on the imported package by a link:",
            "Old code never imports new code",
            "Test the interface your package has with the old code",
            "give `focus` the part's folders as its crossing",
            "bringing in what serves the screens whole",
            "turbopack.root",
            "its node_modules a link to the old project's",
            "storytree does not draw or watch it",
          ]) assert.ok(answer.includes(said), `the answer lacks: ${said}`);
          assert.ok(!answer.includes("anything in the imported project"), "the answer still guards anything in the imported project, not only its code");
        }
      });
      await withAgent(folder, { client: "zed", env: { STORYTREE_SESSION_ID: "zed-chat-1" }, ...setup }, async (agent) => {
        const checked = await agent.call("check_setup");
        assert.equal(checked.data.tier, "connected");
        assert.ok(checked.text.indexOf(MAPPED_CODE_GUIDANCE) > checked.text.indexOf(habitsCard()), "a connected client's check lacks the section after the card");
      });
    } finally {
      await storytree.close();
      await dropTestProjects([name]);
    }
  });
});
