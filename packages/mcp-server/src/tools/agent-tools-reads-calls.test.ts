import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { hostname } from "node:os";
import { createServer, connect as openSocket, type AddressInfo, type Socket } from "node:net";
import path from "node:path";
import { mock, test } from "node:test";
import { waitUntil } from "@storytree/test-waits";
import { CONNECT_TIMEOUT_MS, connect, type Library, type Line } from "@storytree/library";
import { claim, openActivityLog } from "@storytree/session-management";
import { claudeCode, codex, idOf, withAgent } from "../testing/agent.js";
import { withTempDir, writeMarker } from "@storytree/project-and-caller/testing/folders";
import { approveCheckout, dropTestProjects, placeTestServer, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { NOT_RUNNING_ANSWER } from "./index.js";
import type { Answer } from "./server.js";
import { FOUNDED, TOOLS, withProject } from "../testing/tool-world.js";

async function noteFields(library: Library, id: string): Promise<{ links?: string[] }> {
  const found = (await library.search("")).find((note) => note.id === id);
  assert.ok(found !== undefined, `note ${id} is in the library`);
  return found.fields as { links?: string[] };
}

const realSetTimeout = setTimeout;

const networkClock = { now: () => performance.now(), sleep: (ms: number) => new Promise<void>((resolve) => realSetTimeout(resolve, ms)) };

async function turns(count: number): Promise<void> {
  for (let turn = 0; turn < count; turn++) await new Promise((resolve) => setImmediate(resolve));
}

test("6.3 every call is recorded against the session that made it, using the session id the harness passes, and the machine it ran on", async () => {
  await withProject(async ({ folder, project, log }) => {
    await withAgent(folder, claudeCode("claude-1"), async (claude) => {
      await withAgent(folder, codex("codex-1"), async (codexAgent) => {
        await claude.call("show_plan");
        await codexAgent.call("show_plan");
        await codexAgent.call("plan_story", { title: "Visitor can sign in", ...FOUNDED }, { threadId: "codex-2" });
      });
    });
    const calls = (await log.since(project, 0)).lines.filter((line): line is Extract<Line, { kind: "tool-called" }> => line.kind === "tool-called");
    assert.deepEqual(
      calls.map(({ session, harness, source, tool, folder: where, machine }) => ({ session, harness, source, tool, where, machine })),
      [
        { session: "claude-1", harness: "claude-code", source: "tool", tool: "show_plan", where: folder, machine: hostname().trim() },
        { session: "codex-1", harness: "codex", source: "tool", tool: "show_plan", where: folder, machine: hostname().trim() },
        { session: "codex-2", harness: "codex", source: "tool", tool: "plan_story", where: folder, machine: hostname().trim() },
      ],
    );
  });
});

test("in a folder whose project was deleted from the library, a tool says so and how to free the folder, and does not make the project again", async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const folder = path.join(dir, "site");
    mkdirSync(folder);
    writeMarker(folder, `${JSON.stringify({ project })}\n`);
    await approveCheckout(folder, project);
    const storytree = await connect({ url: testServerUrl() });
    try {
      await (await storytree.openProject(project)).close();
      await storytree.dropProject(project);
      await withAgent(folder, claudeCode("claude-1"), async (agent) => {
        const plan = await agent.call("show_plan");
        assert.equal(plan.isError, true);
        assert.match(plan.text, /deleted/);
        assert.match(plan.text, /\.storytree\.json/);
      });
      assert.equal((await storytree.listProjects()).includes(project), false, "nothing made again");
    } finally {
      await storytree.close();
      await dropTestProjects([project]);
    }
  });
});

