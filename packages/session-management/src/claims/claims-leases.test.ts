import assert from "node:assert/strict";
import { test } from "node:test";
import { holdLease, queueOf } from "@storytree/leases";
import { type Library } from "@storytree/library";
import { saysUnreachable } from "@storytree/library/connection-error";
import { withTempDir } from "@storytree/project-and-caller/testing/folders";
import { type Pool } from "pg";
import { type ActivityLog } from "../activity/index.js";
import { pullHolder } from "../fold/readings.js";
import { closeOut } from "../sessions/index.js";
import { openActivityLog } from "../activity/index.js";
import { readClaims } from "../index.js";
import { testServerUrl } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";
import { claim, closed, holdForPull, land, letGo, release, releaseFor, type MergeWatch } from "./index.js";
import { endMergedClaims } from "./merges.js";
import { arcOf, clockPastLastLine, withWorld } from "../testing/claims-world.js";

const keyOf = (project: string, id: string): string => `claim:${project}/${id}`;

async function leasesOn(log: ActivityLog, project: string, id: string): Promise<{ session: string | undefined; reason: string }[]> {
  return (await queueOf(await log.leases(), keyOf(project, id))).map(({ session, reason }) => ({ session, reason }));
}

async function storedWaitsOn(library: Library, id: string): Promise<string[]> {
  const fields = (await library.get(id))?.fields as { waits?: { on: string }[] } | undefined;
  return (fields?.waits ?? []).map(({ on }) => on);
}

