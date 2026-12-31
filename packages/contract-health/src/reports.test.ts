import assert from "node:assert/strict";
import { test } from "node:test";

import {
  heldBack as libraryHeldBack,
  NOT_VERIFIED as LIBRARY_NOT_VERIFIED,
  reportContract as libraryReportContract,
  wordAndWhy as libraryWordAndWhy,
  type Library,
} from "@storytree/library";
import { withLibrary } from "@storytree/library/testing/pg";

const reports = () => import("./reports.js");

type Report = typeof libraryReportContract;

async function said(call: () => Promise<unknown>): Promise<{ answer: unknown } | { refusal: string; message: string }> {
  try {
    return { answer: await call() };
  } catch (error) {
    return { refusal: (error as Error).constructor.name, message: (error as Error).message };
  }
}

async function run(library: Library, report: Report) {
  const story = await library.addStory({ title: "Visitor can sign up" });
  const capability = await library.addCapability({ story: story.id, title: "1 · Email form" });
  const bare = await library.addContract({ capability: capability.id, title: "1.1 · Rejects a bad email" });
  const described = await library.addContract({ capability: capability.id, title: "1.2 · Accepts a plus address", description: "A fix that strips the plus would be caught." });
  const caller = { writer: { actor: "session:tester" }, session: "s-1" };

  const calls: [string, Awaited<ReturnType<typeof said>>][] = [];
  const call = async (step: string, made: () => Promise<unknown>): Promise<void> => {
    calls.push([step, await said(made)]);
  };
  await call("red, no description", () => report(library, { contract: bare.id, result: "red" }, caller));
  await call("green, with a note and a harness", () => report(library, { contract: described.id, result: "green", note: "the plus is kept" }, { ...caller, harness: "claude" }));
  await library.recordVerified(described.id, "passing", { by: "ci" });
  await call("red, after a verified run", () => report(library, { contract: described.id, result: "red", note: "broke again" }, caller));
  await call("no contract", () => report(library, { contract: "contract_000000000000", result: "green" }, caller));
  await call("a capability", () => report(library, { contract: capability.id, result: "green" }, caller));

  const ids = new Map([story, capability, bare, described].map(({ id }, at) => [id, `id ${at}`]));
  const comparable = <Read>(read: Read): Read => JSON.parse(JSON.stringify(read)
    .replace(/[a-z.]{1,30}_[0-9a-f]{12}/g, (id) => ids.get(id) ?? ids.set(id, `id ${ids.size}`).get(id)!)
    .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, "a time")
    .replaceAll(library.name, "the project")) as Read;
  const answers = comparable(calls);
  const changes = comparable((await library.changesSince(0)).changes.map(({ seq: _seq, ...change }) => change));
  const reported = (await library.healthHistory(described.id)).filter(({ column }) => column === "reported").map(({ state, by, note }) => ({ state, by, note }));
  return { calls: answers, changes, reported };
}