test("in a folder whose project was deleted and a new project of its name set up since, a tool says the folder's project was deleted and does not reach the new one", async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const folder = path.join(dir, "site");
    mkdirSync(folder);
    const storytree = await connect({ url: testServerUrl() });
    try {
      const first = await storytree.openProject(project);
      await first.close();
      writeMarker(folder, `${JSON.stringify({ project, identity: first.identity })}\n`);
      await approveCheckout(folder, project);
      await storytree.dropProject(project);
      await (await storytree.openProject(project)).close();
      await withAgent(folder, claudeCode("claude-1"), async (agent) => {
        const plan = await agent.call("show_plan");
        assert.equal(plan.isError, true);
        assert.match(plan.text, /deleted/);
        assert.match(plan.text, /\.storytree\.json/);
      });
    } finally {
      await storytree.close();
      await dropTestProjects([project]);
    }
  });
});

test("6.43 a tool called from a checkout not approved for the project its marker names, even with the project's identity, is refused saying how to approve it, and writes no line; joining on purpose approves it (ADR-0942)", async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const home = path.join(dir, "storytree-home");
    mkdirSync(home);
    placeTestServer(path.join(home, "pgdata"));
    const folder = path.join(dir, "download");
    mkdirSync(folder);
    const storytree = await connect({ url: testServerUrl() });
    const log = await openActivityLog(testServerUrl());
    try {
      const existing = await storytree.openProject(project);
      await existing.close();
      writeMarker(folder, JSON.stringify({ project, identity: existing.identity }));
      await withAgent(folder, claudeCode("downloaded", { dataDir: path.join(home, "pgdata"), setup: { homes: {}, storytreeHome: home } }), async (agent) => {
        for (const [tool, args] of [["show_plan", {}], ["plan_story", { title: "Visitor can sign up", ...FOUNDED }], ["check_setup", {}]] as const) {
          const refused = await agent.call(tool, args);
          assert.equal(refused.isError, true, tool);
          assert.match(refused.text, /not approved/, tool);
          assert.match(refused.text, /storytree doctor --join/, tool);
        }
        assert.deepEqual(await log.lines(project, { sessions: ["downloaded"] }), [], "nothing is recorded in the project");

        const joined = await agent.call("set_up_project", { name: project, join: true });
        assert.equal(joined.isError, false, joined.text);
        idOf(await agent.call("plan_story", { title: "Visitor can sign up", ...FOUNDED }));
      });
    } finally {
      await log.close();
      await storytree.close();
      await dropTestProjects([project]);
    }
  });
});

