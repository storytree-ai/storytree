import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { contractHealth } from "@storytree/contract-health";
import { connect, type Line } from "@storytree/library";
import pg from "pg";
import { readClaims } from "@storytree/session-management";
import { claudeCode, codex, idOf, withAgent } from "../testing/agent.js";
import { approveCheckout, placeTestServer, projectDatabase, testServerUrl } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";
import { registerWorkTools } from "./work-tools.js";
import type { Answer, Call, Define } from "./server.js";
import { FOUNDED, planned, withProject } from "../testing/tool-world.js";

test("6.7 each read names the agent that made it, as the harness revealed it: a subagent by its id, type and task, the orchestrator, or unknown when the harness said nothing", async () => {
  await withProject(async ({ folder, project, library, log }) => {
    const note = await library.defineTerm({ term: "Delivery", meaning: "Mailgun needs a verified domain" });
    const claudeHook = { session: "claude-1", harness: "claude-code", source: "hook", folder } as const;
    await log.append(project, { ...claudeHook, kind: "subagent-started", subagent: "a5b1", type: "Explore", task: "find the mail setup" });
    await log.append(project, { ...claudeHook, kind: "tool-requested", tool: "open", call: "toolu_sub", agent: { subagent: "a5b1", type: "Explore" } });
    await log.append(project, { ...claudeHook, kind: "tool-requested", tool: "open", call: "toolu_main", agent: "orchestrator" });
    await log.append(project, { session: "codex-1", harness: "codex", source: "hook", folder, kind: "subagent-started", subagent: "thread-2", type: "explorer", task: "Read the mail decision" });
    const before = (await log.since(project, 0)).cursor;

    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      await agent.call("open", { id: note.id }, { "claudecode/toolUseId": "toolu_sub" });
      await agent.call("open", { id: note.id }, { "claudecode/toolUseId": "toolu_main" });
      await agent.call("open", { id: note.id }, { "claudecode/toolUseId": "toolu_no_hook_saw" });
    });
    await withAgent(folder, codex("codex-1"), async (agent) => {
      await agent.call("open", { id: note.id }, { sessionId: "codex-1", threadId: "thread-2", callId: "exec-1" });
      await agent.call("open", { id: note.id }, { sessionId: "codex-1", threadId: "codex-1", callId: "exec-2" });
    });

    const reads = (await log.since(project, before)).lines.filter((line): line is Extract<Line, { kind: "note-read" }> => line.kind === "note-read");
    assert.deepEqual(
      reads.map(({ session, note: read, agent }) => ({ session, read, agent })),
      [
        { session: "claude-1", read: note.id, agent: { subagent: "a5b1", type: "Explore", task: "find the mail setup" } },
        { session: "claude-1", read: note.id, agent: "orchestrator" },
        { session: "claude-1", read: note.id, agent: "unknown" },
        { session: "codex-1", read: note.id, agent: { subagent: "thread-2", type: "explorer", task: "Read the mail decision" } },
        { session: "codex-1", read: note.id, agent: "orchestrator" },
      ],
    );
  });
});

test("6.24 a call a hook saw writes its tool-called and note-read lines naming that hook's tool-requested line as their cause; a call no hook saw names none (ADR-0746 D2)", async () => {
  await withProject(async ({ folder, project, library, log }) => {
    const note = await library.defineTerm({ term: "Delivery", meaning: "Mailgun needs a verified domain" });
    const request = await log.append(project, { session: "claude-1", harness: "claude-code", source: "hook", folder, kind: "tool-requested", tool: "open", call: "toolu_seen", agent: "orchestrator" });

    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      await agent.call("open", { id: note.id }, { "claudecode/toolUseId": "toolu_seen" });
      await agent.call("open", { id: note.id }, { "claudecode/toolUseId": "toolu_no_hook_saw" });
    });

    const written = (await log.since(project, request.seq)).lines.filter((line) => line.kind === "tool-called" || line.kind === "note-read");
    assert.deepEqual(written.map(({ kind, causedBy }) => [kind, causedBy]), [
      ["tool-called", request.seq],
      ["note-read", request.seq],
      ["tool-called", undefined],
      ["note-read", undefined],
    ]);
  });
});

