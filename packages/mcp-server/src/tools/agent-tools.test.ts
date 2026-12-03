// Capability 6 · Tool server (the MCP server)
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { connect } from "@storytree/library";
import pg from "pg";
import { waitUntil } from "@storytree/test-waits";
import { z } from "zod";
import { readClaims } from "@storytree/session-management";
import { sessionsFrom } from "@storytree/session-management/readings";
import { claudeCode, codex, idOf, withAgent } from "../testing/agent.js";
import { git } from "@storytree/project-and-caller/testing/folders";
import { projectDatabase, testServerDataDir, testServerUrl } from "@storytree/project-and-caller/testing/pg";
import { createAgentTools, type ToolExtension } from "../index.js";
import { FOUNDED, planned, TOOLS, withProject } from "../testing/tool-world.js";

test("map 3.5: focus serves the current project with counts, dry_run, show and a complete-or-refused ceiling", async () => {
  await withProject(async ({ folder, library }) => {
    const story = await library.addStory({ title: "The app" });
    const cap = await library.addCapability({ story: story.id, title: "2 · Projects" });
    const promise = await library.addContract({ capability: cap.id, title: "2.5 · An empty project shows its next step" });
    const src = path.join(folder, "packages/app/src");
    mkdirSync(src, { recursive: true });
    writeFileSync(path.join(src, "view.ts"), "export const view = 1;\n");
    writeFileSync(path.join(src, "view.test.ts"), 'import { view } from "./view.js"; test("2.5 empty view", () => view);');
    await withAgent(folder, codex("map-reader"), async (agent) => {
      const select = "file:packages/app/src/view.ts";
      const counts = await agent.call("focus", { select, up: 1 });
      assert.equal(counts.isError, false, counts.text);
      assert.equal(counts.data.mode, "counts");
      assert.equal(counts.data.rowCount, 4);
      assert.equal(counts.data.rows, undefined);
      const dry = await agent.call("focus", { select, up: 1, mode: "dry_run" });
      const shown = await agent.call("focus", { select, up: 1, mode: "show" });
      assert.equal(dry.isError, false, dry.text);
      assert.equal(shown.isError, false, shown.text);
      assert.equal(dry.data.rows, undefined);
      assert.equal(dry.data.estimatedTokens, shown.data.estimatedTokens);
      assert.deepEqual(counts.data.counts, shown.data.counts);
      const rows = shown.data.rows as { id: string }[];
      assert.ok(rows.some(row => row.id === cap.id));
      assert.ok(rows.some(row => row.id === promise.id));
      const filtered = await agent.call("focus", { select: `cap:${cap.id}`, down: 1, kind: ["contract"], mode: "show" });
      assert.deepEqual((filtered.data.rows as { id: string }[]).map(row => row.id), [promise.id]);
      for (const args of [{ select, up: -1 }, { select, mode: "invalid" }, {}]) assert.equal((await agent.call("focus", args)).isError, true);
      await Promise.all(Array.from({ length: 201 }, (_, index) => library.addContract({ capability: cap.id, title: `2.${index + 6} · Promise ${index}` })));
      const refused = await agent.call("focus", { select: `cap:${cap.id}`, down: 1, mode: "show" });
      assert.equal(refused.isError, true);
      assert.equal(refused.data.refused, true);
      assert.equal(refused.data.rows, undefined);
      assert.ok((refused.data.rowCount as number) > 200);
      assert.ok(refused.data.counts);
    });
  });
});