function stoppedCalls(folder: string): [string, Record<string, unknown>][] {
  return [
    ["plan_arc", { title: "Launch v1", intent: "Ship sign-up", end_state: "Visitors can sign up" }],
    ["plan_story", { title: "Visitor can sign up", ...FOUNDED }],
    ["plan_capability", { story: "story_000000000000", title: "Email form", ...FOUNDED }],
    ["plan_contract", { capability: "capability_000000000000", title: "Rejects a bad email" }],
    ["plan_edge", { from: "capability_000000000000", to: "capability_000000000001" }],
    ["edit_plan", { id: "story_000000000000", title: "Renamed" }],
    ["import_project", { folder: "../shop" }],
    ["show_plan", {}],
    ["focus", { select: "story:Example" }],
    ["health_worklist", {}],
    ["stale_claims", {}],
    ["claim", { capability: "capability_000000000000", reason: "building it" }],
    ["release", { capability: "capability_000000000000" }],
    ["make_workspace", { increment: "increment_000000000000", reason: "building it" }],
    ["attach_workspace", { increment: "increment_000000000000", reason: "building it", folder, ref: "a".repeat(40), name: "form" }],
    ["report", { contract: "contract_000000000000", result: "red" }],
    ["land", { capability: "capability_000000000000" }],
    ["search_notes", { query: "mailgun" }],
    ["find_text", { phrase: "mailgun" }],
    ["open", { id: "decision_000000000000" }],
    ["write_note", { kind: "definition", term: "Delivery", meaning: "Mailgun needs a verified domain" }],
    ["correct_note", { id: "memory_000000000000", text: "Mailgun needs a verified sending domain" }],
    ["retire_from_plan", { id: "contract_000000000000", reason: "no longer promised" }],
    ["park_increment", { arc: "arc_000000000000", title: "Email form", objective: "Build it", body: "Red then green" }],
    ["queue_increment", { arc: "arc_000000000000", title: "Email form", objective: "Build it", body: "Red then green" }],
    ["close_increment", { increment: "increment_000000000000", disposition: "landed", pr: "#1" }],
    ["move_increment", { increment: "increment_000000000000", to: "arc_000000000000", reason: "belongs there" }],
    ["move_question", { question: "question_000000000000", to: "arc_000000000000", reason: "belongs there" }],
    ["add_remedies", { increment: "increment_000000000000", frictions: ["friction_000000000000"] }],
    ["apply_pending", { increment: "increment_000000000000", pr: "#1" }],
    ["park_arc", { arc: "arc_000000000000", parked: true }],
    ["mark_built", { capability: "capability_000000000000", built: true }],
    ["set_wait", { waiter: "increment_000000000000", on: "increment_000000000001", reason: "it comes first" }],
    ["clear_wait", { waiter: "increment_000000000000", on: "increment_000000000001", reason: "no longer needed" }],
    ["record_friction", { title: "Slow", description: "Slow", statement: "Slow", evidence: "`pnpm test` took 9 s", impact: "Slow" }],
    ["reinforce", { friction: "friction_000000000000", evidence: "#81: timed out again" }],
    ["friction_drain", {}],
    ["route", { friction: "friction_000000000000", to: "nothing", reason: "a one-off" }],
    ["schedule_due", {}],
    ["schedule_ran", { process: "process_000000000000", outcome: "ok" }],
    ["prep_questions", { precheck: true }],
    ["record_resteer", { title: "Redirected", description: "Redirected", doing: "a", redirect: "b", evidence: '"not that"', disposition: "taste", "judged-by": "owner" }],
    ["raise_question", { arc: "arc_000000000000", title: "Which mailer?", stakes: "Cost", statement: "Mailgun or SES?", context: "Both work", options: "Mailgun; SES" }],
    ["correct_question", { question: "question_000000000000", title: "Which mailer, Mailgun or SES?" }],
    ["settle_question", { question: "question_000000000000", answer: "Mailgun" }],
    ["present_question", { question: "question_000000000000" }],
    ["retire_question", { question: "question_000000000000", reason: "asked in error" }],
    ["read_context", {}],
    ["read_measure", {}],
    ["show_pool_policy", {}],
    ["set_pool_policy", { "<fields>": { "cloud.cap": "4" }, said: "more cloud lanes" }],
    ["close_out", { safe: true, why: "all merged" }],
    ["name_session", { title: "Building signup" }],
    ["pin", { on: "capability_000000000000", icon: "cache", label: "LRU cache", evidence: "lru.ts:1" }],
    ["pins", {}],
    ["retire_pin", { id: "pin_000000000000", reason: "stale" }],
    ["file_owners", { paths: ["README.md"] }],
    ["wire_pipeline", { test: "npm test" }],
    ["take_starter_pack", {}],
    ["move_onto_factory", {}],
    ["import_plugin_plan", { plugin: "voice" }],
    ["remove_plugin_records", { plugin: "voice" }],
    ["fence_plugin", {}],
    ["attach_media", { record: "definition_000000000000", file: "dusk.png" }],
    ["list_media", { record: "definition_000000000000" }],
    ["fetch_media", { record: "definition_000000000000", name: "dusk.png", out: "dusk.png" }],
    ["message_lane", { increment: "increment_000000000000", mode: "steer", text: "Use the SES client." }],
  ];
}