function withDeadLeases(log: ActivityLog): ActivityLog {
  const refused = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), { code: "ECONNREFUSED" });
  const dead = { connect: async () => { throw refused; }, query: async () => { throw refused; } } as unknown as Pool;
  return new Proxy(log, {
    get(target, property) {
      if (property === "leases") return async () => dead;
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

test("5.93 · a granted capability claim and increment claim each leave exactly one lease on their key naming the holder session and reason, and another session's refused claim adds none", async () => {
  await withWorld(async ({ log, library, project, emailForm, as }) => {
    const { park } = await arcOf(library);
    const work = await park("email form");
    assert.deepEqual(await leasesOn(log, project, emailForm), [], "nothing holds it yet");

    const first = await claim(as("A"), emailForm, "building the email form");
    assert.equal(first.ok, true, JSON.stringify(first));
    const driving = await claim(as("A"), work, "driving the email form");
    assert.equal(driving.ok, true, JSON.stringify(driving));
    assert.deepEqual(await leasesOn(log, project, emailForm), [{ session: "A", reason: "building the email form" }]);
    assert.deepEqual(await leasesOn(log, project, work), [{ session: "A", reason: "driving the email form" }]);

    const again = await claim(as("A"), emailForm, "building the email form");
    assert.equal(again.ok && again.alreadyHeld, true, "A's second claim is the same hold");
    assert.equal((await leasesOn(log, project, emailForm)).length, 1, "a repeated claim adds no second lease");

    const refused = await claim(as("B"), emailForm, "I want it too");
    assert.ok(!refused.ok && refused.refused === "held", JSON.stringify(refused));
    const refusedIncrement = await claim(as("B"), work, "I want it too");
    assert.ok(!refusedIncrement.ok && refusedIncrement.refused === "held", JSON.stringify(refusedIncrement));
    assert.deepEqual(await leasesOn(log, project, emailForm), [{ session: "A", reason: "building the email form" }], "the refusal adds none and A keeps its lease");
    assert.deepEqual(await leasesOn(log, project, work), [{ session: "A", reason: "driving the email form" }]);
  });
});

test("5.93 · a holder's release, a landing and the session manager's releaseFor each leave no lease on the key they ended", async () => {
  await withWorld(async ({ log, project, emailForm, passwordReset, as }) => {
    const quietMs = 1;
    assert.equal((await claim(as("A"), emailForm, "building the email form")).ok, true);
    assert.equal((await leasesOn(log, project, emailForm)).length, 1);
    assert.deepEqual(await release(as("A"), emailForm), { ok: true });
    assert.deepEqual(await leasesOn(log, project, emailForm), [], "released");

    assert.equal((await claim(as("A"), emailForm, "building the email form")).ok, true);
    assert.equal((await leasesOn(log, project, emailForm)).length, 1);
    assert.equal((await land(as("A"), emailForm)).ok, true);
    assert.deepEqual(await leasesOn(log, project, emailForm), [], "landed");

    assert.equal((await claim(as("C"), passwordReset, "fixing the reset link")).ok, true);
    assert.equal((await leasesOn(log, project, passwordReset)).length, 1);
    await clockPastLastLine(log, project, quietMs + 5, "C to be quiet for longer than the quiet time");
    assert.deepEqual(await releaseFor(as("B", { quietMs }), passwordReset, "C", "quiet, messaged"), { ok: true });
    assert.deepEqual(await leasesOn(log, project, passwordReset), [], "released by the session manager");
  });
});

test("5.93 · closing an increment leaves no lease on it or on the capability claims taken under it, and one claimed before it stands", async () => {
  await withWorld(async ({ log, library, project, emailForm, passwordReset, as }) => {
    const { park } = await arcOf(library);
    const work = await park("email form");
    assert.equal((await claim(as("A"), passwordReset, "fixing the reset link")).ok, true);
    assert.equal((await claim(as("A"), work, "driving the email form")).ok, true);
    assert.equal((await claim(as("A"), emailForm, "building the email form")).ok, true);
    for (const id of [passwordReset, work, emailForm]) assert.equal((await leasesOn(log, project, id)).length, 1, id);

    await closed(as("A"), work, "landed");
    assert.deepEqual(await leasesOn(log, project, work), [], "the increment's lease ends");
    assert.deepEqual(await leasesOn(log, project, emailForm), [], "the capability claimed under it ends with it");
    assert.deepEqual(await leasesOn(log, project, passwordReset), [{ session: "A", reason: "fixing the reset link" }], "one claimed before it stands");
  });
});

test("5.93 · holdForPull moves each lease to the pull request's holder session, and letting the pull request go leaves no lease", async () => {
  await withWorld(async ({ log, library, project, emailForm, as }) => {
    const { park } = await arcOf(library);
    const work = await park("email form", [emailForm]);
    const a = as("A", { branch: "feature/signup" });
    assert.equal((await claim(a, work, "driving the email form")).ok, true);
    assert.equal((await claim(a, emailForm, "building the email form")).ok, true);

    assert.deepEqual(await holdForPull(as("C"), "A", 12, "feature/signup"), [work, emailForm]);
    for (const id of [work, emailForm]) {
      assert.deepEqual((await leasesOn(log, project, id)).map(({ session }) => session), [pullHolder(12)], `${id} is held by the pull request alone`);
    }

    assert.deepEqual(await letGo(as("C"), 12, "pull request closed"), [emailForm, work]);
    for (const id of [work, emailForm]) assert.deepEqual(await leasesOn(log, project, id), [], `${id} let go`);
  });
});

test("5.93 · a claim whose branch's pull request merged leaves no lease once the merge ends it, and a claim on another branch keeps its lease", async () => {
  await withWorld(async ({ log, project, emailForm, passwordReset, as }) => {
    assert.equal((await claim(as("A", { branch: "feature/signup" }), emailForm, "building the email form")).ok, true);
    assert.equal((await claim(as("B", { branch: "feature/reset" }), passwordReset, "building the reset")).ok, true);
    assert.equal((await leasesOn(log, project, emailForm)).length, 1);

    const mergedAt = new Date(Date.now() + 60_000).toISOString();
    const merges: MergeWatch = { mergedPulls: async (_folder, branch) => (branch === "feature/signup" ? [{ number: 7, mergedAt }] : []), everyMs: 0 };
    await endMergedClaims({ log, project, folder: "/work/site", session: "C", harness: "claude-code", source: "tool" }, merges);

    assert.equal((await log.since(project, 0)).lines.filter((line) => line.kind === "merged").length, 1, "the merge ended exactly one claim");
    assert.deepEqual(await leasesOn(log, project, emailForm), [], "the merged claim's lease ends");
    assert.deepEqual(await leasesOn(log, project, passwordReset), [{ session: "B", reason: "building the reset" }], "the claim on another branch stands");
  });
});

test("5.93 · a session's close-out leaves no lease on the claims it released, and another session's lease stays", async () => {
  await withWorld(async ({ log, library, project, emailForm, passwordReset, as }) => {
    const { park } = await arcOf(library);
    const work = await park("email form");
    const other = await park("welcome email");
    assert.equal((await claim(as("A"), work, "driving the email form")).ok, true);
    assert.equal((await claim(as("A"), emailForm, "building the email form")).ok, true);
    assert.equal((await claim(as("B"), passwordReset, "fixing the reset link")).ok, true);
    assert.equal((await claim(as("B"), other, "driving the welcome email")).ok, true);
    for (const id of [work, emailForm]) assert.equal((await leasesOn(log, project, id)).length, 1, id);

    await withTempDir(async (home) => {
      const { released } = await closeOut(as("A"), { safe: true, why: "done" }, { home });
      assert.deepEqual([...released].sort(), [emailForm, work].sort());
    });

    for (const id of [work, emailForm]) assert.deepEqual(await leasesOn(log, project, id), [], `${id} released by the close-out`);
    assert.deepEqual(await leasesOn(log, project, passwordReset), [{ session: "B", reason: "fixing the reset link" }]);
    assert.deepEqual(await leasesOn(log, project, other), [{ session: "B", reason: "driving the welcome email" }]);
  });
});

test("5.94 · a live claim recorded only as a claimed line still refuses another session's claim naming its holder, and afterwards the key holds a lease for that holder", async () => {
  await withWorld(async ({ log, project, emailForm, as }) => {
    await log.append(project, { session: "A", harness: "claude-code", source: "tool", kind: "claimed", capability: emailForm, reason: "taken before leases" });
    assert.deepEqual(await leasesOn(log, project, emailForm), [], "no lease yet");

    const refused = await claim(as("B"), emailForm, "I want it too");
    assert.ok(!refused.ok && refused.refused === "held", JSON.stringify(refused));
    assert.equal(refused.holder.session, "A");
    assert.equal(refused.holder.reason, "taken before leases");
    assert.deepEqual(await leasesOn(log, project, emailForm), [{ session: "A", reason: "taken before leases" }], "the holder's lease was adopted and B's refused claim added none");
  });
});

test("5.94 · when the claimant has a lease row of its own on a key whose claim the log shows another session holding live, its claim is refused naming that holder with a claim-refused line, and afterwards the key holds the holder's lease and not the claimant's", async () => {
  await withWorld(async ({ log, project, emailForm, as }) => {
    await log.append(project, { session: "A", harness: "claude-code", source: "tool", kind: "claimed", capability: emailForm, reason: "taken before leases" });
    const own = await holdLease({
      db: await log.leases(),
      key: keyOf(project, emailForm),
      holder: { reason: "B's own row", machine: "elsewhere", pid: 4243, session: "B" },
      live: () => true,
    });
    assert.equal(own.ok, true);

    const refused = await claim(as("B"), emailForm, "I want it too");
    assert.ok(!refused.ok && refused.refused === "held", JSON.stringify(refused));
    assert.equal(refused.holder.session, "A");
    const refusals = (await log.since(project, 0)).lines.filter((line) => line.kind === "claim-refused");
    assert.deepEqual(refusals.map((line) => line.kind === "claim-refused" && [line.session, line.holder, line.capability]), [["B", "A", emailForm]]);
    assert.deepEqual(await leasesOn(log, project, emailForm), [{ session: "A", reason: "taken before leases" }], "A's lease, not B's");
  });
});

test("5.94 · a lease left on a key whose claim the log shows ended does not refuse: the next claim is granted and the key holds only the new holder's lease", async () => {
  await withWorld(async ({ log, project, emailForm, passwordReset, as }) => {
    assert.equal((await claim(as("A"), emailForm, "building the email form")).ok, true);
    assert.equal((await leasesOn(log, project, emailForm)).length, 1);
    await log.append(project, { session: "A", harness: "claude-code", source: "tool", kind: "released", capability: emailForm });

    const granted = await claim(as("B"), emailForm, "taking the freed form");
    assert.equal(granted.ok, true, JSON.stringify(granted));
    assert.deepEqual(await leasesOn(log, project, emailForm), [{ session: "B", reason: "taking the freed form" }], "A's leftover lease is gone");

    const stranded = await holdLease({
      db: await log.leases(),
      key: keyOf(project, passwordReset),
      holder: { reason: "stranded", machine: "elsewhere", pid: 4242, session: "A" },
      live: () => true,
    });
    assert.equal(stranded.ok, true);
    const next = await claim(as("C"), passwordReset, "nobody holds the reset in the log");
    assert.equal(next.ok, true, JSON.stringify(next));
    assert.deepEqual(await leasesOn(log, project, passwordReset), [{ session: "C", reason: "nobody holds the reset in the log" }]);
  });
});

test("5.95 · when the lease pool is unreachable a capability claim and an increment claim reject with an error that names the outage, and the log holds no claimed line for either", async () => {
  await withWorld(async ({ log, library, project, emailForm, as }) => {
    const { park } = await arcOf(library);
    const work = await park("email form");
    const broken = as("A", { log: withDeadLeases(log) });
    for (const id of [emailForm, work]) {
      await assert.rejects(
        claim(broken, id, "building it"),
        (error: unknown) => error instanceof Error && saysUnreachable(error),
        `${id}: a claim the core cannot hold fails safe`,
      );
    }
    assert.deepEqual((await log.since(project, 0)).lines.filter((line) => line.kind === "claimed"), []);
  });
});

test("5.96 · a successful claim of an increment waiting on a capability no other live session holds leaves its stored waits without that wait", async () => {
  await withWorld(async ({ library, emailForm, as }) => {
    const { park } = await arcOf(library);
    const fix = await park("speed fix");
    await workRecords(library).addWait(fix, emailForm, "refused: another session holds it");
    assert.deepEqual(await storedWaitsOn(library, fix), [emailForm], "the earlier refused start left its wait");

    const answer = await claim(as("B"), fix, "fixing speed");
    assert.equal(answer.ok, true, JSON.stringify(answer));
    assert.deepEqual(await storedWaitsOn(library, fix), [], "it no longer reads as waiting on the capability");
  });
});

test("5.96 · while another live session holds the capability the increment claim is refused waiting and its stored wait stays", async () => {
  await withWorld(async ({ library, emailForm, as }) => {
    const { park } = await arcOf(library);
    const fix = await park("speed fix");
    await workRecords(library).addWait(fix, emailForm, "refused: another session holds it");
    assert.equal((await claim(as("C"), emailForm, "building the form")).ok, true);

    const answer = await claim(as("B"), fix, "fixing speed");
    assert.ok(!answer.ok && answer.refused === "waiting", JSON.stringify(answer));
    assert.deepEqual(await storedWaitsOn(library, fix), [emailForm], "the wait stays");
  });
});

async function releasedBy(log: ActivityLog, project: string): Promise<{ id: string | undefined; holder: string | undefined; reason: string | undefined }[]> {
  return (await log.since(project, 0)).lines.flatMap((line) =>
    line.kind === "released" ? [{ id: line.capability ?? line.increment, holder: line.holder, reason: line.reason }] : [])
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
}

test("5.106 · a holder its own machine reads dead is freed by the next readClaims: each of its claims ends with a released line naming the holder and the restart, its leases go, another session's claim and lease stand, and a second read frees nothing more", async () => {
  await withWorld(async ({ log, library, project, emailForm, passwordReset, as }) => {
    const mint = await openActivityLog(testServerUrl(), { machine: "mint" });
    try {
      const { park } = await arcOf(library);
      const work = await park("welcome email");
      assert.equal((await claim(as("A", { log: mint }), emailForm, "building the email form")).ok, true);
      assert.equal((await claim(as("A", { log: mint }), passwordReset, "fixing the reset link")).ok, true);
      assert.equal((await claim(as("B"), work, "driving the welcome email")).ok, true);
      const restarted = { machine: "mint", at: new Date(Date.now() + 1_000) };

      await readClaims(log, project, { restarted });

      const released = await releasedBy(log, project);
      assert.deepEqual(released.map(({ id, holder }) => [id, holder]), [emailForm, passwordReset].sort().map((id) => [id, "A"]), "one released line for each of A's claims, naming A");
      for (const { reason } of released) assert.match(reason ?? "", /restart/i, "the reason names the restart");
      assert.deepEqual(await leasesOn(log, project, emailForm), [], "A's lease on the first claim is gone");
      assert.deepEqual(await leasesOn(log, project, passwordReset), [], "A's lease on the second claim is gone");
      assert.deepEqual(await leasesOn(log, project, work), [{ session: "B", reason: "driving the welcome email" }], "B's lease stands");
      assert.deepEqual((await readClaims(log, project)).map(({ session }) => session), ["B"], "only B still holds a claim");

      await readClaims(log, project, { restarted });
      assert.equal((await releasedBy(log, project)).length, 2, "a second read frees nothing more");
    } finally {
      await mint.close();
    }
  });
});

test("5.106 · a claim by another session frees a holder its own machine reads dead on a different claim, but the claim being taken stays a takeover with no released line", async () => {
  await withWorld(async ({ log, project, emailForm, passwordReset, as }) => {
    const mint = await openActivityLog(testServerUrl(), { machine: "mint" });
    try {
      assert.equal((await claim(as("A", { log: mint }), emailForm, "building the email form")).ok, true);
      assert.equal((await claim(as("A", { log: mint }), passwordReset, "fixing the reset link")).ok, true);
      const restarted = { machine: "mint", at: new Date(Date.now() + 1_000) };

      const taken = await claim({ ...as("C"), restarted }, emailForm, "A's machine restarted");
      assert.ok(taken.ok, JSON.stringify(taken));
      assert.equal(taken.takenOverFrom?.session, "A", "the claim being taken is a takeover");
      const claimed = (await log.since(project, 0)).lines.findLast((line) => line.kind === "claimed");
      assert.ok(claimed?.kind === "claimed" && claimed.takenOverFrom === "A" && claimed.takenBecause === "restart");

      const released = await releasedBy(log, project);
      assert.deepEqual(released.map(({ id, holder }) => [id, holder]), [[passwordReset, "A"]], "A's other claim was freed, the one taken was not released");
      assert.match(released[0]?.reason ?? "", /restart/i);
      assert.deepEqual(await leasesOn(log, project, passwordReset), [], "the freed claim's lease is gone");
      assert.deepEqual(await leasesOn(log, project, emailForm), [{ session: "C", reason: "A's machine restarted" }], "the taken claim's lease is C's alone");
    } finally {
      await mint.close();
    }
  });
});

test("5.106 · a holder on another machine whose own machine wrote no restart since it was last seen is never freed from here, even when the reader's machine restarted, and is freed once its own machine's restart line is written", async () => {
  await withWorld(async ({ log, project, emailForm, passwordReset, as }) => {
    const laptop = await openActivityLog(testServerUrl(), { machine: "laptop" });
    try {
      assert.equal((await claim(as("A", { log: laptop }), emailForm, "building the email form")).ok, true);
      const restarted = { machine: "mint", at: new Date(Date.now() + 1_000) };

      assert.deepEqual((await readClaims(log, project, { restarted })).map(({ session, holder }) => [session, holder]), [["A", "live"]], "this machine's restart does not end it");
      assert.equal((await claim({ ...as("B"), restarted }, passwordReset, "another claim, from the restarted machine")).ok, true);
      assert.deepEqual(await releasedBy(log, project), [], "neither the read nor the take freed it");
      assert.deepEqual(await leasesOn(log, project, emailForm), [{ session: "A", reason: "building the email form" }]);

      await clockPastLastLine(log, project, 20, "the clock to pass A's last line");
      await log.append(project, { session: "observer", source: "hook", machine: "laptop", kind: "machine-started", startedAt: new Date().toISOString() });
      await readClaims(log, project, { restarted });

      assert.deepEqual((await releasedBy(log, project)).map(({ id, holder }) => [id, holder]), [[emailForm, "A"]], "its own machine's restart line frees it");
      assert.deepEqual(await leasesOn(log, project, emailForm), [], "its lease is gone");
      assert.deepEqual(await leasesOn(log, project, passwordReset), [{ session: "B", reason: "another claim, from the restarted machine" }], "B's claim stands");
    } finally {
      await laptop.close();
    }
  });
});