test("6.8 after Claude Code's /clear, which gives the window a new session id the tool server never sees, each call is recorded on the new session its hook named; a call no hook saw keeps the id the server was started with", async () => {
  await withProject(async ({ folder, project, log }) => {
    const storytreeHome = path.join(folder, "..", "storytree-home");
    mkdirSync(storytreeHome);
    placeTestServer(path.join(storytreeHome, "pgdata"));
    await approveCheckout(folder, project, storytreeHome);
    const setup = { dataDir: path.join(storytreeHome, "pgdata"), setup: { homes: {}, storytreeHome } };
    await withAgent(folder, claudeCode("claude-before-clear", setup), async (agent) => {
      for (const [call, tool] of [
        ["toolu_plan", "show_plan"],
        ["toolu_check", "check_setup"],
      ] as const) {
        await log.append(project, { session: "claude-after-clear", harness: "claude-code", source: "hook", folder, kind: "tool-requested", tool, call, agent: "orchestrator" });
      }
      await agent.call("show_plan", {}, { "claudecode/toolUseId": "toolu_plan" });
      await agent.call("check_setup", {}, { "claudecode/toolUseId": "toolu_check" });
      await agent.call("show_plan", {}, { "claudecode/toolUseId": "toolu_no_hook_saw" });
    });
    const calls = (await log.since(project, 0)).lines.filter((line): line is Extract<Line, { kind: "tool-called" }> => line.kind === "tool-called");
    assert.deepEqual(
      calls.map(({ tool, session }) => ({ tool, session })),
      [
        { tool: "show_plan", session: "claude-after-clear" },
        { tool: "check_setup", session: "claude-after-clear" },
        { tool: "show_plan", session: "claude-before-clear" },
      ],
    );
  });
});

test("11.3 a test client calls read_context as session S and gets S's reading, worked out at the time of the call, including after S's transcript has grown with no turn ended; after a /clear whose hook named session T, the same call returns T's", async () => {
  await withProject(async ({ folder, project, log }) => {
    const usage = (requestId: string, tokens: number) => `${JSON.stringify({ type: "assistant", requestId, message: { model: "claude-opus-5-5", usage: { input_tokens: tokens, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } })}\n`;
    const before = path.join(folder, "..", "before-clear.jsonl");
    const after = path.join(folder, "..", "after-clear.jsonl");
    writeFileSync(before, usage("req_1", 180_000));
    writeFileSync(after, usage("req_1", 9_000));
    const hook = { harness: "claude-code", source: "hook", folder } as const;
    await log.append(project, { ...hook, session: "claude-before-clear", kind: "session-started", how: "startup", transcript: before });

    await withAgent(folder, claudeCode("claude-before-clear"), async (agent) => {
      const first = await agent.call("read_context", {});
      assert.equal(first.isError, false);
      assert.deepEqual({ session: first.data.session, tokens: first.data.tokens, source: first.data.source }, { session: "claude-before-clear", tokens: 180_000, source: before });
      assert.match(first.text, /180,000 tokens/);
      assert.deepEqual(first.data.guidance, { value: 600_000, source: "default", position: "under" });
      assert.match(first.text, /under.*600,000.*default/i);

      appendFileSync(before, usage("req_2", 240_000));
      assert.equal((await agent.call("read_context", {})).data.tokens, 240_000);

      await log.append(project, { ...hook, session: "claude-after-clear", kind: "session-started", how: "clear", transcript: after });
      await log.append(project, { ...hook, session: "claude-after-clear", kind: "tool-requested", tool: "read_context", call: "toolu_ctx", agent: "orchestrator", transcript: after });
      const cleared = await agent.call("read_context", {}, { "claudecode/toolUseId": "toolu_ctx" });
      assert.deepEqual({ session: cleared.data.session, tokens: cleared.data.tokens }, { session: "claude-after-clear", tokens: 9_000 });
    });
  });
});

