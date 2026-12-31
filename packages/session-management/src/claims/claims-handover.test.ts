import assert from "node:assert/strict";
import { test } from "node:test";
import { readClaim, readClaims } from "../index.js";
import { queueOf } from "@storytree/leases";
import { withTempDir } from "@storytree/project-and-caller/testing/folders";
import { workRecords } from "@storytree/work-records";
import type { ActivityLog, LogReads } from "../activity/index.js";
import { closeOut, readSessions } from "../sessions/index.js";
import { claim, claimAll, claimClearingOwnerWait, claimRefusal, closed, closeRefusal, holdForPull, letGo, recordQueueRed, recordRed, recordRerun, release, type MergeWatch } from "./index.js";
import { endMergedClaims } from "./merges.js";
import * as standingQueries from "./standing.js";
import { WORKSPACE_FAMILIES } from "./verbs.js";
import { withWorld, arcOf, statusOf, clockPastLastLine } from "../testing/claims-world.js";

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

test("5.45 a hold recorded on a branch other than the one its handing session held the claims on (a cloud lane's harness branch, before the hold's branch was the pull request's head) is still taken over, increment and capability, by a session on the handing session's branch; a session on another branch or the main checkout is refused by it (ADR-1037 D2)", async () => {
  await withWorld(async ({ log, library, project, emailForm, as }) => {
    const { park } = await arcOf(library);
    const work = await park("email form", [emailForm]);
    assert.equal((await claim(as("A", { branch: "feature/signup" }), work, "driving the email form")).ok, true);
    assert.equal((await claim(as("A", { branch: "feature/signup" }), emailForm, "building the email form")).ok, true);
    assert.deepEqual(await holdForPull(as("C"), "A", 12, "claude/harness-branch", work), [work, emailForm]);

    const elsewhere = await claim(as("B", { branch: "feature/other" }), work, "I need the email form");
    assert.ok(!elsewhere.ok && elsewhere.refused === "held" && elsewhere.holder.session === "pull-request-12", "a session on another branch is refused");
    const fromMain = await claim(as("E"), emailForm, "I need the email form");
    assert.ok(!fromMain.ok && fromMain.refused === "held" && fromMain.holder.session === "pull-request-12", "the main checkout is refused");
    assert.deepEqual((await readClaims(log, project)).map(({ session }) => session), ["pull-request-12", "pull-request-12"]);

    const fixer = as("D", { branch: "feature/signup" });
    assert.equal(await claimRefusal(fixer, work), undefined, "its workspace is not refused");
    const increment = await claim(fixer, work, "fix PR #12");
    assert.ok(increment.ok && increment.takenOverFrom?.session === "pull-request-12", increment.ok ? "taken over" : `refused by ${increment.refused === "held" ? increment.holder.session : increment.refused}`);
    const capability = await claim(fixer, emailForm, "fix PR #12");
    assert.ok(capability.ok && capability.takenOverFrom?.session === "pull-request-12", capability.ok ? "taken over" : `refused by ${capability.refused === "held" ? capability.holder.session : capability.refused}`);
    assert.deepEqual((await readClaims(log, project)).map(({ session }) => session), ["D", "D"]);
  });
});