test("1.3 · Reporting a contract red or green, and the line saying what the worklist holds back, answer as The library's own reportContract and heldBack do", async () => {
  const { reportContract, heldBack } = await reports();

  await withLibrary(async (direct) => {
    await withLibrary(async (fronted) => {
      const own = await run(direct, libraryReportContract);
      const through = await run(fronted, reportContract);

      assert.deepEqual(
        own.calls.flatMap(([step, result]) => ("refusal" in result ? [[step, result.refusal]] : [])),
        [["no contract", "MissingReferenceError"], ["a capability", "MissingReferenceError"]],
        `the library's own run refuses only what it should: ${JSON.stringify(own.calls)}`,
      );
      assert.deepEqual(through.calls, own.calls);
      assert.deepEqual(through.changes, own.changes);
      assert.deepEqual(through.reported, [
        { state: "passing", by: "claude s-1", note: "the plus is kept" },
        { state: "failing", by: "agent s-1", note: "broke again" },
      ]);
    });
  });

  type Items = Parameters<typeof libraryHeldBack>[0];
  const item = (capability: string, waits?: Items[number]["waits"]): Items[number] => ({
    capability,
    title: "1 · Email form",
    story: "story_000000000000",
    status: "untested",
    why: { reason: "not re-run", mover: "agent", contracts: [] },
    since: "2026-12-01T00:00:00.000Z",
    ...(waits === undefined ? {} : { waits }),
  });
  const older = item("a", { since: "2026-12-02T08:15:30.000Z", by: "ci run 1", note: "an older run" });
  const oldest = item("c", { since: "2026-12-01T23:59:59.000Z", note: "the oldest run" });
  const lines: [string, Items, string | undefined][] = [
    ["no items", [], undefined],
    ["nothing held back", [item("a"), item("b")], undefined],
    ["the newest wait's note", [older, item("b", { since: "2026-12-03T17:45:12.000Z", by: "ci run 2", note: "a run on main" }), oldest, item("d")], "3 held back until a test run records them: a run on main, since 2026-12-03 17:45."],
    ["the newest wait's runner, with no note", [older, item("b", { since: "2026-12-04T09:05:00.000Z", by: "ci run 3" })], "2 held back until a test run records them: ci run 3, since 2026-12-04 09:05."],
    ["a wait with neither", [item("b", { since: "2026-12-05T00:00:00.000Z" })], "1 held back until a test run records them: a run, since 2026-12-05 00:00."],
  ];
  for (const [what, items, line] of lines) {
    assert.equal(libraryHeldBack(items), line, `the library's own: ${what}`);
    assert.equal(heldBack(items), line, what);
  }
});

test("1.4 · The words for a capability's health, with why, and the words for health nothing verifies, answer as The library's own wordAndWhy and NOT_VERIFIED do", async () => {
  const { wordAndWhy, NOT_VERIFIED } = await reports();
  const unchecked = "storytree does not check this project's tests yet";
  assert.equal(LIBRARY_NOT_VERIFIED, unchecked, "the library's own words for health nothing verifies");
  assert.equal(NOT_VERIFIED, unchecked);

  type Described = Parameters<typeof libraryWordAndWhy>[0];
  const described = (status: Described["status"], parts: Partial<Described> = {}): Described => ({
    status,
    contracts: [],
    health: { reported: { state: "not-checked" }, verified: { state: "not-checked" } },
    ...parts,
  });
  const contract = (id: string, title: string) => ({ id, title }) as Described["contracts"][number];
  const reportOnly = (state: Described["health"]["reported"]["state"]): Described =>
    described("untested", {
      reportOnly: true,
      health: { reported: { state }, verified: { state: "not-checked" } },
      why: { reason: "no test names it", mover: "agent", contracts: [] },
    });
  const words: [string, Described, string][] = [
    ["no why", described("healthy"), "healthy"],
    ["a why naming no contract", described("proposed", { why: { reason: "not built", mover: "agent", contracts: [] } }), "proposed — not built, the agent's to move"],
    [
      "contracts named by number, in the why's order",
      described("unhealthy", {
        contracts: [contract("c1", "1.1 · Rejects a bad email"), contract("c2", "12.10 · Accepts a plus address")],
        why: { reason: "failing", mover: "agent", contracts: ["c2", "c1"] },
      }),
      "unhealthy — failing, the agent's to move: 12.10, 1.1",
    ],
    [
      "contracts with no number, or not listed, named by id",
      described("untested", { contracts: [contract("c3", "Draws on a phone")], why: { reason: "needs owner", mover: "owner", contracts: ["c3", "c4"] } }),
      "untested — needs owner, the owner's to move: c3, c4",
    ],
    [
      "failing inside nested capabilities",
      described("unhealthy", {
        why: { reason: "failing", mover: "agent", contracts: ["c1"], inside: [{ capability: "a", title: "Backing off" }, { capability: "b", title: "Trying again" }] },
      }),
      "unhealthy — failing inside Backing off, Trying again, the agent's to move",
    ],
    ["report only, passing", reportOnly("passing"), `the agent reports passing; ${unchecked}`],
    ["report only, failing", reportOnly("failing"), `the agent reports failing; ${unchecked}`],
    ["report only, nothing reported", reportOnly("not-checked"), `the agent has reported nothing yet; ${unchecked}`],
  ];
  for (const [what, capability, said] of words) {
    assert.equal(libraryWordAndWhy(capability), said, `the library's own: ${what}`);
    assert.equal(wordAndWhy(capability), said, what);
  }
});