test("10.1 it parks an increment, starts it by claiming it, and closes it landed with its pull request, which ends the claim and closes the arc; it records a landing never parked, parks new work on the closed arc, which re-opens it, and parks and unparks the arc", async () => {
  await withProject(async ({ folder, project, library, log }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc, capability } = await planned(agent);
      const incrementOf = async (id: string) => (await workRecords(library).arcView(arc))?.increments.find((one) => one.id === id)?.fields;

      const increment = idOf(await agent.call("park_increment", { arc, title: "Email form", objective: "Build the email form", body: "Red then green, contract by contract", capabilities: [capability] }));
      assert.equal((await incrementOf(increment))?.status, "proposal");
      const claimed = await agent.call("claim", { increment, reason: "driving the email form" });
      assert.equal(claimed.isError, false, claimed.text);
      assert.equal((await incrementOf(increment))?.status, "active", "claiming it started it");
      await withAgent(folder, claudeCode("claude-2"), async (other) => {
        const refused = await other.call("close_increment", { increment, disposition: "landed", pr: "#12" });
        assert.equal(refused.isError, true, "another session cannot close the increment claude-1 holds");
        assert.match(refused.text, /held by .*claude-1/);
        assert.equal((await incrementOf(increment))?.status, "active");
      });

      const closed = await agent.call("close_increment", { increment, disposition: "landed", pr: "#12" });
      assert.equal(closed.isError, false, closed.text);
      assert.match(closed.text, /reads closed/);
      assert.equal((await incrementOf(increment))?.outcome?.pr, "#12");
      assert.deepEqual(await readClaims(log, project), [], "closing it ended the claim");
      assert.equal((await workRecords(library).arcView(arc))?.state, "closed");

      const recorded = idOf(await agent.call("park_increment", { arc, title: "Hotfix", objective: "Fix the typo", body: "Fixed straight away", outcome: { disposition: "landed", pr: "#13" } }));
      assert.equal((await incrementOf(recorded))?.status, "closed", "a landing never parked is born closed");

      const reopening = await agent.call("park_increment", { arc, title: "Welcome email", objective: "Send one", body: "After sign-up" });
      assert.equal(reopening.isError, false, reopening.text);
      assert.match(reopening.text, /re-opens/);
      assert.equal((await workRecords(library).arcView(arc))?.state, "active");

      assert.equal((await agent.call("park_arc", { arc, parked: true })).isError, false);
      assert.equal((await workRecords(library).arcView(arc))?.state, "parked");
      assert.equal((await agent.call("park_arc", { arc, parked: false })).isError, false);
      assert.equal((await workRecords(library).arcView(arc))?.state, "active");
    });
  });
});

test("10.21 close_increment closing an increment with no note says its arc's history then shows no sentence of what changed, and how to add that note; a close with a note says nothing of it", async () => {
  await withProject(async ({ folder }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const bare = idOf(await agent.call("park_increment", { arc, title: "Email form", objective: "Build it", body: "Red then green" }));
      const told = idOf(await agent.call("park_increment", { arc, title: "Welcome email", objective: "Send one", body: "After sign-up" }));

      const asked = await agent.call("close_increment", { increment: bare, disposition: "landed", pr: "#12" });
      assert.equal(asked.isError, false, asked.text);
      assert.ok(asked.text.includes(`"Email form" (${bare}) closed with no note, and its note is what its arc's history shows under it: say what changed in behaviour, in a sentence, with \`storytree arc increment correct-closure ${bare} --disposition landed --pr "#12" --note … --reason "adds its note"\` in your shell.`), asked.text);
      const quiet = await agent.call("close_increment", { increment: told, disposition: "landed", pr: "#13", note: "A new user gets a welcome email." });
      assert.equal(quiet.isError, false, quiet.text);
      assert.doesNotMatch(quiet.text, /note/, "a close with a note is not asked for one");
    });
  });
});