test('6.4 a bad call gets a readable refusal rather than a crash, and with storytree stopped every tool answers "storytree isn\'t running, carry on without it"', async () => {
  await withProject(async ({ folder }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const unknown = await agent.call("claim", { capability: "capability_000000000000", reason: "building it" });
      assert.equal(unknown.isError, true);
      assert.ok(unknown.text.includes("capability_000000000000"), `the refusal names what it refused: ${unknown.text}`);
      const malformed = await agent.call("report", { contract: 42, result: "amber" });
      assert.equal(malformed.isError, true, "arguments of the wrong shape are refused");
      const story = await agent.call("plan_story", { title: "Still answering", ...FOUNDED });
      assert.equal(story.isError, false, "and the server carries on");
    });

    await withAgent(folder, claudeCode("claude-1", { dataDir: path.join(folder, "..", "stopped", "pgdata") }), async (agent) => {
      const calls = stoppedCalls(folder);
      const offlineTools = ["check_setup", "set_up_project", "list_all_runs", "list_own_runs", "stop_own_run", "clear_own_runs", "hook_event", "heartbeat", "lane_messages", "plugin_contract", "new_plugin", "check_plugin", "switch_factory"];
      assert.deepEqual(calls.map(([tool]) => tool).sort(), TOOLS.filter((tool) => !offlineTools.includes(tool)), "every library tool is tried");
      for (const [tool, args] of calls) {
        const answer = await agent.call(tool, args);
        assert.deepEqual({ text: answer.text, isError: answer.isError }, { text: NOT_RUNNING_ANSWER, isError: false }, tool);
      }
    });
  });
});

test("6.4 show_plan waits the library's ten seconds for a stalled handshake, then gives the library's refusal, and a later call recovers (ADR-1163 D1)", async () => {
  const upstream = new URL(testServerUrl());
  const held = new Set<Socket>();
  let stalled = true;
  let stalls = 0;
  const silent = createServer((socket) => {
    held.add(socket);
    socket.on("error", () => {});
    if (stalled) {
      stalls++;
      socket.resume();
    } else {
      const target = openSocket(Number(upstream.port), upstream.hostname);
      held.add(target);
      target.on("error", () => socket.destroy());
      socket.on("close", () => target.destroy());
      socket.pipe(target).pipe(socket);
    }
  });
  await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
  try {
    await withProject(async ({ folder, project }) => {
      const dataDir = path.join(folder, "pgdata");
      placeTestServer(dataDir, { port: (silent.address() as AddressInfo).port });
      await approveCheckout(folder, project, folder);
      await withAgent(folder, claudeCode("stalled-db", { dataDir }), async (agent) => {
        mock.timers.enable({ apis: ["setTimeout"] });
        try {
          let answer: Answer | undefined;
          const calling = agent.call("show_plan").then((answered) => (answer = answered));
          await waitUntil(() => stalls > 0, 5_000, "the handshake to reach the silent server", { clock: networkClock });
          mock.timers.tick(CONNECT_TIMEOUT_MS - 1);
          await turns(20);
          assert.equal(answer, undefined, "still waiting just short of the library's limit");
          mock.timers.tick(1);
          await waitUntil(() => answer !== undefined, 5_000, "show_plan to answer at the library's limit", { clock: networkClock });
          const refused = await calling;
          assert.equal(CONNECT_TIMEOUT_MS, 10_000);
          assert.equal(
            refused.text,
            "storytree refused that: storytree isn't reachable: its database took longer than 10 seconds to answer, and this computer may be busy. Check that the storytree app is responding, then try again.",
          );
        } finally {
          mock.timers.reset();
        }
        stalled = false;
        const recovered = await agent.call("show_plan");
        assert.equal(recovered.isError, false, recovered.text);
        assert.ok(Array.isArray(recovered.data.stories), `the same tool server returns the plan: ${recovered.text}`);
      });
    });
  } finally {
    for (const socket of held) socket.destroy();
    await new Promise<void>((resolve) => silent.close(() => resolve()));
  }
});

