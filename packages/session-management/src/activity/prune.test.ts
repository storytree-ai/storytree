import assert from "node:assert/strict";
import { test } from "node:test";

import { connect, type Line, type NewLine } from "@storytree/library";
import { VerbRefusal, type DoorWords } from "@storytree/library/verbs";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";

import { withLibrary } from "../testing/library.js";
import { laneRows } from "../session-measurement/lanes/lanes.js";
import { openActivityLog } from "./index.js";
import { standing } from "../claims/standing.js";
import { ACTIVITY_FAMILIES } from "../sessions/verbs.js";
import { foldLines, keptSessions, sessionLines, sessionsInView } from "../sessions/session-lines.js";

const BEFORE = "2026-11-20T00:00:00.000Z";
const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
const DAY = 86_400_000;
const prune = ACTIVITY_FAMILIES[0]!.verbs.find((one) => "name" in one.command && one.command.name === "prune")!;
const COMMANDS_SINCE = "2026-11-19T00:00:00.000Z";

type Log = Awaited<ReturnType<typeof openActivityLog>>;
type Library = Awaited<ReturnType<Awaited<ReturnType<typeof connect>>["openProject"]>>;

async function seedHistory(log: Log, project: string, library: Library): Promise<{ increment: string; gone: Line[] }> {
  const story = (await library.addStory({ title: "Sign up" })).id;
  const capability = (await library.addCapability({ title: "Email form", story })).id;
  const arc = await workRecords(library).createArc({ title: "Sign-up", intent: "Ship sign-up", endState: "Visitors sign up" });
  const increment = (await workRecords(library).addIncrement({ arc: arc.id, title: "Built", objective: "Built", body: "Built", capabilities: [capability] })).id;
  await workRecords(library).closeIncrement(increment, { pr: "#5", disposition: "landed", date: "2026-11-10" });

  const claimed = "capability_000000000001";
  const write = (session: string, at: string, line: Record<string, unknown>): Promise<Line> =>
    log.append(project, { source: "hook", session, ...line } as NewLine, { at });
  const gone: Line[] = [];
  const goes = async (session: string, at: string, line: Record<string, unknown>): Promise<void> => {
    gone.push(await write(session, at, line));
  };

  await write("old", "2026-11-01T00:00:00.000Z", { kind: "session-started" });
  await goes("old", "2026-11-01T00:01:00.000Z", { kind: "command-started", command: "pnpm gate", call: "c1" });
  await goes("old", "2026-11-01T00:02:00.000Z", { kind: "command-run", command: "pnpm gate", call: "c1" });
  await goes("old", "2026-11-01T00:03:00.000Z", { kind: "command-started", command: "pnpm test", call: "c2" });
  await goes("old", "2026-11-01T00:04:00.000Z", { kind: "file-edited", files: ["a.ts"] });
  await goes("old", "2026-11-01T00:05:00.000Z", { kind: "door-answered", door: "command", verb: "storytree arc show", outcome: "answered", next: [] });
  await goes("old", "2026-11-01T00:06:00.000Z", { kind: "usage-measured", context: { window: 200_000 }, rateLimits: [] });
  await goes("old", "2026-11-01T00:07:00.000Z", { kind: "hook-times", readings: [{ at: "2026-11-01T00:07:00.000Z", harness: "claude-code", event: "Stop", total: 40, parts: {} }] });
  await goes("old", "2026-11-01T00:08:00.000Z", { kind: "tool-requested", tool: "open", call: "t1", agent: "orchestrator" });
  await goes("old", "2026-11-01T00:09:00.000Z", { kind: "tool-called", tool: "open" });
  await goes("old", "2026-11-01T00:10:00.000Z", { kind: "subagent-started", subagent: "sub-1" });
  await goes("old", "2026-11-01T00:11:00.000Z", { kind: "subagent-ended", subagent: "sub-1" });
  await goes("old", "2026-11-01T00:12:00.000Z", { kind: "note-read", note: "principle_000000000001", found: "id", read: "whole" });
  await goes("old", "2026-11-01T00:13:00.000Z", { kind: "outside-text-read", what: "an issue" });
  await write("old", "2026-11-01T00:14:00.000Z", { kind: "prompt-submitted" });
  await write("old", "2026-11-01T00:15:00.000Z", { kind: "session-ended", reason: "done" });
  await write("old", "2026-11-01T00:16:00.000Z", { kind: "closed-out", safe: true, why: "merged", running: 0 });

  await write("live", "2026-11-02T00:00:00.000Z", { kind: "session-started" });
  await write("live", "2026-11-02T00:01:00.000Z", { kind: "command-started", command: "pnpm gate", call: "c9" });
  await write("live", "2026-11-02T00:02:00.000Z", { kind: "command-run", command: "pnpm gate", call: "c9" });
  await write("live", "2026-11-02T00:03:00.000Z", { kind: "file-edited", files: ["b.ts"] });
  await write("live", "2026-11-25T00:00:00.000Z", { kind: "prompt-submitted" });

  await write("holder", "2026-11-03T00:00:00.000Z", { kind: "claimed", capability: claimed, reason: "still mine" });
  await write("holder", "2026-11-03T00:01:00.000Z", { kind: "file-edited", files: ["c.ts"] });
  await write("holder", "2026-11-03T00:02:00.000Z", { kind: "command-run", command: "ls" });

  const branch = { branch: "feat-x" };
  await write("watcher", "2026-11-03T00:00:00.000Z", { kind: "branch-state", of: "feat-x", open: false, how: "merged", source: "tool" });
  await write("branchy", "2026-11-03T01:00:00.000Z", { ...branch, kind: "command-run", command: "git status", folder: "/w1", machine: "m1" });
  await goes("branchy", "2026-11-03T02:00:00.000Z", { ...branch, kind: "file-edited", files: ["d.ts"], folder: "/w1", machine: "m1" });
  await write("branchy", "2026-11-03T02:30:00.000Z", { ...branch, kind: "command-run", command: "git log", folder: "/w9", machine: "m2" });
  await write("branchy", "2026-11-03T03:00:00.000Z", { ...branch, kind: "command-run", command: "git diff", folder: "/w3", machine: "m1" });
  await write("branchy", "2026-11-03T04:00:00.000Z", { ...branch, kind: "tool-called", tool: "open" });

  await write("L", "2026-11-10T00:00:00.000Z", { kind: "claimed", increment, reason: "build it" });
  await write("B", "2026-11-10T00:30:00.000Z", { kind: "claimed", increment, reason: "try" });
  await write("B", "2026-11-10T00:45:00.000Z", { kind: "claim-refused", increment, holder: "holder-lane", reason: "yield" });
  await goes("B", "2026-11-10T00:50:00.000Z", { kind: "command-run", command: "pnpm test" });
  await write("B", "2026-11-10T00:51:00.000Z", { kind: "session-ended", reason: "backed off" });
  await write("pull-request-5", "2026-11-10T01:00:00.000Z", { kind: "pr-red", pr: 5, increment, conflict: false, checks: ["test"], harness: "watcher", source: "tool" });
  await write("L", "2026-11-10T02:00:00.000Z", { kind: "closed", increment, disposition: "landed" });
  return { increment, gone };
}

