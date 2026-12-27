import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { withTestClient } from "@storytree/library/testing/pg";
import { waitUntil } from "@storytree/test-waits";
import { ACTIVITY_DATABASE, openActivityLog } from "../activity/index.js";
import { killsFromSearch, SHELL_GUARD } from "./shell-guard.js";
import { hookFailures, noteHookFailure } from "./failures.js";
import { hookLines, runHook as runHookHere, type ReachLog } from "./hooks.js";
import { CLOSE_OUT_REMINDER } from "./close-out-reminder.js";
import { codexLaneMessages, withFollowUps, withSteers } from "./codex-lane.js";
import { runGit, type Git } from "../activity/git.js";
import { hookTools } from "./tools.js";
import { AFTER_TOOL } from "./codex-delivery.js";
import { git, withTempDir, writeMarker } from "@storytree/project-and-caller/testing/folders";
import { dropTestProjects, placeTestServer, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { MACHINE, recorded, runHook, storytreeHome, projectFolder, linesOf, hookReadings, closedPort, useHookBuild } from "../testing/hook-world.js";

useHookBuild();

test("3.60 · A heartbeat from a pool lane says so, and the tool server's lane_messages tool hands the lane's session the messages waiting for it as one text, steers after a tool call and follow-ups at its turn's end; with none waiting, a folder in no project, or a library out of reach, it hands nothing", async () => {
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
        type Act = (args: Record<string, unknown>, call: { reach: ReachLog; locate: undefined }) => Promise<{ text: string; data?: Record<string, unknown> }>;
        const acts = new Map<string, Act>();
        hookTools().registerHarnessTools?.((name, _description, _input, act) => void acts.set(name, act as unknown as Act));
        const session = `${project}-lane`;
        const reach: ReachLog = async () => log;
        await acts.get("heartbeat")!({ session, cwd: folder, lane: true }, { reach, locate: undefined });
        assert.equal((await log.beats.of(project, [session])).get(session)?.lane, true, "a lane's beat says it is a lane");

        const take = async (at: string, cwd = folder, through = reach, before?: number) => (await acts.get("lane_messages")!({ session, cwd, at, ...(before === undefined ? {} : { before }) }, { reach: through, locate: undefined })).text;
        assert.equal(await take("tool"), "", "nothing waiting, nothing handed");
        await log.messages.queue(project, { session, increment: "increment_1", mode: "follow-up", text: "Then write the docs.", sender: "owner-terminal" });
        await log.messages.queue(project, { session, increment: "increment_1", mode: "steer", text: "Use the SES client.", sender: "owner-terminal" });
        assert.equal(await take("tool", elsewhere), "");
        assert.equal(await take("tool", folder, async () => { throw new Error("storytree is not answering"); }), "");
        assert.equal(await take("tool", folder, reach, Date.now()), "", "a take its lane has stopped waiting for takes nothing");
        await withTestClient(async (holder) => {
          await holder.query("BEGIN");
          await holder.query("LOCK TABLE lane_messages IN EXCLUSIVE MODE");
          try {
            assert.equal(await take("tool", folder, reach, Date.now() + 1_500), "");
          } finally {
            await holder.query("COMMIT");
          }
        }, ACTIVITY_DATABASE);
        const steer = await take("tool", folder, reach, Date.now() + 10_000);
        assert.match(steer, /Use the SES client\./);
        assert.doesNotMatch(steer, /write the docs/, "a tool call's end hands no follow-up");
        assert.match(await take("stop"), /Then write the docs\./);
        assert.equal(await take("stop"), "", "each handed once");

        await acts.get("heartbeat")!({ session, cwd: folder }, { reach, locate: undefined });
        assert.equal((await log.beats.of(project, [session])).get(session)?.lane, undefined, "a beat without it is no lane's");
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

test("3.80 · A beat records the increment its lane's fire named, kept by later beats that name none, and beats are read back by increment: for each increment asked, the latest beat that carries it, with its session, time, end and lane mark; an increment no beat carries is absent, and another project's beats are not read", async () => {
  const project = uniqueProjectName();
  const other = uniqueProjectName();
  const was = process.env.STORYTREE_HOME;
  try {
    await withTempDir(async (dir) => {
      process.env.STORYTREE_HOME = storytreeHome(dir, true);
      const folder = await projectFolder(dir, project);
      const log = await openActivityLog(testServerUrl(), { machine: MACHINE });
      try {
        type Act = (args: Record<string, unknown>, call: { reach: ReachLog; locate: undefined }) => Promise<{ text: string; data?: Record<string, unknown> }>;
        const acts = new Map<string, Act>();
        hookTools().registerHarnessTools?.((name, _description, _input, act) => void acts.set(name, act as unknown as Act));
        const reach: ReachLog = async () => log;
        const EPOCH = Date.parse("2026-12-01T00:00:00Z");
        const beat = async (args: Record<string, unknown>, minute: number) => {
          const answer = await acts.get("heartbeat")!({ cwd: folder, ...args }, { reach, locate: undefined });
          assert.equal(answer.data?.recorded, true, `the beat was recorded: ${answer.text}`);
          await withTestClient((db) => db.query("UPDATE session_beats SET beat_at = $3 WHERE project = $1 AND session = $2", [project, args.session, new Date(EPOCH + minute * 60_000)]), ACTIVITY_DATABASE);
        };
        const ofIncrements = (...increments: string[]) => log.beats.ofIncrements(project, increments);
        const first = "increment_aaaaaaaaaaaa";
        const second = "increment_bbbbbbbbbbbb";
        const sessionA = `${project}-a`;
        const sessionB = `${project}-b`;

        assert.equal((await ofIncrements(first, second)).size, 0, "no beat carries them yet");
        await beat({ session: sessionA, lane: true, increment: first }, 1);
        const tagged = (await ofIncrements(first)).get(first);
        assert.deepEqual(tagged, { session: sessionA, at: new Date(EPOCH + 60_000).toISOString(), lane: true });
        assert.deepEqual([...(await ofIncrements(first, second)).keys()], [first], "an increment no beat carries is absent");

        await beat({ session: sessionA, lane: true }, 2);
        assert.deepEqual((await ofIncrements(first)).get(first), { session: sessionA, at: new Date(EPOCH + 2 * 60_000).toISOString(), lane: true }, "a later beat that names none keeps the increment, and is the one read");

        await beat({ session: sessionB, increment: first }, 0);
        assert.equal((await ofIncrements(first)).get(first)?.session, sessionA, "the latest by its time, not the last written");
        await beat({ session: sessionB, increment: first }, 3);
        assert.deepEqual((await ofIncrements(first)).get(first), { session: sessionB, at: new Date(EPOCH + 3 * 60_000).toISOString() }, "the latest beat carrying it, whichever session, with no lane mark");

        await beat({ session: sessionA, lane: true, increment: second }, 4);
        await beat({ session: sessionB, ended: true }, 5);
        const both = await ofIncrements(first, second);
        assert.deepEqual([both.get(first)?.session, both.get(second)?.session], [sessionB, sessionA]);
        assert.ok(both.get(first)?.ended, "an ended beat says when it ended, and still carries the increment");
        assert.equal(both.get(second)?.ended, undefined);
        assert.equal((await ofIncrements(first)).get(first)?.session, sessionB, "session A moving to the second increment takes nothing from the first's latest beat");

        assert.equal((await log.beats.ofIncrements(other, [first, second])).size, 0, "another project's beats are not read");
        assert.equal((await ofIncrements()).size, 0, "none asked, none read");
      } finally {
        await log.close();
      }
    });
  } finally {
    if (was === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = was;
    await dropTestProjects([project, other]);
  }
});

test("3.61 · In a Codex pool lane (STORYTREE_LANE_RUN set) the hook after a shell command, which Codex waits for, marks its session a lane and adds the steers waiting for it to the command's result for the model, and the turn-end hook keeps the turn going with its follow-ups, each once; outside a lane they take nothing and mark nothing", async () => {
  const project = uniqueProjectName();
  try {
    await withTempDir(async (dir) => {
      const home = storytreeHome(dir, true);
      const folder = await projectFolder(dir, project, home);
      const log = await openActivityLog(testServerUrl(), { machine: MACHINE });
      try {
        const session = `${project}-codex-lane`;
        const input = (name: string) => JSON.stringify({ ...JSON.parse(recorded("codex", name, folder)), session_id: session });
        await log.messages.queue(project, { session, increment: "increment_1", mode: "follow-up", text: "Then write the docs.", sender: "owner-terminal" });
        await log.messages.queue(project, { session, increment: "increment_1", mode: "steer", text: "Use the SES client.", sender: "owner-terminal" });

        const outside = { STORYTREE_LANE_RUN: "" };
        assert.equal((await runHook("codex", input("post-tool-use-bash"), home, [SHELL_GUARD], outside)).stdout.trim(), "");
        assert.equal((await runHook("codex", input("stop"), home, [CLOSE_OUT_REMINDER], outside)).stdout.trim(), "");
        assert.equal(await log.messages.marked(project, session), false, "a session outside a lane is not marked one");

        const lane = { STORYTREE_LANE_RUN: "lane-run-1", STORYTREE_TEST_GUARD_MS: "30000" };
        const after = JSON.parse((await runHook("codex", input("post-tool-use-bash"), home, [SHELL_GUARD], lane)).stdout) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
        assert.equal(after.hookSpecificOutput.hookEventName, "PostToolUse");
        assert.match(after.hookSpecificOutput.additionalContext, /owner-terminal[\s\S]*Use the SES client\./);
        assert.doesNotMatch(after.hookSpecificOutput.additionalContext, /write the docs/, "a command's end hands no follow-up");
        assert.equal(await log.messages.marked(project, session), true, "the lane's hook marks it a lane");

        const end = JSON.parse((await runHook("codex", input("stop"), home, [CLOSE_OUT_REMINDER], lane)).stdout) as { decision: string; reason: string };
        assert.equal(end.decision, "block", "Codex keeps the turn going with the reason as its next prompt");
        assert.match(end.reason, /Then write the docs\./);
        assert.equal((await runHook("codex", input("stop"), home, [CLOSE_OUT_REMINDER], lane)).stdout.trim(), "", "each is handed once");

        await log.messages.queue(project, { session, increment: "increment_1", mode: "steer", text: "Use the SQS queue.", sender: "owner-terminal" });
        const given = await codexLaneMessages("codex", { session_id: session, cwd: folder }, "tool", { locate: { home }, home, connectMs: 2_000, env: { STORYTREE_LANE_RUN: "lane-run-1" }, started: Date.now() - 10_000, limitMs: 30_000 });
        assert.match(given ?? "", /Use the SQS queue\./, "a limit given to the take replaces the default budget, already spent");

        assert.deepEqual(JSON.parse(withSteers(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "[storytree] Your last shell command changed a.ts" } }), "Use the SES client.")!),
          { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "[storytree] Your last shell command changed a.ts\n\nUse the SES client." } });
        assert.deepEqual(JSON.parse(withFollowUps(JSON.stringify({ decision: "block", reason: "[storytree] An update stopped your tools." }), "Then write the docs.")!),
          { decision: "block", reason: "[storytree] An update stopped your tools.\n\nThen write the docs." });
      } finally {
        await log.close();
      }
    });
  } finally {
    await dropTestProjects([project]);
  }
});

