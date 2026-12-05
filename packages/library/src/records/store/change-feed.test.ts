// Capability 2 · Store and revert records
import assert from "node:assert/strict";
import { test } from "node:test";

import type { Change, Library } from "@storytree/library";

import { assertIncreasing, at, healthRecord, untyped, withoutSeq, withStorytree } from "../../testing/library-api.js";
import { uniqueProjectName, withTestClient } from "../../testing/pg.js";

test("2.27 changesSince(n) returns only the changes after n, in order, each carrying the cursor to pass next time", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const feed = follower(lib);
    const story = await followTheFirstStory(lib, feed);
    await rollBackAWrite(name);
    const written = await writeAndRefuse(lib, story.id);
    await assertTheRound(feed, written);
    await assertEveryCursor(lib, feed);
    await assertRacedWritesFollowed(lib, feed);
    for (const bad of [-1, 0.5, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "3", null, undefined, {}]) {
      await assert.rejects(lib.changesSince(untyped(bad)), RangeError, `changesSince(${String(bad)})`);
    }
  });
});

function follower(lib: Library) {
  const feed = {
    followed: [] as Change[],
    cursor: 0,
    async follow(): Promise<Change[]> {
      const { changes, cursor: next } = await lib.changesSince(feed.cursor);
      for (const change of changes) assert.ok(change.seq > feed.cursor, `change ${change.seq} comes after the cursor ${feed.cursor}`);
      assert.equal(next, changes.at(-1)?.seq ?? feed.cursor, "the cursor handed back is the last change's seq, or the one passed in when there is none");
      feed.followed.push(...changes);
      feed.cursor = next;
      return changes;
    },
  };
  return feed;
}

type Feed = ReturnType<typeof follower>;

async function followTheFirstStory(lib: Library, feed: Feed) {
  assert.deepEqual(await feed.follow(), [], "a new project has no changes");
  assert.equal(feed.cursor, 0);

  const story = await lib.addStory({ title: "Visitor can sign up" });
  assert.deepEqual(withoutSeq(await feed.follow()), [{ recordId: story.id, type: "story", action: "created", record: story }]);
  assert.deepEqual(await feed.follow(), [], "nothing new since: nothing is handed out twice");
  return story;
}

async function rollBackAWrite(name: string): Promise<void> {
  await withTestClient(async (client) => {
    await client.query("BEGIN");
    await client.query("INSERT INTO record_event (record_id, type, action, record) VALUES ('rolled-back', 'story', 'created', '{}')");
    await client.query("ROLLBACK");
  }, `storytree_${name}`);
}

async function writeAndRefuse(lib: Library, story: string) {
  const capability = await lib.addCapability({ title: "Email form", story });
  const renamed = await lib.editCapability(capability.id, { title: "Signup form" });
  const contract = await lib.addContract({ title: "Rejects a bad email", capability: capability.id });
  const failing = await lib.reportHealth(contract.id, "failing", { by: "agent" });
  const passing = await lib.reportHealth(contract.id, "passing", { by: "agent" });
  const memory = await lib.defineTerm({ term: "Delivery", meaning: "Mailgun needs a verified domain" });
  const reworded = await lib.editNote(memory.id, { meaning: "Mailgun needs a verified sending domain" });
  await lib.retire(memory.id, "folded into a decision");
  const decision = await lib.recordDecision({ status: "accepted", title: "Use Mailgun", text: "Its API is the simplest", frontCoverOf: capability.id });
  assert.equal(await lib.editCapability("capability_000000000000", { title: "Nothing" }), null);
  assert.equal(await lib.editNote(memory.id, { meaning: "Retired, so not edited" }), null);
  await lib.retire(memory.id, "already retired");
  await lib.retire("story_000000000000", "never existed");
  await lib.retire("story_\u0000", "not an id the library can store");
  return { capability, renamed, contract, failing, passing, memory, reworded, decision };
}

async function assertTheRound(feed: Feed, written: Awaited<ReturnType<typeof writeAndRefuse>>): Promise<void> {
  const { capability, renamed, contract, failing, passing, memory, reworded, decision } = written;
  const round = await feed.follow();
  const column = at(round, 3).recordId;
  assert.deepEqual(withoutSeq(round), [
    { recordId: capability.id, type: "capability", action: "created", record: capability },
    { recordId: capability.id, type: "capability", action: "updated", record: renamed },
    { recordId: contract.id, type: "contract", action: "created", record: contract },
    {
      recordId: column,
      type: "health",
      action: "created",
      record: healthRecord(column, { node: contract.id, column: "reported", state: "failing", by: "agent" }, failing.at),
    },
    {
      recordId: column,
      type: "health",
      action: "updated",
      record: healthRecord(column, { node: contract.id, column: "reported", state: "passing", by: "agent" }, failing.at, passing.at),
    },
    { recordId: memory.id, type: "definition", action: "created", record: memory },
    { recordId: memory.id, type: "definition", action: "updated", record: reworded },
    { recordId: memory.id, type: "definition", action: "retired", record: reworded },
    { recordId: decision.id, type: "decision", action: "created", record: decision },
  ]);
  assert.deepEqual(await feed.follow(), []);
}