test("2.20 · a prune deletes the old history-kind lines of a finished session and keeps every other kind, a session in view, a claim holder's session, a branch's first, last and last-in-a-folder lines; a dry run tallies by kind the rows and bytes and deletes nothing; the reads that decide standing claims, sessions in view, folds, branch facts and lane rows are the same after it", async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    const library = await storytree.openProject(project);
    const { increment, gone } = await seedHistory(log, project, library);

    const window = { from: "2026-11-01", to: "2026-11-30" };
    const reads = async () => {
      const reading = log.reading(project);
      const inView = await sessionsInView(reading, BEFORE);
      const sessions = [...new Set([...inView, "holder"])];
      return {
        standing: await standing(reading),
        inView,
        folds: await foldLines(reading, sessions, COMMANDS_SINCE),
        sessionLines: await sessionLines(reading, sessions, { now: new Date("2026-11-25T01:00:00.000Z") }),
        branches: await Promise.all([log.branchFacts(project, "m1"), log.branchFacts(project, "m2")]),
        lanes: await laneRows({ log, library, project }, window),
      };
    };
    const everything = async () => (await log.since(project, 0)).lines;

    const asWritten = await reads();
    const linesBefore = await everything();
    assert.deepEqual(asWritten.inView, ["live"], "the fixture: only the live session is in view at the cutoff");
    assert.deepEqual(asWritten.standing.map((line) => line.session), ["holder"], "the fixture: one standing claim, held by a session long quiet");
    assert.deepEqual(asWritten.branches[0]!.map((facts) => [facts.branch, facts.firstAt, facts.lastAt, facts.folder]), [["feat-x", "2026-11-03T01:00:00.000Z", "2026-11-03T04:00:00.000Z", "/w3"]], "the fixture: the branch's facts");
    assert.equal(asWritten.lanes.find((row) => row.increment === increment)?.backOffs?.length, 1, "the fixture: the closed increment's lane has one backed-off refusal");

    const dry = await log.prune(project, { before: BEFORE, keep: keptSessions(BEFORE) });
    assert.equal(dry.applied, false);
    assert.equal(dry.before, BEFORE);
    assert.equal(dry.rows, gone.length, "the rows it would delete");
    assert.deepEqual(
      dry.kinds.map(({ kind, rows }) => [kind, rows]).sort(([a], [b]) => (a! < b! ? -1 : 1)),
      [["command-run", 2], ["command-started", 2], ["door-answered", 1], ["file-edited", 2], ["hook-times", 1], ["note-read", 1], ["outside-text-read", 1], ["subagent-ended", 1], ["subagent-started", 1], ["tool-called", 1], ["tool-requested", 1], ["usage-measured", 1]],
      "by kind, only the kinds with rows",
    );
    assert.ok(dry.kinds.every(({ bytes }) => bytes > 0), "each kind's bytes");
    assert.equal(dry.bytes, dry.kinds.reduce((sum, { bytes }) => sum + bytes, 0), "the total is the kinds' sum");
    assert.deepEqual(await everything(), linesBefore, "a dry run deletes nothing");
    assert.deepEqual(await reads(), asWritten, "and changes no read");

    const applied = await log.prune(project, { before: BEFORE, apply: true, keep: keptSessions(BEFORE) });
    assert.deepEqual({ ...applied, applied: false }, dry, "the applied tally is the dry run's");
    assert.equal(applied.applied, true);
    const goneSeqs = new Set(gone.map((line) => line.seq));
    assert.deepEqual(await everything(), linesBefore.filter((line) => !goneSeqs.has(line.seq)), "exactly the old history lines of finished sessions are gone");
    assert.deepEqual(await reads(), asWritten, "standing claims, sessions in view, folds, branch facts and lane rows read the same");
    assert.deepEqual(await log.prune(project, { before: BEFORE, keep: keptSessions(BEFORE) }), { before: BEFORE, applied: false, rows: 0, bytes: 0, kinds: [] }, "nothing left to prune");
  } finally {
    try {
      await log.close();
      await storytree.close();
    } finally {
      await dropTestProjects([project]);
    }
  }
});