test("5.68 an increment that waits on a capability's claim is not held by the claims its own pull request holds for it: its fix session claims it, and a session on another branch is still refused (ADR-1228 D1, ADR-1037 D2)", async () => {
  await withWorld(async ({ library, emailForm, as }) => {
    const { park } = await arcOf(library);
    const work = await park("email form", [emailForm]);
    assert.ok((await claim(as("A", { branch: "feature/signup" }), work, "driving the email form")).ok);
    assert.ok((await claim(as("A", { branch: "feature/signup" }), emailForm, "building the email form")).ok);
    await workRecords(library).addWait(work, emailForm, "refused: another session holds it");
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

test("5.56 a hand-over also holds the session's claims on the handed increment, and under it (listed or found later), taken on another branch (a cloud lane's worktree branch, its pull request pushed under a branch naming no increment), so that pull request's merge applies the increment's pending plan changes; another increment's claims on another branch stay its own (regression: friction_c302cff5401c)", async () => {
  await withWorld(async ({ log, library, project, emailForm, passwordReset, as }) => {
    const { park } = await arcOf(library);
    const [story] = (await library.projectTree()).stories;
    const resetLink = (await library.addCapability({ title: "Reset link", story: story!.id })).id;
    const lane = await park("email form", [emailForm]);
    const reset = await park("reset link", [resetLink]);
    const worktree = as("A", { branch: "claude/increment-d1c0285bed2d-af953a" });
    assert.ok((await claim(worktree, lane, "driving the email form")).ok);
    assert.ok((await claim(worktree, emailForm, "building the email form")).ok);
    assert.ok((await claim(worktree, passwordReset, "found while building: the reset link's form")).ok, "under the lane's increment, though its list does not name it");
    const other = as("A", { branch: "claude/increment-reset" });
    assert.ok((await claim(other, reset, "driving the reset link")).ok);
    assert.ok((await claim(other, resetLink, "building the reset link")).ok);
    await workRecords(library).pendChange(lane, { record: emailForm, fields: { title: "Address form" } });

    assert.deepEqual(await holdForPull(as("C"), "A", 12, "claude/compassionate-babbage-r9i7pv", lane), [lane, emailForm, passwordReset]);
    assert.deepEqual((await readClaims(log, project)).map(({ increment, capability, session, branch }) => [increment ?? capability, session, branch]), [
      [reset, "A", "claude/increment-reset"],
      [resetLink, "A", "claude/increment-reset"],
      [lane, "pull-request-12", "claude/compassionate-babbage-r9i7pv"],
      [emailForm, "pull-request-12", "claude/compassionate-babbage-r9i7pv"],
      [passwordReset, "pull-request-12", "claude/compassionate-babbage-r9i7pv"],
    ], "the handed increment and each capability under it are held on the pull request's branch; the other increment's claims stay the session's");

    assert.deepEqual((await letGo(as("C"), 12, "PR #12 merged", { merged: true })).sort(), [emailForm, lane, passwordReset].sort());
    assert.equal(((await library.get(emailForm))?.fields as { title?: string } | undefined)?.title, "Address form", "the merge applied the increment's pending change");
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
    await workRecords(library).pendChange(work, { record: emailForm, fields: { title: "Address form" } });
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
    await workRecords(library).pendChange(reset, { record: passwordReset, fields: { title: "Reset link" } });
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
    await workRecords(library).pendChange(work, { record: emailForm, fields: { title: "Address form" } });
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

test("5.84 a fix session the watcher dispatched records the red's fix key as a fix-started line in its own session, and the watcher's red line carries that key when given and no key field when not", async () => {
  await withWorld(async ({ log, project, as }) => {
    const verbs = WORKSPACE_FAMILIES[0]!.verbs;
    const named = (name: string) => verbs.find((verb) => (verb.command as { name?: string }).name === name)!;
    const words = { door: "command" as const, say: (step: { command?: string; tool?: string }) => step.command ?? step.tool! };

    await named("red").act({ pr: "12", increment: "increment_signup", conflict: false, check: ["verify"], fix: "12-abc" }, as("C") as never, words);
    await named("red").act({ pr: "12", increment: "increment_signup", conflict: true, check: [] }, as("C") as never, words);
    const reds = (await log.lines(project, { kinds: ["pr-red"] })) as unknown as Record<string, unknown>[];
    assert.deepEqual(reds.map((line) => [line.session, line.pr, line.increment, line.checks, line.fix]), [
      ["pull-request-12", 12, "increment_signup", ["verify"], "12-abc"],
      ["pull-request-12", 12, "increment_signup", [], undefined],
    ]);
    assert.equal("fix" in reds[1]!, false, "a red dispatched without a key carries no fix field");

    assert.ok(named("fix-started"), "a workspace fix-started verb exists");
    await named("fix-started").act({ pr: "12", increment: "increment_signup", fix: "12-abc" }, as("D") as never, words);
    const started = (await log.lines(project, { kinds: ["fix-started"] } as never)) as unknown as Record<string, unknown>[];
    assert.deepEqual(started.map((line) => [line.session, line.harness, line.pr, line.increment, line.fix]), [["D", "codex", 12, "increment_signup", "12-abc"]], "under the calling session and its harness, not the pull request's holder");
    assert.deepEqual((await log.lines(project, { sessions: ["pull-request-12"], kinds: ["fix-started"] } as never)), [], "nothing is written under the holder");
  });
});

test("5.88 · workspace red accepts --review and --head beside --fix, writes review only on a review line and head when given, and keeps an older unmarked line a valid fix line", async () => {
  await withWorld(async ({ log, project, as }) => {
    const red = WORKSPACE_FAMILIES[0]!.verbs.find((verb) => (verb.command as { name?: string }).name === "red")!;
    const words = { door: "command" as const, say: (step: { command?: string; tool?: string }) => step.command ?? step.tool! };
    await red.act({ pr: "12", increment: "increment_signup", conflict: false, check: ["verify"], fix: "12-abc", head: "aaa111" }, as("C") as never, words);
    await red.act({ pr: "12", increment: "increment_signup", conflict: false, check: [], review: true, head: "bbb222" }, as("C") as never, words);
    await red.act({ pr: "12", increment: "increment_signup", conflict: false, check: [] }, as("C") as never, words);

    const reds = (await log.lines(project, { kinds: ["pr-red"] })) as unknown as Record<string, unknown>[];
    assert.deepEqual(reds.map((line) => [line.fix, line.review, line.head]), [
      ["12-abc", undefined, "aaa111"],
      [undefined, true, "bbb222"],
      [undefined, undefined, undefined],
    ]);
    assert.equal("review" in reds[0]!, false, "a fix line carries no review field");
    assert.equal("review" in reds[2]!, false, "an older unmarked line remains a fix line");
    assert.equal("head" in reds[2]!, false, "an older line carries no head field");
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

test("5.55 · an increment this session already holds counts as taken in a claim of several, even when its claim read idle before the call and a wait has since landed on it: both are held after", async () => {
  await withWorld(async ({ log, library, project, emailForm, as }) => {
    const { park } = await arcOf(library);
    const [held, blocker] = [await park("email form", [emailForm]), await park("design")];
    assert.ok((await claim(as("A"), held, "building the email form")).ok);
    await log.append(project, { session: "A", harness: "claude-code", source: "hook", kind: "session-ended", reason: "other" });
    await workRecords(library).addWait(held, blocker, "the design comes first");
    assert.equal((await readClaim(log, project, held))?.holder, "idle", "quiet before the call");

    const taken = await claimAll(as("A"), [held, emailForm], "building the email form");

    assert.ok(taken.ok, JSON.stringify(taken));
    assert.deepEqual(taken.claims.map((one) => [one.claim.increment ?? one.claim.capability, one.alreadyHeld === true]), [[emailForm, false], [held, true]]);
    assert.deepEqual(
      (await readClaims(log, project)).map((one) => [one.increment ?? one.capability, one.session, one.holder]).sort(),
      [[emailForm, "A", "live"], [held, "A", "live"]].sort(),
    );
  });
});

function countingWhoHolds(log: ActivityLog): () => number {
  let count = 0;
  const whoHolds = [standingQueries.STANDING_CLAIMS, standingQueries.STANDING_BY_INDEX].map((query) => query?.text);
  const counted = <Reads extends LogReads>(reads: Reads): Reads => ({
    ...reads,
    read: (query: Parameters<LogReads["read"]>[0]) => {
      if (whoHolds.includes(query.text)) count += 1;
      return reads.read(query);
    },
  });
  const reading = log.reading.bind(log);
  const locked = log.locked.bind(log);
  log.reading = (project) => counted(reading(project));
  log.locked = (project, work) => locked(project, (inside) => work(counted(inside)));
  return () => count;
}

test("5.139 · one call claiming seven free capabilities holds all seven and reads who holds what, outside the claim lock and under it together, no more often than a claim of one", async () => {
  await withWorld(async ({ log, library, project, emailForm, passwordReset, as }) => {
    const story = await library.addStory({ title: "Visitor can sign in" });
    const seven = [passwordReset];
    for (const title of ["Sign-in form", "Sign-out", "Session cookie", "Remember me", "Locked account", "Audit line"]) {
      seven.push((await library.addCapability({ title, story: story.id })).id);
    }
    const reads = countingWhoHolds(log);

    const single = await claim(as("B"), emailForm, "building the email form");
    const forOne = reads();
    const several = await claimAll(as("A"), seven, "building sign-in");
    const forSeven = reads() - forOne;

    assert.ok(single.ok, JSON.stringify(single));
    assert.ok(several.ok, JSON.stringify(several));
    assert.deepEqual((await readClaims(log, project)).filter(({ session }) => session === "A").map(({ capability }) => capability).sort(), [...seven].sort());
    assert.ok(forOne >= 1 && forSeven >= 1, `who holds what was read ${forSeven} times for seven capabilities and ${forOne} times for one, so a count was missed`);
    assert.ok(forSeven <= forOne, `who holds what was read ${forSeven} times for seven capabilities and ${forOne} times for one`);
  });
});

async function leasesOn(log: ActivityLog, project: string, id: string): Promise<{ session: string | undefined; reason: string }[]> {
  return (await queueOf(await log.leases(), `claim:${project}/${id}`)).map(({ session, reason }) => ({ session, reason }));
}

async function linesAfter(log: ActivityLog, project: string, cursor: number) {
  return (await log.since(project, cursor)).lines.map((line) => [line.kind, line.session, "capability" in line ? line.capability : undefined, "holder" in line ? line.holder : undefined]);
}

test("5.139 · a claim of several refused at its last id, held by another live session, writes one claim-refused line and no claimed or released line, and leaves the claiming session no lease on any of them", async () => {
  await withWorld(async ({ log, library, project, emailForm, passwordReset, as }) => {
    const story = await library.addStory({ title: "Visitor can sign in" });
    const signIn = (await library.addCapability({ title: "Sign-in form", story: story.id })).id;
    const [first, middle, last] = [emailForm, passwordReset, signIn].sort() as [string, string, string];
    assert.ok((await claim(as("B"), last, "fixing the last one")).ok);
    const { cursor } = await log.since(project, 0);

    const refused = await claimAll(as("A"), [last, middle, first], "building sign-up");

    assert.ok(!refused.ok && refused.id === last && refused.refusal.refused === "held", JSON.stringify(refused));
    assert.deepEqual(await linesAfter(log, project, cursor), [["claim-refused", "A", last, "B"]]);
    assert.deepEqual(await leasesOn(log, project, first), []);
    assert.deepEqual(await leasesOn(log, project, middle), []);
    assert.deepEqual(await leasesOn(log, project, last), [{ session: "B", reason: "fixing the last one" }]);
  });
});

function intercepting(log: ActivityLog, overrides: Partial<ActivityLog>): ActivityLog {
  return new Proxy(log, {
    get(target, property) {
      if (property in overrides) return overrides[property as keyof ActivityLog];
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function failingClaimedLine(log: ActivityLog, project: string, id: string): ActivityLog {
  const fail = (line: Parameters<ActivityLog["append"]>[1]): void => {
    if (line.kind === "claimed" && line.capability === id) throw new Error("the claimed line could not be written");
  };
  return intercepting(log, {
    append: async (name, line, options) => {
      fail(line);
      return log.append(name, line, options);
    },
    locked: (name, work) => log.locked(name, (inside) => work({
      ...inside,
      append: async (line) => {
        fail(line);
        return inside.append(line);
      },
    })),
  });
}

function failingLease(log: ActivityLog, project: string, id: string): ActivityLog {
  const bound = <Target extends object>(target: Target, overrides: Record<string, unknown>): Target => new Proxy(target, {
    get(of, property) {
      if (typeof property === "string" && property in overrides) return overrides[property];
      const value = Reflect.get(of, property, of) as unknown;
      return typeof value === "function" ? value.bind(of) : value;
    },
  });
  return intercepting(log, {
    leases: async () => {
      const pool = await log.leases();
      return bound(pool, {
        connect: async () => {
          const client = await pool.connect();
          return bound(client, {
            query: async (text: string, values?: unknown[]) => {
              if (values?.includes(`claim:${project}/${id}`)) throw new Error("the lease could not be taken");
              return client.query(text, values);
            },
          });
        },
      });
    },
  });
}

for (const [what, failing, message] of [
  ["claimed line", failingClaimedLine, /the claimed line could not be written/],
  ["lease", failingLease, /the lease could not be taken/],
] as const) {
  test(`5.139 · a claim of several whose last ${what} fails throws that error and leaves no claimed line and no lease from the call, while a capability the session held before it stays held with its lease`, async () => {
    await withWorld(async ({ log, library, project, emailForm, passwordReset, as }) => {
      const story = await library.addStory({ title: "Visitor can sign in" });
      const signIn = (await library.addCapability({ title: "Sign-in form", story: story.id })).id;
      const signOut = (await library.addCapability({ title: "Sign-out", story: story.id })).id;
      const [held, second, third, last] = [emailForm, passwordReset, signIn, signOut].sort() as [string, string, string, string];
      assert.ok((await claim(as("A"), held, "claimed before the call")).ok);
      const { cursor } = await log.since(project, 0);

      await assert.rejects(claimAll(as("A", { log: failing(log, project, last) }), [last, third, held, second], "building sign-up"), message);

      assert.deepEqual((await linesAfter(log, project, cursor)).filter(([kind]) => kind === "claimed"), []);
      assert.deepEqual((await readClaims(log, project)).map(({ capability, session }) => [capability, session]), [[held, "A"]]);
      assert.deepEqual(await leasesOn(log, project, held), [{ session: "A", reason: "claimed before the call" }]);
      for (const id of [second, third, last]) assert.deepEqual(await leasesOn(log, project, id), [], id);
    });
  });
}

for (const [kind, later] of [
  ["unknown-capability", async () => ({ id: "capability_zzzzzzzzzzzz", names: "capability_zzzzzzzzzzzz" })],
  ["closed", async (library) => {
    const { park } = await arcOf(library);
    const done = await park("done work");
    await workRecords(library).closeIncrement(done, { pr: "#9", disposition: "landed" });
    return { id: done, names: done };
  }],
  ["waiting", async (library) => {
    const { park } = await arcOf(library);
    const [waiter, blocker] = [await park("email form"), await park("design")];
    await workRecords(library).addWait(waiter, blocker, "the design comes first");
    return { id: waiter, names: blocker };
  }],
] as [string, (library: Parameters<typeof arcOf>[0]) => Promise<{ id: string; names: string }>][]) {
  test(`5.139 · a claim of a free capability and a later-sorting id refused as ${kind} answers that refusal at that id, writes no line and leaves neither held nor leased`, async () => {
    await withWorld(async ({ log, library, project, emailForm, as }) => {
      const { id, names } = await later(library);
      const { cursor } = await log.since(project, 0);

      const refused = await claimAll(as("A"), [id, emailForm], "building sign-up");

      assert.ok(!refused.ok, JSON.stringify(refused));
      const { refusal } = refused;
      const named = refusal.refused === "waiting" ? refusal.waits.map(({ on }) => on)
        : refusal.refused === "closed" ? [refusal.increment]
        : refusal.refused === "unknown-capability" ? [refusal.capability]
        : [];
      assert.deepEqual([refused.id, refusal.refused, named], [id, kind, [names]]);
      assert.deepEqual(await linesAfter(log, project, cursor), []);
      assert.deepEqual(await readClaims(log, project), []);
      assert.deepEqual(await leasesOn(log, project, emailForm), []);
      assert.deepEqual(await leasesOn(log, project, id), []);
    });
  });
}

test("5.139 · a claim of several with an earlier id held by another live session and a later unknown one answers the held one", async () => {
  await withWorld(async ({ log, project, emailForm, as }) => {
    assert.ok((await claim(as("B"), emailForm, "building the email form")).ok);
    const { cursor } = await log.since(project, 0);

    const refused = await claimAll(as("A"), ["capability_zzzzzzzzzzzz", emailForm], "building sign-up");

    assert.ok(!refused.ok && refused.refusal.refused === "held", JSON.stringify(refused));
    assert.deepEqual([refused.id, refused.refusal.holder.session], [emailForm, "B"]);
    assert.deepEqual(await linesAfter(log, project, cursor), [["claim-refused", "A", emailForm, "B"]]);
  });
});

test("5.57 a session clearing an owner wait to finish the increment itself claims it first, through that wait, so it holds it from the clear until the close; anything else still holding it refuses the claim and leaves the wait standing", async () => {
  await withWorld(async ({ log, project, library, as }) => {
    const { arc, park } = await arcOf(library);
    const install = await park("real install");
    await workRecords(library).addWaitFor(install, { releaser: "owner", note: "run the install on the old laptop", why: "it unblocks the work" });

    const cleared = await claimClearingOwnerWait(as("A"), install, "finishing the install");
    assert.ok(cleared.ok, JSON.stringify(cleared));
    assert.deepEqual(await workRecords(library).waitsFor(install), [], "the owner wait is cleared");
    assert.equal((await readClaim(log, project, install))?.session, "A", "A holds it the moment the wait is gone, so a dispatcher skips it");
    assert.equal(await statusOf(library, arc, install), "active");
    const late = await claim(as("B"), install, "a pool lane");
    assert.ok(!late.ok && late.refused === "held", "a lane started in between is refused");

    await workRecords(library).closeIncrement(install, { pr: "#9", disposition: "landed" });
    await closed(as("A"), install, "landed");
    assert.equal(await readClaim(log, project, install), undefined, "the close ends the claim");

    const held = await park("held elsewhere");
    await workRecords(library).addWaitFor(held, { releaser: "owner", note: "sign in", why: "it unblocks the work" });
    const blocker = await park("blocker");
    await workRecords(library).addWait(held, blocker, "it needs the blocker");
    const refused = await claimClearingOwnerWait(as("A"), held, "finishing it");
    assert.ok(!refused.ok && refused.refused === "waiting");
    assert.deepEqual(refused.waits.map(({ on }) => on), [blocker], "only what else holds it is named");
    assert.equal((await workRecords(library).waitsFor(held)).length, 1, "the owner wait stands");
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