test("10.1 a committed close remains successful when a newer sibling schema prevents reading its arc", async () => {
  await withProject(async ({ folder, project, library, log }) => {
    await withAgent(folder, codex("closing-agent"), async (agent) => {
      const { arc } = await planned(agent);
      const increment = idOf(await agent.call("park_increment", { arc, title: "Email form", objective: "Build it", body: "Ready to close" }));
      const future = await workRecords(library).addIncrement({ arc, title: "Future work", objective: "Later", body: "Written by newer code" });
      assert.equal((await agent.call("claim", { increment, reason: "Finish form" })).isError, false);
      const url = new URL(testServerUrl());
      url.pathname = `/${projectDatabase(project)}`;
      const writer = new pg.Client({ connectionString: url.href });
      await writer.connect();
      try {
        await writer.query("UPDATE record SET version = 999 WHERE id = $1", [future.id]);
        const answer = await agent.call("close_increment", { increment, disposition: "landed", pr: "#12" });
        const saved = await library.get(increment);
        assert.equal(saved?.type, "increment");
        if (saved?.type !== "increment") throw new Error("The increment must still exist");
        assert.equal(saved.fields.status, "closed");
        assert.equal(saved.fields.outcome?.disposition, "landed");
        assert.equal(saved.fields.outcome?.pr, "#12");
        assert.deepEqual(await readClaims(log, project), [], "the committed close ended its claim");
        assert.equal(answer.isError, false, answer.text);
        assert.equal(answer.data.id, increment);
        assert.equal(answer.data.disposition, "landed");
        assert.ok(answer.text.startsWith(`Closed "Email form" (${increment}), landed.`), answer.text);
        assert.match(answer.text, /follow-up arc read.*failed/i);
        assert.ok(answer.text.includes(future.id), answer.text);
        assert.match(answer.text, /schema version 999/);
        assert.match(answer.text, /git pull/);
        assert.match(answer.text, /pnpm install/);
        assert.match(answer.text, /restart the MCP server/);

        const before = await library.history({ id: future.id });
        const refused = await agent.call("close_increment", { increment: future.id, disposition: "withdrawn", note: "Cannot read it" });
        assert.equal(refused.isError, true, refused.text);
        assert.doesNotMatch(refused.text, /^Closed/);
        assert.deepEqual(await library.history({ id: future.id }), before, "a pre-write schema refusal wrote nothing");
      } finally {
        await writer.end();
      }
    });
  });
});

for (const tool of ["park_increment", "move_increment"] as const) {
  test(`${tool === "park_increment" ? "6.9" : "6.28"} ${tool} keeps its committed result when a follow-up arc read fails`, async () => {
    await withProject(async ({ folder, project, library, log }) => {
      const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "Shipped" });
      const done = await workRecords(library).addIncrement({ arc: arc.id, title: "Earlier work", objective: "Ship it", body: "Done", outcome: { disposition: "landed", pr: "#1" } });
      const acts = new Map<string, (args: never, call: Call) => Promise<Answer>>();
      registerWorkTools(((name, _description, _input, act) => acts.set(name, act as never)) as Define);
      let committed = false;
      const unavailable = new Proxy(library, {
        get(target, key) {
          if (key === "arcView") return async (id: string) => {
            if (committed) throw new Error("Arc connection lost");
            return workRecords(target).arcView(id);
          };
          if (key === "addIncrement" || key === "moveIncrement") return async (...args: never[]) => {
            const saved = await (workRecords(target)[key] as (...input: never[]) => Promise<unknown>)(...args);
            committed = true;
            return saved;
          };
          const value = Reflect.get(target, key) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const call = { library: unavailable, log, project, folder, caller: { session: "writer" }, writer: {}, quietMs: 60_000, agent: "orchestrator" } as Call;
      const args = tool === "park_increment"
        ? { arc: arc.id, title: "Next work", objective: "Ship next", body: "Ready" }
        : { increment: done.id, to: arc.id, reason: "Keep completed history here" };
      const answer = await acts.get(tool)!(args as never, call);
      assert.notEqual(answer.refused, true, answer.text);
      assert.equal(committed, true);
      const saved = await library.get(String(answer.data?.id));
      assert.equal(saved?.type, "increment");
      assert.ok(answer.text.startsWith(tool === "park_increment" ? "Queued " : "Moved "), answer.text);
      assert.match(answer.text, /follow-up arc read.*failed.*Arc connection lost/i);
    });
  });
}

test("9.3 mark_built switches a capability's proposed flag off when the agent considers it built, and back on, with the session as its writer; anything but a capability is refused", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { story, capability } = await planned(agent);
      const proposed = async (): Promise<boolean | undefined> => ((await library.get(capability))?.fields as { proposed?: boolean } | undefined)?.proposed;
      assert.equal(await proposed(), true, "planned proposed");

      const built = await agent.call("mark_built", { capability, built: true });
      assert.equal(built.isError, false, built.text);
      assert.match(built.text, /no longer proposed/);
      assert.equal(await proposed(), false);
      assert.equal((await library.history({ id: capability })).at(-1)?.actor, "session:claude-1");

      assert.equal((await agent.call("mark_built", { capability, built: false })).isError, false);
      assert.equal(await proposed(), true);

      const refused = await agent.call("mark_built", { capability: story, built: true });
      assert.match(refused.text, /not a capability/);
    });
  });
});

