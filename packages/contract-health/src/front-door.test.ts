import assert from "node:assert/strict";
import { test } from "node:test";

import type { Library } from "@storytree/library";
import { withLibrary, withTestClient } from "@storytree/library/testing/pg";

const frontDoor = () => import("./index.js");

const HEALTH_METHODS = [
  "reportHealth", "recordVerified", "recordVerifiedAll", "recordObserved", "recordUnclaimed", "markVerifiedPending", "health", "healthHistory",
  "recordHealthRun", "healthRuns", "pruneHealthRepeats", "healthWorklist", "projectTree",
] as const satisfies readonly (keyof Library)[];

type HealthCalls = Pick<Library, (typeof HEALTH_METHODS)[number]>;
type Method = (...args: unknown[]) => Promise<unknown>;

const BY = { actor: "session:tester" };
const HOUR = 60 * 60 * 1000;
const OBSERVED = { by: "observability-as-proof", reason: "Only the running page shows it.", freshness: "2d", watcher: "the activity watcher" } as const;

async function said(call: () => Promise<unknown>): Promise<{ answer: unknown } | { refusal: string; message: string }> {
  try {
    return { answer: await call() };
  } catch (error) {
    return { refusal: (error as Error).constructor.name, message: (error as Error).message };
  }
}

async function repeatLatest(library: Library, record: string): Promise<void> {
  await withTestClient((client) => client.query(
    `INSERT INTO record_event (record_id, type, action, record, at)
     SELECT record_id, type, 'updated', record, now() FROM record_event WHERE record_id = $1 ORDER BY seq DESC LIMIT 1`,
    [record],
  ), `storytree_${library.name}`);
}

async function run(library: Library, health: HealthCalls) {
  const story = await library.addStory({ title: "Visitor can sign up" });
  const form = await library.addCapability({ story: story.id, title: "1 · Email form" });
  const password = await library.addCapability({ story: story.id, title: "2 · Password" });
  const email = await library.addContract({ capability: form.id, title: "1.1 · Rejects a bad email" });
  const plus = await library.addContract({ capability: form.id, title: "1.2 · Accepts a plus address" });
  const phone = await library.addContract({ capability: form.id, title: "1.3 · Draws on a phone", proof: OBSERVED });
  const long = await library.addContract({ capability: password.id, title: "2.1 · Refuses a short password" });

  const calls: [string, Awaited<ReturnType<typeof said>>][] = [];
  const call = async (step: string, made: () => Promise<unknown>): Promise<void> => {
    calls.push([step, await said(made)]);
  };
  const changed = () => new Map([[story.id, { commit: "abc123def456", at: new Date().toISOString() }]]);
  const later = () => new Date(Date.now() + 48 * HOUR);

  await call("reportHealth", () => health.reportHealth(email.id, "failing", { ...BY, by: "agent tester", note: "red first" }));
  await call("recordVerified", () => health.recordVerified(email.id, "failing", { by: "ci run 1", source: "ci", tests: ["form.test.ts"], note: "expected a refusal" }));
  await call("markVerifiedPending", () => health.markVerifiedPending(long.id, { by: "ci run 2", note: "running on main" }));
  await call("healthWorklist, a run pending", () => health.healthWorklist());
  await call("healthWorklist, changed on main", () => health.healthWorklist({ changed: changed() }));
  await call("recordVerifiedAll", () => health.recordVerifiedAll([
    { contractId: email.id, state: "passing", options: { by: "ci run 3", source: "ci" } },
    { contractId: plus.id, state: "passing", options: { by: "ci run 3", source: "ci" } },
  ]));
  await call("recordObserved", () => health.recordObserved(phone.id, "passing", { machine: "laptop", evidence: "the page drew" }));
  await call("recordUnclaimed", () => health.recordUnclaimed(password.id, "failing", { by: "ci run 3", note: "a test no contract claims failed" }));
  await call("health, contract", () => health.health(email.id));
  await call("health, contract read after its reading went stale", () => health.health(phone.id, { now: new Date(Date.now() + 72 * HOUR) }));
  await call("health, capability", () => health.health(form.id));
  await call("health, story", () => health.health(story.id));
  await call("recordHealthRun", () => health.recordHealthRun({ commit: "abc123def456", by: "ci", source: "ci", run: "991", verdicts: [{ contract: email.id, state: "passing" }, { contract: long.id, state: "failing", note: "took 4 characters" }] }));
  await call("healthRuns", () => health.healthRuns([long.id]));
  await call("projectTree", () => health.projectTree());
  await call("healthWorklist", () => health.healthWorklist());

  await repeatLatest(library, `health_${email.id}_verified`);
  await repeatLatest(library, `health_${plus.id}_verified`);
  await call("healthHistory, with a repeat", () => health.healthHistory(email.id));
  await call("pruneHealthRepeats, dry run", () => health.pruneHealthRepeats({ keep: [plus.id], apply: false, now: later() }));
  await call("pruneHealthRepeats", () => health.pruneHealthRepeats({ keep: [plus.id], apply: true, now: later() }));
  await call("healthHistory, pruned", () => health.healthHistory(email.id));
  await call("healthHistory, kept", () => health.healthHistory(plus.id));

  await call("reportHealth, on a capability", () => health.reportHealth(form.id, "passing"));
  await call("recordVerified, no contract", () => health.recordVerified("contract_000000000000", "passing"));
  await call("recordVerifiedAll, a contract twice", () => health.recordVerifiedAll([{ contractId: long.id, state: "passing" }, { contractId: long.id, state: "failing" }]));
  await call("recordObserved, not proved by observability", () => health.recordObserved(email.id, "passing", { machine: "laptop", evidence: "the page drew" }));
  await call("recordUnclaimed, on a contract", () => health.recordUnclaimed(email.id, "failing"));
  await call("markVerifiedPending, no contract", () => health.markVerifiedPending("contract_000000000000"));

  const ids = new Map([story, form, password, email, plus, phone, long].map(({ id }, at) => [id, `id ${at}`]));
  const comparable = <Read>(read: Read): Read => JSON.parse(JSON.stringify(read)
    .replace(/[a-z.]{1,30}_[0-9a-f]{12}/g, (id) => ids.get(id) ?? ids.set(id, `id ${ids.size}`).get(id)!)
    .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, "a time")
    .replaceAll(library.name, "the project")) as Read;
  const answers = comparable(calls);
  const changes = comparable((await library.changesSince(0)).changes.map(({ seq: _seq, ...change }) => change));
  const held = comparable(await library.list("health")).sort((a, b) => a.id.localeCompare(b.id));
  const runs = comparable(await library.healthRuns([email.id, plus.id, long.id]));
  return { calls: answers, stored: { changes, health: held, runs } };
}