test("3.74 · A Codex lane hook that hands nothing because a stage threw, timed out or had no time left records which stage (lane-import, lane-connect or lane-take) in the hook-failures file, still silent; a take that found nothing records nothing", async () => {
  const project = uniqueProjectName();
  try {
    await withTempDir(async (dir) => {
      const lane = { STORYTREE_LANE_RUN: "lane-run-74" };
      const staged = (home: string, session: string) => hookFailures(home, session).filter(({ stage }) => stage.startsWith("lane-")).map(({ harness, session, stage }) => ({ harness, session, stage }));
      const reach = (home: string, session: string, more: { started?: number; limitMs?: number; env?: NodeJS.ProcessEnv } = {}) => ({
        locate: { home },
        home,
        connectMs: 2_000,
        env: lane,
        ...more,
        failed: (stage: Parameters<typeof noteHookFailure>[2], error: unknown) => noteHookFailure(() => home, { harness: "codex", session }, stage, error),
      });

      const healthy = storytreeHome(path.join(dir, "healthy"), true);
      const folder = await projectFolder(path.join(dir, "healthy"), project, healthy);
      const quiet = `${project}-quiet`;
      assert.equal(await codexLaneMessages("codex", { session_id: quiet, cwd: folder }, "tool", reach(healthy, quiet)), undefined, "no message queued, nothing handed");
      assert.deepEqual(staged(healthy, quiet), [], "a take that found nothing records nothing");

      const outside = `${project}-outside`;
      assert.equal(await codexLaneMessages("codex", { session_id: outside, cwd: folder }, "tool", reach(healthy, outside, { env: { STORYTREE_LANE_RUN: "" } })), undefined);
      assert.deepEqual(staged(healthy, outside), [], "outside a lane nothing is recorded");

      const spent = `${project}-spent`;
      assert.equal(await codexLaneMessages("codex", { session_id: spent, cwd: folder }, "tool", reach(healthy, spent, { started: Date.now() - 60_000, limitMs: 1_000 })), undefined, "a spent take budget hands nothing");
      assert.deepEqual(staged(healthy, spent), [{ harness: "codex", session: spent, stage: "lane-take" }], "one lane-take record");

      const down = path.join(dir, "down");
      const unreachable = storytreeHome(down, true);
      placeTestServer(path.join(unreachable, "pgdata"), { port: await closedPort() });
      const unreachableFolder = await projectFolder(down, project, unreachable);
      const gone = `${project}-gone`;
      assert.equal(await codexLaneMessages("codex", { session_id: gone, cwd: unreachableFolder }, "tool", reach(unreachable, gone)), undefined, "an unreachable library hands nothing");
      assert.deepEqual(staged(unreachable, gone), [{ harness: "codex", session: gone, stage: "lane-connect" }], "one lane-connect record");

      const hooked = `${project}-hooked`;
      const input = JSON.stringify({ ...JSON.parse(recorded("codex", "post-tool-use-bash", unreachableFolder)), session_id: hooked });
      const ran = await runHook("codex", input, unreachable, [SHELL_GUARD], lane);
      assert.deepEqual({ code: ran.code, stdout: ran.stdout.trim(), stderr: ran.stderr }, { code: 0, stdout: "", stderr: "" }, "the hook stays silent and exits cleanly");
      assert.deepEqual(staged(unreachable, hooked), [{ harness: "codex", session: hooked, stage: "lane-connect" }], "the hook's own file names the stage once");
    });
  } finally {
    await dropTestProjects([project]);
  }
});