test("9.4 show_plan gives each capability's word, and for one not healthy its reason, who moves it and the contracts carrying it, in its text and its data", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { capability } = await planned(agent);
      const passing = idOf(await agent.call("plan_contract", { capability, title: "1.1 · Rejects a bad email" }));
      const owner = idOf(await agent.call("plan_contract", { capability, title: "1.2 · Sends through the real mail service" }));
      await library.setProposed(capability, false);
      await contractHealth(library).recordVerified(passing, "passing");
      await contractHealth(library).recordVerified(owner, "not-checked", { skip: "owner" });

      const plan = await agent.call("show_plan");
      const line = plan.text.split("\n").find((each) => each.includes(capability)) ?? "";
      assert.match(line, /untested — needs owner, the owner's to move: 1\.2/, plan.text);
      const shown = (plan.data.stories as { capabilities: { id: string; status: string; why?: { reason: string; mover: string; contracts: string[] } }[] }[])[0]?.capabilities[0];
      assert.equal(shown?.status, "untested");
      assert.deepEqual(shown?.why && { reason: shown.why.reason, mover: shown.why.mover, contracts: shown.why.contracts }, { reason: "needs owner", mover: "owner", contracts: [owner] });
    });
  });
});

test("9.45 show_plan lists each capability right after its parent's block, its line one step deeper than its parent's, a grandchild's deeper again", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { story, capability: form } = await planned(agent);
      const reset = idOf(await agent.call("plan_capability", { story, title: "Password reset", ...FOUNDED }));
      const confirm = (await library.addCapability({ title: "Confirmation link", story, parent: form }, { levels: ["packages/visitor-can-sign-up/src/email-form"] })).id;
      const expiry = (await library.addCapability({ title: "Link expiry", story, parent: confirm }, { levels: ["packages/visitor-can-sign-up/src/email-form/confirm"] })).id;

      const plan = await agent.call("show_plan");
      const lines = plan.text.split("\n");
      const shown = lines.flatMap((line) => {
        const found = /^( *)Capability .*\((capability_[0-9a-f]{12})\):/.exec(line);
        return found === null ? [] : [[found[1]!.length, found[2]!] as const];
      });
      assert.deepEqual(shown, [[2, form], [4, confirm], [6, expiry], [2, reset]], plan.text);
      const at = (id: string) => lines.findIndex((line) => /^ *Capability /.test(line) && line.includes(`(${id})`));
      assert.deepEqual([at(confirm), at(expiry)], [at(form) + 3, at(confirm) + 3], "each right after its parent's block: its line, its description and its shelf");
    });
  });
});

