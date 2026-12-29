import assert from "node:assert/strict";
import { test } from "node:test";
import { type NewLine } from "@storytree/library";
import { waitUntil } from "@storytree/test-waits";
import { openActivityLog, type LockedLog } from "../activity/index.js";
import { lineText, readClaims } from "../index.js";
import { claimsFrom, LONGEST_COMMAND_MS, QUIET_MS, STOPPED_MS } from "../fold/readings.js";
import { testServerUrl } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";
import { readSessions } from "../sessions/index.js";
import { claim, claimRefusal, land, readAttribution, release, releaseFor } from "./index.js";
import { withWorld, arcOf, clockPastLastLine } from "../testing/claims-world.js";
import { FOLD_LINES } from "../sessions/session-lines.js";
import { refusalText } from "../door/tools.js";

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
  await withWorld(async ({ log, library, project, emailForm, as }) => {
    const quietMs = 1_000;
    assert.equal((await claim(as("A"), emailForm, "building the email form")).ok, true);

    const refused = await claim(as("B"), emailForm, "I want it too");
    assert.equal(refused.ok, false);
    assert.ok(!refused.ok && refused.refused === "held");
    assert.match(await refusalText(library, emailForm, refused), /^"1 · Email form" \(capability_[0-9a-f]+\) is held by Claude Code session A/, "the refusal names the held capability by its title");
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
    const quietMs = QUIET_MS;
    assert.ok((await claim(as("A", { quietMs }), emailForm, "building the email form")).ok);
    assert.ok((await claim(as("B", { quietMs }), passwordReset, "password reset")).ok);
    await log.beats.beat(project, "A");
    const beat = (await log.beats.of(project, ["A", "B"])).get("A");
    assert.ok(beat !== undefined && beat.ended === undefined);
    assert.deepEqual([...(await log.beats.of(project, ["A", "B"])).keys()], ["A"], "a session that never beat has none");
    const at = (ms: number) => new Date(Date.parse(beat.at) + ms);
    const holders = async (now: Date) => new Map((await readClaims(log, project, { now, quietMs })).map((one) => [one.session, one]));

    assert.equal((await holders(at(30_000))).get("A")?.holder, "live");
    const stopped = await holders(at(STOPPED_MS + 5_000));
    assert.deepEqual(stopped.get("A")?.quiet?.because, "stopped");
    assert.equal(stopped.get("B")?.holder, "live", "a holder without beats keeps the idle window");

    await log.append(project, { session: "A", harness: "claude-code", source: "hook", kind: "prompt-submitted" }, { at: at(2 * STOPPED_MS).toISOString() });
    assert.equal((await holders(at(2 * STOPPED_MS + 5_000))).get("A")?.holder, "live");

    await log.beats.beat(project, "B", { ended: true });
    assert.ok((await log.beats.of(project, ["B"])).get("B")?.ended);
    const taken = await claim(as("C", { quietMs }), passwordReset, "B ended; taking over");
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
      read: (query) => { if (query.text === FOLD_LINES) historyReads++; return inside.read(query); },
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

      await readClaims(log, project, { restarted });
      assert.deepEqual(await readClaims(log, project, { restarted }), [], "the read freed A's claim");
      const resumed = await claim({ ...as("B"), restarted }, emailForm, "resuming A's work");
      assert.ok(resumed.ok);
      assert.equal(resumed.takenOverFrom, undefined, "A's claim was already free, so there is nothing to take over");
      assert.deepEqual((await readClaims(log, project)).map(({ session }) => session), ["B"]);

      assert.equal((await claim(as("A", { log: mint }), passwordReset, "a live A on mint")).ok, true);
      assert.ok(!(await claim({ ...as("B"), restarted: before }, passwordReset, "not dead")).ok);
    } finally {
      await mint.close();
    }
  });
});

for (const via of ["a machine-started line", "the restarted option"] as const) {
  test(`5.17 a holder whose heartbeat was recorded after its machine restarted outlived the restart, whatever its last line: neither a read nor a take frees it, while a holder with no beat since is freed (${via}; regression: one cloud container's start freed every cloud session's claims, 2026-12-17)`, async () => {
    await withWorld(async ({ log, project, emailForm, passwordReset, as }) => {
      const cloud = await openActivityLog(testServerUrl(), { machine: "vm" });
      try {
        assert.equal((await claim(as("A", { log: cloud }), emailForm, "a cloud lane still working")).ok, true);
        assert.equal((await claim(as("C", { log: cloud }), passwordReset, "a cloud lane that went quiet")).ok, true);
        await clockPastLastLine(log, project, 20, "the clock to pass the cloud lanes' last lines");
        const startedAt = new Date();
        const restarted = { machine: "vm", at: startedAt };
        if (via === "a machine-started line") {
          await log.append(project, { session: "other-container", source: "hook", machine: "vm", kind: "machine-started", startedAt: startedAt.toISOString() });
        }
        await waitUntil(async () => (await log.locked(project, (locked) => locked.now())).getTime() > startedAt.getTime() + 20, 1_000, "the server clock to pass the restart");
        await log.beats.beat(project, "A");
        const options = via === "the restarted option" ? { restarted } : {};

        const refused = await claim({ ...as("B"), ...options }, emailForm, "taking A's claim for the restart");
        assert.ok(!refused.ok && refused.refused === "held", `A's beat outlived the restart: ${JSON.stringify(refused)}`);
        const lines = (await log.since(project, 0)).lines;
        assert.deepEqual(lines.filter((line) => line.kind === "released").map((line) => [line.kind === "released" ? line.holder : undefined, line.kind === "released" ? line.capability : undefined]), [["C", passwordReset]], "the refused take freed only the holder with no beat since");

        const standing = await readClaims(log, project, options);
        assert.deepEqual(standing.map(({ session, holder }) => [session, holder]), [["A", "live"]], "the read leaves A live, and C is gone");
        assert.equal((await log.since(project, 0)).lines.filter((line) => line.kind === "released").length, 1, "the read released nothing of A's");
      } finally {
        await cloud.close();
      }
    });
  });
}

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
        const arc = await workRecords(library).createArc({ title: "Signup", intent: "Build signup", endState: "Signup works" });
        id = (await workRecords(library).addIncrement({ arc: arc.id, title: "Form", objective: "Build form", body: "Red then green" })).id;
        await workRecords(library).advanceIncrement(id, "active");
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