test("3.43 · The Claude Code mod's usage becomes a usage-measured line, and its failed turn a turn-failed line naming the rate-limit windows it ended at or past their limit; neither names a transcript, and a figure with no window records nothing", async () => {
  const project = uniqueProjectName();
  const was = process.env.STORYTREE_HOME;
  try {
    await withTempDir(async (dir) => {
      process.env.STORYTREE_HOME = storytreeHome(dir, true);
      const folder = await projectFolder(dir, project);
      const log = await openActivityLog(testServerUrl(), { machine: MACHINE });
      try {
        type Deliver = (args: { harness: string; input: Record<string, unknown> }, call: { reach: ReachLog; locate: undefined }) => Promise<{ data?: Record<string, unknown> }>;
        let deliver: Deliver | undefined;
        hookTools().registerHarnessTools?.((name, _description, _input, act) => { if (name === "hook_event") deliver = act as unknown as Deliver; });
        const session = `${project}-mod`;
        const usage = (percentUsed: number) => ({ context: { tokens: 50_000, window: 200_000, percent: 25 }, rateLimits: [{ kind: "five_hour", percentUsed, resetsAt: "2026-10-17T15:00:00.000Z" }], cost: { usd: 1.5 } });
        let measured = 0;
        const send = async (input: Record<string, unknown>) => (await deliver!({ harness: "claude-code", input: { session_id: session, cwd: folder, measured_at: (measured += 1), ...input } }, { reach: async () => log, locate: undefined })).data;

        assert.deepEqual(await send({ hook_event_name: "UsageMeasured", usage: usage(40) }), { recorded: 1, waiting: 0 });
        assert.deepEqual(await send({ hook_event_name: "TurnComplete", turn_id: "t1", reason: "answer", usage: usage(41) }), { recorded: 1, waiting: 0 });
        assert.deepEqual(await send({ hook_event_name: "TurnComplete", turn_id: "t2", reason: "error", usage: usage(100) }), { recorded: 2, waiting: 0 });
        assert.deepEqual(await send({ hook_event_name: "TurnComplete", turn_id: "t3", reason: "refusal", usage: usage(50) }), { recorded: 2, waiting: 0 });
        assert.deepEqual(await send({ hook_event_name: "UsageMeasured", usage: { context: { tokens: 5 }, rateLimits: [] } }), { recorded: 0, waiting: 0 });

        const lines = (await log.since(project, 0)).lines.filter((line) => line.session === session);
        assert.deepEqual(lines.map((line) => line.kind), ["usage-measured", "usage-measured", "usage-measured", "turn-failed", "usage-measured", "turn-failed"]);
        assert.ok(lines.every((line) => line.transcript === undefined && line.harness === "claude-code"));
        const [first] = lines;
        assert.ok(first?.kind === "usage-measured");
        assert.deepEqual([first.context, first.rateLimits, first.cost], [usage(40).context, usage(40).rateLimits, usage(40).cost]);
        const failed = lines.filter((line) => line.kind === "turn-failed").map((line) => line.kind === "turn-failed" && [line.reason, line.limits]);
        assert.deepEqual(failed, [["error", ["five_hour"]], ["refusal", undefined]]);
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

test("3.42 A Claude Code command hook, finding the tool server's note of its event (the mod delivered it), stands down without reaching the library; with no note it records the event as before; the PreToolUse of the mod's own hook_event or heartbeat call records nothing", { timeout: 150_000 }, async () => {
  const delivering = { ...JSON.parse(recorded("claude-code", "pre-tool-use-storytree", "/work")), tool_name: "mcp__storytree__hook_event" };
  assert.equal(hookLines("claude-code", delivering), undefined);
  assert.equal(hookLines("claude-code", { ...delivering, tool_name: "mcp__storytree__heartbeat" }), undefined, "nor does the mod's heartbeat call");
  const asking = JSON.parse(recorded("claude-code", "pre-tool-use-storytree", "/work")) as { tool_name: string };
  const made = hookLines("claude-code", asking)?.lines.map((line) => ({ kind: line.kind, tool: (line as { tool?: string }).tool }));
  assert.deepEqual(made, [{ kind: "tool-requested", tool: asking.tool_name.slice("mcp__storytree__".length) }], "another storytree tool's request still makes its line");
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
        const input = (name: string, session: string) => ({ ...JSON.parse(recorded("claude-code", name, folder)), session_id: `${project}-${session}` }) as Record<string, unknown>;
        const sent = (whole: Record<string, unknown>) => {
          if (whole.hook_event_name !== "PreToolUse") return whole;
          const { prompt_id: _prompt, permission_mode: _mode, transcript_path: _transcript, ...rebuilt } = whole;
          return rebuilt;
        };
        const tool = async (whole: Record<string, unknown>) => (await deliver!({ harness: "claude-code", input: sent(whole) }, { reach: async () => log, locate: undefined })).data;
        const flags = (name: string) => (name === "user-prompt-submit" ? [] : [AFTER_TOOL]);
        const command = async (name: string, whole: Record<string, unknown>) => assert.equal((await runHook("claude-code", JSON.stringify(whole), home, flags(name), { STORYTREE_TEST_GUARD_MS: "60000" })).code, 0);

        const events = ["user-prompt-submit", "pre-tool-use-bash", "post-tool-use-bash", "stop"];
        for (const name of events) {
          const whole = input(name, name);
          assert.deepEqual(await tool(whole), { recorded: 1, waiting: 0 }, name);
          await command(name, whole);
        }
        for (const name of ["user-prompt-submit", "post-tool-use-bash"]) await command(name, input(name, `no-tool-${name}`));

        const lines = await linesOf(project);
        const kinds = (session: string) => lines.filter((line) => line.session === `${project}-${session}`).map((line) => line.kind);
        assert.deepEqual(events.map(kinds), [["prompt-submitted"], ["command-started"], ["command-run"], ["turn-ended"]], "each event once, whichever way it came");
        assert.deepEqual([kinds("no-tool-user-prompt-submit"), kinds("no-tool-post-tool-use-bash")], [["prompt-submitted"], ["command-run"]], "the command hook records what no tool delivered");

        const readings = async () => (await hookReadings(home, project))?.filter((reading) => reading.harness === "claude-code" && !reading.event.includes("--upkeep"));
        const read = await waitUntil(async () => {
          const all = await readings();
          return all !== undefined && all.length >= events.length + 2 ? all : undefined;
        }, 25_000, "every hook's reading");
        assert.deepEqual(read.map((reading) => "connect" in reading.parts), [true, false, false, false, true, true]);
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

test("3.46 a hook runs no git in a downloaded folder whose marker names a project: not at a session's start, after a shell command, nor at a turn's end; in the approved checkout it does, with the repository's own file-system monitor never started", async () => {
  const project = uniqueProjectName();
  const was = process.env.STORYTREE_HOME;
  const lane = process.env.STORYTREE_LANE_RUN;
  delete process.env.STORYTREE_LANE_RUN;
  try {
    await withTempDir(async (dir) => {
      const home = storytreeHome(dir, true);
      process.env.STORYTREE_HOME = home;
      const approved = await projectFolder(dir, project);
      const download = path.join(dir, "download");
      mkdirSync(download);
      writeMarker(download, JSON.stringify({ project }));
      for (const folder of [approved, download]) {
        git(folder, "init", "-q", "-b", "main");
        git(folder, "add", ".");
        git(folder, "commit", "-q", "-m", "first");
        git(folder, "checkout", "-q", "-b", "fix-login");
        git(folder, "commit", "-q", "--allow-empty", "-m", "fix");
        git(folder, "config", "core.fsmonitor", "echo ran > fsmonitor-ran");
      }
      const ran: { cwd: string; args: readonly string[] }[] = [];
      const counted: Git = (args, options) => {
        ran.push({ cwd: options.cwd, args });
        return runGit(args, options);
      };
      const hooks = async (folder: string) => {
        const session = `${project}-${path.basename(folder)}`;
        const run = (name: string, flags: string[] = [], extra: Record<string, unknown> = {}) =>
          runHookHere({ argv: ["claude-code", ...flags], input: JSON.stringify({ ...JSON.parse(recorded("claude-code", name, folder)), session_id: session, ...extra }), git: counted, declaredCapabilities: async () => new Map() });
        await run("session-start-startup");
        await run("pre-tool-use-bash");
        await run("post-tool-use-bash", [SHELL_GUARD]);
        await run("stop", [CLOSE_OUT_REMINDER], { stop_hook_active: false });
      };
      const inFolder = (folder: string) => ran.filter(({ cwd }) => path.resolve(cwd).startsWith(path.resolve(folder)));

      await hooks(download);
      assert.deepEqual(inFolder(download), [], "no hook runs git in a folder not approved here");

      await hooks(approved);
      const commands = new Set(inFolder(approved).map(({ args }) => args.find((arg, i) => !arg.startsWith("-") && args[i - 1] !== "-c")));
      for (const command of ["status", "merge-base"]) assert.ok(commands.has(command), `the approved checkout's hooks run git ${command}: ${[...commands].join(", ")}`);
      assert.equal(existsSync(path.join(approved, "fsmonitor-ran")), false, "and its configured file-system monitor never runs");
    });
  } finally {
    if (was === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = was;
    if (lane !== undefined) process.env.STORYTREE_LANE_RUN = lane;
    await dropTestProjects([project]);
  }
});

test("3.59 before a shell command in a storytree project, the shell guard refuses a kill fed from a search of the process list (ps or pgrep piped to kill or xargs kill, kill given such a search, pkill -f), which would also match the agent's own engine, and names storytree processes stop instead; any other command, or one outside a project, goes ahead", { timeout: 150_000 }, async () => {
  await withTempDir(async (dir) => {
    const home = storytreeHome(dir, false);
    const folder = path.join(dir, "site");
    mkdirSync(folder, { recursive: true });
    writeMarker(folder, `${JSON.stringify({ project: uniqueProjectName() })}\n`);
    const outside = path.join(dir, "elsewhere");
    mkdirSync(outside, { recursive: true });
    const before = async (harness: "claude-code" | "codex", command: string, where = folder) => {
      const input = JSON.parse(recorded(harness, "pre-tool-use-bash", where)) as { tool_input: Record<string, unknown> };
      const ran = await runHook(harness, JSON.stringify({ ...input, tool_input: { ...input.tool_input, command } }), home, [SHELL_GUARD], { STORYTREE_TEST_GUARD_MS: "60000" });
      assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" });
      return ran.stdout === "" ? undefined : (JSON.parse(ran.stdout) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } }).hookSpecificOutput;
    };
    const kills = [
      "ps aux | grep increment_d2eaa9199142 | grep -v grep | awk '{print $2}' | xargs kill",
      "pgrep -f 'pnpm gate' | xargs -r kill -9",
      "cd /tmp && ps -ef | grep vitest | awk '{print $2}' | sudo xargs kill",
      "kill $(pgrep -f gate)",
      "pkill -f increment_d2eaa9199142",
      "if true; then timeout 5 pkill -f increment_d2eaa9199142; fi",
      "pgrep -f gate | env A=1 xargs kill",
    ];
    for (const harness of ["claude-code", "codex"] as const) {
      for (const command of kills) {
        const said = await before(harness, command);
        assert.equal(said?.permissionDecision, "deny", `${harness}: ${command}`);
        assert.match(said?.permissionDecisionReason ?? "", /storytree processes stop <run>/, `${harness}: ${command}`);
      }
      for (const command of ["ps aux | grep node", "kill 4242", "ps aux; kill 4242", "pnpm storytree processes stop run_1", "echo 'ps aux | xargs kill'"])
        assert.equal(await before(harness, command), undefined, `${harness}: ${command} goes ahead`);
      assert.equal(await before(harness, kills[0]!, outside), undefined, `${harness}: outside a project it goes ahead`);
    }
  });
});

const LEADS = ["A=1", "env A=1", "timeout 5", "/usr/bin/timeout -k 2 5", "nohup", "sudo -u me", "nice -n 5", "exec", "command", "stdbuf -oL", "setsid", "ionice -c 3", "LC_ALL=C timeout 5"];

const AROUND: ((command: string) => string)[] = [
  (command) => `if true; then ${command}; fi`,
  (command) => `if ${command}; then :; fi`,
  (command) => `if false; then :; else ${command}; fi`,
  (command) => `for i in 1; do ${command}; done`,
  (command) => `while ${command}; do break; done`,
  (command) => `until ${command}; do break; done`,
  (command) => `! ${command}`,
  (command) => `time ${command}`,
  (command) => `{ ${command}; }`,
];

function led(marked: string): string[] {
  const bare = marked.replace("@", "");
  return [...LEADS.map((lead) => marked.replace("@", () => `${lead} `)), ...AROUND.map((around) => around(bare))];
}

function letThrough(commands: readonly string[]): string[] {
  return commands.filter((command) => !killsFromSearch(command));
}

test("3.59 · a search piped into kill, and pkill -f, are refused behind any shell keyword, NAME=value word or wrapper command before the search, the kill or the pkill", () => {
  const marked = [
    "@pgrep -f gate | xargs kill",
    "pgrep -f gate | @xargs -r kill -9",
    "@ps aux | grep vitest | awk '{print $2}' | xargs kill",
    "ps aux | grep vitest | awk '{print $2}' | @xargs kill",
    "@pkill -f gate",
    "echo stopping\n@pkill -9 -f gate",
  ];
  assert.deepEqual(letThrough(marked.flatMap(led)), []);
});

test("3.59 · kill given a search as $(…) or backticks, bare or inside double quotes, is refused behind any shell keyword, NAME=value word or wrapper command before the kill or before the search", () => {
  const substitutions: ((search: string) => string)[] = [
    (search) => `$(${search})`,
    (search) => `\`${search}\``,
    (search) => `"$(${search})"`,
    (search) => `"\`${search}\`"`,
  ];
  const commands = substitutions.flatMap((given) => [
    ...led(`@kill -9 ${given("pgrep -f gate")}`),
    ...LEADS.map((lead) => `kill ${given(`${lead} pgrep -f gate`)}`),
    `kill ${given("! pgrep -f gate")}`,
    `kill ${given("if true; then timeout 5 pgrep -f gate; fi")}`,
  ]);
  const inside = [
    "kill $(timeout 5 ps aux | grep vitest | awk '{print $2}')",
    'echo "$(timeout 5 pgrep -f gate | xargs kill)"',
    'echo "$(pgrep -f gate | env A=1 xargs kill)"',
    'echo "$(timeout 5 pkill -f gate)"',
    'echo "`env A=1 pkill -f gate`"',
    "echo $(nohup pkill -f gate)",
  ];
  assert.deepEqual(letThrough([...commands, ...inside]), []);
});

const BODIES = [
  "pkill -f gate",
  "pgrep -f gate | xargs kill",
  "kill $(pgrep -f gate)",
  "timeout 5 pkill -f gate",
  "if true; then pkill -f gate; fi",
  "A=1 pgrep -f gate | xargs kill",
  "pgrep -f gate | env A=1 xargs kill",
  "nohup kill $(timeout 5 pgrep -f gate)",
];

test("3.59 · a here-document's body that a shell reads is refused when it kills from a search: given to a shell, piped to one, or written by cat and run by a shell, source or . later in the same command", () => {
  const documents: ((body: string) => string)[] = [
    (body) => `bash <<EOF\n${body}\nEOF`,
    (body) => `bash <<'EOF'\necho stopping\n${body}\nEOF\necho done`,
    (body) => `cat <<'EOF' | bash\n${body}\nEOF`,
    (body) => `doas bash <<'EOF'\n${body}\nEOF`,
    (body) => `/bin/bash <<'EOF'\n${body}\nEOF`,
    (body) => `/usr/bin/zsh <<'EOF'\n${body}\nEOF`,
    (body) => `dash <<'EOF'\n${body}\nEOF`,
    (body) => `cat <<'EOF' > stop.sh\n${body}\nEOF\nbash stop.sh`,
    (body) => `cat <<'EOF' > stop.sh\n${body}\nEOF\nchmod +x stop.sh && sh stop.sh`,
    (body) => `cat <<'EOF' > stop.sh\n${body}\nEOF\nsource stop.sh`,
    (body) => `cat <<'EOF' > stop.sh\n${body}\nEOF\n. ./stop.sh`,
    (body) => `eval "$(cat <<'EOF'\n${body}\nEOF\n)"`,
  ];
  assert.deepEqual(letThrough(documents.flatMap((document) => BODIES.map(document))), []);
});

test("3.59 · a kill from a search stays refused behind a wrapper the reader does not know, and across redirections, line breaks, groups, substitutions and here-strings", () => {
  assert.deepEqual(letThrough([
    "doas kill $(pgrep -f gate)",
    'doas kill "$(pgrep -f gate)"',
    "flock /tmp/gate.lock kill `pgrep -f gate`",
    "pgrep -f gate | xargs doas kill",
    "pgrep -f gate | xargs -r flock /tmp/gate.lock kill -9",
    "pgrep -f gate 2>/dev/null | xargs kill",
    "ps aux 2>&1 | grep vitest | awk '{print $2}' | xargs kill",
    "ps -ef | grep -f - <<EOF | awk '{print $2}' | xargs kill\nvitest\nEOF",
    "pgrep -f gate |\n  xargs kill",
    "pgrep -f gate | bash -c 'sort -u' | xargs kill",
    "(pgrep -f gate) | xargs kill",
    "echo $(pgrep -f gate) | xargs kill",
    'echo "$(pgrep -f gate)" | xargs kill',
    'echo "$(pgrep -f gate | xargs kill)"',
    'xargs kill <<< "$(pgrep -f gate)"',
    "kill -9 2>/dev/null $(pgrep -f gate)",
    "kill $(cat app.pid) $(pgrep -f gate)",
    "kill -- -$(pgrep -o -f gate)",
    "kill $(\n  pgrep -f gate\n)",
    "pkill -u me -9 -f gate",
    "pkill gate -f",
    "cat <<'EOF' > notes.txt\nstopping\nEOF\npkill -f gate",
    "git commit -m \"$(cat <<'EOF'\nstop\nEOF\n)\" && pkill -f gate",
    "cat <<EOF > notes.txt\nstopping\nEOF\npgrep -f gate | xargs kill",
  ]), []);
});

test("3.59 · a command that kills nothing a search found goes ahead: a kill of a process id already read, pkill without -f, a search feeding no kill, and the words quoted or given to echo", () => {
  const commands = [
    "kill 4242",
    "timeout 5 kill 4242",
    "kill $PID",
    'kill "$(cat app.pid)"',
    "timeout 5 kill $(cat app.pid)",
    "if kill -0 $PID; then kill $PID; fi",
    "pkill gate",
    "timeout 5 pkill -x node",
    "env A=1 pkill -F app.pid",
    "command -v pkill -f",
    "echo pkill -f gate",
    "echo timeout 5 pkill -f gate",
    "echo 'timeout 5 pkill -f gate'",
    'git commit -m "env A=1 pkill -f gate"',
    "echo 'ps aux | xargs kill'",
    'echo "ps aux | xargs kill"',
    'echo "$(date): ps aux | xargs kill"',
    "kill '$(pgrep -f gate)'",
    "kill '`pgrep -f gate`'",
    "ps aux | grep node",
    "timeout 5 pgrep -f gate | wc -l",
    "if pgrep -f gate; then echo up; fi",
    "echo $(pgrep -f gate)",
    'pid="$(pgrep -f gate)"; echo "$pid"',
    "pgrep -f gate; kill 4242",
    "timeout 5 pgrep -f gate & kill 4242",
    "pgrep -f gate && echo 4242 | xargs kill",
    "pgrep -f gate\necho 4242 | xargs kill",
    "pgrep -f gate | wc -l; cat app.pid | xargs kill",
    "kill $(cat app.pid); pgrep -f gate",
    "/bin/kill $(cat app.pid)",
    "/bin/kill 4242; pgrep -f gate",
    "xargs kill < <(cat app.pid)",
    "xargs echo < <(pgrep -f gate)",
    "grep 4242 < <(pgrep -f gate); echo 4242 | xargs kill",
    "diff <(pgrep -f gate) <(pgrep -f web)",
  ];
  assert.deepEqual(commands.filter(killsFromSearch), []);
});

test("3.59 · a substitution after a backslash inside double quotes is plain words, so a kill given it goes ahead", () => {
  assert.deepEqual([String.raw`kill "\$(pgrep -f gate)"`, "kill \"\\`pgrep -f gate\\`\""].filter(killsFromSearch), []);
});

const KILLS = ["pkill -f gate", "pgrep -f gate | xargs kill", "kill $(pgrep -f gate)"];

function scripted(shell: string): string[] {
  return ["", "sudo ", "env ", "env A=1 ", "timeout 5 ", "sudo -u me "].flatMap((wrapper) =>
    ["'", '"'].flatMap((quote) =>
      ["", "echo stopping; ", "cd /tmp && ", "echo stopping\n"].flatMap((separator) =>
        KILLS.map((kill) => `${wrapper}${shell} ${quote}${separator}${kill}${quote}`),
      ),
    ),
  );
}

test("3.59 · eval's words, joined and read as a command, are refused when they kill from a search: quoted or not, with or without a separator before the kill, bare or behind a wrapper", () => {
  const joined = [
    "eval pkill -f gate",
    "eval kill '$(pgrep -f gate)'",
    "eval 'pgrep -f gate |' 'xargs kill'",
    'eval "echo stopping;" pkill -f gate',
    "if true; then eval pkill -f gate; fi",
  ];
  assert.deepEqual(letThrough([...scripted("eval"), ...joined]), []);
});

test("3.59 · a zsh, dash or ksh -c script is refused when it kills from a search: single or double quoted, with or without a separator before the kill, bare or behind a wrapper", () => {
  const flagged = ["/bin/zsh -c 'pkill -f gate'", "zsh -lc 'pgrep -f gate | xargs kill'", "/usr/bin/dash -e -c 'kill $(pgrep -f gate)'"];
  assert.deepEqual(letThrough([...["zsh -c", "dash -c", "ksh -c"].flatMap(scripted), ...flagged]), []);
});

test("3.59 · eval and a zsh, dash or ksh -c script that kill nothing a search found go ahead, and a search inside one is not carried into the commands after it", () => {
  const harmless = ["kill 4242", "echo stopping; kill $(cat app.pid)", "pkill gate", "ps aux | grep node", "pgrep -f gate | wc -l", "pgrep -f gate; kill 4242"];
  const commands = [
    ...["eval", "zsh -c", "dash -c", "ksh -c", "sudo zsh -c", "env A=1 eval"].flatMap((shell) => ["'", '"'].flatMap((quote) => harmless.map((script) => `${shell} ${quote}${script}${quote}`))),
    'eval "$(ssh-agent -s)"',
    'eval "$(ssh-agent -s)"; kill 4242',
    "eval echo pkill -f gate",
    `zsh -c 'echo "pkill -f gate"'`,
    "echo eval 'pkill -f gate'",
    "echo zsh -c 'pkill -f gate'",
    "zsh stop.zsh",
    "eval 'pgrep -f gate'; echo 4242 | xargs kill",
    "zsh -c 'pgrep -f gate'; echo 4242 | xargs kill",
  ];
  assert.deepEqual(commands.filter(killsFromSearch), []);
});

test("3.59 · a kill named by its path and given a search as $(…) or backticks, bare or inside double quotes, is refused", () => {
  const named = ["/bin/kill", "/usr/bin/kill -9", "sudo /bin/kill", "env A=1 /usr/bin/kill -TERM"];
  const searches = ["$(pgrep -f gate)", '"$(pgrep -f gate)"', "`pgrep -f gate`", '"`pgrep -f gate`"', "$(ps aux | grep vitest | awk '{print $2}')", "$(timeout 5 pgrep -f gate)"];
  const commands = [
    ...named.flatMap((kill) => searches.map((search) => `${kill} ${search}`)),
    "if true; then /bin/kill $(pgrep -f gate); fi",
    'xargs /bin/kill <<< "$(pgrep -f gate)"',
  ];
  assert.deepEqual(letThrough(commands), []);
});

test("3.59 · xargs kill reading a process substitution of a search is refused, behind any keyword, NAME=value word or wrapper before the kill or before the search", () => {
  const commands = [
    "xargs kill < <(pgrep -f gate)",
    ...led("@xargs -r kill -9 < <(pgrep -f gate)"),
    ...LEADS.map((lead) => `xargs kill < <(${lead} pgrep -f gate)`),
    "xargs kill < <(ps aux | grep vitest | awk '{print $2}')",
    "xargs -I{} kill {} < <(pgrep -f gate)",
    "xargs /bin/kill < <(pgrep -f gate)",
    "xargs -a <(pgrep -f gate) kill",
  ];
  assert.deepEqual(letThrough(commands), []);
});

const NAMING = 'The guard refuses `pkill -f gate` and a "hard stop" of the agent\'s run.\n\nBefore this; pkill -f gate ended the agent; kill $(pgrep -f gate) did too; pgrep -f gate | xargs kill as well.';

test("3.59 · a here-document no shell reads goes ahead when its delimiter is quoted: a commit message or pull request body naming the commands, and a file written by cat or tee", () => {
  const documents: ((body: string) => string)[] = [
    (body) => `git commit -m "$(cat <<'EOF'\n${body}\nEOF\n)"`,
    (body) => `git add . && git commit -m "$(cat <<'EOF'\n${body}\nEOF\n)"`,
    (body) => `gh pr create --title guard --body "$(cat <<'EOF'\n${body}\nEOF\n)"`,
    (body) => `cat <<'EOF' > stop.sh\n${body}\nEOF`,
    (body) => `cat <<-'EOF' > stop.sh\n\t${body}\n\tEOF`,
    (body) => `cat > notes.md <<"EOF"\n${body}\nEOF`,
    (body) => `cat <<\\EOF > notes.md\n${body}\nEOF`,
    (body) => `tee -a notes.md <<'EOF'\n${body}\nEOF\necho written`,
  ];
  const bodies = [NAMING, "stopped `pkill -f gate`", "stopped $(pkill -f gate)", ...BODIES];
  assert.deepEqual(documents.flatMap((document) => bodies.map(document)).filter(killsFromSearch), []);
});

test("3.59 · a here-document with an unquoted delimiter and no shell to read it goes ahead on its plain lines, and on a substitution escaped with a backslash", () => {
  const documents: ((body: string) => string)[] = [
    (body) => `cat <<EOF > stop.sh\n${body}\nEOF`,
    (body) => `cat <<-EOF > stop.sh\n\t${body}\n\tEOF`,
    (body) => `tee notes.txt <<EOF\n${body}\nEOF`,
    (body) => `git commit -m "$(cat <<EOF\n${body}\nEOF\n)"`,
  ];
  const bodies = [
    ...BODIES,
    "Stop it by its record; pkill -f gate would end the agent",
    "\\$(pkill -f gate)",
    "\\`pkill -f gate\\`",
    "\\$(pgrep -f gate | xargs kill)",
    "run \\$(kill \\$(pgrep -f gate)) later",
  ];
  assert.deepEqual(documents.flatMap((document) => bodies.map(document)).filter(killsFromSearch), []);
});

test("3.59 · a live $(…) or backtick substitution in an unquoted here-document that kills from a search is refused, since the shell runs it whatever reads the body", () => {
  const documents: ((body: string) => string)[] = [
    (body) => `cat <<EOF > notes.txt\n${body}\nEOF`,
    (body) => `cat <<-EOF\n\t${body}\n\tEOF`,
    (body) => `git commit -m "$(cat <<EOF\n${body}\nEOF\n)"`,
  ];
  const bodies = [
    "stopped $(pkill -f gate)",
    "stopped `pkill -f gate`",
    "$(timeout 5 pkill -f gate)",
    "$(pgrep -f gate | xargs kill)",
    "`pgrep -f gate | env A=1 xargs kill`",
    "$(kill $(pgrep -f gate))",
    "'$(pkill -f gate)'",
    "it's $(pkill -f gate)",
    "# $(pkill -f gate)",
    "a backslash \\\\$(pkill -f gate)",
    "$(\n  pkill -f gate\n)",
    "$(date) then $(pkill -f gate)",
  ];
  assert.deepEqual(letThrough(documents.flatMap((document) => bodies.map(document))), []);
});
