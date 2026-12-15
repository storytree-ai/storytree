import assert from "node:assert/strict";
import { test } from "node:test";

import type { Library } from "@storytree/library";
import { queueOf } from "@storytree/leases";

import { readClaims } from "../index.js";
import * as readings from "../fold/readings.js";
import { withWorld, arcOf } from "../testing/claims-world.js";
import { claim, closed, holdForPull, letGo, release } from "./index.js";
import * as hops from "./claims.js";
import { WORKSPACE_FAMILIES } from "./verbs.js";

const FLAKE = "packages/forms/src/email.test.ts";
const OTHER_FLAKE = "packages/forms/src/phone.test.ts";

async function fixFor(library: Library, flaky: string): Promise<string> {
  const [story] = (await library.projectTree()).stories;
  const parked = await library.investigateFlake({ test: flaky, story: story!.id, seen: "PR #12 at aaa1111", evidence: "PR #12 at aaa1111: timed out", found: "The watcher retried it", by: "the watcher" });
  assert.ok(parked !== undefined, "the flake's investigation is parked");
  return parked;
}

async function handedOver(world: Parameters<Parameters<typeof withWorld>[0]>[0]) {
  const { library, emailForm, as } = world;
  const { park } = await arcOf(library);
  const work = await park("email form", [emailForm]);
  assert.ok((await claim(as("A", { branch: "feature/signup" }), work, "driving the email form")).ok);
  assert.ok((await claim(as("A", { branch: "feature/signup" }), emailForm, "building the email form")).ok);
  assert.deepEqual(await holdForPull(as("C"), "A", 12, "feature/signup"), [work, emailForm]);
  return { work };
}

const capabilityLines = async ({ log, project }: { log: Parameters<Parameters<typeof withWorld>[0]>[0]["log"]; project: string }, capability: string) =>
  (await log.since(project, 0)).lines.filter((line) => (line as { capability?: string }).capability === capability).map((line) => line.kind);

const leaseOf = async ({ log, project }: { log: Parameters<Parameters<typeof withWorld>[0]>[0]["log"]; project: string }, capability: string) =>
  (await queueOf(await log.leases(), `claim:${project}/${capability}`)).map((entry) => entry.session);

const holderOf = async ({ log, project }: { log: Parameters<Parameters<typeof withWorld>[0]>[0]["log"]; project: string }, capability: string) => {
  const found = (await readClaims(log, project)).find((one) => one.capability === capability);
  return found === undefined ? undefined : [found.session, found.holder];
};

test("5.108 · a handed-over pull request's claim on a capability hops straight to the marked fix of a test it is red on: the capability reads live under the fix's holder at once with no release line, and another session is refused naming that holder", async () => {
  await withWorld(async (world) => {
    const { library, emailForm, as } = world;
    await handedOver(world);
    const fix = await fixFor(library, FLAKE);

    const hopped = await hops.hopToFix(as("C"), 12, emailForm, fix, FLAKE, "PR #12 is red on its flaky test");
    assert.deepEqual(hopped, { ok: true, holder: `fix-for-${fix}`, hops: 1 });
    assert.equal(readings.fixHolder(fix), `fix-for-${fix}`);
    assert.deepEqual(await holderOf(world, emailForm), [readings.fixHolder(fix), "live"]);
    assert.deepEqual(await leaseOf(world, emailForm), [readings.fixHolder(fix)], "the lease moved with the claim");
    assert.deepEqual(await capabilityLines(world, emailForm), ["claimed", "claimed", "claimed"], "taken by the session, held for the pull request, hopped: never released in between");

    const refused = await claim(as("B", { branch: "feature/other" }), emailForm, "I need the email form");
    assert.ok(!refused.ok && refused.refused === "held" && refused.holder.session === readings.fixHolder(fix), "a third session is refused naming the fix's holder");
    const onTheBranch = await claim(as("E", { branch: "feature/signup" }), emailForm, "I need the email form");
    assert.ok(!onTheBranch.ok && onTheBranch.refused === "held" && onTheBranch.holder.session === readings.fixHolder(fix), "the pull request's branch is no way in without holding the fix");
  });
});

test("5.108 · a hop is refused not-marked when the fix is not marked with the test the pull request is red on, and not-held when the pull request does not hold the capability, and changes no claim", async () => {
  await withWorld(async (world) => {
    const { library, emailForm, passwordReset, as } = world;
    await handedOver(world);
    const { park } = await arcOf(library, "Unmarked fixes");
    const plain = await park("a fix nobody marked");
    const fix = await fixFor(library, FLAKE);

    const unmarked = await hops.hopToFix(as("C"), 12, emailForm, plain, FLAKE, "PR #12 is red");
    assert.ok(!unmarked.ok && unmarked.refused === "not-marked", JSON.stringify(unmarked));
    const another = await hops.hopToFix(as("C"), 12, emailForm, fix, OTHER_FLAKE, "PR #12 is red");
    assert.ok(!another.ok && another.refused === "not-marked", JSON.stringify(another));
    const free = await hops.hopToFix(as("C"), 12, passwordReset, fix, FLAKE, "PR #12 is red");
    assert.ok(!free.ok && free.refused === "not-held", JSON.stringify(free));
    const elsewhere = await hops.hopToFix(as("C"), 13, emailForm, fix, FLAKE, "PR #13 is red");
    assert.ok(!elsewhere.ok && elsewhere.refused === "not-held", JSON.stringify(elsewhere));

    assert.deepEqual(await holderOf(world, emailForm), ["pull-request-12", "live"], "no refusal moved the claim");
    assert.deepEqual(await capabilityLines(world, emailForm), ["claimed", "claimed"]);
  });
});

