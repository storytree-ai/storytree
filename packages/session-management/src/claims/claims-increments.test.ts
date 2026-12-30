import assert from "node:assert/strict";
import { test } from "node:test";
import { connect } from "@storytree/library";
import { openActivityLog } from "../activity/index.js";
import { readClaim, readClaims } from "../index.js";
import { claimFrom, claimsFrom } from "../fold/readings.js";
import { countingStore } from "@storytree/project-and-caller/testing/egress";
import { withTempDir } from "@storytree/project-and-caller/testing/folders";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";
import { closeOut } from "../sessions/index.js";
import { claim, closed, readAttribution, release, releaseFor, type ClaimContext } from "./index.js";
import { withWorld, arcOf, statusOf, clockPastLastLine } from "../testing/claims-world.js";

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
    await workRecords(library).advanceIncrement(active, "active");
    assert.equal((await claim(as("B"), active, "picking it up")).ok, true, "an active one is claimed, not started again");
    assert.equal(await statusOf(library, arc, active), "active");

    const closed = await park("old form");
    await workRecords(library).closeIncrement(closed, { pr: "#3", disposition: "landed" });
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
    await workRecords(library).closeIncrement(finished, { pr: "#3", disposition: "landed" });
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
    await workRecords(library).addWait(confirm, form, "it sends what the form collects");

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
    await workRecords(library).addWait(later.arc, arc, "v2 follows v1");
    const refused = await claim(as("A"), polish, "driving it");
    assert.ok(!refused.ok && refused.refused === "waiting");
    assert.deepEqual(refused.waits, [{ increment: polish, on: arc, reason: "v2 follows v1", forGood: false }], "its arc's wait holds it");

    await workRecords(library).closeIncrement(form, { pr: "#4", disposition: "landed" });
    assert.equal((await claim(as("A"), confirm, "driving it")).ok, true, "the form landed, so the wait released");
    assert.equal(await statusOf(library, arc, confirm), "active");

    const welcome = await park("welcome email");
    const question = await workRecords(library).raiseQuestion({ arc, title: "Which mailer?", stakes: "Cost", statement: "Mailgun or SES?", context: "Both work", options: "Mailgun; SES" });
    await workRecords(library).editIncrement(welcome, { heldOn: [question.id] });
    const onOwner = await claim(as("B"), welcome, "driving it");
    assert.ok(!onOwner.ok && onOwner.refused === "waiting");
    assert.deepEqual(
      onOwner.waits.map(({ increment, on, onOwner: his }) => ({ increment, on, his })),
      [{ increment: welcome, on: question.id, his: true }],
      "held on his open question, it waits on the owner",
    );
    assert.equal(await statusOf(library, arc, welcome), "proposal", "not started");
    await workRecords(library).settleQuestion(question.id, { answer: "Mailgun" });
    assert.equal((await claim(as("B"), welcome, "driving it")).ok, true, "his answer released it");
  });
});

test("5.64 claiming an increment that waits on a capability's claim is refused while another live session holds that capability, directly or on its increment's list, and succeeds once it is released; the claimer's own claim never holds it (ADR-1228 D1)", async () => {
  await withWorld(async ({ library, emailForm, as }) => {
    const { arc, park } = await arcOf(library);
    const expansion = await park("arcs tab expansion", [emailForm]);
    const fix = await park("speed fix");
    await workRecords(library).addWait(fix, emailForm, "refused: another session holds it");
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
    await workRecords(library).editIncrement(second, { capabilities: [emailForm] });
    await workRecords(library).addWait(first, design, "the design comes first");
    await workRecords(library).addWait(second, design, "the design comes first");

    assert.equal((await claim(as("A"), emailForm, "building the form")).ok, true, "every increment naming it waits, and the claim stands");
    const refused = await claim(as("B"), first, "driving the first cut");
    assert.ok(!refused.ok && refused.refused === "waiting", "the waiting increment itself is still refused");
  });
});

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
      const arc = (await workRecords(library).createArc({ title: "Signup", intent: "Build signup", endState: "Signup works" })).id;
      for (let n = 0; n < 150; n++) {
        await workRecords(library).addIncrement({ arc, title: `Done ${n}`, objective: "Done", body: "x".repeat(3000), outcome: { disposition: "landed", pr: `#${n}` } });
      }
      const schema = await workRecords(library).addIncrement({ arc, title: "Schema", objective: "Tables", body: "…" });
      for (let n = 0; n < naming; n++) {
        const part = await workRecords(library).addIncrement({ arc, title: `Part ${n}`, objective: "A part", body: "…", ...(n === 0 ? { capabilities: [emailForm] } : {}) });
        if (n > 0) await workRecords(library).editIncrement(part.id, { capabilities: [emailForm] });
        if (n < naming - 1) await workRecords(library).addWait(part.id, schema.id, "needs the tables");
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
