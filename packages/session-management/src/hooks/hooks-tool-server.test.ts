import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, utimesSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { before, test } from "node:test";
import { connect } from "@storytree/library";
import { waitUntil } from "@storytree/test-waits";
import { openActivityLog } from "../activity/index.js";
import { type ReachLog } from "./hooks.js";
import { hookTools } from "./tools.js";
import { uploadQueued } from "./queue.js";
import { AFTER_TOOL, codexToolArguments } from "./codex-delivery.js";
import { projectTempFile } from "../claims/merges.js";
import { withTempDir } from "@storytree/project-and-caller/testing/folders";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { MACHINE, recorded, runHook, storytreeHome, projectFolder, linesOf, hookReadings, written, useHookBuild } from "../testing/hook-world.js";

useHookBuild();

const GUARDED = { STORYTREE_TEST_GUARD_MS: "60000" };

test("3.39 every hook records on this machine how long it took, by harness and event, from its start to its exit and in its parts, a handed-on copy marked apart; the look around the machine uploads what waited as hook-times lines (ADR-1056 D1)", { timeout: 60_000 }, async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const folder = await projectFolder(dir, project);
    const home = storytreeHome(dir, true);
    const times = path.join(home, "hook-times.jsonl");
    type Reading = { at: string; harness: string; event: string; total: number; parts: Record<string, number> };
    const waiting = (): Reading[] => (existsSync(times) ? readFileSync(times, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Reading) : []);

    await runHook("claude-code", recorded("claude-code", "session-end", folder), home);
    const [reading, ...more] = waiting();
    assert.deepEqual(more, []);
    assert.deepEqual([reading?.harness, reading?.event, Object.keys(reading?.parts ?? {}).sort()], ["claude-code", "SessionEnd", ["connect", "startup", "write"]]);
    assert.ok(!Number.isNaN(Date.parse(reading!.at)), "when it started");
    const { startup = 0, connect = 0, write = 0 } = reading!.parts;
    assert.ok(Math.min(startup, connect, write) > 0 && startup + connect + write <= reading!.total + 0.3, "its parts, one after another, inside its whole");

    await runHook("codex", recorded("codex", "post-tool-use-bash", folder), home);
    const uploaded = async () => (await linesOf(project, { starts: true })).flatMap((line) => (line.kind === "hook-times" ? line.readings : []));
    assert.deepEqual(await waitUntil(async () => (await uploaded()).find((r) => r.event === "SessionEnd"), 25_000, "the session end's reading to be uploaded"), reading);
    await waitUntil(() => waiting().some((r) => r.event === "PostToolUse --upkeep --handed"), 25_000, "the copy's own reading to wait for the next upload");
    assert.ok(waiting().some((r) => r.harness === "codex" && r.event === "PostToolUse --upkeep --handed"), "the copy's own reading waits for the next upload");
  });
});