test("6.41 a tool reports each phase as progress the client receives before the answer, and a cancelled call starts no further phase", async () => {
  await withProject(async ({ folder }) => {
    const started: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let reachedGate!: () => void;
    const atGate = new Promise<void>((resolve) => { reachedGate = resolve; });
    let ended: (outcome: string) => void = () => undefined;
    const extension: ToolExtension = {
      registerTools(define) {
        define("phased", "Run in phases", z.object({ wait: z.boolean().optional() }), async ({ wait }, call) => {
          try {
            for (const phase of ["graduation", "friction", "catalogue"]) {
              await call.progress(phase);
              started.push(phase);
              if (wait === true && phase === "graduation") { reachedGate(); await gate; }
            }
            ended("finished");
            return { text: "All phases ran." };
          } catch (error) {
            ended("stopped");
            throw error;
          }
        });
      },
    };
    const tools = createAgentTools({ folder, dataDir: testServerDataDir(), env: { CLAUDE_CODE_SESSION_ID: "phased-caller" }, extensions: [extension] });
    const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "claude-code", version: "test" });
    try {
      await tools.server.connect(serverSide);
      await client.connect(clientSide);
      const events: string[] = [];
      const answer = await client.callTool({ name: "phased", arguments: {} }, { onprogress: ({ message }) => { events.push(`progress: ${message}`); } });
      events.push("answer");
      assert.notEqual(answer.isError, true, JSON.stringify(answer.content));
      assert.deepEqual(events, ["progress: graduation", "progress: friction", "progress: catalogue", "answer"]);
      const quiet = await client.callTool({ name: "phased", arguments: {} });
      assert.notEqual(quiet.isError, true, JSON.stringify(quiet.content));

      started.length = 0;
      const outcome = new Promise<string>((resolve) => { ended = resolve; });
      const abort = new AbortController();
      const pending = client.callTool({ name: "phased", arguments: { wait: true } }, { signal: abort.signal, onprogress: () => undefined });
      const cancelled = assert.rejects(pending, /cancel/i);
      await atGate;
      abort.abort(new Error("cancel the phased call"));
      await cancelled;
      await client.ping();
      release();
      assert.equal(await outcome, "stopped");
      assert.deepEqual(started, ["graduation"], "no phase starts once the call is cancelled");
    } finally {
      await client.close();
      await tools.close();
    }
  });
});

test("6.20 cancelling an MCP edit queued for the write lock leaves the record and history unchanged", async () => {
  await withProject(async ({ folder, project, library }) => {
    const story = await library.addStory({ title: "Before cancellation" });
    const before = await library.history({ id: story.id });
    const url = new URL(testServerUrl());
    url.pathname = `/${projectDatabase(project)}`;
    const blocker = new pg.Client({ connectionString: url.href });
    const observer = new pg.Client({ connectionString: url.href });
    const openConnections = new Set<pg.Client>();
    for (const connection of [blocker, observer]) {
      connection.once("connect", () => openConnections.add(connection));
      connection.once("end", () => openConnections.delete(connection));
    }
    const tools = createAgentTools({ folder, dataDir: testServerDataDir(), env: { CLAUDE_CODE_SESSION_ID: "cancelled-writer" } });
    const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "claude-code", version: "test" });
    try {
      await blocker.connect();
      await observer.connect();
      await tools.server.connect(serverSide);
      let cancellationReceived = false;
      const receive = serverSide.onmessage!;
      serverSide.onmessage = (message, extra) => {
        if ("method" in message && message.method === "notifications/cancelled") cancellationReceived = true;
        receive(message, extra);
      };
      await client.connect(clientSide);
      await client.callTool({ name: "show_plan", arguments: {} });
      await blocker.query("BEGIN");
      await blocker.query("SELECT pg_advisory_xact_lock(hashtext('storytree.record-writes'))");
      const abort = new AbortController();
      const pending = client.callTool({ name: "edit_plan", arguments: { id: story.id, title: "Cancelled edit", project } }, { signal: abort.signal });
      const cancelled = assert.rejects(pending, /cancel/i);
      cancelled.catch(() => {});
      await waitUntil(async () => (await observer.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event = 'advisory'")).rowCount,
        45_000, "the MCP edit to reach the project's write lock");
      assert.deepEqual(await library.get(story.id), story);
      abort.abort(new Error("cancel queued edit"));
      await cancelled;
      await client.ping();
      assert.equal(cancellationReceived, true);
      await blocker.query("COMMIT");
      await library.addStory({ title: "Following write" });
      assert.deepEqual(await library.get(story.id), story);
      assert.deepEqual(await library.history({ id: story.id }), before);

      const accepted = await client.callTool({ name: "edit_plan", arguments: { id: story.id, title: "Wanted edit", project } });
      assert.notEqual(accepted.isError, true);
      assert.deepEqual((await library.get(story.id))?.fields, { title: "Wanted edit" });
      assert.equal((await library.history({ id: story.id })).at(-1)?.actor, "session:cancelled-writer");
    } finally {
      await Promise.all([blocker.end(), observer.end()]);
      await client.close();
      await tools.close();
      assert.equal(openConnections.size, 0, "test connections have ended before the project is force-dropped");
    }
  });
});