test("2.20 · a command-started line of a finished session stays while its command-run is kept, whose command reads back from it; a started line whose run goes too, goes", async () => {
  const project = uniqueProjectName();
  const log = await openActivityLog(testServerUrl());
  try {
    const base = { source: "hook", session: "finished" } as const;
    const write = (at: string, line: Record<string, unknown>): Promise<Line> => log.append(project, { ...base, ...line } as NewLine, { at });
    const first = await write("2026-11-01T00:00:00.000Z", { kind: "session-started" });
    const kept = await write("2026-11-01T00:01:00.000Z", { kind: "command-started", command: "git push origin feat-y", call: "c1" });
    const keptRun = await write("2026-11-01T00:02:00.000Z", { kind: "command-run", command: "git push origin feat-y", call: "c1", branch: "feat-y", folder: "/w1", machine: "m1" });
    const goneStarted = await write("2026-11-01T00:03:00.000Z", { kind: "command-started", command: "pnpm test", call: "c2" });
    const goneRun = await write("2026-11-01T00:04:00.000Z", { kind: "command-run", command: "pnpm test", call: "c2" });

    const last = await write("2026-11-01T00:05:00.000Z", { kind: "session-ended", reason: "done" });
    const merged = await log.append(project, { source: "tool", session: "watcher", kind: "branch-state", of: "feat-y", open: false, how: "merged" } as NewLine, { at: "2026-11-01T00:06:00.000Z" });

    const dry = await log.prune(project, { before: BEFORE, keep: keptSessions(BEFORE) });
    assert.deepEqual(dry.kinds.map(({ kind, rows }) => [kind, rows]), [["command-run", 1], ["command-started", 1]], "only the second call's pair would go");
    await log.prune(project, { before: BEFORE, apply: true, keep: keptSessions(BEFORE) });

    const left = (await log.since(project, 0)).lines;
    assert.deepEqual(left.map((one) => one.seq), [first.seq, kept.seq, keptRun.seq, last.seq, merged.seq], `the kept run and its started line stay, ${goneStarted.seq} and ${goneRun.seq} go`);
    const run = left.find((one) => one.kind === "command-run");
    assert.equal(run?.kind === "command-run" ? run.command : undefined, "git push origin feat-y", "the kept run still reads back with its command");
  } finally {
    try {
      await log.close();
    } finally {
      await dropTestProjects([project]);
    }
  }
});