test("5.108 · workspace hop <pr> --capability --fix --test --reason performs the hop, and a fix not marked for the test is refused", async () => {
  await withWorld(async (world) => {
    const { library, emailForm, as } = world;
    await handedOver(world);
    const fix = await fixFor(library, FLAKE);
    const hop = WORKSPACE_FAMILIES[0]!.verbs.find((verb) => (verb.command as { name?: string }).name === "hop");
    assert.ok(hop, "the workspace family has a hop verb");
    const words = { door: "command", say: (step: { command?: string; tool?: string }) => step.command ?? step.tool! } as const;

    await assert.rejects(hop.act({ pr: "12", capability: emailForm, fix, test: OTHER_FLAKE, reason: "PR #12 is red" } as never, as("C") as never, words), /not|mark/i);
    assert.deepEqual(await holderOf(world, emailForm), ["pull-request-12", "live"]);

    await hop.act({ pr: "12", capability: emailForm, fix, test: FLAKE, reason: "PR #12 is red" } as never, as("C") as never, words);
    assert.deepEqual(await holderOf(world, emailForm), [readings.fixHolder(fix), "live"]);
    const line = (await world.log.since(world.project, 0)).lines.filter((one) => (one as { capability?: string }).capability === emailForm).at(-1) as { kind: string; session: string; takenOverFrom?: string; hop?: boolean; under?: string; reason?: string };
    assert.deepEqual([line.kind, line.session, line.takenOverFrom, line.hop, line.under, line.reason], ["claimed", readings.fixHolder(fix), "pull-request-12", true, fix, "PR #12 is red"], "the verb's hop line");
    assert.deepEqual(await leaseOf(world, emailForm), [readings.fixHolder(fix)]);
  });
});

test("5.109 · the fix's lane takes the hopped claim and is never refused by the pull request: a session holding the fix increment claims the capability from the fix's holder, and one that does not hold the fix is refused", async () => {
  await withWorld(async (world) => {
    const { library, emailForm, as } = world;
    await handedOver(world);
    const fix = await fixFor(library, FLAKE);
    assert.ok((await hops.hopToFix(as("C"), 12, emailForm, fix, FLAKE, "PR #12 is red")).ok);

    const stranger = await claim(as("B", { branch: "fix/other-branch" }), emailForm, "I want to look at it");
    assert.ok(!stranger.ok && stranger.refused === "held" && stranger.holder.session === readings.fixHolder(fix), "a session that holds no fix is refused");

    const lane = as("D", { branch: "fix/flake" });
    assert.ok((await claim(lane, fix, "fixing the flaky email test")).ok, "the fix's lane claims its increment first");
    const taken = await claim(lane, emailForm, "fixing the flaky email test");
    assert.ok(taken.ok && taken.takenOverFrom?.session === readings.fixHolder(fix), taken.ok ? "taken over from the fix's holder" : JSON.stringify(taken));
    assert.deepEqual(await holderOf(world, emailForm), ["D", "live"]);
    assert.deepEqual((await capabilityLines(world, emailForm)).filter((kind) => kind !== "claim-refused"), ["claimed", "claimed", "claimed", "claimed"], "no release between the hop and the lane's claim");
  });
});

test("5.110 · when the fix closes landed the claim returns to the pull request", async () => {
  await withWorld(async (world) => {
    const { library, emailForm, as } = world;
    await handedOver(world);
    const fix = await fixFor(library, FLAKE);
    assert.ok((await hops.hopToFix(as("C"), 12, emailForm, fix, FLAKE, "PR #12 is red")).ok);

    assert.deepEqual(await leaseOf(world, emailForm), [readings.fixHolder(fix)]);
    await closed(as("C"), fix, "landed");
    assert.deepEqual(await holderOf(world, emailForm), ["pull-request-12", "live"], "closing the fix hands the untouched hop back");
    assert.deepEqual(await leaseOf(world, emailForm), ["pull-request-12"], "and the lease with it");
  });
});