type World = Parameters<Parameters<typeof withProject>[0]>[0];

interface CancelOutcome {
  boundary: "library" | "admitted";
  tool: string;
  session: string;
  folder: string;
  appFolder: string;
  id: string;
  library: World["library"];
  log: World["log"];
  project: string;
  before: Awaited<ReturnType<World["library"]["get"]>>;
  history: Awaited<ReturnType<World["library"]["history"]>>;
  claimed: unknown[];
  worktrees: string;
  branches: string;
}

function prepareCheckout(folder: string, tool: string): { ref: string; appFolder: string; worktrees: string; branches: string } {
  const origin = path.join(path.dirname(folder), "origin.git");
  git(path.dirname(folder), "init", "--bare", "-b", "main", origin);
  git(folder, "init", "-b", "main");
  git(folder, "add", ".");
  git(folder, "commit", "-m", "first");
  git(folder, "remote", "add", "origin", origin);
  git(folder, "push", "origin", "main");
  const ref = git(folder, "rev-parse", "HEAD").trim();
  const appFolder = path.join(path.dirname(folder), "app worktree");
  if (tool === "attach_workspace") git(folder, "worktree", "add", "--detach", appFolder, ref);
  const worktrees = git(folder, "worktree", "list", "--porcelain");
  const branches = git(folder, "for-each-ref", "refs/heads");
  return { ref, appFolder, worktrees, branches };
}

function lockConnections(project: string): { blocker: pg.Client; observer: pg.Client; openConnections: Set<pg.Client> } {
  const url = new URL(testServerUrl());
  url.pathname = `/${projectDatabase(project)}`;
  const blocker = new pg.Client({ connectionString: url.href });
  const observer = new pg.Client({ connectionString: url.href });
  const openConnections = new Set<pg.Client>();
  for (const connection of [blocker, observer]) {
    connection.once("connect", () => openConnections.add(connection));
    connection.once("end", () => openConnections.delete(connection));
  }
  return { blocker, observer, openConnections };
}

async function assertCancelOutcome(outcome: CancelOutcome): Promise<void> {
  const { boundary, tool, session, folder, appFolder, id, library, log, project, before, history, claimed, worktrees, branches } = outcome;
  const isCodex = tool === "attach_workspace";
  if (boundary !== "admitted") {
    assert.deepEqual(await library.get(id), before);
    assert.deepEqual(await library.history({ id }), history);
    assert.deepEqual(claimed, [], "cancellation leaves no claimed line, including a released claim");
    assert.deepEqual(await readClaims(log, project), []);
    assert.equal(git(folder, "worktree", "list", "--porcelain"), worktrees);
    assert.equal(git(folder, "for-each-ref", "refs/heads"), branches);
  } else {
    const active = await library.get(id);
    assert.ok(active?.type === "increment");
    assert.equal(active.fields.status, "active");
    const after = await library.history({ id });
    assert.equal(after.length, history.length + 1);
    assert.equal(after.at(-1)?.actor, `session:${session}`);
    assert.equal(claimed.length, 1);
    const [held] = await readClaims(log, project);
    assert.equal(held?.session, session);
    assert.equal(held?.increment, id);
    if (tool === "make_workspace") {
      assert.ok(held?.branch);
      assert.ok(git(folder, "worktree", "list", "--porcelain").includes(`branch refs/heads/${held.branch}`));
    } else if (isCodex) {
      assert.equal(git(appFolder, "branch", "--show-current").trim(), "codex/queued-work");
    }
  }
}