test("2.20 · `activity prune` says nothing is old enough when no line is, refuses a --keep-days below 1, and on old history a dry run says the lines by kind and deletes none while --apply deletes them", async () => {
  const project = uniqueProjectName();
  const log = await openActivityLog(testServerUrl());
  try {
    await withLibrary(async (library) => {
      const context = { library, log, project, session: "watcher", folder: process.cwd() };
      const run = async (input: { "keep-days"?: number; apply?: boolean }) => {
        const answer = await prune.act(input, context, WORDS);
        assert.ok(answer.data !== undefined, `not refused: ${answer.text}`);
        return { text: answer.text, data: answer.data };
      };
      const now = Date.now();
      const at = (days: number): string => new Date(now - days * DAY).toISOString();
      await log.append(project, { source: "hook", session: "recent", kind: "command-run", command: "ls" }, { at: at(1) });

      const none = await run({});
      assert.match(none.text, /^Activity lines before \S+ \(180 days back\): nothing is old enough to prune\.$/);
      assert.equal(none.data?.rows, 0);

      for (const bad of [0, -3]) {
        await assert.rejects(prune.act({ "keep-days": bad }, context, WORDS), (error: unknown) => error instanceof VerbRefusal && error.misuse && error.message === `--keep-days takes a whole number of days, 1 or more, not ${bad}.`);
      }

      await log.append(project, { source: "hook", session: "old", kind: "command-run", command: "pnpm gate" }, { at: at(40) });
      await log.append(project, { source: "hook", session: "old", kind: "file-edited", files: ["a.ts"] }, { at: at(40) });
      await log.append(project, { source: "hook", session: "old", kind: "session-ended", reason: "done" }, { at: at(40) });
      const before = (await log.since(project, 0)).lines;

      const dry = await run({ "keep-days": 30 });
      assert.match(dry.text, /^Activity lines before \S+ \(30 days back\): a dry run, would delete 2 lines, \d+ B\.\n {2}command-run: 1 lines, \d+ B\n {2}file-edited: 1 lines, \d+ B$/);
      assert.deepEqual([dry.data?.applied, dry.data?.rows], [false, 2]);
      assert.deepEqual((await log.since(project, 0)).lines, before, "a dry run deletes nothing");

      const applied = await run({ "keep-days": 30, apply: true });
      assert.match(applied.text, /: deleted 2 lines, /);
      assert.deepEqual((await log.since(project, 0)).lines.map((one) => one.kind), ["command-run", "session-ended"], "only the old history lines are gone");
    });
  } finally {
    try {
      await log.close();
    } finally {
      await dropTestProjects([project]);
    }
  }
});
