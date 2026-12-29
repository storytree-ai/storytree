import assert from "node:assert/strict";
import { test } from "node:test";

import { connect, type Library } from "@storytree/library";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";

import { openActivityLog, type ActivityLog } from "../activity/index.js";
import { readClaims } from "../index.js";
import { arcSessions } from "./arc-sessions.js";
import { claim } from "./claims.js";

interface World {
  readonly log: ActivityLog;
  readonly library: Library;
  readonly project: string;
  readonly emailForm: string;
  readonly work: string;
  as(session: "A" | "B"): { readonly library: Library; readonly project: string; readonly session: string; readonly harness: string; readonly folder: string; readonly writer: { readonly actor: string } };
}

async function withWorld(body: (world: World) => Promise<void>): Promise<void> {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    const library = await storytree.openProject(project);
    const story = await library.addStory({ title: "Visitor can sign up" });
    const emailForm = (await library.addCapability({ title: "Email form", story: story.id })).id;
    const arc = await workRecords(library).createArc({ title: "Launch sign-up", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
    const work = (await workRecords(library).addIncrement({ arc: arc.id, title: "Email form work", objective: "Build the form", body: "Red then green" })).id;
    const harnessOf = { A: "claude-code", B: "codex" } as const;
    await body({
      log,
      library,
      project,
      emailForm,
      work,
      as: (session) => ({ library, project, session, harness: harnessOf[session], folder: "/work", writer: { actor: `session:${session}` } }),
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

const held = (claims: readonly { capability?: string | undefined; increment?: string | undefined; session: string; label: string; reason: string; holder: string }[]) =>
  claims.map(({ capability, increment, session, label, reason, holder }) => ({ capability, increment, session, label, reason, holder }));

test("5.1 arcSessions(log).claims reads the claims standing in the log, each with its holder, label and reason", async () => {
  await withWorld(async ({ log, library, project, emailForm, work, as }) => {
    const sessions = arcSessions(log);
    assert.deepEqual(await sessions.claims(as("A")), []);

    assert.equal((await claim({ log, library, project, session: "A", harness: "claude-code" }, emailForm, "building the email form")).ok, true);
    assert.equal((await claim({ log, library, project, session: "B", harness: "codex" }, work, "driving the form")).ok, true);

    assert.deepEqual(held(await sessions.claims(as("A"))), [
      { capability: emailForm, increment: undefined, session: "A", label: "Claude Code", reason: "building the email form", holder: "live" },
      { capability: undefined, increment: work, session: "B", label: "Codex", reason: "driving the form", holder: "live" },
    ]);
  });
});

test("5.1 arcSessions(log).reading folds the standing claims and the lines of the sessions holding them, and no other session's", async () => {
  await withWorld(async ({ log, library, project, emailForm, as }) => {
    const sessions = arcSessions(log);
    assert.equal((await claim({ log, library, project, session: "A", harness: "claude-code" }, emailForm, "building the email form")).ok, true);
    await log.append(project, { session: "B", harness: "codex", source: "hook", kind: "prompt-submitted" });

    const now = Date.now();
    const reading = await sessions.reading(as("A"), now);

    assert.deepEqual(held(reading.fold.claims({ now: new Date(now) })), [{ capability: emailForm, increment: undefined, session: "A", label: "Claude Code", reason: "building the email form", holder: "live" }]);
    assert.deepEqual(reading.fold.sessions({ now: new Date(now) }).map(({ session }) => session), ["A"]);
    assert.deepEqual([...new Set(reading.lines.map(({ session }) => session))], ["A"]);
    assert.ok(reading.lines.some((line) => line.kind === "claimed" && line.capability === emailForm), "the claim's own line is read");
  });
});

test("5.3 arcSessions(log).releaseAsked releases the claims its caller holds on an increment, naming them, and closed ends the claim on it", async () => {
  await withWorld(async ({ log, library, project, work, as }) => {
    const sessions = arcSessions(log);
    const holding = async () => (await readClaims(log, project)).map((one) => one.increment ?? one.capability);

    assert.equal((await claim({ log, library, project, session: "A", harness: "claude-code" }, work, "driving the form")).ok, true);
    assert.deepEqual(await sessions.releaseAsked(as("B"), work), [], "B holds nothing on it");
    assert.deepEqual(await holding(), [work]);
    assert.deepEqual(await sessions.releaseAsked(as("A"), work), [work]);
    assert.deepEqual(await holding(), []);

    assert.equal((await claim({ log, library, project, session: "A", harness: "claude-code" }, work, "driving the form again")).ok, true);
    await workRecords(library).closeIncrement(work, { disposition: "landed", pr: "#9" });
    await sessions.closed(as("A"), work, "landed");
    assert.deepEqual(await holding(), [], "the close ends the claim");
  });
});

test("5.57 arcSessions(log).claimClearingOwnerWait claims the increment through its owner wait and clears it; one another session holds is refused with the workspace refusal text, its wait left standing", async () => {
  await withWorld(async ({ log, library, project, work, as }) => {
    const sessions = arcSessions(log);
    await workRecords(library).addWaitFor(work, { releaser: "owner", note: "run the install", why: "it unblocks the work" });

    const answer = await sessions.claimClearingOwnerWait(as("A"), work, "finishing the install");
    assert.deepEqual(answer, { ok: true });
    assert.deepEqual(await workRecords(library).waitsFor(work), []);
    assert.deepEqual((await readClaims(log, project)).map(({ increment, session }) => [increment, session]), [[work, "A"]]);

    await workRecords(library).addWaitFor(work, { releaser: "owner", note: "run it again", why: "it unblocks the work" });
    const refused = await sessions.claimClearingOwnerWait(as("B"), work, "taking it");
    assert.deepEqual(refused, { ok: false, refused: `${work} is held by Claude Code session A for ${work}: finishing the install; binds: activity is within the claim quiet time. Pick other work; this is free once ${work} closes.` });
    assert.equal((await workRecords(library).waitsFor(work)).length, 1, "the wait stands");
  });
});

test("5.58 arcSessions(log).closeRefusal says who holds an increment when another live session holds it, and nothing to its holder", async () => {
  await withWorld(async ({ log, library, project, work, as }) => {
    const sessions = arcSessions(log);
    assert.equal(await sessions.closeRefusal(as("A"), work), undefined, "nobody holds it");
    assert.equal((await claim({ log, library, project, session: "B", harness: "codex" }, work, "driving it")).ok, true);

    const refused = await sessions.closeRefusal(as("A"), work);
    assert.equal(refused, `"Email form work" (${work}) is held by Codex session B for ${work} (driving it); binds: activity is within the claim quiet time, and only its holder closes it. Release what you still hold and end: its holder, the watcher or the owner closes it.`);
    assert.equal(await sessions.closeRefusal(as("B"), work), undefined, "its holder closes it");
  });
});