for (const scenario of [
  { tool: "claim", boundary: "library" },
  { tool: "make_workspace", boundary: "library" },
  { tool: "attach_workspace", boundary: "library" },
  { tool: "claim", boundary: "admitted" },
  { tool: "make_workspace", boundary: "admitted" },
  { tool: "attach_workspace", boundary: "admitted" },
] as const) {
  test(`6.21 cancelling ${scenario.tool} at ${scenario.boundary} ${scenario.boundary === "admitted" ? "completes the admitted claim" : "leaves no claim, activation or workspace change"}`, async () => {
    await withProject(async ({ folder, project, library, log }) => {
      const { tool, boundary } = scenario;
      const arc = await library.createArc({ title: "Cancellation", intent: "Claim only wanted work", endState: "No abandoned claim" });
      const increment = await library.addIncrement({ arc: arc.id, title: "Queued work", objective: "Build", body: "Red then green" });
      const id = increment.id;
      const before = await library.get(id);
      const history = await library.history({ id });
      const { ref, appFolder, worktrees, branches } = prepareCheckout(folder, tool);
      const { blocker, observer, openConnections } = lockConnections(project);
      const session = "cancelled-claimant";
      const isCodex = tool === "attach_workspace";
      const meta = isCodex ? { sessionId: session, threadId: session } : {};
      const merges = { allOpenPulls: async () => new Map(), mergedPulls: async () => [], queuedPulls: async () => [] };
      const tools = createAgentTools({ folder, dataDir: testServerDataDir(), env: isCodex ? {} : { CLAUDE_CODE_SESSION_ID: session }, merges });
      const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: isCodex ? "codex-mcp-client" : "claude-code", version: "test" });
      try {
        await blocker.connect();
        await observer.connect();
        await tools.server.connect(serverSide);
        let cancellationReceived = false;
        const receive = serverSide.onmessage!;
        serverSide.onmessage = (message, extra) => {
          if ("method" in message && message.method === "notifications/cancelled") cancellationReceived = true;
          receive(message, extra);
        };
        await client.connect(clientSide);
        await client.callTool({ name: "show_plan", arguments: {}, _meta: meta });
        await blocker.query("BEGIN");
        if (boundary === "library") {
          await blocker.query("SELECT pg_advisory_xact_lock(hashtext('storytree.record-writes'))");
        } else {
          await blocker.query("SELECT id FROM record WHERE id = $1 FOR UPDATE", [id]);
        }
        const abort = new AbortController();
        const pending = client.callTool({
          name: tool,
          arguments: {
            increment: id, reason: "Build queued work",
            ...(isCodex ? { folder: appFolder, ref, name: "queued-work" } : {}),
          },
          _meta: meta,
        }, { signal: abort.signal });
        const cancelled = assert.rejects(pending, /cancel/i);
        cancelled.catch(() => {});
        const settledEarly = pending.then(
          (answer) => { throw new Error(`${tool} answered before reaching the ${boundary} lock: ${JSON.stringify(answer)}`); },
          (error: unknown) => { throw new Error(`${tool} failed before reaching the ${boundary} lock: ${String(error)}`); },
        );
        settledEarly.catch(() => {});
        await Promise.race([settledEarly, waitUntil(async () => (await observer.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event = $1", [boundary === "admitted" ? "transactionid" : "advisory"])).rowCount,
          45_000, `${tool} to reach the ${boundary} lock`)]);
        abort.abort(new Error("cancel claim"));
        await cancelled;
        await client.ping();
        assert.equal(cancellationReceived, true);
        await blocker.query("COMMIT");
        await library.addStory({ title: "Following write" });
        await log.locked(project, async () => {});
        await client.callTool({ name: "show_plan", arguments: {}, _meta: meta });
        const claimed = (await log.since(project, 0)).lines.filter((line) => line.kind === "claimed");
        await assertCancelOutcome({ boundary, tool, session, folder, appFolder, id, library, log, project, before, history, claimed, worktrees, branches });
      } finally {
        await Promise.all([blocker.end(), observer.end()]);
        await client.close();
        await tools.close();
        assert.equal(openConnections.size, 0, "test connections have ended before the project is force-dropped");
      }
    });
  });
}