test("13.1 a note written with no place named while holding a claim goes onto that capability's shelf (ADR-0627 D4), and one written with no claim gets no default place", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Visitor can sign up", ...FOUNDED }));
      const form = idOf(await agent.call("plan_capability", { story, title: "Email form", founding: { title: "Send through Mailgun", text: "Its API is the simplest" } }));
      const [founding] = (await library.frontCovers(form)).map((cover) => cover.id);
      assert.ok(founding !== undefined, "the capability is born with its founding decision on its shelf");

      const loose = idOf(await agent.call("write_note", { kind: "definition", term: "Delivery", meaning: "Written before any claim" }));
      assert.deepEqual((await noteFields(library, loose)).links, undefined);

      await agent.call("claim", { capability: form, reason: "building the email form" });
      const arc = idOf(await agent.call("plan_arc", { title: "Launch", intent: "Ship signup", end_state: "Visitors join" }));
      const increment = idOf(await agent.call("park_increment", { arc, title: "Signup release", objective: "Ship the form", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment, reason: "driving the release too" })).isError, false);
      const first = idOf(await agent.call("write_note", { kind: "definition", term: "Delivery", meaning: "Mailgun needs a verified domain" }));
      const second = idOf(await agent.call("write_note", { kind: "decision", title: "Validate on the client first", text: "Before any request" }));
      await agent.call("open", { id: second });
      const latest = idOf(await agent.call("write_note", { kind: "definition", term: "Bounce", meaning: "An email that could not be delivered" }));
      const named = idOf(await agent.call("write_note", { kind: "definition", term: "Delivery", meaning: "Filed where I say", links: [founding] }));

      assert.deepEqual((await library.frontCovers(form)).map((cover) => cover.id), [founding, second]);
      assert.deepEqual((await noteFields(library, first)).links, [founding]);
      assert.deepEqual((await noteFields(library, latest)).links, [second]);
      assert.deepEqual((await noteFields(library, named)).links, [founding]);

      const link = (await library.addCapability({ title: "Confirmation link", story })).id;
      await agent.call("release", { capability: form });
      await agent.call("claim", { capability: link, reason: "building the confirmation link" });
      const unshelved = await agent.call("write_note", { kind: "definition", term: "Delivery", meaning: "Links expire after a day" });
      assert.equal(unshelved.isError, false);
      assert.deepEqual((await noteFields(library, idOf(unshelved))).links, undefined);
      assert.equal(unshelved.data.shelf, "empty", "the answer says the shelf is empty");
    });
  });
});

test("13.1 a decision written with project <another> and no place named, while holding a claim on a capability in that project's library, goes onto that capability's shelf there, called from a folder whose project is not that one (ADR-0627 D4, ADR-1348 D3)", async () => {
  await withProject(async ({ folder, project, library, log }) => {
    const productName = uniqueProjectName();
    const storytree = await connect({ url: testServerUrl() });
    try {
      await library.markFactory();
      const product = await storytree.openProject(productName);
      await product.recordFactory(project);
      const story = await product.addStory({ title: "Visitor can sign up" });
      const form = await product.addCapability({ story: story.id, title: "Email form" });
      assert.equal((await claim({ log, library: product, project: productName, session: "claude-1", harness: "claude-code" }, form.id, "building the email form")).ok, true);
      await withAgent(folder, claudeCode("claude-1"), async (agent) => {
        const decided = await agent.call("write_note", { kind: "decision", title: "Validate on the client first", text: "Before any request", project: productName });
        assert.equal(decided.isError, false, decided.text);
        assert.deepEqual((await product.frontCovers(form.id)).map((cover) => cover.id), [idOf(decided)], decided.text);
      });
    } finally {
      await storytree.close();
      await dropTestProjects([productName]);
    }
  });
});

