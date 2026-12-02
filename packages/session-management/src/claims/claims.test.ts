// Capability 5 · Claims
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { connect, type Library, type NewLine, type WriteOptions } from "@storytree/library";
import { waitUntil } from "@storytree/test-waits";

import { ACTIVITY_DATABASE, openActivityLog, type ActivityLog, type LockedLog } from "../activity/index.js";
import { lineText, readClaim, readClaims } from "../index.js";
import { claimFrom, claimsFrom, LONGEST_COMMAND_MS, STOPPED_MS } from "../readings.js";
import { runHook } from "../hooks/index.js";
import { countingStore } from "@storytree/project-and-caller/testing/egress";
import { withTempDir, writeMarker } from "@storytree/project-and-caller/testing/folders";
import { approveCheckout, dropTestProjects, testServerDataDir, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { closeOut, readSessions } from "../sessions/index.js";
import { claim, claimAll, claimClearingOwnerWait, claimRefusal, closed, closeRefusal, holdForPull, land, letGo, readAttribution, recordQueueRed, recordRed, recordRerun, release, releaseFor, type ClaimContext, type MergedPull, type MergeWatch } from "./index.js";
import { allMergedPullsThrough, allOpenPullsThrough, boardClaims, queuedPullsThrough, due, endMergedClaims, mergedPullsThrough, projectTempFile, type OpenPull } from "./merges.js";
import { staleClaims } from "./stale-claims.js";
import { NOTICEBOARD_BOARD } from "./board-verbs.js";
import { WORKSPACE_FAMILIES } from "./verbs.js";
import { sessionTools, type ToolCall } from "../tools.js";

interface World {
  log: ActivityLog;
  library: Library;
  project: string;
  emailForm: string;
  passwordReset: string;
  as(session: "A" | "B" | "C" | "D" | "E", options?: { quietMs?: number; log?: ActivityLog; branch?: string }): ClaimContext;
}

async function withWorld(body: (world: World) => Promise<void>): Promise<void> {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    const library = await storytree.openProject(project);
    const story = await library.addStory({ title: "Visitor can sign up" });
    const emailForm = (await library.addCapability({ title: "Email form", story: story.id })).id;
    const passwordReset = (await library.addCapability({ title: "Password reset", story: story.id })).id;
    const harnessOf = { A: "claude-code", B: "codex", C: "claude-code", D: "codex", E: "claude-code" } as const;
    await body({
      log,
      library,
      project,
      emailForm,
      passwordReset,
      as: (session, options = {}) => ({
        log: options.log ?? log,
        library,
        project,
        session,
        harness: harnessOf[session],
        ...(options.quietMs === undefined ? {} : { quietMs: options.quietMs }),
        ...(options.branch === undefined ? {} : { branch: options.branch }),
      }),
    });
  } finally {
    try {
      await log.close();
      await storytree.close();
    } finally {
      await dropTestProjects([project]);
    }
  }
}

test('5.1 session A claims "email form", and the claim shows A and the reason', async () => {
  await withWorld(async ({ log, project, emailForm, as }) => {
    const answer = await claim(as("A"), emailForm, "building the email form");
    assert.equal(answer.ok, true);
    assert.deepEqual(
      (await readClaims(log, project)).map(({ capability, session, label, reason, holder }) => ({ capability, session, label, reason, holder })),
      [{ capability: emailForm, session: "A", label: "Claude Code", reason: "building the email form", holder: "live" }],
    );
  });
});

test("5.2 B's claim on it is refused, naming A, and a claim-refused line records it; once A has been idle past the quiet time, B's claim succeeds", async () => {
  await withWorld(async ({ log, project, emailForm, as }) => {
    const quietMs = 1_000;
    assert.equal((await claim(as("A"), emailForm, "building the email form")).ok, true);

    const refused = await claim(as("B"), emailForm, "I want it too");
    assert.equal(refused.ok, false);
    assert.ok(!refused.ok && refused.refused === "held");
    assert.deepEqual({ session: refused.holder.session, label: refused.holder.label, reason: refused.holder.reason }, {
      session: "A",
      label: "Claude Code",
      reason: "building the email form",
    });
    const refusals = (await log.since(project, 0)).lines.filter((line) => line.kind === "claim-refused");
    assert.deepEqual(refusals.map((line) => ({ session: line.session, capability: line.capability, holder: line.holder, reason: line.reason })),
      [{ session: "B", capability: emailForm, holder: "A", reason: "I want it too" }], "the refusal is recorded as it happens, naming the holder");

    await clockPastLastLine(log, project, quietMs + 300, "A to say nothing for longer than the quiet time");
    const takenOver = await claim(as("B", { quietMs }), emailForm, "A went quiet; taking over");
    assert.ok(takenOver.ok);
    assert.equal(takenOver.takenOverFrom?.session, "A");
    assert.deepEqual(
      (await readClaims(log, project, { quietMs })).map(({ capability, session, reason }) => ({ capability, session, reason })),
      [{ capability: emailForm, session: "B", reason: "A went quiet; taking over" }],
      "B holds it now, and A does not",
    );
  });
});

test("5.35 a refused claim names the increments its holder holds the work for: the one it claimed the work under first, then the rest it holds; none when it holds no increment", async () => {
  await withWorld(async ({ library, emailForm, passwordReset, as }) => {
    const { park } = await arcOf(library);
    const other = await park("welcome email");
    const driving = await park("email form");
    assert.equal((await claim(as("A"), other, "driving the welcome email")).ok, true);
    assert.equal((await claim(as("A"), driving, "driving the email form")).ok, true);
    assert.equal((await claim(as("A"), emailForm, "building the email form")).ok, true);
    assert.equal((await claim(as("C"), passwordReset, "fixing the reset link")).ok, true);

    const refused = await claim(as("B"), emailForm, "I want it too");
    assert.ok(!refused.ok && refused.refused === "held");
    assert.deepEqual(refused.heldFor, [driving, other], "the increment it was claimed under first");
    const unlocked = await claimRefusal(as("B"), emailForm);
    assert.ok(unlocked?.refused === "held");
    assert.deepEqual(unlocked.heldFor, [driving, other], "read without the lock, the same");

    const none = await claim(as("B"), passwordReset, "I want this one");
    assert.ok(!none.ok && none.refused === "held");
    assert.deepEqual(none.heldFor, [], "its holder holds no increment");
  });
});

test("5.38 a refused capability claim's line names the increment the refused session holds it under, the latest it claimed, so the pool can leave that increment out while the holder keeps the capability; none when it holds no increment", async () => {
  await withWorld(async ({ library, log, project, emailForm, passwordReset, as }) => {
    const { park } = await arcOf(library);
    const earlier = await park("welcome email");
    const driving = await park("email form");
    assert.equal((await claim(as("A"), emailForm, "building the email form")).ok, true);
    assert.equal((await claim(as("A"), passwordReset, "fixing the reset link")).ok, true);
    assert.equal((await claim(as("B"), earlier, "driving the welcome email")).ok, true);
    assert.equal((await claim(as("B"), driving, "driving the email form")).ok, true);

    assert.ok(!(await claim(as("B"), emailForm, "I need it for the email form")).ok);
    assert.ok((await claimRefusal(as("B"), passwordReset, "I need it as well"))?.refused === "held");
    assert.ok(!(await claim(as("C"), emailForm, "no increment of mine")).ok);

    const refusals = (await log.since(project, 0)).lines.filter((line) => line.kind === "claim-refused");
    assert.deepEqual(refusals.map((line) => line.kind === "claim-refused" && [line.session, line.capability, line.holder, line.under]),
      [["B", emailForm, "A", driving], ["B", passwordReset, "A", driving], ["C", emailForm, "A", undefined]]);
  });
});

test("5.2, 4.12 verified safe close-out permits takeover despite stale commands; unverified or resumed holders still bind", async () => {
  for (const scenario of ["finished", "compacted", "unsafe", "unknown-runs", "running", "unmerged", "background", "prompted", "restarted", "new-claim", "reclaimed"] as const) {
    await withWorld(async ({ log, project, emailForm, passwordReset, as }) => {
      const own = { session: "A", harness: "codex", source: "hook", machine: "mint", folder: "/work", branch: "main" } as const;
      const append = (line: NewLine) => log.append(project, line);
      assert.ok((await claim({ ...as("A"), ...own, source: "tool" }, emailForm, "building email form")).ok);
      await append({ ...own, kind: "command-started", call: "lost-finish", command: "pnpm test > results.log" });
      await append({ ...own, branch: "fix-login", kind: "file-edited", files: ["a.ts"] });
      if (scenario !== "unmerged") await append({ session: "observer", source: "hook", kind: "branch-state", of: "fix-login", open: false, how: "merged", pr: 3 });
      await append({ ...own, source: "tool", kind: "closed-out", safe: scenario !== "unsafe", why: "finished",
        ...(scenario === "unknown-runs" ? {} : { running: scenario === "running" ? 1 : 0 }) });
      if (scenario === "background") await append({ ...own, kind: "turn-ended", background: 1 });
      if (scenario === "prompted") await append({ ...own, kind: "prompt-submitted" });
      if (scenario === "restarted" || scenario === "compacted") await append({ ...own, kind: "session-started", how: scenario === "compacted" ? "compact" : "resume" });
      if (scenario === "new-claim" || scenario === "reclaimed") {
        assert.ok((await claim(as("A"), scenario === "new-claim" ? passwordReset : emailForm, "continuing work")).ok);
      }
      const finished = scenario === "finished" || scenario === "compacted";
      const options = { quietMs: 60_000 };
      const session = (await readSessions(log, project, { of: ["A"] }))[0]!;
      assert.equal(session.closeOut?.verified === true, finished, `${scenario}: session listing`);
      assert.equal(session.listing, finished ? "hidden" : "listed", scenario);
      const bounded = await readClaims(log, project, options);
      const whole = claimsFrom((await log.since(project, 0)).lines, options);
      assert.equal(bounded.find((one) => one.capability === emailForm)?.holder, finished ? "idle" : "live", `${scenario}: bounded claims`);
      assert.deepEqual(bounded, whole, `${scenario}: board and bounded reader agree`);
      assert.equal((await claimRefusal(as("B", options), emailForm)) === undefined, finished, `${scenario}: workspace preview`);
      const contender = await claim(as("B", options), emailForm, "next writer");
      assert.equal(contender.ok, finished, `${scenario}: atomic admission`);
      if (contender.ok) {
        assert.equal(contender.takenOverFrom?.session, "A", scenario);
        const taken = (await log.since(project, 0)).lines.findLast((line) => line.kind === "claimed");
        assert.ok(taken?.kind === "claimed" && taken.takenBecause === "closed-out", `${scenario}: the takeover says the holder closed out`);
      }
      else {
        assert.ok(contender.refused === "held" && contender.holder.session === "A", scenario);
        assert.ok(contender.holder.binds, scenario);
        if (scenario === "unmerged") assert.match(contender.holder.binds ?? "", /fix-login is unmerged/, scenario);
      }
    });
  }
});

test("5.34 a takeover's claimed line names the holder, when it was last seen and why it no longer bound: idle, gone, its machine restarted, or closed out", async () => {
  await withWorld(async ({ log, project, emailForm, passwordReset, as }) => {
    const quietMs = 1_000;
    assert.ok((await claim(as("A"), emailForm, "building the email form")).ok);
    const lastSeen = await log.append(project, { session: "A", harness: "claude-code", source: "hook", machine: "mint", kind: "prompt-submitted" });
    await clockPastLastLine(log, project, quietMs + 300, "A to say nothing for longer than the quiet time");
    assert.ok((await claim(as("B", { quietMs }), emailForm, "A went quiet; taking over")).ok);
    const idle = (await log.since(project, 0)).lines.findLast((line) => line.kind === "claimed");
    assert.ok(idle?.kind === "claimed");
    assert.deepEqual({ from: idle.takenOverFrom, since: idle.quietSince, because: idle.takenBecause }, { from: "A", since: lastSeen.at, because: "idle" });
    assert.match(lineText(idle), new RegExp(`claimed ${emailForm}, taken over from A after \\d+ s quiet \\(idle\\)  ·`), "the activity log reads who, how long and why");

    assert.ok((await claim(as("C"), passwordReset, "password reset")).ok);
    await log.append(project, { session: "C", harness: "claude-code", source: "hook", machine: "mint", kind: "prompt-submitted" });
    const restarted = { machine: "mint", at: new Date(Date.now() + 60_000) };
    assert.ok((await claim({ ...as("D"), restarted }, passwordReset, "C's machine restarted")).ok);
    const restart = (await log.since(project, 0)).lines.findLast((line) => line.kind === "claimed");
    assert.ok(restart?.kind === "claimed" && restart.takenOverFrom === "C" && restart.takenBecause === "restart");
    assert.match(lineText(restart), /taken over from C after \d+ s quiet \(machine restarted\)/);

    const lines = (await log.since(project, 0)).lines;
    const gone = claimsFrom(lines, { quietMs, now: new Date(Date.parse(lastSeen.at) + LONGEST_COMMAND_MS + 90 * 60_000) })
      .find((one) => one.session === "D");
    assert.equal(gone?.quiet?.because, "gone");
    const later = { ...idle, at: new Date(Date.parse(idle.quietSince ?? "") + 13.5 * 60 * 60_000).toISOString(), takenBecause: "gone" as const };
    assert.match(lineText(later), /taken over from A after 13\.5 h quiet \(gone\)/);
    assert.match(lineText({ ...later, at: new Date(Date.parse(idle.quietSince ?? "") + 42 * 60_000).toISOString(), takenBecause: "closed-out" }), /after 42 min quiet \(closed out\)/);
  });
});