test("3.40 a hook event delivered through the tool server records the lines its command hook would; delivered both ways, in either order, its lines are kept once; while the log cannot be reached they wait on this machine and are kept once when uploaded", { timeout: 150_000 }, async () => {
  const project = uniqueProjectName();
  const was = process.env.STORYTREE_HOME;
  try {
    await withTempDir(async (dir) => {
      const home = storytreeHome(dir, true);
      const folder = await projectFolder(dir, project);
      process.env.STORYTREE_HOME = home;
      const log = await openActivityLog(testServerUrl(), { machine: MACHINE });
      try {
        const reach: ReachLog = async () => log;
        const down: ReachLog = async () => { throw new Error("storytree is not answering"); };
        const input = (session: string) => ({ ...JSON.parse(recorded("claude-code", "post-tool-use-bash", folder)), session_id: `${project}-${session}` });
        const command = async (session: string) => assert.equal((await runHook("claude-code", JSON.stringify(input(session)), home, [], GUARDED)).code, 0);
        type Deliver = (args: { harness: string; input: Record<string, unknown> }, call: { reach: ReachLog; locate: undefined }) => Promise<{ data?: Record<string, unknown> }>;
        let deliver: Deliver | undefined;
        hookTools().registerHarnessTools?.((name, _description, _input, act) => { if (name === "hook_event") deliver = act as unknown as Deliver; });
        const tool = async (session: string, by = reach) => (await deliver!({ harness: "claude-code", input: input(session) }, { reach: by, locate: undefined })).data;

        await command("command-only");
        assert.deepEqual(await tool("tool-only"), { recorded: 1, waiting: 0 });
        await tool("tool-first");
        await command("tool-first");
        await command("command-first");
        await tool("command-first");
        assert.deepEqual(await tool("offline", down), { recorded: 0, waiting: 1 });
        await command("offline");

        const lines = await linesOf(project);
        const of = (session: string) => lines.filter((line) => line.session === `${project}-${session}`).map((line) => ({ ...written(line), session: "" }));
        const alone = of("command-only");
        assert.equal(alone.length, 1);
        for (const session of ["tool-only", "tool-first", "command-first", "offline"]) assert.deepEqual(of(session), alone, session);
      } finally {
        await log.close();
      }
    });
  } finally {
    if (was === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = was;
    await dropTestProjects([project]);
  }
});

test("3.41 Codex hands the tool server each event its handler's template carries (ADR-1056 D2): its command hook beside it, given the whole input, keeps the event once and, finding the tool recorded it, stands down without reaching the library; with no tool's delivery it records the event itself", { timeout: 150_000 }, async () => {
  const project = uniqueProjectName();
  const was = process.env.STORYTREE_HOME;
  try {
    await withTempDir(async (dir) => {
      const home = storytreeHome(dir, true);
      const folder = await projectFolder(dir, project);
      process.env.STORYTREE_HOME = home;
      const log = await openActivityLog(testServerUrl(), { machine: MACHINE });
      try {
        type Deliver = (args: { harness: string; input: Record<string, unknown> }, call: { reach: ReachLog; locate: undefined }) => Promise<{ data?: Record<string, unknown> }>;
        let deliver: Deliver | undefined;
        hookTools().registerHarnessTools?.((name, _description, _input, act) => { if (name === "hook_event") deliver = act as unknown as Deliver; });
        const input = (name: string, session: string) => ({ ...JSON.parse(recorded("codex", name, folder)), session_id: `${project}-${session}` }) as Record<string, unknown>;
        const tool = async (whole: Record<string, unknown>) => {
          const template = codexToolArguments(String(whole.hook_event_name))!;
          const filled = Object.fromEntries(Object.entries(template.input).map(([field, placeholder]) => [field, whole[placeholder.slice(2, -1)]]));
          return (await deliver!({ harness: template.harness, input: filled }, { reach: async () => log, locate: undefined })).data;
        };
        const command = async (whole: Record<string, unknown>) => assert.equal((await runHook("codex", JSON.stringify(whole), home, [AFTER_TOOL], GUARDED)).code, 0);

        const events = ["session-start-startup", "pre-tool-use-bash", "post-tool-use-bash", "stop"];
        const upkeep = projectTempFile("storytree-merges-", `${project}-after-tool`, ".stamp");
        for (const [at, name] of events.entries()) {
          const whole = input(name, name);
          assert.deepEqual(await tool(whole), { recorded: 1, waiting: 0 }, name);
          if (at > 0) {
            const fresh = new Date(Date.now() + 120_000);
            utimesSync(upkeep, fresh, fresh);
          }
          await command(whole);
        }
        await command(input("post-tool-use-bash", "no-tool"));

        await uploadQueued(home, log, async () => true);
        const lines = await linesOf(project);
        const kinds = (session: string) => lines.filter((line) => line.session === `${project}-${session}`).map((line) => line.kind);
        assert.deepEqual(events.map(kinds), [["session-started"], ["command-started"], ["command-run"], ["turn-ended"]], "each event once, whichever way it came");
        assert.deepEqual(kinds("no-tool"), ["command-run"], "the command hook records what no tool delivered");

        const readings = async () => (await hookReadings(home, project))?.filter((reading) => reading.event.endsWith(AFTER_TOOL));
        const read = await waitUntil(async () => {
          const all = await readings();
          return all !== undefined && all.length >= events.length + 1 ? all : undefined;
        }, 25_000, "every hook's reading");
        assert.deepEqual(read.map((reading) => "connect" in reading.parts), [true, false, false, false, true]);
      } finally {
        await log.close();
      }
    });
  } finally {
    if (was === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = was;
    await dropTestProjects([project]);
  }
});

test("3.44 the tool server's heartbeat tool records a session's beat for the project its folder belongs to, and with ended its end; a folder in no project, or a library out of reach, records nothing and answers so (ADR-1056 D3)", async () => {
  const project = uniqueProjectName();
  const was = process.env.STORYTREE_HOME;
  try {
    await withTempDir(async (dir) => {
      process.env.STORYTREE_HOME = storytreeHome(dir, true);
      const folder = await projectFolder(dir, project);
      const elsewhere = path.join(dir, "elsewhere");
      mkdirSync(elsewhere);
      const log = await openActivityLog(testServerUrl(), { machine: MACHINE });
      try {
        type Beat = (args: { session: string; cwd: string; ended?: boolean }, call: { reach: ReachLog; locate: undefined }) => Promise<{ data?: Record<string, unknown> }>;
        let heartbeat: Beat | undefined;
        hookTools().registerHarnessTools?.((name, _description, _input, act) => { if (name === "heartbeat") heartbeat = act as unknown as Beat; });
        const session = `${project}-beating`;
        const beat = async (args: { cwd: string; ended?: boolean }, reach: ReachLog = async () => log) => (await heartbeat!({ session, ...args }, { reach, locate: undefined })).data;

        assert.deepEqual(await beat({ cwd: folder }), { recorded: true });
        const first = (await log.beats.of(project, [session])).get(session);
        assert.ok(first !== undefined && first.ended === undefined);
        assert.deepEqual(await beat({ cwd: folder, ended: true }), { recorded: true });
        assert.ok((await log.beats.of(project, [session])).get(session)?.ended !== undefined, "its end");
        assert.deepEqual(await beat({ cwd: elsewhere }), { recorded: false });
        assert.deepEqual(await beat({ cwd: folder }, async () => { throw new Error("storytree is not answering"); }), { recorded: false });
        assert.ok((await log.beats.of(project, [session])).get(session)?.ended !== undefined, "neither touched the session's beat");
        assert.deepEqual((await log.since(project, 0)).lines.filter((line) => line.session === session), [], "a beat is no line of the log");
      } finally {
        await log.close();
      }
    });
  } finally {
    if (was === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = was;
    await dropTestProjects([project]);
  }
});

test("3.82 · The heartbeat tool takes a session's start facts, and the log keeps the first ones its beats carry: a later beat with none or with others neither clears nor replaces them, and the beats read by session and by increment carry them", async () => {
  const project = uniqueProjectName();
  const was = process.env.STORYTREE_HOME;
  try {
    await withTempDir(async (dir) => {
      process.env.STORYTREE_HOME = storytreeHome(dir, true);
      const folder = await projectFolder(dir, project);
      const log = await openActivityLog(testServerUrl(), { machine: MACHINE });
      try {
        type Started = { head?: string; hook?: { ok: boolean; error?: string }; library?: { reachable: boolean; error?: string } };
        type Beat = (args: { session: string; cwd: string; increment?: string; started?: Started }, call: { reach: ReachLog; locate: undefined }) => Promise<{ data?: Record<string, unknown> }>;
        let heartbeat: Beat | undefined;
        hookTools().registerHarnessTools?.((name, _description, _input, act) => { if (name === "heartbeat") heartbeat = act as unknown as Beat; });
        const session = `${project}-starting`;
        const increment = "increment_0123456789ab";
        const beat = async (args: { increment?: string; started?: Started }) => (await heartbeat!({ session, cwd: folder, ...args }, { reach: async () => log, locate: undefined })).data;
        const read = async () => (await log.beats.of(project, [session])).get(session);

        assert.deepEqual(await beat({ increment }), { recorded: true });
        assert.equal((await read())?.started, undefined, "a session whose beats carry none has none");

        const first: Started = { head: "4f2a9c1d", hook: { ok: false, error: "pnpm install failed (exit 1)" }, library: { reachable: false, error: "storytree settings set library failed (exit 3)" } };
        assert.deepEqual(await beat({ started: first }), { recorded: true });
        assert.deepEqual((await read())?.started, first);
        assert.deepEqual((await log.beats.ofIncrements(project, [increment])).get(increment)?.started, first, "read by increment");

        assert.deepEqual(await beat({}), { recorded: true });
        assert.deepEqual((await read())?.started, first, "a later beat with none keeps them");
        assert.deepEqual(await beat({ started: { head: "other", hook: { ok: true }, library: { reachable: true } } }), { recorded: true });
        assert.deepEqual((await read())?.started, first, "a later beat with others keeps the first");
        assert.deepEqual((await log.beats.ofIncrements(project, [increment])).get(increment)?.started, first);

        const direct = `${project}-direct`;
        await log.beats.beat(project, direct, { started: { head: "abc123" } });
        await log.beats.beat(project, direct, { started: { head: "def456", hook: { ok: true } } });
        assert.deepEqual((await log.beats.of(project, [direct])).get(direct)?.started, { head: "abc123" });
      } finally {
        await log.close();
      }
    });
  } finally {
    if (was === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = was;
    await dropTestProjects([project]);
  }
});

test("3.56 what a hook reads from the library is counted as its event's, and recorded beside the log in its machine's total for the day", { timeout: 150_000 }, async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const folder = await projectFolder(dir, project);
    const home = storytreeHome(dir, true);
    const today = new Date().toISOString().slice(0, 10);
    const log = await openActivityLog(testServerUrl());
    try {
      const read = async () => (await log.reads.day(today)).find((row) => row.machine === hostname().trim() && row.reader === "hook PostToolUse")?.bytes ?? 0;
      const before = await read();

      const ran = await runHook("claude-code", recorded("claude-code", "post-tool-use-bash", folder), home, [], GUARDED);

      assert.equal(ran.code, 0, ran.stderr);
      assert.ok(await waitUntil(async () => (await read()) > before, 25_000, "the hook's bytes are recorded as its event's"));
    } finally {
      await log.close();
    }
  });
});