test("1.1 · A health method called through a library's front door gives the same answer or refusal, and leaves the same stored records, as the same call made on that library", async () => {
  const { contractHealth } = await frontDoor();

  await withLibrary(async (library) => {
    assert.deepEqual(HEALTH_METHODS.filter((name) => typeof library[name] !== "function"), [], "every name listed is a method the library offers");
  });

  const stub: Record<string, Method> = Object.fromEntries(HEALTH_METHODS.map((name) => [name, async () => "the method the door was made over"]));
  const handing = contractHealth(stub as unknown as Library) as unknown as Record<string, Method>;
  assert.deepEqual(HEALTH_METHODS.filter((name) => typeof handing[name] !== "function"), [], "every health method is on the front door");
  for (const name of HEALTH_METHODS) {
    const given = [{}, {}, {}];
    const answer = { from: name };
    let received: unknown[] = [];
    stub[name] = async (...args) => {
      received = args;
      return answer;
    };
    assert.strictEqual(await handing[name]!(...given), answer, `${name} answers as the library does`);
    assert.equal(received.length, given.length, `${name} is given every argument`);
    given.forEach((argument, at) => assert.strictEqual(received[at], argument, `${name} is given argument ${at} unchanged`));

    const refusal = new RangeError(`${name} refuses`);
    stub[name] = async () => {
      throw refusal;
    };
    await assert.rejects(handing[name]!(...given), (error) => error === refusal, `${name} refuses as the library does`);
  }

  const narrowed = contractHealth({ projectTree: async () => null } as unknown as Library) as unknown as Record<string, Method>;
  assert.deepEqual(HEALTH_METHODS.filter((name) => typeof narrowed[name] === "function"), ["projectTree"], "a narrowed library's door offers what that library has");

  await withLibrary(async (direct) => {
    await withLibrary(async (fronted) => {
      const own = await run(direct, direct);
      const through = await run(fronted, contractHealth(fronted));

      const refused = own.calls.flatMap(([step, result]) => ("refusal" in result ? [[step, result.refusal]] : []));
      assert.deepEqual(
        refused,
        [
          ["reportHealth, on a capability", "MissingReferenceError"],
          ["recordVerified, no contract", "MissingReferenceError"],
          ["recordVerifiedAll, a contract twice", "RangeError"],
          ["recordObserved, not proved by observability", "RangeError"],
          ["recordUnclaimed, on a contract", "MissingReferenceError"],
          ["markVerifiedPending, no contract", "MissingReferenceError"],
        ],
        `the library's own run refuses only what it should: ${JSON.stringify(own.calls.filter(([, result]) => "refusal" in result))}`,
      );
      const pruned = own.calls.find(([step]) => step === "pruneHealthRepeats")![1] as { answer: { rows: number } };
      assert.equal(pruned.answer.rows, 1, "the library's own run had a repeat to prune, and one more in the kept contract");
      assert.deepEqual(through.calls, own.calls);
      assert.deepEqual(through.stored, own.stored);
    });
  });
});