test("9.1 a test client lists the tools, then plans an arc, a story, a capability and a contract, which appear in the library's tree, the story and the capability each with its founding decision first on its shelf, and it can correct each of them", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      assert.deepEqual(await agent.tools(), TOOLS);

      const story = idOf(await agent.call("plan_story", { title: "Visitor can sign up", founding: { title: "Email only, no social login", text: "The smallest signup that works" } }));
      const arc = idOf(await agent.call("plan_arc", { title: "Launch v1", intent: "Ship sign-up", end_state: "Visitors can sign up", stories: [story] }));
      const capability = idOf(await agent.call("plan_capability", { story, title: "Email form", founding: { title: "Validate on the client first", text: "Before any request is sent" } }));
      const contract = idOf(await agent.call("plan_contract", { capability, title: "Rejects a bad email" }));

      const planned = await library.projectTree();
      assert.deepEqual(planned.stories.map((node) => [node.id, node.title]), [[story, "Visitor can sign up"]]);
      assert.deepEqual(planned.stories[0]?.capabilities.map((node) => [node.id, node.title]), [[capability, "1 · Email form"]]);
      assert.deepEqual(planned.stories[0]?.capabilities[0]?.contracts.map((node) => [node.id, node.title]), [[contract, "1.1 · Rejects a bad email"]], "the first contract of a capability planned moments before is numbered");
      assert.deepEqual(planned.arcs.map((node) => [node.id, node.title, node.stories]), [[arc, "Launch v1", [story]]]);
      const spines = async (node: string) => (await library.frontCovers(node)).map((cover) => [cover.fields.title, cover.fields.text]);
      assert.deepEqual(await spines(story), [["Email only, no social login", "The smallest signup that works"]]);
      assert.deepEqual(await spines(capability), [["Validate on the client first", "Before any request is sent"]]);

      for (const [id, title] of [
        [story, "Visitor can sign up with email"],
        [arc, "Launch v1.0"],
        [capability, "Signup form"],
        [contract, "Rejects an email with no @"],
      ] as const) {
        assert.equal(idOf(await agent.call("edit_plan", { id, title })), id);
      }
      const corrected = await library.projectTree();
      assert.equal(corrected.stories[0]?.title, "Visitor can sign up with email");
      assert.equal(corrected.arcs[0]?.title, "Launch v1.0");
      assert.equal(corrected.stories[0]?.capabilities[0]?.title, "Signup form");
      assert.equal(corrected.stories[0]?.capabilities[0]?.contracts[0]?.title, "Rejects an email with no @");
    });
  });
});

test("9.20 plan_story's and plan_capability's published input schema says founding is a title and a text, so an agent passes it right from the description alone", async () => {
  await withProject(async ({ folder }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      for (const tool of ["plan_story", "plan_capability"]) {
        const founding = ((await agent.inputSchema(tool)).properties as Record<string, { description?: string }>).founding;
        assert.match(founding?.description ?? "", /\btitle\b/, `${tool}'s founding description names its title`);
        assert.match(founding?.description ?? "", /\btext\b/, `${tool}'s founding description names its text`);
      }
    });
  });
});

test("11.4 name_session names the calling session, and calling it again renames it; a title longer than 40 characters is refused naming the limit", async () => {
  await withProject(async ({ folder, project, log }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const name = async () => sessionsFrom((await log.since(project, 0)).lines).find((one) => one.session === "claude-1")?.name;
      assert.equal((await agent.call("name_session", { title: "Reading the plan" })).isError, false);
      assert.equal(await name(), "Reading the plan");
      await agent.call("name_session", { title: "Building signup" });
      assert.equal(await name(), "Building signup", "the latest call wins");
      const tooLong = await agent.call("name_session", { title: "x".repeat(41) });
      assert.equal(tooLong.isError, true);
      assert.match(tooLong.text, /40/);
      assert.equal(await name(), "Building signup");
    });
  });
});

test("11.9 · point_at points the calling session at one capability, saying why, and the latest call wins; with no capability it points at nothing", async () => {
  await withProject(async ({ folder, project, log }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Visitor can sign up", ...FOUNDED }));
      const form = idOf(await agent.call("plan_capability", { story, title: "Email form", ...FOUNDED }));
      const reset = idOf(await agent.call("plan_capability", { story, title: "Password reset", ...FOUNDED }));
      const pointer = async () => sessionsFrom((await log.since(project, 0)).lines).find((one) => one.session === "claude-1")?.pointer;
      const pointed = await agent.call("point_at", { capability: form, why: "A picture to judge" });
      assert.equal(pointed.isError, false, pointed.text);
      assert.equal((await pointer())?.capability, form);
      await agent.call("point_at", { capability: reset, why: "Your call on reset links" });
      assert.deepEqual(await pointer().then((one) => one && { capability: one.capability, why: one.why }), { capability: reset, why: "Your call on reset links" }, "the latest call wins");
      assert.equal((await agent.call("point_at", { capability: story, why: "Look" })).isError, true, "a story is no capability");
      assert.equal((await agent.call("point_at", {})).isError, false);
      assert.equal(await pointer(), undefined);
    });
  });
});