async function assertEveryCursor(lib: Library, feed: Feed): Promise<void> {
  const whole = await lib.changesSince(0);
  assert.deepEqual(feed.followed, whole.changes);
  assert.equal(feed.cursor, whole.cursor);
  assertIncreasing(whole.changes);
  for (const [n, change] of whole.changes.entries()) {
    assert.deepEqual(await lib.changesSince(change.seq), { changes: whole.changes.slice(n + 1), cursor: whole.cursor }, `changesSince(${change.seq})`);
  }
  assert.deepEqual(await lib.changesSince(whole.cursor + 1000), { changes: [], cursor: whole.cursor + 1000 });
}

async function assertRacedWritesFollowed(lib: Library, feed: Feed): Promise<void> {
  await Promise.all(Array.from({ length: 8 }, () => lib.changesSince(feed.cursor)));
  const before = feed.followed.length;
  let writing = true;
  const writes = Promise.all(Array.from({ length: 8 }, (_, n) => lib.defineTerm({ term: "Delivery", meaning: `Raced note ${n}` }))).finally(() => {
    writing = false;
  });
  writes.catch(() => undefined);
  do {
    await feed.follow();
  } while (writing);
  const raced = await writes;
  await feed.follow();
  assert.deepEqual(
    feed.followed.slice(before).map((change) => change.recordId).sort(),
    raced.map((note) => note.id).sort(),
    "every raced write seen, once",
  );
  assert.deepEqual(feed.followed, (await lib.changesSince(0)).changes, "the whole history, followed with no gap and no repeat");
}

test("2.28 changesSince(n, { types, actions }) hands out only the changes of those types and actions after n, oldest first, with the cursor of the last one it kept", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const first = await lib.addStory({ title: "Visitor can sign up" });
    await lib.editStory(first.id, { title: "Visitor signs up" });
    const capability = await lib.addCapability({ title: "Email form", story: first.id });
    const second = await lib.addStory({ title: "Visitor signs in" });
    await lib.addCapability({ title: "Password form", story: second.id });

    const whole = await lib.changesSince(0);
    const created = await lib.changesSince(0, { types: ["story"], actions: ["created"] });
    assert.deepEqual(created, { changes: whole.changes.filter((change) => change.type === "story" && change.action === "created"), cursor: created.changes.at(-1)!.seq });
    assert.deepEqual(created.changes.map((change) => change.recordId), [first.id, second.id]);
    assert.deepEqual((await lib.changesSince(created.changes[0]!.seq, { types: ["story"], actions: ["created"] })).changes.map((change) => change.recordId), [second.id], "after the cursor only");
    assert.deepEqual((await lib.changesSince(0, { types: ["capability"] })).changes.map((change) => change.recordId), [capability.id, whole.changes.at(-1)!.recordId], "types alone");
    assert.deepEqual((await lib.changesSince(0, { actions: ["updated"] })).changes.map((change) => change.recordId), [first.id], "actions alone");
    assert.deepEqual(await lib.changesSince(created.cursor, { types: ["story"], actions: ["created"] }), { changes: [], cursor: created.cursor }, "nothing kept: the cursor given");
    await assert.rejects(lib.changesSince(0, { actions: untyped(["deleted"]) }), RangeError, "an action no change has is refused");
  });
});

test("2.29 changesSince(n, { fields, healthColumns }) keeps only those record fields, and of health only those columns' changes, with the cursor of the latest change it read past", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await storytree.openProject(name);
    const story = await lib.addStory({ title: "Visitor signs up", text: "A long story no surface reads" });
    const capability = await lib.addCapability({ title: "Email form", story: story.id });
    const contract = await lib.addContract({ title: "Rejects a bad email", capability: capability.id });
    await lib.reportHealth(contract.id, "failing", { by: "agent" });
    await lib.recordVerified(contract.id, "passing");
    await lib.recordVerified(contract.id, "failing");

    const whole = await lib.changesSince(0);
    const thinned = await lib.changesSince(0, { fields: ["title", "story", "node", "column", "state"], healthColumns: ["reported"] });
    const kept = whole.changes.filter((change) => change.type !== "health" || change.record.fields.column === "reported");
    assert.deepEqual(thinned.changes.map((change) => change.seq), kept.map((change) => change.seq), "every change but the verified column's");
    assert.deepEqual(thinned.changes[0]!.record.fields, { title: "Visitor signs up" }, "only the fields asked leave the server");
    assert.deepEqual({ ...thinned.changes[0]!.record, fields: {} }, { ...whole.changes[0]!.record, fields: {} }, "the rest of the record as it was");
    assert.equal(thinned.cursor, whole.cursor, "the cursor of the latest change it read past, though it kept none of the last two");
    assert.deepEqual(await lib.changesSince(thinned.cursor, { healthColumns: ["reported"] }), { changes: [], cursor: thinned.cursor }, "nothing after: the cursor given");
    assert.deepEqual((await lib.changesSince(0, { fields: [] })).changes.map((change) => change.record.fields), whole.changes.map(() => ({})), "no fields asked keeps none");
  });
});