test("1.2 · Each open library has one front door of its own: with two libraries open together, each one's front door reads and writes only its own library's health, and asking again for the same library gives the same front door", async () => {
  const { contractHealth } = await frontDoor();
  await withLibrary(async (one) => {
    await withLibrary(async (other) => {
      const first = contractHealth(one);
      const second = contractHealth(other);
      assert.strictEqual(contractHealth(one), first, "asked again after another library's door, the same front door");
      assert.strictEqual(contractHealth(other), second);
      assert.notStrictEqual(first, second);

      const plan = async (library: Library, title: string) => {
        const story = await library.addStory({ title });
        const capability = await library.addCapability({ story: story.id, title: "1 · Email form" });
        const contract = await library.addContract({ capability: capability.id, title: "1.1 · Rejects a bad email" });
        return { capability: capability.id, contract: contract.id };
      };
      const ours = await plan(one, "Ours");
      const theirs = await plan(other, "Theirs");

      await first.recordVerified(ours.contract, "failing", { by: "ours" });
      await second.recordVerified(theirs.contract, "passing", { by: "theirs" });
      await first.recordHealthRun({ commit: "abc123def456", by: "ours", verdicts: [{ contract: ours.contract, state: "failing" }] });

      const verified = async (door: typeof first, contract: string) => (await door.health(contract)).verified.state;
      assert.equal(await verified(first, ours.contract), "failing");
      assert.equal(await verified(second, theirs.contract), "passing");
      assert.equal(await verified(first, theirs.contract), "not-checked");
      assert.equal(await verified(second, ours.contract), "not-checked");
      assert.equal((await one.health(ours.contract)).verified.state, "failing");
      assert.equal((await other.health(theirs.contract)).verified.state, "passing");
      assert.equal((await other.health(ours.contract)).verified.state, "not-checked");

      const history = async (door: typeof first, contract: string) => (await door.healthHistory(contract)).map(({ by, state }) => [by, state]);
      assert.deepEqual(await history(first, ours.contract), [["ours", "failing"]]);
      assert.deepEqual(await history(second, theirs.contract), [["theirs", "passing"]]);
      assert.deepEqual(await history(first, theirs.contract), []);
      assert.deepEqual(await history(second, ours.contract), []);

      assert.deepEqual((await first.healthRuns([ours.contract])).map(({ by }) => by), ["ours"]);
      assert.deepEqual(await second.healthRuns([ours.contract]), []);

      const stories = async (door: typeof first) => (await door.projectTree()).stories.map(({ title }) => title);
      assert.deepEqual(await stories(first), ["Ours"]);
      assert.deepEqual(await stories(second), ["Theirs"]);

      assert.deepEqual((await first.healthWorklist()).map(({ capability }) => capability), [ours.capability]);
      assert.deepEqual(await second.healthWorklist(), []);

      await assert.rejects(first.recordVerified(theirs.contract, "failing"), { name: "MissingReferenceError" }, "one library's door does not write another's contract");
      assert.equal(await verified(second, theirs.contract), "passing");
    });
  });
});