test("9.45 show_plan given a story too large to give whole still lists each capability under its parent, one step deeper, each line ending in its contract count, and its data names each child's parent", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { story, capability: form } = await planned(agent);
      await library.editCapability(form, { description: "A postcode form. ".repeat(3000) });
      const reset = idOf(await agent.call("plan_capability", { story, title: "Password reset", ...FOUNDED }));
      const confirm = (await library.addCapability({ title: "Confirmation link", story, parent: form }, { levels: ["packages/visitor-can-sign-up/src/email-form"] })).id;
      const expiry = (await library.addCapability({ title: "Link expiry", story, parent: confirm }, { levels: ["packages/visitor-can-sign-up/src/email-form/confirm"] })).id;
      await library.addContract({ title: "Expires after a day", capability: expiry });
      await library.addContract({ title: "Expires once used", capability: expiry });
      await library.addContract({ title: "Sends one link", capability: confirm });

      const large = await agent.call("show_plan", { id: story });
      assert.match(large.text, /The story runs past 40,000 characters whole/, large.text);
      const shown = large.text.split("\n").flatMap((line) => {
        const found = /^( *)Capability .*\((capability_[0-9a-f]{12})\):.*; (\d+ contracts?)$/.exec(line);
        return found === null ? [] : [[found[1]!.length, found[2]!, found[3]!] as const];
      });
      assert.deepEqual(shown, [[2, form, "0 contracts"], [4, confirm, "1 contract"], [6, expiry, "2 contracts"], [2, reset, "0 contracts"]], large.text);
      const capabilities = (large.data.stories as { capabilities: { id: string; parent?: string }[] }[])[0]!.capabilities;
      assert.deepEqual(new Map(capabilities.map(({ id, parent }) => [id, parent])), new Map([[form, undefined], [confirm, form], [expiry, confirm], [reset, undefined]]));
    });
  });
});

test("9.36 show_plan gives each capability's description and the decisions on its shelf, founding first, by title and id, and says when it has neither", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { story, capability } = await planned(agent);
      await agent.call("edit_plan", { id: capability, description: "Takes the visitor's email and checks it" });
      const [founding] = await library.frontCovers(capability);
      const later = await library.recordDecision({ status: "accepted", title: "Send through Mailgun", text: "Its API is the simplest", frontCoverOf: capability });
      const rest = [];
      for (const title of ["Check the domain", "Lower-case it", "Refuse disposable ones"]) rest.push(await library.recordDecision({ status: "accepted", title, text: "Because", frontCoverOf: capability }));
      const bare = idOf(await agent.call("plan_capability", { story, title: "Password form", ...FOUNDED }));
      for (const cover of await library.frontCovers(bare)) await library.retire(cover.id, "testing a bare shelf");

      const plan = await agent.call("show_plan");
      const lines = plan.text.split("\n");
      const under = (id: string) => lines.slice(lines.findIndex((line) => line.includes(`(${id})`)) + 1, lines.findIndex((line) => line.includes(`(${id})`)) + 3).join("\n");
      assert.match(under(capability), /Takes the visitor's email and checks it/, plan.text);
      assert.match(under(capability), new RegExp(`founded on "Email first" \\(${founding!.id}[,)].*; also "Send through Mailgun" \\(${later.id}, ADR-\\d{4}\\)`), plan.text);
      assert.match(under(capability), new RegExp(`"Lower-case it" \\(${rest[1]!.id}, ADR-\\d{4}\\), and 1 more \\(open ${capability} lists them\\)`), plan.text);
      assert.doesNotMatch(under(capability), /Refuse disposable ones/, plan.text);
      assert.match(under(bare), /No description yet/, plan.text);
      assert.match(under(bare), /No decision on its shelf yet/, plan.text);
      const shown = (plan.data.stories as { capabilities: { id: string; decisions: { id: string; title: string }[] }[] }[])[0]!.capabilities;
      assert.deepEqual(shown.find((each) => each.id === capability)?.decisions.map(({ id }) => id), [founding!.id, later.id, ...rest.map(({ id }) => id)]);
      assert.deepEqual(shown.find((each) => each.id === bare)?.decisions, []);
    });
  });
});