test("5.51 a holder whose heartbeat stopped a minute ago, or whose session ended, reads idle (stopped) and is taken over at once; one still beating, one with no beats, or one that wrote after its beats stopped keeps the quiet-time rule (ADR-1056 D3)", async () => {
  await withWorld(async ({ log, project, emailForm, passwordReset, as }) => {
    assert.ok((await claim(as("A"), emailForm, "building the email form")).ok);
    assert.ok((await claim(as("B"), passwordReset, "password reset")).ok);
    await log.beats.beat(project, "A");
    const beat = (await log.beats.of(project, ["A", "B"])).get("A");
    assert.ok(beat !== undefined && beat.ended === undefined);
    assert.deepEqual([...(await log.beats.of(project, ["A", "B"])).keys()], ["A"], "a session that never beat has none");
    const at = (ms: number) => new Date(Date.parse(beat.at) + ms);
    const holders = async (now: Date) => new Map((await readClaims(log, project, { now })).map((one) => [one.session, one]));

    assert.equal((await holders(at(30_000))).get("A")?.holder, "live");
    const stopped = await holders(at(STOPPED_MS + 5_000));
    assert.deepEqual(stopped.get("A")?.quiet?.because, "stopped");
    assert.equal(stopped.get("B")?.holder, "live", "a holder without beats keeps the idle window");

    await log.append(project, { session: "A", harness: "claude-code", source: "hook", kind: "prompt-submitted" }, { at: at(2 * STOPPED_MS).toISOString() });
    assert.equal((await holders(at(2 * STOPPED_MS + 5_000))).get("A")?.holder, "live");

    await log.beats.beat(project, "B", { ended: true });
    assert.ok((await log.beats.of(project, ["B"])).get("B")?.ended);
    const taken = await claim(as("C"), passwordReset, "B ended; taking over");
    assert.ok(taken.ok && taken.takenOverFrom?.session === "B");
    const line = (await log.since(project, 0)).lines.findLast((one) => one.kind === "claimed");
    assert.ok(line?.kind === "claimed" && line.takenBecause === "stopped");
    assert.match(lineText(line), /\(heartbeat stopped\)/);

    await log.beats.beat(project, "B");
    assert.equal((await log.beats.of(project, ["B"])).get("B")?.ended, undefined);
  });
});

test('5.3 when A reports it landed, the claim ends and a "landed" line is written; a release also ends it', async () => {
  await withWorld(async ({ log, project, emailForm, as }) => {
    assert.equal((await claim(as("A"), emailForm, "building the email form")).ok, true);
    const landed = await land(as("A"), emailForm);
    assert.ok(landed.ok);
    assert.deepEqual({ kind: landed.line.kind, session: landed.line.session }, { kind: "landed", session: "A" });
    assert.ok(landed.line.kind === "landed" && landed.line.capability === emailForm);
    assert.deepEqual(await readClaims(log, project), [], "landing ended the claim");

    assert.equal((await claim(as("A"), emailForm, "one more change")).ok, true);
    assert.deepEqual(await release(as("A"), emailForm), { ok: true });
    assert.deepEqual(await readClaims(log, project), [], "releasing ended it");
  });
});

test("5.26 the session manager ends a quiet session's claim with a release naming the holder and why, in every reading; a live holder's claim, or one the named session does not hold, is refused and nothing is written", async () => {
  await withWorld(async ({ log, project, emailForm, as }) => {
    const quietMs = 1_000;
    assert.equal((await claim(as("A"), emailForm, "building the email form")).ok, true);

    const live = await releaseFor(as("B", { quietMs }), emailForm, "A", "quiet four hours, messaged");
    assert.ok(!live.ok && live.refused === "live" && live.holder?.session === "A", JSON.stringify(live));
    const notHeld = await releaseFor(as("B", { quietMs }), emailForm, "C", "no such holder");
    assert.ok(!notHeld.ok && notHeld.refused === "not-held", JSON.stringify(notHeld));
    assert.deepEqual((await log.since(project, 0)).lines.filter((line) => line.kind === "released"), [], "a refusal writes nothing");

    await clockPastLastLine(log, project, quietMs + 300, "A to say nothing for longer than the quiet time");
    assert.deepEqual(await releaseFor(as("B", { quietMs }), emailForm, "A", "quiet 24 hours after the manager's message"), { ok: true });
    const [line] = (await log.since(project, 0)).lines.filter((one) => one.kind === "released");
    assert.ok(line?.kind === "released");
    assert.deepEqual({ session: line.session, holder: line.holder, reason: line.reason, capability: line.capability },
      { session: "B", holder: "A", reason: "quiet 24 hours after the manager's message", capability: emailForm });
    assert.deepEqual(await readClaims(log, project, { quietMs }), [], "the bounded reading no longer shows A's claim");
    assert.deepEqual(claimsFrom((await log.since(project, 0)).lines, { quietMs }), [], "nor does the fold of the whole log");
  });
});

test("5.4 a claim on a capability the library doesn't have is refused, and when two agents claim at the same instant exactly one wins", async () => {
  await withWorld(async ({ log, project, library, as }) => {
    const missing = await claim(as("A"), "capability_000000000000", "no such thing");
    assert.deepEqual(missing, { ok: false, refused: "unknown-capability", capability: "capability_000000000000" });
    assert.deepEqual((await log.since(project, 0)).lines, [], "nothing written for it");

    const other = await openActivityLog(testServerUrl());
    try {
      const [story] = (await library.projectTree()).stories;
      for (let round = 1; round <= 5; round++) {
        const contested = (await library.addCapability({ title: `Contested ${round}`, story: story!.id })).id;
        const [a, b] = await Promise.all([claim(as("A"), contested, "mine"), claim(as("B", { log: other }), contested, "no, mine")]);
        assert.equal([a, b].filter((answer) => answer.ok).length, 1, `round ${round}: exactly one wins`);
        const [winner, loser] = a.ok ? ["A", b] : ["B", a];
        assert.ok(!loser.ok && loser.refused === "held" && loser.holder.session === winner, `round ${round}: the other is refused naming ${winner}`);
        assert.deepEqual((await readClaims(log, project)).filter((held) => held.capability === contested).map((held) => held.session), [winner]);
      }
    } finally {
      await other.close();
    }
  });
});

test('5.5 an edit made while A holds "email form" counts toward it, and an edit from a session holding nothing counts as unplanned activity', async () => {
  await withWorld(async ({ log, project, emailForm, as }) => {
    const edit = (session: "A" | "B", file: string) =>
      log.append(project, { session, harness: session === "A" ? "claude-code" : "codex", source: "hook", kind: "file-edited", files: [file] });

    await edit("A", "notes.md");
    assert.equal((await claim(as("A"), emailForm, "building the email form")).ok, true);
    await edit("A", "src/signup.ts");
    await log.append(project, { session: "A", harness: "claude-code", source: "hook", kind: "command-run", command: "npm test" });
    await edit("B", "src/other.ts");
    assert.equal((await land(as("A"), emailForm)).ok, true);
    await edit("A", "README.md");

    assert.deepEqual(
      (await readAttribution(log, project)).map(({ line, capability }) => [line.session, line.kind === "file-edited" ? line.files[0] : line.kind, capability]),
      [
        ["A", "notes.md", undefined],
        ["A", "src/signup.ts", emailForm],
        ["A", "command-run", emailForm],
        ["B", "src/other.ts", undefined],
        ["A", "README.md", undefined],
      ],
    );
  });
});