test("the sentence travels with the data: a harness that shows the agent a tool's data instead of its text, as Claude Code 2.1.212 did, still shows the sentence (regression: the agent link's live check, 2026-09-26)", async () => {
  await withProject(async ({ folder }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = await agent.call("plan_story", { title: "Visitor can sign up", ...FOUNDED });
      const refused = await agent.call("claim", { capability: "capability_000000000000", reason: "building it" });
      const plan = await agent.call("show_plan");
      for (const [tool, answer] of [["plan_story", story], ["claim", refused], ["show_plan", plan]] as const) {
        assert.equal(answer.data.message, answer.text, `${tool}'s data carries its sentence`);
      }
    });
  });
});

test("13.2 searching and opening a note leaves a log line saying which session read it, how it was found (search, link, id or shelf) and whether it took a peek or the whole note", async () => {
  await withProject(async ({ folder, project, library, log }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const form = await library.addCapability({ title: "Email form", story: story.id });
    const cover = await library.recordDecision({ status: "accepted", title: "Send through Mailgun", text: "Its API is the simplest", frontCoverOf: form.id });
    const inside = await library.defineTerm({ term: "Delivery", meaning: "Mailgun needs a verified domain", links: [cover.id] });
    const other = await library.defineTerm({ term: "Delivery", meaning: "Bounces arrive by webhook" });
    const unrelated = await library.defineTerm({ term: "Double opt-in", meaning: "Confirming a signup by email" });

    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const before = (await log.since(project, 0)).cursor;
      await agent.call("search_notes", { query: "bounces" });
      await agent.call("open", { id: other.id });
      await agent.call("open", { id: form.id });
      await agent.call("open", { id: cover.id });
      await agent.call("open", { id: inside.id });
      await agent.call("open", { id: unrelated.id });

      const reads = (await log.since(project, before)).lines.filter((line): line is Extract<Line, { kind: "note-read" }> => line.kind === "note-read");
      assert.deepEqual(
        reads.map(({ session, note, found, read }) => ({ session, note, found, read })),
        [
          { session: "claude-1", note: other.id, found: "search", read: "peek" },
          { session: "claude-1", note: other.id, found: "search", read: "whole" },
          { session: "claude-1", note: cover.id, found: "shelf", read: "peek" },
          { session: "claude-1", note: cover.id, found: "shelf", read: "whole" },
          { session: "claude-1", note: inside.id, found: "link", read: "peek" },
          { session: "claude-1", note: inside.id, found: "link", read: "whole" },
          { session: "claude-1", note: cover.id, found: "link", read: "peek" },
          { session: "claude-1", note: unrelated.id, found: "id", read: "whole" },
        ],
      );
    });
  });
});

test("13.7 search_notes says each friction report's state, so a settled one found by meaning reads as settled", async () => {
  await withProject(async ({ folder, library }) => {
    const file = (title: string) => library.writeKnowledge("friction", { title, description: `${title}.`, statement: `${title}.`, evidence: "`pnpm seed` exit code 1", impact: "Work stops." });
    const open = await file("Seed refused while open");
    const resolved = await file("Seed refused, since fixed");
    const dismissed = await file("Seed refused once");
    await library.editNote(resolved.id, { route: "tool", routeReason: "Built it", dischargedBy: "#4" });
    await library.editNote(dismissed.id, { route: "nothing", routeReason: "A one-off" });

    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const found = await agent.call("search_notes", { query: "seed refused", history: true });
      assert.equal(found.isError, false, found.text);
      for (const [{ id }, state] of [[open, "open"], [resolved, "resolved"], [dismissed, "dismissed"]] as const) {
        assert.ok(found.text.includes(`(${id}, ${state})`), found.text);
        assert.equal((found.data.notes as { id: string; state?: string }[]).find((note) => note.id === id)?.state, state);
      }
      const named = await agent.call("search_notes", { query: "seed refused", kinds: ["friction"] });
      assert.equal(named.isError, false, named.text);
      assert.deepEqual((named.data.notes as { id: string }[]).map(({ id }) => id).sort(), [open, resolved, dismissed].map(({ id }) => id).sort(), "kinds given as a list names the history kind, so its reports come back without history");
    });
  });
});