test("5.110 · when the fix's lane that took the capability over releases it, the claim returns to the pull request in a fresh chain", async () => {
  await withWorld(async (world) => {
    const { library, emailForm, as } = world;
    await handedOver(world);
    const fix = await fixFor(library, FLAKE);
    const lane = as("D", { branch: "fix/flake" });
    assert.ok((await hops.hopToFix(as("C"), 12, emailForm, fix, FLAKE, "PR #12 is red")).ok);
    assert.ok((await claim(lane, fix, "fixing the flaky email test")).ok);
    assert.ok((await claim(lane, emailForm, "fixing the flaky email test")).ok);
    assert.deepEqual(await holderOf(world, emailForm), ["D", "live"]);
    assert.deepEqual(await leaseOf(world, emailForm), ["D"]);
    assert.equal((await release(lane, emailForm)).ok, true);
    assert.deepEqual(await holderOf(world, emailForm), ["pull-request-12", "live"], "the lane's release hands it back to the pull request");
    assert.deepEqual(await leaseOf(world, emailForm), ["pull-request-12"], "and the lease with it");
  });
});

test("5.110 · when the fix closes after the pull request was let go, the capability is left unheld: the chain ends, and the let-go ended nothing the fix held", async () => {
  await withWorld(async (world) => {
    const { library, emailForm, as } = world;
    await handedOver(world);
    const fix = await fixFor(library, FLAKE);
    assert.ok((await hops.hopToFix(as("C"), 12, emailForm, fix, FLAKE, "PR #12 is red")).ok);

    await letGo(as("C"), 12, "PR #12 given up");
    assert.deepEqual(await holderOf(world, emailForm), [readings.fixHolder(fix), "live"], "the claim stays with the fix");

    await closed(as("C"), fix, "landed");
    assert.equal(await holderOf(world, emailForm), undefined, "nothing holds it once the fix closes");
    assert.deepEqual(await leaseOf(world, emailForm), [], "and no lease stands");
  });
});

test("5.111 · a claim chain holds at most three hops: hop, return and a second hop make three, so the second fix's close does not return it; a hop asked with three counted is refused cap naming three hops and ADR-1485", async () => {
  await withWorld(async (world) => {
    const { library, emailForm, as } = world;
    await handedOver(world);
    const first = await fixFor(library, FLAKE);
    const second = await fixFor(library, OTHER_FLAKE);

    assert.deepEqual(await hops.hopToFix(as("C"), 12, emailForm, first, FLAKE, "PR #12 is red"), { ok: true, holder: readings.fixHolder(first), hops: 1 });
    await closed(as("C"), first, "landed");
    assert.deepEqual(await holderOf(world, emailForm), ["pull-request-12", "live"], "the first return is the chain's second hop");
    assert.deepEqual(await leaseOf(world, emailForm), ["pull-request-12"]);

    assert.deepEqual(await hops.hopToFix(as("C"), 12, emailForm, second, OTHER_FLAKE, "PR #12 is red on another test"), { ok: true, holder: readings.fixHolder(second), hops: 3 });
    const addressTest = "packages/forms/src/address.test.ts";
    const third = await hops.hopToFix(as("C"), 12, emailForm, await fixFor(library, addressTest), addressTest, "PR #12 is red again");
    assert.ok(!third.ok && third.refused === "cap", JSON.stringify(third));
    assert.ok(!third.ok && third.message.includes("three hops") && third.message.includes("ADR-1485"), !third.ok ? third.message : "");
    assert.deepEqual(await holderOf(world, emailForm), [readings.fixHolder(second), "live"], "the refusal moved nothing");
    assert.deepEqual(await leaseOf(world, emailForm), [readings.fixHolder(second)]);

    await closed(as("C"), second, "landed");
    assert.equal(await holderOf(world, emailForm), undefined, "the return would be the fourth hop, so the chain ends with the second fix");
    assert.deepEqual(await leaseOf(world, emailForm), []);
  });
});

test("5.111 · a chain is counted from the pull request's own hold of the capability: a fresh hold of it starts a chain of three again", async () => {
  await withWorld(async (world) => {
    const { library, emailForm, as } = world;
    const { work } = await handedOver(world);
    const first = await fixFor(library, FLAKE);
    const second = await fixFor(library, OTHER_FLAKE);
    assert.ok((await hops.hopToFix(as("C"), 12, emailForm, first, FLAKE, "PR #12 is red")).ok);
    await closed(as("C"), first, "landed");
    assert.ok((await hops.hopToFix(as("C"), 12, emailForm, second, OTHER_FLAKE, "PR #12 is red again")).ok);
    await closed(as("C"), second, "landed");
    assert.equal(await holderOf(world, emailForm), undefined);

    await letGo(as("C"), 12, "PR #12 given up");
    assert.ok((await claim(as("A", { branch: "feature/signup" }), emailForm, "building the email form again")).ok);
    assert.ok((await claim(as("A", { branch: "feature/signup" }), work, "driving the email form again")).ok);
    assert.deepEqual((await holdForPull(as("C"), "A", 12, "feature/signup")).sort(), [work, emailForm].sort());
    const fresh = await fixFor(library, "packages/forms/src/address.test.ts");
    assert.deepEqual(await hops.hopToFix(as("C"), 12, emailForm, fresh, "packages/forms/src/address.test.ts", "PR #12 is red once more"), { ok: true, holder: readings.fixHolder(fresh), hops: 1 });
  });
});