test("5.6 while a command A started is still running, past the quiet time, B's claim on A's capability is refused naming A", async () => {
  await withWorld(async ({ log, project, emailForm, as }) => {
    const quietMs = 1_000;
    assert.equal((await claim(as("A"), emailForm, "building the email form")).ok, true);
    await log.append(project, { session: "A", harness: "claude-code", source: "hook", kind: "command-started", command: "npm run build", call: "call-1" });

    await clockPastLastLine(log, project, quietMs + 300, "the build to run on, longer than the quiet time, with A writing nothing");
    let historyReads = 0;
    const locked = <T>(of: string, work: (locked: LockedLog) => Promise<T>) => log.locked(of, (inside) => work({
      ...inside,
      foldLines: (sessions, since) => { historyReads++; return inside.foldLines(sessions, since); },
    }));
    const counted = new Proxy(log, {
      get(target, key) {
        if (key === "locked") return locked;
        const value = Reflect.get(target, key) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const refused = await claim(as("B", { quietMs, log: counted }), emailForm, "A went quiet; taking over");
    assert.ok(!refused.ok && refused.refused === "held" && refused.holder.session === "A" && refused.holder.holder === "live");
    assert.equal(historyReads, 1, "the holder's lifecycle is read once while the contender holds the lock");
    assert.deepEqual((await readClaims(log, project, { quietMs })).map(({ session, holder }) => ({ session, holder })), [{ session: "A", holder: "live" }]);
  });
});

test("5.6 a command still recorded as running keeps its holder live even once its heartbeat has stopped; past the command's limit the stopped heartbeat frees it (regression: a lane taken over 87 seconds into a command, friction_6bbc3b886ee6, 2026-11-02)", async () => {
  await withWorld(async ({ log, project, emailForm, as }) => {
    assert.ok((await claim(as("A"), emailForm, "building the email form")).ok);
    await log.beats.beat(project, "A");
    const beat = (await log.beats.of(project, ["A"])).get("A")!;
    const at = (ms: number) => new Date(Date.parse(beat.at) + ms);
    await log.append(project, { session: "A", harness: "claude-code", source: "hook", kind: "command-started", command: "pnpm gate", call: "call-1" }, { at: at(-1_000).toISOString() });

    const during = (await readClaims(log, project, { now: at(STOPPED_MS + 30_000) }))[0];
    assert.equal(during?.holder, "live", "its command runs on, though its beats stopped");
    assert.equal(during?.quiet, undefined);
    const after = (await readClaims(log, project, { now: at(11 * 60 * 1000) }))[0];
    assert.equal(after?.quiet?.because, "stopped", "past Claude Code's own limit on the command, nothing keeps it live");

    await log.beats.beat(project, "A", { ended: true });
    const ended = (await log.beats.of(project, ["A"])).get("A")!;
    assert.equal((await readClaims(log, project, { now: new Date(Date.parse(ended.ended!) + 1_000) }))[0]?.quiet?.because, "stopped");
  });
});

test("5.6 a Claude Code command with no finish line keeps its holder live only until Claude Code's own limit on a command (10 minutes, or the limit its line records); past it the holder reads idle (regression: a claim read live for 7 hours, 2026-09-29)", async () => {
  await withWorld(async ({ log, project, emailForm, as }) => {
    const quietMs = 5 * 60 * 1000;
    assert.equal((await claim(as("A"), emailForm, "building the email form")).ok, true);
    const started = await log.append(project, { session: "A", harness: "claude-code", source: "hook", kind: "command-started", command: "gh pr create", call: "call-1" });
    const at = (ms: number) => new Date(Date.parse(started.at) + ms);
    assert.equal((await readClaims(log, project, { quietMs, now: at(9 * 60 * 1000) }))[0]?.holder, "live", "still within Claude Code's limit");
    assert.equal((await readClaims(log, project, { quietMs, now: at(11 * 60 * 1000) }))[0]?.holder, "idle", "Claude Code has ended the command by now");

    const long = await log.append(project, { session: "A", harness: "claude-code", source: "hook", kind: "command-started", command: "npm run e2e", call: "call-2", limitMs: 30 * 60 * 1000 });
    const later = (ms: number) => new Date(Date.parse(long.at) + ms);
    assert.equal((await readClaims(log, project, { quietMs, now: later(20 * 60 * 1000) }))[0]?.holder, "live");
    assert.equal((await readClaims(log, project, { quietMs, now: later(31 * 60 * 1000) }))[0]?.holder, "idle");
  });
});

test("5.66 a turn that ends leaving its gate running in the background keeps its holder's increment claim live past the quiet time, until a later turn ends with nothing left running (regression: a pool lane took over a laptop session's increment 31 minutes into its backgrounded gate and landed it as PR #401, friction_6938ff3fb0ab, 2026-11-04)", async () => {
  await withWorld(async ({ library, log, project, as }) => {
    const { park } = await arcOf(library);
    const increment = await park("windowsHide on the library's git reads");
    const quietMs = 30 * 60 * 1000;
    assert.ok((await claim(as("A"), increment, "windowsHide on the library's git reads")).ok);
    const own = { session: "A", harness: "claude-code", source: "hook", machine: "laptop" } as const;
    const started = await log.append(project, { ...own, kind: "command-started", command: "pnpm gate", call: "gate" });
    const at = (ms: number) => new Date(Date.parse(started.at) + ms).toISOString();
    await log.append(project, { ...own, kind: "command-run", command: "pnpm gate", call: "gate" }, { at: at(1_000) });
    await log.append(project, { ...own, kind: "turn-ended", background: 1 }, { at: at(8 * 60 * 1000) });
    const reading = async (ms: number) => {
      const options = { quietMs, now: new Date(at(ms)) };
      const bounded = (await readClaims(log, project, options)).find((one) => one.increment === increment);
      const whole = claimsFrom((await log.since(project, 0)).lines, options).find((one) => one.increment === increment);
      assert.deepEqual(bounded, whole, "the board and the bounded reader agree");
      return bounded;
    };

    const waiting = await reading(39 * 60 * 1000);
    assert.equal(waiting?.holder, "live", "the gate still waits on the heavy-run lock, so the pool must pass the increment by");
    assert.match(waiting?.binds ?? "", /background/);

    await log.append(project, { ...own, kind: "prompt-submitted" }, { at: at(60 * 60 * 1000) });
    await log.append(project, { ...own, kind: "turn-ended", background: 0 }, { at: at(61 * 60 * 1000) });
    assert.equal((await reading(80 * 60 * 1000))?.holder, "live", "within the quiet time of its last line");
    assert.equal((await reading(92 * 60 * 1000))?.holder, "idle", "quiet for longer than the quiet time, with nothing running");
  });
});

test("5.66 a background task a turn left running keeps its holder live only as long as a command may run, and never past a fresh start of its session", async () => {
  for (const after of ["limit", "session-started"] as const) {
    await withWorld(async ({ log, project, emailForm, as }) => {
      const quietMs = 30 * 60 * 1000;
      assert.ok((await claim(as("A"), emailForm, "building the email form")).ok);
      const own = { session: "A", harness: "claude-code", source: "hook", machine: "laptop" } as const;
      const ended = await log.append(project, { ...own, kind: "turn-ended", background: 1 });
      const at = (ms: number) => new Date(Date.parse(ended.at) + ms);
      if (after === "session-started") await log.append(project, { ...own, kind: "session-started", how: "resume" }, { at: at(1_000).toISOString() });
      const holder = (ms: number) => readClaims(log, project, { quietMs, now: at(ms) }).then((claims) => claims[0]?.holder);
      if (after === "limit") {
        assert.equal(await holder(LONGEST_COMMAND_MS - 60_000), "live", "within the longest a command may run");
        assert.equal(await holder(LONGEST_COMMAND_MS + 60_000), "idle", "past it, the task is taken to have died with its window");
      } else assert.equal(await holder(31 * 60 * 1000), "idle", `${after}: the session's background tasks went with it`);
    });
  }
});

test("4.41 a session whose process stopped (its end line, or a print-mode turn's end saying it exits) reads idle at once and keeps its claims: another session's claim takes one over at once, and a resumed turn finds the rest its own and live again; the stopped reading wins over a later exit line and a background task (ADR-1311 D1)", async () => {
  await withWorld(async ({ log, project, emailForm, passwordReset, as }) => {
    const quietMs = 30 * 60 * 1000;
    const reading = async (now: Date) => {
      const bounded = await readClaims(log, project, { quietMs, now });
      assert.deepEqual(bounded, claimsFrom((await log.since(project, 0)).lines, { quietMs, now }), "the board and the bounded reader agree");
      return bounded.map(({ capability, session, holder, quiet }) => ({ capability, session, holder, because: quiet?.because }));
    };
    const own = { session: "A", harness: "claude-code", source: "hook" } as const;
    assert.ok((await claim(as("A"), emailForm, "building the email form")).ok);
    assert.ok((await claim(as("A"), passwordReset, "and the reset")).ok);
    await log.append(project, { ...own, kind: "prompt-submitted" });
    await log.append(project, { ...own, kind: "turn-ended", background: 1 });
    const ended = await log.append(project, { ...own, kind: "session-ended", reason: "other" });
    await log.append(project, { ...own, source: "tool", kind: "turn-ended", background: 0, exits: true });
    const soon = new Date(Date.parse(ended.at) + 1_000);
    assert.deepEqual(await reading(soon), [
      { capability: emailForm, session: "A", holder: "idle", because: "stopped" },
      { capability: passwordReset, session: "A", holder: "idle", because: "stopped" },
    ], "its claims stand, idle at once, though its turn left a task in the background");

    const taken = await claim(as("B"), emailForm, "taking up the email form");
    assert.ok(taken.ok && taken.takenOverFrom?.session === "A", "another session takes it over at once");
    await log.append(project, { ...own, kind: "session-started", how: "resume" });
    assert.deepEqual((await reading(new Date(Date.now() + 1_000))).map(({ capability, session, holder }) => [capability, session, holder]),
      [[passwordReset, "A", "live"], [emailForm, "B", "live"]], "the resumed turn finds what nobody took its own and live again");

    const printed = { session: "B", harness: "codex", source: "hook" } as const;
    await log.append(project, { ...printed, kind: "prompt-submitted" });
    const exited = await log.append(project, { ...printed, kind: "turn-ended", background: 0, exits: true });
    assert.deepEqual((await reading(new Date(Date.parse(exited.at) + 1_000))).find(({ capability }) => capability === emailForm),
      { capability: emailForm, session: "B", holder: "idle", because: "stopped" });
    await log.append(project, { ...printed, kind: "prompt-submitted" });
    assert.equal((await reading(new Date(Date.now() + 1_000))).find(({ capability }) => capability === emailForm)?.holder, "live", "its next prompt takes them up again");
  });
});

test("5.17 a holder last seen on this machine before it restarted is taken over at once; one seen since, or on another machine, stays protected (regression: a resuming lane waited 30 minutes behind its dead predecessor, 2026-10-01)", async () => {
  await withWorld(async ({ log, project, emailForm, passwordReset, as }) => {
    const mint = await openActivityLog(testServerUrl(), { machine: "mint" });
    try {
      assert.equal((await claim(as("A", { log: mint }), emailForm, "building the email form")).ok, true);
      const restarted = { machine: "mint", at: new Date(Date.now() + 1_000) };
      const elsewhere = { machine: "laptop", at: restarted.at };
      const before = { machine: "mint", at: new Date(Date.now() - 60_000) };

      for (const [why, restart] of [["another machine restarted", elsewhere], ["A was seen since the restart", before]] as const) {
        const refused = await claim({ ...as("B"), restarted: restart }, emailForm, "resuming A's work");
        assert.ok(!refused.ok && refused.refused === "held", why);
      }

      assert.equal((await readClaims(log, project, { restarted }))[0]?.holder, "idle", "the board reads A's claim as free");
      const resumed = await claim({ ...as("B"), restarted }, emailForm, "resuming A's work");
      assert.ok(resumed.ok);
      assert.equal(resumed.takenOverFrom?.session, "A");
      assert.deepEqual((await readClaims(log, project)).map(({ session }) => session), ["B"]);

      assert.equal((await claim(as("A", { log: mint }), passwordReset, "a live A on mint")).ok, true);
      assert.ok(!(await claim({ ...as("B"), restarted: before }, passwordReset, "not dead")).ok);
    } finally {
      await mint.close();
    }
  });
});

test("5.10 a claim taken on branch feature/signup ends with a merged line once GitHub shows a pull request from that branch merged after the claim was taken, found at the next tool call or hook line; one merged before the claim, or still open, ends nothing", async () => {
  await withWorld(async ({ log, project, emailForm, passwordReset, as }) => {
    await withTempDir(async (folder) => {
      writeMarker(folder, `${JSON.stringify({ project })}
`);
      await approveCheckout(folder, project);
      const pulls = new Map<string, MergedPull[]>();
      const merges: MergeWatch = { mergedPulls: async (_folder, branch) => pulls.get(branch) ?? [], everyMs: 0 };
      const held = async () => (await readClaims(log, project)).map(({ capability, session }) => [capability, session]);

      pulls.set("feature/signup", [{ number: 6, mergedAt: new Date(Date.now() - 3_600_000).toISOString() }]);
      assert.equal((await claim(as("A", { branch: "feature/signup" }), emailForm, "building the email form")).ok, true);
      assert.equal((await claim(as("B", { branch: "feature/reset" }), passwordReset, "building the reset")).ok, true);
      await clockPastLastLine(log, project, 20, "the clock to pass the claims, so a merge now comes after them");

      const toolCall = () => endMergedClaims({ log, project, folder, session: "C", harness: "claude-code", source: "tool" }, merges);
      await toolCall();
      assert.deepEqual(await held(), [[emailForm, "A"], [passwordReset, "B"]], "a merge from before the claim, and an open pull request, end nothing");

      pulls.set("feature/signup", [...pulls.get("feature/signup")!, { number: 7, mergedAt: new Date().toISOString() }]);
      await toolCall();
      assert.deepEqual(await held(), [[passwordReset, "B"]], "the merge ended A's claim, at the next tool call");
      const merged = (await log.since(project, 0)).lines.filter((line) => line.kind === "merged");
      assert.deepEqual(
        merged.map((line) => line.kind === "merged" && { capability: line.capability, holder: line.holder, branch: line.branch, pr: line.pr, session: line.session }),
        [{ capability: emailForm, holder: "A", branch: "feature/signup", pr: 7, session: "C" }],
      );

      pulls.set("feature/reset", [{ number: 8, mergedAt: new Date().toISOString() }]);
      const edit = JSON.parse(readFileSync(new URL("../hooks/fixtures/claude-code/post-tool-use-write.json", import.meta.url), "utf8")) as Record<string, unknown>;
      await runHook({ argv: ["claude-code"], input: JSON.stringify({ ...edit, cwd: folder, session_id: "D" }), merges, locate: { dataDir: testServerDataDir() } });
      assert.deepEqual(await held(), [], "the merge ended B's claim, at the next hook line");
    });
  });
});

test("5.75 · a claim on increment B, or a capability under it, taken on increment A's branch records no branch, so A's merge ends A's claims with merged lines and B's stand; a claim under A on that branch records it", async () => {
  await withWorld(async ({ log, library, project, emailForm, passwordReset, as }) => {
    const { park } = await arcOf(library);
    const a = await park("email form", [emailForm]);
    const b = await park("password reset", [passwordReset]);
    const branch = "claude/increment-a-111111";
    const onA = as("A", { branch });
    assert.ok((await claim(onA, a, "driving the email form")).ok);
    assert.ok((await claim(onA, emailForm, "building the email form")).ok);
    assert.ok((await claim(onA, b, "driving the password reset")).ok);
    assert.ok((await claim(onA, passwordReset, "building the password reset")).ok);
    const branches = async () => new Map((await readClaims(log, project)).map(({ increment, capability, branch }) => [increment ?? capability, branch]));
    assert.deepEqual(await branches(), new Map([[a, branch], [emailForm, branch], [b, undefined], [passwordReset, undefined]]),
      "A and the capability under it are on A's branch; B and its capability record none");

    await clockPastLastLine(log, project, 20, "the clock to pass the claims, so a merge now comes after them");
    const merges: MergeWatch = { mergedPulls: async (_folder, asked) => (asked === branch ? [{ number: 12, mergedAt: new Date().toISOString() }] : []), everyMs: 0 };
    await endMergedClaims({ log, project, folder: "/work/site", session: "C", source: "tool" }, merges);
    assert.deepEqual(new Set((await readClaims(log, project)).map(({ increment, capability }) => increment ?? capability)), new Set([b, passwordReset]), "B's claims stand");
    const merged = (await log.since(project, 0)).lines.filter((line) => line.kind === "merged");
    assert.deepEqual(new Set(merged.map((line) => line.kind === "merged" && (line.increment ?? line.capability))), new Set([a, emailForm]), "A's claims ended merged");
  });
});

test("5.75 · after A's claim is held for its pull request, the session still on A's branch claims increment B with no branch, and the pull request's merge ends A's held claim while B's stands", async () => {
  await withWorld(async ({ log, library, project, emailForm, passwordReset, as }) => {
    const { park } = await arcOf(library);
    const a = await park("email form", [emailForm]);
    const b = await park("password reset", [passwordReset]);
    const branch = "claude/increment-a-111111";
    assert.ok((await claim(as("A", { branch }), a, "driving the email form")).ok);
    await holdForPull(as("C"), "A", 12, branch);
    assert.ok((await claim(as("A", { branch }), b, "driving the password reset")).ok);
    assert.deepEqual(new Map((await readClaims(log, project)).map(({ increment, session, branch }) => [increment, [session, branch]])),
      new Map([[a, ["pull-request-12", branch]], [b, ["A", undefined]]]), "B's claim records no branch");

    await clockPastLastLine(log, project, 20, "the clock to pass the claims, so a merge now comes after them");
    const merges: MergeWatch = { mergedPulls: async (_folder, asked) => (asked === branch ? [{ number: 12, mergedAt: new Date().toISOString() }] : []), everyMs: 0 };
    await endMergedClaims({ log, project, folder: "/work/site", session: "C", source: "tool" }, merges);
    assert.deepEqual((await readClaims(log, project)).map(({ increment, session }) => [increment, session]), [[b, "A"]], "the merge ended A's held claim, and B's stands");
  });
});

test("5.76 a capability claim is refused, naming the holder, while another session holds its parent or any capability inside it, at any depth, directly or through a claimed increment that lists it; siblings under one parent do not block each other", async () => {
  await withWorld(async ({ library, emailForm, as }) => {
    const [story] = (await library.projectTree()).stories;
    const behind = { levels: ["packages/signup/src/email-form"] };
    const confirm = (await library.addCapability({ title: "Confirmation link", story: story!.id, parent: emailForm }, behind)).id;
    const expiry = (await library.addCapability({ title: "Link expiry", story: story!.id, parent: confirm }, { levels: ["packages/signup/src/email-form/confirm"] })).id;
    const hints = (await library.addCapability({ title: "Typo hints", story: story!.id, parent: emailForm }, behind)).id;
    const holderSeen = async (id: string): Promise<string | undefined> => {
      const answer = await claim(as("B"), id, "I need it");
      return answer.ok ? undefined : answer.refused === "held" ? answer.holder.session : answer.refused;
    };

    assert.ok((await claim(as("A"), expiry, "expiring the link")).ok);
    assert.deepEqual([await holderSeen(confirm), await holderSeen(emailForm)], ["A", "A"], "a grandchild held refuses its parent and its grandparent");
    assert.equal(await holderSeen(hints), undefined, "a sibling of its parent is claimed");
    await release(as("B"), hints);
    await release(as("A"), expiry);

    assert.ok((await claim(as("A"), emailForm, "the whole form")).ok);
    assert.deepEqual([await holderSeen(expiry), await holderSeen(confirm), await holderSeen(hints)], ["A", "A", "A"], "a parent held refuses every capability inside it");
    await release(as("A"), emailForm);

    assert.ok((await claim(as("A"), confirm, "the confirmation link")).ok);
    assert.equal(await holderSeen(hints), undefined, "siblings under one parent do not block each other");
    await release(as("B"), hints);
    await release(as("A"), confirm);

    const { park } = await arcOf(library);
    const driving = await park("confirmation link", [confirm]);
    assert.ok((await claim(as("A"), driving, "driving the confirmation link")).ok);
    assert.deepEqual([await holderSeen(emailForm), await holderSeen(expiry)], ["A", "A"], "held through a claimed increment that lists it, its parent and what is inside it are refused");
    assert.equal(await holderSeen(hints), undefined, "and its sibling is claimed");
  });
});

test("5.37 when a claim on an increment ends because its branch's pull request merged, that increment's pending plan changes are applied first, marked with the pull request and written by the session that saw the merge", async () => {
  await withWorld(async ({ log, library, project, emailForm, as }) => {
    const arc = await library.createArc({ title: "Sign-up", intent: "Ship sign-up", endState: "Visitors can sign up" });
    const increment = await library.addIncrement({ arc: arc.id, title: "Address form", objective: "Rename it", body: "Rename the email form." });
    assert.equal((await claim(as("A", { branch: "feature/signup" }), increment.id, "renaming the form")).ok, true);
    await library.pendChange(increment.id, { record: emailForm, fields: { title: "Address form" } });

    const mergedAt = new Date(Date.now() + 60_000).toISOString();
    const merges: MergeWatch = { mergedPulls: async (_folder, branch) => (branch === "feature/signup" ? [{ number: 7, mergedAt }] : []), everyMs: 0 };
    let applied: readonly string[] | undefined;
    const reach = async () => ({
      applyPending: async (id: string, pr?: string, options?: WriteOptions) => {
        assert.deepEqual((await readClaims(log, project)).map(({ increment }) => increment), [increment.id], "applied before the claim ends");
        const done = await library.applyPending(id, pr, options);
        applied = done?.applied;
        return done;
      },
    });
    await endMergedClaims({ log, project, folder: "/work/site", session: "C", source: "tool", library: reach }, merges);

    assert.deepEqual(applied, [emailForm]);
    assert.equal(((await library.get(emailForm))?.fields as { title?: string } | undefined)?.title, "Address form");
    const [entry] = await library.history({ id: emailForm, newest: 1 });
    assert.equal(entry?.reason, `applied at the merge of PR #7 (${increment.id})`);
    assert.equal(entry?.actor, "session:C", "the history names who applied it");
    assert.deepEqual(await readClaims(log, project), [], "and then the claim ended");
  });
});

test("5.37 the noticeboard, which the box's runner and watcher read from the main checkout, applies a merged increment's pending plan changes before it ends the claim (regression: PR #426's change left unapplied, 2026-11-04)", { skip: process.platform === "win32" && "platform:posix: a stand-in gh on PATH must be an .exe on Windows" }, async () => {
  await withWorld(async ({ log, library, project, emailForm, as }) => {
    await withTempDir(async (dir) => {
      const { park } = await arcOf(library);
      const work = await park("email form", [emailForm]);
      assert.ok((await claim(as("A", { branch: "feature/signup" }), work, "driving the email form")).ok);
      await library.pendChange(work, { record: emailForm, fields: { title: "Address form" } });
      await holdForPull(as("C"), "A", 12, "feature/signup");
      const bin = path.join(dir, "bin");
      mkdirSync(bin);
      const pulls = JSON.stringify([{ number: 12, mergedAt: new Date(Date.now() + 60_000).toISOString(), isCrossRepository: false }]);
      writeFileSync(path.join(bin, "gh"), `#!${process.execPath}\nconsole.log(${JSON.stringify(pulls)});\n`, { mode: 0o755 });
      const was = process.env.PATH;
      process.env.PATH = `${bin}${path.delimiter}${was ?? ""}`;
      try {
        await NOTICEBOARD_BOARD.act({}, { ...as("C"), session: "person:owner", folder: dir } as never, { door: "command", say: (step) => step.command ?? step.tool! });
      } finally {
        process.env.PATH = was;
      }
      assert.deepEqual(await readClaims(log, project), [], "the board saw the merge and ended the claims");
      assert.equal(((await library.get(emailForm))?.fields as { title?: string } | undefined)?.title, "Address form", "after applying the change");
      const [entry] = await library.history({ id: emailForm, newest: 1 });
      assert.equal(entry?.reason, `applied at the merge of PR #12 (${work})`);
    });
  });
});

test("5.10 the board asks GitHub itself before it shows claims, even in a minute a hook has already asked: a claim whose branch merged is not shown (regression: a merged branch's claim stood for 7 hours, 2026-09-29)", async () => {
  await withWorld(async ({ log, project, emailForm, as }) => {
    assert.equal((await claim(as("A", { branch: "feature/signup" }), emailForm, "building the email form")).ok, true);
    let locks = 0;
    const counted = new Proxy(log, {
      get(target, key) {
        if (key === "locked") return (of: string, work: (locked: LockedLog) => Promise<unknown>) => { locks++; return log.locked(of, work); };
        const value = Reflect.get(target, key) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const context = { log: counted, project, folder: "/work/site", session: "person:owner", source: "tool" as const };
    const unmerged = await boardClaims(context, { mergedPulls: async () => [] });
    assert.deepEqual(unmerged.map((claim) => claim.session), ["A"]);
    assert.equal(locks, 0, "with no merge to reconcile, displaying claims does not queue behind writers (concurrent scan waits, 2026-10-02)");
    await clockPastLastLine(log, project, 20, "the clock to pass A's claim, so a merge now comes after it");
    const merges: MergeWatch = { mergedPulls: async (_folder, branch) => (branch === "feature/signup" ? [{ number: 7, mergedAt: new Date().toISOString() }] : []) };
    due(project, 60_000);
    const shown = await boardClaims(context, merges);
    assert.deepEqual(shown, [], "the merge ended the claim");
    assert.equal(locks, 1, "a merge still rechecks the current holder under the project lock");
    assert.deepEqual(await readClaims(log, project), [], "and a merged line says so for every reader");
  });
});

test("5.10 asking gh for merged pull requests answers when gh exits, even while a process it started still holds its output (regression: gh's tzutil, 2026-09-28)", { timeout: 30_000 }, async (t) => {
  await withTempDir(async (folder) => {
    const gh = path.join(folder, "gh.mjs");
    const pidFile = path.join(folder, "descendant.pid");
    const merged = [{ number: 9, mergedAt: "2026-09-28T00:00:00Z", isCrossRepository: false }];
    writeFileSync(gh, `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { stdio: "inherit", detached: true, cwd: tmpdir() });
writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
process.stdout.write(${JSON.stringify(JSON.stringify(merged))}, () => process.exit(0));
`);

    const started = Date.now();
    try {
      const result = await mergedPullsThrough(process.execPath, [gh])(folder, "feature/signup & more");
      const elapsed = Date.now() - started;
      t.diagnostic(`gh merge query returned in ${elapsed} ms`);
      assert.deepEqual(result, [{ number: 9, mergedAt: "2026-09-28T00:00:00Z" }], `gh must return its merged result while output is held (query took ${elapsed} ms)`);
      const pid = Number(readFileSync(pidFile, "utf8"));
      assert.doesNotThrow(() => process.kill(pid, 0), "the descendant still holds gh's output when the answer arrives");
    } finally {
      try { process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL"); } catch { }
    }
  });
});

function fakeGh(folder: string, name: string, answers: Record<string, unknown>): string {
  const gh = path.join(folder, `${name}.mjs`);
  writeFileSync(gh, `const answers = ${JSON.stringify(answers)};
const after = process.argv.find((arg) => arg.startsWith("after="))?.slice(6) ?? "";
process.stdout.write(JSON.stringify(answers[after]));
`);
  return gh;
}

test("5.25 the open pull requests a workspace is refused beside are only this repository's, read page by page: a fork's on a branch named for the work is left out, and one GitHub does not say the head of, or an unfinished page, leaves the read incomplete", async () => {
  await withTempDir(async (folder) => {
    const node = (number: number, headRefName: string, from: string | null, cross: unknown = from !== "acme/app") =>
      ({ number, headRefName, isDraft: false, isInMergeQueue: false, ...(cross === null ? {} : { isCrossRepository: cross }), headRepository: from === null ? null : { nameWithOwner: from } });
    const page = (nodes: unknown[], next?: string) => ({ data: { repository: { nameWithOwner: "acme/app", pullRequests: { pageInfo: { hasNextPage: next !== undefined, endCursor: next ?? null }, nodes } } } });
    const read = (name: string, answers: Record<string, unknown>) => allOpenPullsThrough(process.execPath, [fakeGh(folder, name, answers)])(folder);

    const pulls = await read("paged", {
      "": page([node(800, "codex/increment-x-a1b2c3", "mallory/app"), node(801, "codex/increment-y-b2c3d4", null), node(716, "claude/increment-z-d4e5f6", "acme/app")], "c1"),
      c1: page([node(717, "codex/increment-x-a1b2c3", "acme/app")]),
    });
    assert.deepEqual(pulls && [...pulls].map(([branch, pull]) => [branch, pull.number]), [["claude/increment-z-d4e5f6", 716], ["codex/increment-x-a1b2c3", 717]],
      "the fork's pull requests are left out before the branch is taken, and the second page is read");

    assert.equal(await read("unsaid", { "": page([node(716, "claude/increment-z-d4e5f6", "acme/app", null)]) }), undefined, "no isCrossRepository: incomplete, never this repository's");
    assert.equal(await read("headless", { "": page([node(716, "claude/increment-z-d4e5f6", null, false)]) }), undefined, "no head repository: incomplete");
    const queued = (name: string, nodes: unknown[]) => queuedPullsThrough(process.execPath, [fakeGh(folder, name, { "": page(nodes.map((one) => ({ ...(one as object), isInMergeQueue: true }))) })])(folder, "codex/increment-x-a1b2c3");
    assert.deepEqual(await queued("queued", [node(800, "codex/increment-x-a1b2c3", "mallory/app"), node(717, "codex/increment-x-a1b2c3", "acme/app")]), [717], "a fork's queued pull request does not hold the branch");
    assert.deepEqual(await queued("queued-unsaid", [node(717, "codex/increment-x-a1b2c3", "acme/app", null)]), []);
    assert.equal(await read("unfinished", { "": { data: { repository: { nameWithOwner: "acme/app", pullRequests: { pageInfo: { hasNextPage: true, endCursor: null }, nodes: [] } } } } }), undefined, "a next page it cannot ask for");
  });
});

test("5.10 a fork's merged pull request from a claim's branch ends nothing: merged reads keep only this repository's, and one GitHub does not say the head of means no merge seen", async () => {
  await withTempDir(async (folder) => {
    const mergedAt = "2026-10-01T00:00:00Z";
    const ours = { number: 10, mergedAt, headRefName: "feature/signup", isCrossRepository: false };
    const fork = { number: 9, mergedAt, headRefName: "feature/signup", isCrossRepository: true };
    const unsaid = { number: 11, mergedAt, headRefName: "feature/signup" };

    assert.deepEqual(await mergedPullsThrough(process.execPath, [fakeGh(folder, "one", { "": [fork, ours] })])(folder, "feature/signup"), [{ number: 10, mergedAt }]);
    assert.deepEqual(await mergedPullsThrough(process.execPath, [fakeGh(folder, "one-unsaid", { "": [ours, unsaid] })])(folder, "feature/signup"), []);
    assert.deepEqual([...await allMergedPullsThrough(process.execPath, [fakeGh(folder, "all", { "": [fork, ours] })])(folder)], [["feature/signup", [{ number: 10, mergedAt }]]]);
    assert.deepEqual([...await allMergedPullsThrough(process.execPath, [fakeGh(folder, "all-unsaid", { "": [ours, unsaid] })])(folder)], []);
  });
});

async function arcOf(library: Library, title = "Launch sign-up") {
  const [story] = (await library.projectTree()).stories;
  const arc = await library.createArc({ title, intent: "Ship sign-up", endState: "Visitors sign up", stories: [story!.id] });
  return {
    arc: arc.id,
    park: async (name: string, capabilities: string[] = []) =>
      (await library.addIncrement({ arc: arc.id, title: name, objective: `Build ${name}`, body: `${name}, red then green`, capabilities })).id,
  };
}

async function statusOf(library: Library, arc: string, id: string): Promise<string | undefined> {
  return (await library.arcView(arc))?.increments.find((increment) => increment.id === id)?.fields.status;
}

test("5.11 the public readings list current capability and increment claims and find the holder of one unit", async () => {
  await withWorld(async ({ log, project, library, emailForm, as }) => {
    const { park } = await arcOf(library);
    const increment = await park("email form", [emailForm]);
    await claim(as("A"), emailForm, "building the form");
    await claim(as("B"), increment, "driving the increment");
    const { lines } = await log.since(project, 0);
    const options = { now: new Date(Date.parse(lines.at(-1)!.at) + 31 * 60_000) };
    const claims = await readClaims(log, project, options);
    assert.deepEqual(claims, claimsFrom(lines, options), "terminal and board share the reading");
    assert.deepEqual(claims.map(({ capability, increment, session, harness, label, reason, holder }) =>
      [capability ?? increment, session, harness, label, reason, holder]), [
      [emailForm, "A", "claude-code", "Claude Code", "building the form", "idle"],
      [increment, "B", "codex", "Codex", "driving the increment", "idle"],
    ]);
    for (const id of [emailForm, increment]) {
      assert.deepEqual(await readClaim(log, project, id, options), claims.find((held) => (held.capability ?? held.increment) === id));
      assert.deepEqual(claimFrom(lines, id, options), await readClaim(log, project, id, options));
    }
    assert.equal((await readClaim(log, project, increment))?.holder, "live");
    await release(as("B"), increment);
    assert.equal(await readClaim(log, project, increment), undefined, "released work has no holder");
    assert.equal(await readClaim(log, `${project}-other`, emailForm), undefined, "another project has no holder");
  });
});

test("5.27 closing or releasing an increment ends every capability claim taken while it was held, whoever closes it and whatever the disposition, in every reading; one claimed before it stands (ADR-0944 D5, ADR-0949 D4)", async () => {
  await withWorld(async ({ log, project, library, emailForm, passwordReset, as }) => {
    const { park } = await arcOf(library);
    const increment = await park("email form");
    assert.equal((await claim(as("A"), passwordReset, "fixing the reset link")).ok, true);
    assert.equal((await claim(as("A"), increment, "driving the email form")).ok, true);
    assert.equal((await claim(as("A"), emailForm, "building the email form")).ok, true);
    await closed(as("A"), increment, "landed");
    await log.append(project, { session: "A", harness: "claude-code", source: "hook", kind: "file-edited", files: ["src/reset.ts"] });

    const { lines } = await log.since(project, 0);
    const claims = await readClaims(log, project);
    assert.deepEqual(claims.map(({ capability, increment: on, session }) => [capability ?? on, session]), [[passwordReset, "A"]]);
    assert.deepEqual(claimsFrom(lines), claims, "the whole log and the standing claims agree");
    assert.equal((await readAttribution(log, project)).at(-1)?.capability, passwordReset, "edits after the close count toward what A still holds");

    const other = await park("welcome email");
    assert.equal((await claim(as("B"), other, "driving the welcome email")).ok, true);
    assert.equal((await claim(as("B"), emailForm, "building the email form")).ok, true, "the closed increment's capability is free");
    await closed(as("A"), other, "withdrawn");
    assert.equal(await readClaim(log, project, emailForm), undefined, "another session's close of B's increment ends B's claims under it too");

    const third = await park("password reset");
    assert.equal((await claim(as("B"), third, "driving the reset")).ok, true);
    assert.equal((await claim(as("B"), emailForm, "building the email form")).ok, true);
    assert.equal((await release(as("B"), third)).ok, true);
    const after = await readClaims(log, project);
    assert.deepEqual(after.map(({ capability, increment: on, session }) => [capability ?? on, session]), [[passwordReset, "A"]], "releasing the increment ends the claims under it");
    assert.deepEqual(claimsFrom((await log.since(project, 0)).lines), after, "the whole log and the standing claims agree");
  });
});

test("5.7 session A claims a proposed increment, which the claim shows while the library shows it active, and B's claim on it is refused naming A; a ready one starts the same way, an active one is not started again, and a closed one is refused", async () => {
  await withWorld(async ({ log, project, library, as }) => {
    const { arc, park } = await arcOf(library);
    const proposed = await park("email form");
    const answer = await claim(as("A"), proposed, "driving the email form");
    assert.equal(answer.ok, true);
    assert.deepEqual(
      (await readClaims(log, project)).map(({ increment, session, label, reason, holder }) => ({ increment, session, label, reason, holder })),
      [{ increment: proposed, session: "A", label: "Claude Code", reason: "driving the email form", holder: "live" }],
    );
    assert.equal(await statusOf(library, arc, proposed), "active", "claiming it started it");

    const refused = await claim(as("B"), proposed, "I want it too");
    assert.ok(!refused.ok && refused.refused === "held" && refused.holder.session === "A");

    const active = await park("welcome email");
    await library.advanceIncrement(active, "active");
    assert.equal((await claim(as("B"), active, "picking it up")).ok, true, "an active one is claimed, not started again");
    assert.equal(await statusOf(library, arc, active), "active");

    const closed = await park("old form");
    await library.closeIncrement(closed, { pr: "#3", disposition: "landed" });
    const lines = (await log.since(project, 0)).lines.length;
    assert.deepEqual(await claim(as("A"), closed, "one more go"), { ok: false, refused: "closed", increment: closed });
    assert.equal((await log.since(project, 0)).lines.length, lines, "nothing written for it");
  });
});

test("5.29 releasing an active increment without closing it, by release, the session manager's release or close-out, returns it to proposal; a capability or a closed increment is untouched", async () => {
  await withWorld(async ({ log, project, library, emailForm, as }) => {
    const { arc, park } = await arcOf(library);
    const released = await park("email form");
    assert.equal((await claim(as("A"), emailForm, "building the email form")).ok, true);
    assert.equal((await claim(as("A"), released, "driving the email form")).ok, true);
    assert.deepEqual(await release(as("A"), released), { ok: true, returned: true });
    assert.equal(await statusOf(library, arc, released), "proposal", "released, nobody holds it: a proposal again");
    assert.ok(((await library.get(released))?.fields as { parked?: string } | undefined)?.parked, "it keeps the day it was parked");
    assert.deepEqual(await release(as("A"), emailForm), { ok: true }, "a capability is released as before");

    const quiet = await park("welcome email");
    assert.equal((await claim(as("A"), quiet, "driving the welcome email")).ok, true);
    await clockPastLastLine(log, project, 5, "A to be quiet for longer than 1 ms");
    assert.deepEqual(await releaseFor(as("B", { quietMs: 1 }), quiet, "A", "quiet, messaged"), { ok: true, returned: true });
    assert.equal(await statusOf(library, arc, quiet), "proposal", "the session manager's release returns it too");

    const left = await park("password reset");
    const finished = await park("old form");
    assert.equal((await claim(as("A"), left, "driving the reset")).ok, true);
    assert.equal((await claim(as("A"), finished, "finishing the old form")).ok, true);
    await library.closeIncrement(finished, { pr: "#3", disposition: "landed" });
    await withTempDir(async (home) => {
      const { released: ended } = await closeOut(as("A"), { safe: false, why: "handing off" }, { home });
      assert.deepEqual(ended, [left, finished]);
    });
    assert.equal(await statusOf(library, arc, left), "proposal", "close-out returns the unclosed increment");
    assert.equal(await statusOf(library, arc, finished), "closed", "a closed one stays closed");
  });
});

test("5.8 claiming an increment whose own wait holds, or whose arc's wait holds, is refused naming each blocker and its reason, and one held on an open question is refused as waiting on the owner; nothing is written and it is not started; once the wait releases the claim succeeds", async () => {
  await withWorld(async ({ log, project, library, as }) => {
    const { arc, park } = await arcOf(library);
    const form = await park("email form");
    const confirm = await park("confirmation email");
    await library.addWait(confirm, form, "it sends what the form collects");

    const lines = (await log.since(project, 0)).lines.length;
    assert.deepEqual(await claim(as("A"), confirm, "driving it"), {
      ok: false,
      refused: "waiting",
      waits: [{ increment: confirm, on: form, reason: "it sends what the form collects", forGood: false }],
    });
    assert.equal((await log.since(project, 0)).lines.length, lines, "nothing written");
    assert.equal(await statusOf(library, arc, confirm), "proposal", "not started");

    const later = await arcOf(library, "Launch v2");
    const polish = await later.park("polish");
    await library.addWait(later.arc, arc, "v2 follows v1");
    const refused = await claim(as("A"), polish, "driving it");
    assert.ok(!refused.ok && refused.refused === "waiting");
    assert.deepEqual(refused.waits, [{ increment: polish, on: arc, reason: "v2 follows v1", forGood: false }], "its arc's wait holds it");

    await library.closeIncrement(form, { pr: "#4", disposition: "landed" });
    assert.equal((await claim(as("A"), confirm, "driving it")).ok, true, "the form landed, so the wait released");
    assert.equal(await statusOf(library, arc, confirm), "active");

    const welcome = await park("welcome email");
    const question = await library.raiseQuestion({ arc, title: "Which mailer?", stakes: "Cost", statement: "Mailgun or SES?", context: "Both work", options: "Mailgun; SES" });
    await library.editIncrement(welcome, { heldOn: [question.id] });
    const onOwner = await claim(as("B"), welcome, "driving it");
    assert.ok(!onOwner.ok && onOwner.refused === "waiting");
    assert.deepEqual(
      onOwner.waits.map(({ increment, on, onOwner: his }) => ({ increment, on, his })),
      [{ increment: welcome, on: question.id, his: true }],
      "held on his open question, it waits on the owner",
    );
    assert.equal(await statusOf(library, arc, welcome), "proposal", "not started");
    await library.settleQuestion(question.id, { answer: "Mailgun" });
    assert.equal((await claim(as("B"), welcome, "driving it")).ok, true, "his answer released it");
  });
});

test("5.64 claiming an increment that waits on a capability's claim is refused while another live session holds that capability, directly or on its increment's list, and succeeds once it is released; the claimer's own claim never holds it (ADR-1228 D1)", async () => {
  await withWorld(async ({ library, emailForm, as }) => {
    const { arc, park } = await arcOf(library);
    const expansion = await park("arcs tab expansion", [emailForm]);
    const fix = await park("speed fix");
    await library.addWait(fix, emailForm, "refused: another session holds it");
    const { title } = (await library.get(emailForm))?.fields as { title: string };
    const waiting = [{ increment: fix, on: emailForm, reason: "refused: another session holds it", forGood: false, claim: true, title }];

    assert.equal((await claim(as("A"), expansion, "expanding the tab")).ok, true);
    assert.deepEqual(await claim(as("B"), fix, "fixing speed"), { ok: false, refused: "waiting", waits: waiting }, "held on the list of the increment A holds");
    await release(as("A"), expansion);
    assert.equal((await claim(as("C"), emailForm, "building the form")).ok, true);
    assert.deepEqual(await claim(as("B"), fix, "fixing speed"), { ok: false, refused: "waiting", waits: waiting }, "held directly");
    assert.equal(await statusOf(library, arc, fix), "proposal", "not started");

    assert.equal((await claim(as("C"), fix, "fixing it myself")).ok, true, "the holder's own claim does not hold its own work");
    await release(as("C"), fix);
    await release(as("C"), emailForm);
    assert.equal((await claim(as("B"), fix, "fixing speed")).ok, true, "released, the wait no longer holds");
  });
});

test("5.9 a capability claim is never refused because the open increments listing it among their capabilities wait: the list is a plan, never a lock (ADR-0944 D2)", async () => {
  await withWorld(async ({ library, emailForm, as }) => {
    const { park } = await arcOf(library);
    const design = await park("design");
    const first = await park("form, first cut", [emailForm]);
    const second = await park("form, second cut");
    await library.editIncrement(second, { capabilities: [emailForm] });
    await library.addWait(first, design, "the design comes first");
    await library.addWait(second, design, "the design comes first");

    assert.equal((await claim(as("A"), emailForm, "building the form")).ok, true, "every increment naming it waits, and the claim stands");
    const refused = await claim(as("B"), first, "driving the first cut");
    assert.ok(!refused.ok && refused.refused === "waiting", "the waiting increment itself is still refused");
  });
});

test("5.16 a reason of any length is claimed and kept whole on the claim", async () => {
  await withWorld(async ({ log, project, emailForm, as }) => {
    const long = "Build the email form and its validation, then wire its errors into the signup page so a bad address is said before submit";
    assert.ok(long.length > 40);
    assert.equal((await claim(as("A"), emailForm, long)).ok, true);
    assert.deepEqual((await readClaims(log, project)).map((held) => held.reason), [long]);
  });
});

for (const target of ["capability", "active increment"] as const) {
  test(`5.15 cancelling a claim queued for the activity lock leaves no claim (${target})`, async () => {
    await withWorld(async ({ library, log, project, emailForm, as }) => {
      let id = emailForm;
      if (target === "active increment") {
        const arc = await library.createArc({ title: "Signup", intent: "Build signup", endState: "Signup works" });
        id = (await library.addIncrement({ arc: arc.id, title: "Form", objective: "Build form", body: "Red then green" })).id;
        await library.advanceIncrement(id, "active");
      }
      const before = await library.get(id);
      const history = await library.history({ id });
      let acquired!: () => void;
      let unblock!: () => void;
      let requested!: () => void;
      const locked = new Promise<void>((resolve) => { acquired = resolve; });
      const hold = new Promise<void>((resolve) => { unblock = resolve; });
      const queued = new Promise<void>((resolve) => { requested = resolve; });
      const blocker = log.locked(project, async () => { acquired(); await hold; });
      await locked;
      const abort = new AbortController();
      const observing = new Proxy(log, {
        get(target, key) {
          if (key === "locked") {
            return (of: string, work: (locked: LockedLog) => Promise<unknown>) => {
              const pending = log.locked(of, work);
              requested();
              return pending;
            };
          }
          const value = Reflect.get(target, key) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const context = { ...as("A", { log: observing }), writer: { signal: abort.signal } };
      const pending = claim(context, id, "Build form");
      const cancelled = assert.rejects(pending, /cancel claim/);
      try {
        await queued;
        abort.abort(new Error("cancel claim"));
      } finally {
        unblock();
        await blocker;
      }
      await cancelled;
      assert.deepEqual(await library.get(id), before);
      assert.deepEqual(await library.history({ id }), history);
      assert.deepEqual((await log.since(project, 0)).lines, []);
    });
  });
}

test("5.7 claiming an increment reads every arc in one ask, however many arcs the project has (ADR-0836 D3)", async () => {
  await withWorld(async ({ library, as }) => {
    await arcOf(library, "First");
    await arcOf(library, "Second");
    const proposed = await (await arcOf(library, "Third")).park("email form");
    const asked = { arcView: 0, arcViews: 0 };
    const counted = new Proxy(library, {
      get(target, key) {
        if (key === "arcView" || key === "arcViews") asked[key]++;
        const value = Reflect.get(target, key) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    assert.equal((await claim({ ...as("A"), library: counted }, proposed, "driving the email form")).ok, true);
    assert.equal(asked.arcView, 0, "never an arc view per arc");
    assert.ok(asked.arcViews <= 1, `every arc in one ask at most: ${asked.arcViews}`);
  });
});

test("5.23 a claim takes from the library what deciding it needs and no more: one the session already holds takes almost nothing, and a capability claim takes about as much with five open increments naming it as with one", { timeout: 180_000 }, async () => {
  const taken = new Map<string, number>();
  for (const naming of [1, 5]) {
    const project = uniqueProjectName();
    const store = await countingStore();
    const counted = new URL(testServerUrl());
    counted.hostname = "127.0.0.1";
    counted.port = String(store.port);
    const storytree = await connect({ url: counted.href });
    const log = await openActivityLog(counted.href);
    try {
      const library = await storytree.openProject(project);
      const story = await library.addStory({ title: "Visitor can sign up" });
      const emailForm = (await library.addCapability({ title: "Email form", story: story.id })).id;
      const arc = (await library.createArc({ title: "Signup", intent: "Build signup", endState: "Signup works" })).id;
      for (let n = 0; n < 150; n++) {
        await library.addIncrement({ arc, title: `Done ${n}`, objective: "Done", body: "x".repeat(3000), outcome: { disposition: "landed", pr: `#${n}` } });
      }
      const schema = await library.addIncrement({ arc, title: "Schema", objective: "Tables", body: "…" });
      for (let n = 0; n < naming; n++) {
        const part = await library.addIncrement({ arc, title: `Part ${n}`, objective: "A part", body: "…", ...(n === 0 ? { capabilities: [emailForm] } : {}) });
        if (n > 0) await library.editIncrement(part.id, { capabilities: [emailForm] });
        if (n < naming - 1) await library.addWait(part.id, schema.id, "needs the tables");
      }
      const context: ClaimContext = { log, library, project, session: "A", harness: "claude-code" };
      let before = store.received();
      assert.equal((await claim(context, emailForm, "building the email form")).ok, true);
      taken.set(`first, ${naming} naming it`, store.received() - before);
      before = store.received();
      const again = await claim(context, emailForm, "building the email form");
      assert.equal(again.ok && again.alreadyHeld, true);
      taken.set(`again, ${naming} naming it`, store.received() - before);
    } finally {
      try {
        await log.close();
        await storytree.close();
        await store.close();
      } finally {
        await dropTestProjects([project]);
      }
    }
  }
  const report = JSON.stringify(Object.fromEntries(taken));
  assert.ok(taken.get("again, 5 naming it")! < 32 * 1024, `a claim already held takes almost nothing: ${report}`);
  assert.ok(taken.get("first, 5 naming it")! - taken.get("first, 1 naming it")! < 128 * 1024, `five open increments naming it take about as much as one: ${report}`);
});

test("5.32 a project text that is not a plain name never writes a temp-file stamp or cache outside the temp directory, and an approved name's stamp still holds off the next ask", async () => {
  await withTempDir((folder) => {
    const inner = path.join(folder, "a", "b");
    mkdirSync(inner, { recursive: true });
    const saved = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP };
    process.env.TMPDIR = process.env.TEMP = process.env.TMP = inner;
    try {
      for (const project of ["../../escape", "..\\..\\escape", "x/../../../escape"]) {
        assert.equal(path.dirname(projectTempFile("storytree-branches-", project, ".json")), inner, `${project} names a file in the temp directory`);
        assert.equal(due(project, 60_000), true);
        assert.equal(due(project, 60_000), false, `${project}'s stamp is kept, encoded`);
      }
      assert.equal(due("my-site", 60_000), true);
      assert.equal(due("my-site", 60_000), false, "an approved name's stamp still holds off the next ask");
      assert.ok(readdirSync(inner).includes("storytree-merges-my-site.stamp"), "an approved name is used as it is");
      assert.deepEqual(readdirSync(folder), ["a"], "nothing is written above the temp directory");
      assert.deepEqual(readdirSync(path.join(folder, "a")), ["b"]);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});

test("5.33 the session manager's worklist lists claimed increments whose holder is quiet, with no running command and no open pull request, routing a gone holder's, and one whose process stopped and that stayed quiet the quiet time since, to release, and a quiet one's to ask; nothing is ended until the manager releases", async () => {
  await withWorld(async ({ log, project, library, emailForm, as }) => {
    const quietMs = 1_000;
    const { arc, park } = await arcOf(library);
    const [crashed, waiting, reviewed, busy, ended] = [await park("crashed"), await park("waiting"), await park("reviewed"), await park("busy"), await park("ended")];
    assert.equal((await claim(as("C"), crashed, "driving it")).ok, true);
    assert.equal((await claim(as("A", { branch: "a-branch" }), waiting, "driving it")).ok, true);
    assert.equal((await claim(as("A"), emailForm, "building the form")).ok, true);
    assert.equal((await claim(as("D", { branch: "d-branch" }), reviewed, "driving it")).ok, true);
    const store = await connect({ url: testServerUrl() });
    try {
      await (await store.ownDatabase(ACTIVITY_DATABASE)).query("UPDATE activity SET at = at - interval '13 hours' WHERE project = $1 AND session = 'C'", [project]);
    } finally {
      await store.close();
    }
    assert.equal((await claim(as("E"), ended, "driving it")).ok, true);
    await log.append(project, { session: "E", harness: "claude-code", source: "hook", kind: "session-ended", reason: "other" });
    const justStopped = await staleClaims({ log, project, folder: "." }, { quietMs, allOpenPulls: async () => new Map() });
    assert.deepEqual(justStopped.claims.filter(({ holder }) => holder === "E").map(({ route, ended }) => [route, ended]), [["ask", undefined]], "a holder stopped within the quiet time is only asked");
    await clockPastLastLine(log, project, quietMs + 300, "A and D to be quiet, waiting, and E to stay quiet since it stopped");
    assert.equal((await claim(as("B"), busy, "driving it")).ok, true);
    await log.append(project, { session: "B", harness: "codex", source: "hook", kind: "command-started", command: "pnpm test", call: "c1" });

    const open: OpenPull = { number: 7, draft: false, queued: false };
    const pulls = async () => new Map([["d-branch", open]]);
    const worklist = await staleClaims({ log, project, folder: "." }, { quietMs, allOpenPulls: pulls });
    assert.deepEqual(worklist.claims.map(({ increment, holder, route }) => [increment, holder, route]), [[crashed, "C", "release"], [waiting, "A", "ask"], [ended, "E", "release"]],
      "B is busy, D's branch has an open pull request, A's capability claim is no increment, and E ended and stayed quiet (ADR-1311 D2)");
    assert.deepEqual(worklist.claims.map(({ ended }) => ended), [undefined, undefined, true], "E's release is for its ended process, not for reading gone");
    assert.equal(worklist.pullsUnread, undefined);
    assert.equal(worklist.claims[1]?.branch, "a-branch");
    assert.deepEqual((await log.since(project, 0)).lines.filter((line) => line.kind === "released"), [], "reading the worklist ends nothing");
    assert.equal(await statusOf(library, arc, crashed), "active", "the gone holder's increment stays active until released");

    assert.deepEqual(await releaseFor(as("B", { quietMs }), crashed, "C", "gone: no line for 13 hours"), { ok: true, returned: true });
    assert.deepEqual((await staleClaims({ log, project, folder: "." }, { quietMs, allOpenPulls: pulls })).claims.map(({ increment }) => increment), [waiting, ended]);

    const unread = await staleClaims({ log, project, folder: "." }, { quietMs, allOpenPulls: async () => undefined });
    assert.equal(unread.pullsUnread, true, "a GitHub that cannot be asked is said, never read as no pull request");
    assert.deepEqual(unread.claims.map(({ increment }) => increment), [waiting, reviewed, ended]);
  });
});

test("5.81 · a pool lane's holder whose beats stopped, with no recent line and no recorded running command, reads idle but not stopped and is routed to ask, never release; it is routed release as ended only once its runner's exit line, or its beats' own end, is recorded and the quiet time has passed (regression: a Kimi lane's long quiet tool call, friction_3e90559c7bed, 2026-12-01)", async () => {
  await withWorld(async ({ log, project, library, as }) => {
    const quietMs = 30 * 60 * 1000;
    const { park } = await arcOf(library);
    const [quiet, exited, beatEnded] = [await park("quiet lane"), await park("exited lane"), await park("beat-ended lane")];
    assert.ok((await claim(as("A"), quiet, "a pool lane")).ok);
    assert.ok((await claim(as("C"), exited, "a pool lane")).ok);
    assert.ok((await claim(as("D"), beatEnded, "a pool lane")).ok);
    for (const session of ["A", "C", "D"]) await log.beats.beat(project, session, { lane: true });
    const beat = (await log.beats.of(project, ["A"])).get("A")!;
    assert.equal(beat.lane, true);
    const at = (ms: number) => new Date(Date.parse(beat.at) + ms);
    const own = (session: string) => ({ session, harness: session === "D" ? "codex" : "claude-code", source: "hook" }) as const;
    await log.append(project, { ...own("A"), kind: "command-started", command: "sleep 7200", call: "long" }, { at: at(-1_000).toISOString() });
    await log.append(project, { ...own("C"), kind: "prompt-submitted" }, { at: at(-1_000).toISOString() });
    await log.append(project, { ...own("C"), source: "tool", kind: "turn-ended", background: 0, exits: true }, { at: at(60_000).toISOString() });
    await log.beats.beat(project, "D", { lane: true, ended: true });
    const now = at(2 * 60 * 60 * 1000);
    const pulls = async () => new Map<string, OpenPull>();

    const quietClaim = (await readClaims(log, project, { quietMs, now })).find(({ session }) => session === "A");
    assert.equal(quietClaim?.holder, "idle", "quiet for two hours, its command past its limit");
    assert.notEqual(quietClaim?.quiet?.because, "stopped", "its beats stopping is not its process stopping");
    const worklist = await staleClaims({ log, project, folder: "." }, { quietMs, now, allOpenPulls: pulls });
    assert.deepEqual(worklist.claims.map(({ increment, holder, route, ended }) => [increment, holder, route, ended]), [
      [quiet, "A", "ask", undefined],
      [exited, "C", "release", true],
      [beatEnded, "D", "release", true],
    ]);
  });
});

test("5.33 a quiet holder whose claim was taken on the main line, on main or on no branch, but who worked on a branch of its own with an open pull request, is left off the worklist; one whose own branch has no open pull request is still listed (regression: friction_818dadd6a06a)", async () => {
  await withWorld(async ({ log, project, library, as }) => {
    const quietMs = 1_000;
    const { park } = await arcOf(library);
    const [onMain, branchless, unpulled] = [await park("claimed on main"), await park("claimed on no branch"), await park("no pull request")];
    assert.ok((await claim(as("A", { branch: "main" }), onMain, "driving it")).ok);
    assert.ok((await claim(as("B"), branchless, "driving it")).ok);
    assert.ok((await claim(as("C", { branch: "main" }), unpulled, "driving it")).ok);
    assert.equal((await readClaims(log, project)).find(({ increment }) => increment === onMain)?.branch, "main", "A's claim records the main line");
    for (const [session, harness] of [["A", "claude-code"], ["B", "codex"], ["C", "claude-code"]] as const) {
      await log.append(project, { session, harness, source: "hook", folder: `/worktrees/${session}`, branch: `claude/increment-${session}`, kind: "file-edited", files: ["x.ts"] });
    }
    await clockPastLastLine(log, project, quietMs + 300, "A, B and C to be quiet");

    const open: OpenPull = { number: 7, draft: false, queued: false };
    const pulls = async () => new Map([["claude/increment-A", open], ["claude/increment-B", { ...open, number: 8 }]]);
    const worklist = await staleClaims({ log, project, folder: "." }, { quietMs, allOpenPulls: pulls });
    assert.deepEqual(worklist.claims.map(({ increment, holder, route }) => [increment, holder, route]), [[unpulled, "C", "ask"]],
      "A's and B's own branches have open pull requests; C's has none");
    assert.equal(worklist.pullsUnread, undefined);

    assert.deepEqual(await releaseFor(as("D", { quietMs }), onMain, "A", "quiet: checking the branchless rest"), { ok: true, returned: true });
    const branchlessOnly = await staleClaims({ log, project, folder: "." }, { quietMs, allOpenPulls: pulls });
    assert.deepEqual(branchlessOnly.claims.map(({ increment }) => increment), [unpulled], "with no quiet claim naming a branch, GitHub is still asked for the holders' own branches");
  });
});

test("5.44 a hand-over moves the session's claims to its pull request's holder, which reads live until it merges or closes: the session's close-out releases nothing and still reads safe, its end ends nothing, a quiet holder is never taken over, and another session is refused naming the increment it is held for (ADR-1037 D1, D4)", async () => {
  await withWorld(async ({ log, library, project, emailForm, as }) => {
    const { arc, park } = await arcOf(library);
    const work = await park("email form", [emailForm]);
    const a = as("A", { branch: "feature/signup" });
    assert.equal((await claim(a, work, "driving the email form")).ok, true);
    assert.equal((await claim(a, emailForm, "building the email form")).ok, true);

    assert.deepEqual(await holdForPull(as("C"), "A", 12, "feature/signup"), [work, emailForm]);
    await withTempDir(async (home) => {
      const { line, released } = await closeOut(a, { safe: true, why: "PR #12 open and green, handed to the watcher" }, { home });
      assert.deepEqual(released, [], "the close-out after the hand-over releases nothing");
      assert.equal(line.kind === "closed-out" && line.safe, true);
    });
    await log.append(project, { session: "A", harness: "claude-code", source: "hook", kind: "session-ended" });

    const held = await readClaims(log, project, { quietMs: 1_000, now: new Date(Date.now() + 60_000) });
    assert.deepEqual(held.map(({ increment, capability, session, holder, branch, under }) => ({ id: increment ?? capability, session, holder, branch, under })), [
      { id: work, session: "pull-request-12", holder: "live", branch: "feature/signup", under: undefined },
      { id: emailForm, session: "pull-request-12", holder: "live", branch: "feature/signup", under: work },
    ], "held for the pull request, live however quiet, on its branch");
    assert.match(held[0]!.binds ?? "", /PR #12/);
    assert.equal(await statusOf(library, arc, work), "active", "nothing was released, so the increment is still in progress");

    const other = await park("welcome email");
    assert.equal((await claim(as("B", { branch: "feature/welcome" }), other, "driving the welcome email")).ok, true);
    const refused = await claim(as("B", { quietMs: 1, branch: "feature/welcome" }), emailForm, "I need the email form");
    assert.ok(!refused.ok && refused.refused === "held");
    assert.deepEqual([refused.holder.session, refused.heldFor], ["pull-request-12", [work]], "refused, waiting on the increment the pull request holds it for");
    const refusals = (await log.since(project, 0)).lines.filter((line) => line.kind === "claim-refused");
    assert.deepEqual(refusals.map((line) => line.kind === "claim-refused" && [line.holder, line.under]), [["pull-request-12", other]], "the pool leaves B's increment out while the pull request holds the capability");
    assert.deepEqual((await readSessions(log, project)).map((session) => session.session).filter((session) => session.startsWith("pull-request-")), [], "a pull request's holder is no session");
  });
});

test("5.45 a session on a handed-over pull request's branch, its fix session, takes over the claims held for it and is never refused by them; on any other branch it is refused (ADR-1037 D2)", async () => {
  await withWorld(async ({ log, library, project, emailForm, as }) => {
    const { park } = await arcOf(library);
    const work = await park("email form", [emailForm]);
    assert.equal((await claim(as("A", { branch: "feature/signup" }), work, "driving the email form")).ok, true);
    assert.equal((await claim(as("A", { branch: "feature/signup" }), emailForm, "building the email form")).ok, true);
    await holdForPull(as("C"), "A", 12, "feature/signup");

    const fixer = as("D", { branch: "feature/signup" });
    assert.equal(await claimRefusal(fixer, work), undefined, "its workspace is not refused");
    const increment = await claim(fixer, work, "fix PR #12");
    assert.ok(increment.ok && increment.takenOverFrom?.session === "pull-request-12");
    assert.ok((await claim(fixer, emailForm, "fix PR #12")).ok);
    assert.deepEqual((await readClaims(log, project)).map(({ session }) => session), ["D", "D"]);

    assert.deepEqual(await holdForPull(as("C"), "D", 12, "feature/signup"), [work, emailForm], "handing back holds them for the pull request again");
    const elsewhere = await claim(as("B", { branch: "feature/other" }), emailForm, "I need the email form");
    assert.ok(!elsewhere.ok && elsewhere.refused === "held" && elsewhere.holder.session === "pull-request-12");
  });
});

test("5.68 an increment that waits on a capability's claim is not held by the claims its own pull request holds for it: its fix session claims it, and a session on another branch is still refused (ADR-1228 D1, ADR-1037 D2)", async () => {
  await withWorld(async ({ library, emailForm, as }) => {
    const { park } = await arcOf(library);
    const work = await park("email form", [emailForm]);
    assert.ok((await claim(as("A", { branch: "feature/signup" }), work, "driving the email form")).ok);
    assert.ok((await claim(as("A", { branch: "feature/signup" }), emailForm, "building the email form")).ok);
    await library.addWait(work, emailForm, "refused: another session holds it");
    await holdForPull(as("C"), "A", 12, "feature/signup");

    const fixer = as("D", { branch: "feature/signup" });
    assert.equal(await claimRefusal(fixer, work), undefined, "its workspace is not refused");
    const taken = await claim(fixer, work, "fix PR #12");
    assert.ok(taken.ok && taken.takenOverFrom?.session === "pull-request-12", "the fix session takes the increment over");
    await holdForPull(as("C"), "D", 12, "feature/signup");
    const elsewhere = await claim(as("B", { branch: "feature/other" }), work, "driving the email form");
    assert.ok(!elsewhere.ok, "a session on another branch is still refused");
  });
});

test("5.50 a hand-over holds none of the claims taken on another branch: a session driving a second increment on another branch keeps it, and claims it again without refusal (ADR-1037 D1)", async () => {
  await withWorld(async ({ log, library, project, emailForm, passwordReset, as }) => {
    const { park } = await arcOf(library);
    const signup = await park("email form", [emailForm]);
    const reset = await park("password reset", [passwordReset]);
    assert.ok((await claim(as("A", { branch: "feature/signup" }), signup, "driving the email form")).ok);
    assert.ok((await claim(as("A", { branch: "feature/signup" }), emailForm, "building the email form")).ok);
    assert.ok((await claim(as("A", { branch: "feature/reset" }), reset, "driving the password reset")).ok);
    assert.ok((await claim(as("A", { branch: "feature/reset" }), passwordReset, "building the password reset")).ok);

    assert.deepEqual(await holdForPull(as("C"), "A", 12, "feature/signup"), [signup, emailForm]);
    assert.deepEqual((await readClaims(log, project)).map(({ increment, capability, session }) => [increment ?? capability, session]), [
      [reset, "A"], [passwordReset, "A"], [signup, "pull-request-12"], [emailForm, "pull-request-12"],
    ], "the other branch's claims stay the session's own");
    const again = await claim(as("A", { branch: "feature/reset" }), reset, "driving the password reset");
    assert.ok(again.ok && again.alreadyHeld);
  });
});

test("5.56 a hand-over also holds the session's branchless claims on the handed increment, or under it, taken from the main checkout; a branchless claim on other work stays its own (ADR-1037 D1)", async () => {
  await withWorld(async ({ log, library, project, emailForm, passwordReset, as }) => {
    const { park } = await arcOf(library);
    const signup = await park("email form", [emailForm]);
    const reset = await park("password reset", [passwordReset]);
    assert.ok((await claim(as("A", { branch: "feature/signup" }), signup, "driving the email form")).ok);
    assert.ok((await claim(as("A"), emailForm, "building the email form")).ok, "claimed from the main checkout, on no branch");
    assert.ok((await claim(as("A"), reset, "driving the password reset")).ok);

    assert.deepEqual(await holdForPull(as("C"), "A", 12, "feature/signup", signup), [signup, emailForm]);
    assert.deepEqual((await readClaims(log, project)).map(({ increment, capability, session, branch }) => [increment ?? capability, session, branch]), [
      [reset, "A", undefined], [signup, "pull-request-12", "feature/signup"], [emailForm, "pull-request-12", "feature/signup"],
    ], "the branchless capability is held on the pull request's branch; the other increment stays the session's");
  });
});

test("5.56 a hand-over also holds the session's claims on the handed increment, and under it, recorded on main because it took them from the main checkout; a main claim on other work stays its own (regression: friction_818dadd6a06a)", async () => {
  await withWorld(async ({ log, library, project, emailForm, passwordReset, as }) => {
    const { park } = await arcOf(library);
    const lane = await park("email form", [emailForm]);
    const onMain = as("A", { branch: "main" });
    assert.ok((await claim(onMain, passwordReset, "fixing the reset link")).ok, "other work, under no increment");
    assert.ok((await claim(onMain, lane, "driving the email form")).ok, "a pool lane's runner claims from the main checkout");
    assert.ok((await claim(onMain, emailForm, "building the email form")).ok);
    assert.deepEqual((await readClaims(log, project)).map(({ branch }) => branch), ["main", "main", "main"], "each claim records the main line");

    assert.deepEqual(await holdForPull(as("C"), "A", 12, "claude/increment-lane", lane), [lane, emailForm]);
    assert.deepEqual((await readClaims(log, project)).map(({ increment, capability, session, branch }) => [increment ?? capability, session, branch]), [
      [passwordReset, "A", "main"], [lane, "pull-request-12", "claude/increment-lane"], [emailForm, "pull-request-12", "claude/increment-lane"],
    ], "the handed increment and its capability are held on the pull request's branch; the other work stays the session's");
  });
});

test("5.46 letting go of a pull request ends every claim held for it, capabilities first, each a release naming its holder and why, so its unclosed increment is a proposal again; another pull request's held claims stand (ADR-1037 D1, D3)", async () => {
  await withWorld(async ({ log, library, project, emailForm, passwordReset, as }) => {
    const { arc, park } = await arcOf(library);
    const work = await park("email form", [emailForm]);
    const reset = await park("password reset", [passwordReset]);
    assert.equal((await claim(as("A", { branch: "feature/signup" }), work, "driving the email form")).ok, true);
    assert.equal((await claim(as("A", { branch: "feature/signup" }), emailForm, "building the email form")).ok, true);
    assert.equal((await claim(as("B", { branch: "feature/reset" }), reset, "driving the reset")).ok, true);
    await holdForPull(as("C"), "A", 12, "feature/signup");
    await holdForPull(as("C"), "B", 13, "feature/reset");

    assert.deepEqual(await letGo(as("C"), 12, "PR #12 still red after 2 fix sessions"), [emailForm, work]);
    assert.deepEqual((await readClaims(log, project)).map(({ increment, session }) => [increment, session]), [[reset, "pull-request-13"]]);
    assert.equal(await statusOf(library, arc, work), "proposal", "back on its arc as work");
    const released = (await log.since(project, 0)).lines.filter((line) => line.kind === "released");
    assert.deepEqual(released.map((line) => line.kind === "released" && [line.holder, line.reason]), [
      ["pull-request-12", "PR #12 still red after 2 fix sessions"], ["pull-request-12", "PR #12 still red after 2 fix sessions"]]);
    assert.deepEqual(await letGo(as("C"), 12, "again"), [], "nothing is left to let go");
  });
});

test("5.61 letting go of a merged pull request applies each held increment's pending plan changes, marked with that pull request, before its claims end; an apply that fails ends none of them", async () => {
  await withWorld(async ({ log, library, project, emailForm, passwordReset, as }) => {
    const { park } = await arcOf(library);
    const work = await park("email form", [emailForm]);
    assert.ok((await claim(as("A", { branch: "feature/signup" }), work, "driving the email form")).ok);
    await library.pendChange(work, { record: emailForm, fields: { title: "Address form" } });
    await holdForPull(as("C"), "A", 12, "feature/signup");

    const failing = { ...as("C"), library: { ...library, applyPending: async () => { throw new Error("library unreachable"); } } as typeof library };
    await assert.rejects(letGo(failing, 12, "PR #12 merged", { merged: true }), /library unreachable/);
    assert.deepEqual((await readClaims(log, project)).map(({ increment }) => increment), [work], "nothing ends while its changes are unapplied");

    const letGoVerb = WORKSPACE_FAMILIES[0]!.verbs.find((verb) => (verb.command as { name?: string }).name === "let-go")!;
    const said = await letGoVerb.act({ pr: "12", reason: "PR #12 merged", merged: true }, as("C") as never, { door: "command", say: (step) => step.command ?? step.tool! });
    assert.match(said.text, new RegExp(`Released what PR #12 held: ${work}`));
    assert.equal(((await library.get(emailForm))?.fields as { title?: string } | undefined)?.title, "Address form");
    const [entry] = await library.history({ id: emailForm, newest: 1 });
    assert.equal(entry?.reason, `applied at the merge of PR #12 (${work})`);
    assert.deepEqual(await readClaims(log, project), []);

    const reset = await park("password reset", [passwordReset]);
    assert.ok((await claim(as("B", { branch: "feature/reset" }), reset, "driving the reset")).ok);
    await library.pendChange(reset, { record: passwordReset, fields: { title: "Reset link" } });
    await holdForPull(as("C"), "B", 13, "feature/reset");
    await letGo(as("C"), 13, "PR #13 closed without merging");
    assert.notEqual(((await library.get(passwordReset))?.fields as { title?: string } | undefined)?.title, "Reset link", "a let-go that is no merge applies nothing");
  });
});

test("5.61 letting go of a merged pull request also applies the pending plan changes of an increment whose held claim a merge line already ended, as a board or hook that could not apply them did (regression: PR #426, 2026-11-04)", async () => {
  await withWorld(async ({ log, library, project, emailForm, as }) => {
    const { park } = await arcOf(library);
    const work = await park("email form", [emailForm]);
    assert.ok((await claim(as("A", { branch: "feature/signup" }), work, "driving the email form")).ok);
    await library.pendChange(work, { record: emailForm, fields: { title: "Address form" } });
    await holdForPull(as("C"), "A", 12, "feature/signup");
    await clockPastLastLine(log, project, 20, "the clock to pass the held claim, so a merge now comes after it");
    const merges: MergeWatch = { mergedPulls: async () => [{ number: 12, mergedAt: new Date().toISOString() }], everyMs: 0 };
    await endMergedClaims({ log, project, folder: "/work/site", session: "person:owner", source: "tool" }, merges);
    assert.deepEqual(await readClaims(log, project), [], "the merge line ended the held claim");
    assert.notEqual(((await library.get(emailForm))?.fields as { title?: string } | undefined)?.title, "Address form", "with nothing applied");

    assert.deepEqual(await letGo(as("C"), 12, "PR #12 merged", { merged: true }), [], "nothing is left to release");
    assert.equal(((await library.get(emailForm))?.fields as { title?: string } | undefined)?.title, "Address form", "but the watcher's let-go applied the change");
    const [entry] = await library.history({ id: emailForm, newest: 1 });
    assert.equal(entry?.reason, `applied at the merge of PR #12 (${work})`);
  });
});

test("5.49 a red the watcher handles is a pr-red line on its pull request's holder, with its increment, whether it conflicts and its failed checks, and makes no session read live (ADR-1064 D4)", async () => {
  await withWorld(async ({ log, project, as }) => {
    await recordRed(as("C"), 12, "increment_signup", false, ["verify on Windows"]);
    await recordRed(as("C"), 12, "increment_signup", true, []);
    const reds = (await log.since(project, 0)).lines.filter((line) => line.kind === "pr-red");
    assert.deepEqual(reds.map((line) => line.kind === "pr-red" && [line.session, line.harness, line.pr, line.increment, line.conflict, line.checks]), [
      ["pull-request-12", "watcher", 12, "increment_signup", false, ["verify on Windows"]],
      ["pull-request-12", "watcher", 12, "increment_signup", true, []],
    ]);
    assert.deepEqual((await readSessions(log, project)).map((session) => session.session), [], "a pull request's holder is no session");
  });
});

test("5.54 a CI rerun the watcher starts (of main, a release or a pull request) is a ci-rerun line naming the repository, the run and the attempt it starts, on the watcher, and makes no session read live", async () => {
  await withWorld(async ({ log, project, as }) => {
    await recordRerun(as("C"), { repo: "storytree-ai/storytree", run: 38904945648, attempt: 2, what: "main" });
    await recordRerun(as("C"), { repo: "storytree-ai/storytree", run: 39015103967, attempt: 2, what: "release" });
    await recordRerun(as("C"), { repo: "storytree-ai/storytree", run: 39100000001, attempt: 3, what: "pr" });
    const reruns = await log.lines(project, { kinds: ["ci-rerun"] });
    assert.deepEqual(reruns.map((line) => line.kind === "ci-rerun" && [line.session, line.harness, line.repo, line.run, line.attempt, line.what]), [
      ["watcher", "watcher", "storytree-ai/storytree", 38904945648, 2, "main"],
      ["watcher", "watcher", "storytree-ai/storytree", 39015103967, 2, "release"],
      ["watcher", "watcher", "storytree-ai/storytree", 39100000001, 3, "pr"],
    ]);
    assert.deepEqual((await readSessions(log, project)).map((session) => session.session), [], "the watcher is no session");
  });
});

test("5.67 a merge-queue red the watcher kept is a queue-red line naming its pull request, increment, removal time, queue commit, failed checks and tests and its outcome, on the watcher, and makes no session read live", async () => {
  await withWorld(async ({ log, project, as }) => {
    await recordQueueRed(as("C"), { pr: 12, increment: "increment_signup", removedAt: "2026-11-01T10:00:00Z", commit: "q1", checks: ["verify on Windows"], tests: ["4.2 · a red check"], outcome: "flake" });
    await recordQueueRed(as("C"), { pr: 12, increment: "increment_signup", removedAt: "2026-11-01T11:00:00Z", commit: "q2", checks: [], tests: [], outcome: "ahead" });
    const reds = await log.lines(project, { kinds: ["queue-red"] });
    assert.deepEqual(reds.map((line) => line.kind === "queue-red" && [line.session, line.harness, line.pr, line.increment, line.removedAt, line.commit, line.checks, line.tests, line.outcome]), [
      ["watcher", "watcher", 12, "increment_signup", "2026-11-01T10:00:00Z", "q1", ["verify on Windows"], ["4.2 · a red check"], "flake"],
      ["watcher", "watcher", 12, "increment_signup", "2026-11-01T11:00:00Z", "q2", [], [], "ahead"],
    ]);
    assert.deepEqual((await readSessions(log, project)).map((session) => session.session), [], "the watcher is no session");

    const queueRedVerb = WORKSPACE_FAMILIES[0]!.verbs.find((verb) => (verb.command as { name?: string }).name === "queue-red")!;
    const words = { door: "command" as const, say: (step: { command?: string; tool?: string }) => step.command ?? step.tool! };
    const typed = { pr: "13", increment: "increment_signup", "removed-at": "2026-11-01T12:00:00Z", commit: "q3", check: ["verify"], test: [], outcome: "real" };
    await queueRedVerb.act(typed, as("C") as never, words);
    await assert.rejects(queueRedVerb.act({ ...typed, outcome: "maybe" }, as("C") as never, words), /real, flake, ahead or unknown, not maybe/, "an outcome outside the four is refused");
    await assert.rejects(queueRedVerb.act({ ...typed, "removed-at": "yesterday" }, as("C") as never, words), /not an ISO 8601 time/, "a removal time that is no time is refused");
    assert.deepEqual((await log.lines(project, { kinds: ["queue-red"] })).slice(2).map((line) => line.kind === "queue-red" && [line.pr, line.commit, line.checks, line.outcome]),
      [[13, "q3", ["verify"], "real"]], "the command writes its line, and a refused one writes none");
  });
});

test("5.53 a capability another live session's increment lists is refused at the claim, as the list edit refuses it, naming that increment and its holder; the holder's own session, its pull request's fix session and a session once the increment is released claim it", async () => {
  await withWorld(async ({ log, library, project, emailForm, passwordReset, as }) => {
    const { park } = await arcOf(library);
    const work = await park("email form", [emailForm]);
    assert.ok((await claim(as("A", { branch: "feature/signup" }), work, "driving the email form")).ok);

    const refused = await claim(as("B"), emailForm, "I need the email form");
    assert.ok(!refused.ok && refused.refused === "held");
    assert.equal(refused.holder.session, "A");
    assert.equal(refused.heldFor[0], work, "the increment whose list names it comes first");
    const unlocked = await claimRefusal(as("B"), emailForm);
    assert.ok(unlocked?.refused === "held" && unlocked.heldFor[0] === work, "read without the lock, the same");
    assert.deepEqual((await log.since(project, 0)).lines.filter((line) => line.kind === "claim-refused").map((line) => line.kind === "claim-refused" && [line.session, line.capability, line.holder]),
      [["B", emailForm, "A"]], "the refusal is recorded");
    assert.ok((await claim(as("B"), passwordReset, "fixing the reset link")).ok, "a capability no other increment lists is claimed");

    await holdForPull(as("C"), "A", 12, "feature/signup");
    assert.ok(!(await claim(as("D"), emailForm, "I need the email form")).ok, "a pull request's held increment refuses it too");
    assert.ok((await claim(as("D", { branch: "feature/signup" }), emailForm, "fix PR #12")).ok, "its fix session claims it");
    await release(as("D"), emailForm);
    await letGo(as("C"), 12, "merged");
    assert.ok((await claim(as("B"), emailForm, "building the email form")).ok, "free once the increment is let go");
  });
});

test("5.55 several capabilities are claimed in one call, in ascending id order whatever order they are given; one another live session holds leaves this session holding none of them and names the holder; one this session already holds counts as taken (ADR-1079 D2)", async () => {
  await withWorld(async ({ log, library, project, emailForm, passwordReset, as }) => {
    const story = await library.addStory({ title: "Visitor can sign in" });
    const signIn = (await library.addCapability({ title: "Sign-in form", story: story.id })).id;
    const [first, middle, last] = [emailForm, passwordReset, signIn].sort() as [string, string, string];

    assert.ok((await claimAll(as("A"), [last, first, middle], "building sign-up")).ok);
    const order = (await log.since(project, 0)).lines.flatMap((line) => line.kind === "claimed" && line.capability !== undefined ? [line.capability] : []);
    assert.equal(order.length, 3);
    assert.ok(order[0]! < order[1]! && order[1]! < order[2]!, `claimed in ascending id order, not as given: ${order.join(", ")}`);
    for (const id of order) await release(as("A"), id);

    assert.ok((await claim(as("B"), middle, "fixing the middle one")).ok);
    const refused = await claimAll(as("A"), [last, middle, first], "building sign-up");
    assert.ok(!refused.ok && refused.refusal.refused === "held");
    assert.equal(refused.id, middle);
    assert.equal(refused.refusal.holder.session, "B", "the refusal names the holder");
    assert.deepEqual((await readClaims(log, project)).filter(({ session }) => session === "A"), [], "A holds none of them");
    await release(as("B"), middle);

    assert.ok((await claim(as("A"), emailForm, "the email form first")).ok);
    assert.ok((await claimAll(as("A"), [passwordReset, emailForm], "building sign-up")).ok);
    assert.deepEqual((await readClaims(log, project)).filter(({ session }) => session === "A").map(({ capability }) => capability).sort(), [emailForm, passwordReset].sort(), "both held");
  });
});

test("5.57 a session clearing an owner wait to finish the increment itself claims it first, through that wait, so it holds it from the clear until the close; anything else still holding it refuses the claim and leaves the wait standing", async () => {
  await withWorld(async ({ log, project, library, as }) => {
    const { arc, park } = await arcOf(library);
    const install = await park("real install");
    await library.addWaitFor(install, { releaser: "owner", note: "run the install on the old laptop", why: "it unblocks the work" });

    const cleared = await claimClearingOwnerWait(as("A"), install, "finishing the install");
    assert.ok(cleared.ok, JSON.stringify(cleared));
    assert.deepEqual(await library.waitsFor(install), [], "the owner wait is cleared");
    assert.equal((await readClaim(log, project, install))?.session, "A", "A holds it the moment the wait is gone, so a dispatcher skips it");
    assert.equal(await statusOf(library, arc, install), "active");
    const late = await claim(as("B"), install, "a pool lane");
    assert.ok(!late.ok && late.refused === "held", "a lane started in between is refused");

    await library.closeIncrement(install, { pr: "#9", disposition: "landed" });
    await closed(as("A"), install, "landed");
    assert.equal(await readClaim(log, project, install), undefined, "the close ends the claim");

    const held = await park("held elsewhere");
    await library.addWaitFor(held, { releaser: "owner", note: "sign in", why: "it unblocks the work" });
    const blocker = await park("blocker");
    await library.addWait(held, blocker, "it needs the blocker");
    const refused = await claimClearingOwnerWait(as("A"), held, "finishing it");
    assert.ok(!refused.ok && refused.refused === "waiting");
    assert.deepEqual(refused.waits.map(({ on }) => on), [blocker], "only what else holds it is named");
    assert.equal((await library.waitsFor(held)).length, 1, "the owner wait stands");
    assert.equal(await readClaim(log, project, held), undefined);
  });
});

test("5.58 only the increment's live holder closes it: another session is refused naming the holder, and so is a lane that handed it to its pull request; the holder, the owner's shell (the watcher's too), anyone once the holder reads idle, and anyone when nobody holds it close it", async () => {
  await withWorld(async ({ log, project, library, as }) => {
    const { park } = await arcOf(library);
    const work = await park("email form");
    assert.equal(await closeRefusal(as("B"), work), undefined, "nobody holds it: anyone closes it");
    assert.equal((await claim(as("A"), work, "driving the email form")).ok, true);
    const refused = await closeRefusal(as("B"), work);
    assert.equal(refused?.holder.session, "A", "a session that does not hold it is refused, naming its holder");
    assert.equal(await closeRefusal(as("A"), work), undefined, "its holder closes it");
    assert.equal(await closeRefusal({ ...as("B"), session: "person:mick" }, work), undefined, "the owner's shell closes it");
    await log.beats.beat(project, "A", { ended: true });
    assert.equal(await closeRefusal(as("B"), work), undefined, "once the holder reads idle (its session ended), the session manager closes it");

    const handed = await park("handed over");
    const a = as("A", { branch: "feature/signup" });
    assert.equal((await claim(a, handed, "driving the sign-up")).ok, true);
    await holdForPull(as("C"), "A", 12, "feature/signup");
    assert.equal((await closeRefusal(a, handed))?.holder.session, "pull-request-12", "the lane that handed it over is refused");
    assert.equal(await closeRefusal({ ...as("C"), session: "person:mick" }, handed), undefined, "the watcher closes it from the owner's shell");
  });
});

async function clockPastLastLine(log: ActivityLog, project: string, ms: number, what: string): Promise<void> {
  const last = Date.parse((await log.since(project, 0)).lines.at(-1)!.at);
  await waitUntil(() => Date.now() > last + ms, ms + 1_000, what);
}

async function withOtherProject(body: (other: Library) => Promise<void>): Promise<void> {
  const name = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    const other = await storytree.openProject(name);
    await other.addStory({ title: "Assessments are marked" });
    await body(other);
  } finally {
    try {
      await storytree.close();
    } finally {
      await dropTestProjects([name]);
    }
  }
}

function reaching(library: Library, other: Library): Library {
  return {
    ...library,
    reach: async (name: string) => {
      if (name === other.name) return other;
      throw Object.assign(new Error(`Project ${JSON.stringify(name)} is neither factory ${JSON.stringify(library.name)} nor a project that names it.`), { name: "OutsideCircleError" });
    },
  } as Library;
}

async function ageSession(project: string, session: string, hours: number): Promise<void> {
  const store = await connect({ url: testServerUrl() });
  try {
    await (await store.ownDatabase(ACTIVITY_DATABASE)).query(`UPDATE activity SET at = at - interval '${hours} hours' WHERE project = $1 AND session = $2`, [project, session]);
  } finally {
    await store.close();
  }
}

const COMMAND_WORDS = { door: "command", say: (step: { command?: string; tool?: string }) => step.command ?? step.tool! } as never;

function workspaceVerb(name: string) {
  return WORKSPACE_FAMILIES[0]!.verbs.find((verb) => (verb.command as { name?: string }).name === name)!;
}

test("5.77 · closing an increment from a checkout whose folder names another project ends its holder's claims on it and on the capability taken under it in the project whose library holds it, writing no closed line to the folder's project; another session's live claim there still refuses the close (regression: the mono-assessment claim closed from storytree's checkout)", async () => {
  await withWorld(async ({ log, project, as }) => {
    await withOtherProject(async (mono) => {
      const { park } = await arcOf(mono);
      const [work, other] = [await park("mark assessments"), await park("grade report")];
      const [story] = (await mono.projectTree()).stories;
      const marking = (await mono.addCapability({ title: "Marking", story: story!.id })).id;
      const inMono = (session: "A" | "B"): ClaimContext => ({ ...as(session), library: mono, project: mono.name });
      const fromStorytree = (session: "A" | "B"): ClaimContext => ({ ...as(session), library: mono });
      assert.ok((await claim(inMono("A"), work, "marking assessments")).ok);
      assert.ok((await claim(inMono("A"), marking, "building marking")).ok);
      assert.ok((await claim(inMono("B"), other, "grading")).ok);

      assert.equal(await closeRefusal(fromStorytree("A"), work), undefined, "its holder closes it");
      await closed(fromStorytree("A"), work, "landed");
      assert.deepEqual((await readClaims(log, mono.name)).map(({ increment, capability, session }) => [increment ?? capability, session]), [[other, "B"]],
        "A's claims on the increment and on the capability under it ended in mono-assessment; B's stands");
      assert.deepEqual((await log.since(mono.name, 0)).lines.flatMap((line) => (line.kind === "closed" ? [[line.session, line.increment, line.disposition]] : [])), [["A", work, "landed"]]);
      assert.deepEqual((await log.since(project, 0)).lines, [], "nothing is written to the folder's project");

      const refused = await closeRefusal(fromStorytree("A"), other);
      assert.equal(refused?.holder.session, "B", "B holds it live in mono-assessment, so A's close from storytree's checkout is refused naming B");
    });
  });
});

test("5.78 · the stale-claim worklist and the session manager's release, by command, read and end claims in the project named, not the folder's, returning its increment there, and the release the worklist prints names that project; without one they act on the folder's project", async () => {
  await withWorld(async ({ log, project, library, as }) => {
    await withOtherProject(async (mono) => {
      const { arc, park } = await arcOf(mono);
      const work = await park("mark assessments");
      assert.ok((await claim({ ...as("A"), library: mono, project: mono.name }, work, "marking assessments")).ok);
      await ageSession(mono.name, "A", 13);
      const context = { ...as("C"), library: reaching(library, mono) } as never;
      const stale = workspaceVerb("stale");
      const release = workspaceVerb("release");

      assert.equal((await stale.act({}, context, COMMAND_WORDS)).text, "No claimed increment is stale.", "the folder's project holds no claim");
      const listed = (await stale.act({ project: mono.name }, context, COMMAND_WORDS)).text;
      assert.match(listed, new RegExp(`^1 claimed increment is stale:\n- ${work}: Claude Code session A \\(marking assessments\\), last seen [^\n]*\\. Gone: storytree workspace release ${work} --holder A --project ${mono.name} --reason <why>\\.$`), listed);

      await assert.rejects(release.act({ work, holder: "A", reason: "gone 13 hours" }, context, COMMAND_WORDS), /A doesn't hold .*, and nobody else does/, "without a project the folder's is read");
      const released = (await release.act({ work, holder: "A", reason: "gone 13 hours", project: mono.name }, context, COMMAND_WORDS)).text;
      assert.equal(released, `Released ${work} for A: gone 13 hours; nobody holds it, so it is a proposal again.`);
      assert.deepEqual(await readClaims(log, mono.name), []);
      assert.deepEqual((await log.since(mono.name, 0)).lines.flatMap((line) => (line.kind === "released" ? [[line.session, line.holder, line.increment, line.reason]] : [])), [["C", "A", work, "gone 13 hours"]]);
      assert.equal(await statusOf(mono, arc, work), "proposal", "the increment is returned in mono-assessment's library");
      assert.deepEqual((await log.since(project, 0)).lines, [], "nothing is written to the folder's project");
    });
  });
});

test("5.78 · the stale_claims and release tools read and end claims in the project named, not the folder's, and the release the worklist names carries that project; without one they act on the folder's project", async () => {
  await withWorld(async ({ log, project, library, as }) => {
    await withOtherProject(async (mono) => {
      await withTempDir(async (folder) => {
        const { park } = await arcOf(mono);
        const [gone, mine] = [await park("mark assessments"), await park("grade report")];
        assert.ok((await claim({ ...as("A"), library: mono, project: mono.name }, gone, "marking assessments")).ok);
        await ageSession(mono.name, "A", 13);
        assert.ok((await claim({ ...as("C"), library: mono, project: mono.name }, mine, "grading")).ok);
        const acts = new Map<string, (args: Record<string, unknown>, call: ToolCall) => Promise<{ text: string; data?: Record<string, unknown>; refused?: boolean }>>();
        sessionTools({ merges: { allOpenPulls: async () => new Map() } }).registerTools?.((name, _description, _input, act) => { acts.set(name, act as never); });
        const call = { library: reaching(library, mono), log, project, caller: { session: "C", harness: "claude-code" }, folder, quietMs: 1_000, writer: {} } as unknown as ToolCall;
        const listed = (answer: { data?: Record<string, unknown> }) => (answer.data?.claims as { increment: string; holder: string; route: string }[]).map(({ increment, holder, route }) => [increment, holder, route]);

        assert.deepEqual(listed(await acts.get("stale_claims")!({}, call)), [], "the folder's project holds no claim");
        const named = await acts.get("stale_claims")!({ project: mono.name }, call);
        assert.deepEqual(listed(named), [[gone, "A", "release"]]);
        assert.ok(named.text.includes(`--holder A --project ${mono.name}`), named.text);

        const unnamed = await acts.get("release")!({ increment: mine }, call);
        assert.equal(unnamed.refused, true, "without a project the folder's is read, where C holds nothing");
        const released = await acts.get("release")!({ increment: mine, project: mono.name }, call);
        assert.equal(released.refused, undefined, released.text);
        assert.equal(released.text, `You released "grade report" (${mine}): nobody holds it, so it is a proposal again.`);
        assert.deepEqual((await readClaims(log, mono.name)).map(({ increment, session }) => [increment, session]), [[gone, "A"]]);
        assert.deepEqual((await log.since(project, 0)).lines, [], "nothing is written to the folder's project");
      });
    });
  });
});

test("5.79 · a claim standing on a closed increment is on the stale-claim worklist routed to release, marked closed, while its holder reads live with an open pull request on its branch, and the session manager's release ends it; a live claim on an open increment is not listed", async () => {
  await withWorld(async ({ log, project, library, as }) => {
    const quietMs = 60_000;
    const { arc, park } = await arcOf(library);
    const [done, open] = [await park("done"), await park("open")];
    assert.ok((await claim(as("A", { branch: "a-branch" }), done, "driving it")).ok);
    assert.ok((await claim(as("B", { branch: "b-branch" }), open, "driving it")).ok);
    await library.closeIncrement(done, { disposition: "landed", pr: "#5", date: "2026-11-20" });
    const pulls = async () => new Map<string, OpenPull>([["a-branch", { number: 5, draft: false, queued: false }], ["b-branch", { number: 6, draft: false, queued: false }]]);

    const worklist = await staleClaims({ log, project, folder: ".", library } as never, { quietMs, allOpenPulls: pulls });
    assert.deepEqual(worklist.claims.map((stale) => [stale.increment, stale.holder, stale.route, (stale as { closed?: true }).closed]), [[done, "A", "release", true]]);
    assert.equal((await readClaim(log, project, done, { quietMs }))?.holder, "live", "A still reads live");

    assert.deepEqual(await releaseFor(as("C", { quietMs }), done, "A", "its increment closed"), { ok: true });
    assert.deepEqual((await readClaims(log, project, { quietMs })).map(({ increment, session }) => [increment, session]), [[open, "B"]]);
    assert.equal(await statusOf(library, arc, done), "closed", "a closed increment is not returned");
  });
});