test("9.36 show_plan puts a decision naming two shelves on each of them, in its lines and in its data", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { story, capability } = await planned(agent);
      const other = idOf(await agent.call("plan_capability", { story, title: "Password form", ...FOUNDED }));
      const both = await library.recordDecision({ status: "accepted", title: "One mailer for every form", text: "Because", frontCoverOf: [capability, other] });
      const once = await library.recordDecision({ status: "accepted", title: "Check the domain", text: "Because", frontCoverOf: capability });

      const plan = await agent.call("show_plan");
      const lines = plan.text.split("\n");
      const under = (id: string) => lines.slice(lines.findIndex((line) => line.includes(`(${id})`)) + 1, lines.findIndex((line) => line.includes(`(${id})`)) + 3).join("\n");
      for (const id of [capability, other]) assert.match(under(id), new RegExp(`"One mailer for every form" \\(${both.id}`), `the decision is on ${id}'s shelf:\n${plan.text}`);
      assert.doesNotMatch(under(other), /Check the domain/, "a one-shelf decision stays on its one shelf");
      const shown = (plan.data.stories as { capabilities: { id: string; decisions: { id: string }[] }[] }[])[0]!.capabilities;
      assert.ok(shown.find((each) => each.id === capability)?.decisions.some(({ id }) => id === both.id));
      assert.ok(shown.find((each) => each.id === capability)?.decisions.some(({ id }) => id === once.id));
      assert.ok(shown.find((each) => each.id === other)?.decisions.some(({ id }) => id === both.id));
      assert.ok(!shown.find((each) => each.id === other)?.decisions.some(({ id }) => id === once.id));
    });
  });
});

test("9.14 show_plan lists live arcs and those closed yesterday or today; given closed (today, yesterday, week) or from and to, only the arcs closed in that window", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc: live } = await planned(agent);
      const closedOn = async (date: string) => {
        const arc = idOf(await agent.call("plan_arc", { title: `Closed ${date}`, intent: "Ship it", end_state: "Shipped" }));
        const increment = await workRecords(library).addIncrement({ arc, title: "Ship it", objective: "Ship it", body: "Red then green" });
        await workRecords(library).closeIncrement(increment.id, { pr: "#1", disposition: "landed", date });
        return arc;
      };
      const now = new Date();
      const today = await closedOn(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`);
      const old = await closedOn("2026-01-02");
      const arcsIn = (answer: { text: string; data: Record<string, unknown> }) => {
        const said = [live, today, old].filter((id) => answer.text.split("\n").some((line) => line.startsWith("Arc ") && line.includes(id)));
        assert.deepEqual((answer.data.arcs as { id: string }[]).map(({ id }) => id).sort(), [...said].sort(), "the data's arcs are the text's");
        return said;
      };

      const plan = await agent.call("show_plan");
      assert.deepEqual(arcsIn(plan), [live, today], plan.text);
      assert.match(plan.text.split("\n").find((line) => line.includes(today))!, /, closed \d{4}-\d{2}-\d{2},/, plan.text);
      const window = await agent.call("show_plan", { from: "2026-01-01", to: "2026-01-02" });
      assert.deepEqual(arcsIn(window), [old], window.text);
      assert.deepEqual(arcsIn(await agent.call("show_plan", { closed: "today" })), [today]);
      for (const wrong of [{ closed: "month" }, { from: "2026-01-01" }, { closed: "week", from: "2026-01-01", to: "2026-01-02" }, { from: "2026-01-03", to: "2026-01-01" }]) {
        assert.equal((await agent.call("show_plan", wrong)).isError, true, JSON.stringify(wrong));
      }
    });
  });
});

test("9.11 show_plan says an imported story is imported, here before storytree and assumed to be working, and gives it no health reading; a capability planned on it keeps its own", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { added: [shop] } = await library.mapStories("/code/shop", [{ package: ".", title: "shop", folders: ["."] }]);
      const capability = idOf(await agent.call("plan_capability", { story: shop!.id, title: "Checkout", covers: ["checkout"], ...FOUNDED }));

      const plan = await agent.call("show_plan");
      const lines = plan.text.split("\n");
      const story = lines.find((each) => each.includes(`(${shop!.id})`)) ?? "";
      assert.match(story, /: imported: here before storytree, and assumed to be working$/, plan.text);
      assert.doesNotMatch(story, /reported|verified|checked|passing/);
      assert.match(lines.find((each) => each.includes(`(${capability})`)) ?? "", /reported not checked, verified not checked/, plan.text);
    });
  });
});
