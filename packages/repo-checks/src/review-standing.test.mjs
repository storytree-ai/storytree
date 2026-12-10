import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { HANDED, MINE, NOT_HANDED, OTHERS_ONLY, RETAKEN, WHOLE_TAKEN, createLedger, seedLedger } from "./testing/review-ledger.mjs";
import { REVIEW_LEDGER, handedContracts, reviewProblems, reviewVerdict, touchedSlices } from "./review-standing.mjs";

let ledger;
let ids;

before(async () => {
  ledger = await createLedger();
  ids = await seedLedger(ledger.owner);
});

after(async () => {
  await ledger?.close();
});

const both = ["code", "test"];

function standingRows(verdict) {
  return verdict.standing.map((each) => ({ ...each, id: String(each.id) }));
}

test("4.48 the review ledger the check reads is the database storytree-quality", () => {
  assert.equal(REVIEW_LEDGER, "storytree-quality");
});

test("4.48 a finding stands when unanswered or rejected and not accepted, in any slice, of this project and increment only, in id order, each with its slice, check, file and line", async () => {
  const verdict = await reviewVerdict(ledger.owner, { project: "storytree", increment: MINE, touched: [], handed: new Set() });
  assert.deepEqual(standingRows(verdict), [
    { id: ids.unanswered, slice: "code", check: "code-correctness", file: "packages/till/src/drawer.mjs", line: 7, found: "the drawer opens twice" },
    { id: ids.rejected, slice: "test", check: "test-weakening", file: "packages/till/src/drawer.test.mjs", line: 12, found: "a test asserts nothing" },
    { id: ids.coveringHanded, slice: "whole", check: "covering-test", file: "packages/till/src/receipt.mjs", line: 3, found: `contract ${HANDED} has no test that covers it` },
    { id: ids.coveringOther, slice: "whole", check: "covering-test", file: "packages/till/src/receipt.mjs", line: 4, found: `contract ${NOT_HANDED} has no test that covers it` },
    { id: ids.notCovering, slice: "code", check: "code-correctness", file: "packages/till/src/receipt.mjs", line: 5, found: `contract ${HANDED} is read wrongly` },
    { id: ids.whole, slice: "whole", check: "out-of-kind", file: "README.md", line: 1, found: "the whole change forgot the till" },
  ]);
  assert.deepEqual(verdict.unreviewed, []);
});

test("4.48 a finding stands for the project asked about, never another project's, and an increment with no finding has none standing", async () => {
  const other = await reviewVerdict(ledger.owner, { project: "other", increment: MINE, touched: [], handed: new Set() });
  assert.deepEqual(standingRows(other).map(({ id }) => id), [ids.otherProject]);
  const quiet = await reviewVerdict(ledger.owner, { project: "storytree", increment: WHOLE_TAKEN, touched: [], handed: new Set() });
  assert.deepEqual(quiet, { standing: [], unreviewed: [] });
});

test("4.48 a covering-test finding on a contract handed to another increment does not stand, while another contract's, and another check's on the handed contract, still do", async () => {
  const verdict = await reviewVerdict(ledger.owner, { project: "storytree", increment: MINE, touched: [], handed: new Set([HANDED]) });
  assert.deepEqual(standingRows(verdict).map(({ id }) => id), [ids.unanswered, ids.rejected, ids.coveringOther, ids.notCovering, ids.whole]);
});

function increment(id, fields) {
  return { id, type: "increment", fields };
}

test("4.48 the contracts handed away are those an open increment linked to this one, or one this increment links to, names and this one does not, never a closed increment's", async () => {
  const own = increment(MINE, { links: ["contract_own00000001", "increment_5a5a5a5a5a5a"] });
  const records = [
    own,
    increment("increment_111111111111", { status: "active", links: [MINE, "contract_own00000001", "contract_h00000000001", "contract_h00000000002"] }),
    increment("increment_5a5a5a5a5a5a", { links: ["contract_s00000000001", "contract_own00000001"] }),
    increment("increment_222222222222", { status: "closed", links: [MINE, "contract_c00000000001"] }),
    increment("increment_333333333333", { status: "active", links: ["contract_u00000000001"] }),
  ];
  const asked = [];
  const library = {
    get: async (id) => records.find((each) => each.id === id) ?? null,
    list: async (type) => (asked.push(type), records.filter((each) => each.type === type)),
  };
  const handed = await handedContracts(library, MINE);
  assert.deepEqual([...handed].filter((id) => id.startsWith("contract_")).sort(), ["contract_h00000000001", "contract_h00000000002", "contract_s00000000001"]);
  assert.deepEqual([...new Set(asked)], ["increment"]);
});

test("4.48 each standing finding is a problem naming its id, slice, check, file and line and what was found, and none standing is none", () => {
  assert.deepEqual(reviewProblems(MINE, { standing: [], unreviewed: [] }), []);
  const problems = reviewProblems(MINE, {
    standing: [
      { id: "4711", slice: "code", check: "code-correctness", file: "packages/till/src/drawer.mjs", line: 7, found: "the drawer opens twice" },
      { id: "4712", slice: "test", check: "test-weakening", file: "packages/till/src/drawer.test.mjs", line: 12, found: "a test asserts nothing" },
    ],
    unreviewed: [],
  });
  assert.equal(problems.length, 2);
  for (const [problem, words] of [
    [problems[0], ["4711", "code", "code-correctness", "packages/till/src/drawer.mjs:7", "the drawer opens twice"]],
    [problems[1], ["4712", "test", "test-weakening", "packages/till/src/drawer.test.mjs:12", "a test asserts nothing"]],
  ]) for (const word of words) assert.ok(problem.includes(word), `${JSON.stringify(problem)} names ${word}`);
});

test("4.49 a changed file touches the test slice when it is test code and the code slice otherwise, in the order code then test", () => {
  assert.deepEqual(touchedSlices(["packages/till/src/drawer.test.mjs", "packages/till/src/drawer.mjs"]), both);
  assert.deepEqual(touchedSlices(["packages/till/src/drawer.test.mjs", "packages/till/testing/fixture.mjs", "conftest.py"]), ["test"]);
  assert.deepEqual(touchedSlices(["packages/till/src/drawer.mjs", "README.md"]), ["code"]);
  assert.deepEqual(touchedSlices([]), []);
});

test("4.49 a touched slice with no review taken is unreviewed: a brief issued but not taken, and another project's review, are not reviews", async () => {
  const verdict = await reviewVerdict(ledger.owner, { project: "storytree", increment: MINE, touched: both, handed: new Set() });
  assert.deepEqual(verdict.unreviewed, ["test"], "the code slice's review was taken, the test slice's brief only issued");
  assert.deepEqual((await reviewVerdict(ledger.owner, { project: "storytree", increment: OTHERS_ONLY, touched: both, handed: new Set() })).unreviewed, ["code"],
    "the test slice's review was taken here, the code slice's only in another project");
  assert.deepEqual((await reviewVerdict(ledger.owner, { project: "storytree", increment: "increment_999999999999", touched: both, handed: new Set() })).unreviewed, both, "nothing taken");
});

test("4.49 a slice reviewed in a later iteration, or by a whole review, is reviewed, and a slice the branch does not touch is never unreviewed", async () => {
  assert.deepEqual((await reviewVerdict(ledger.owner, { project: "storytree", increment: RETAKEN, touched: ["test"], handed: new Set() })).unreviewed, []);
  assert.deepEqual((await reviewVerdict(ledger.owner, { project: "storytree", increment: WHOLE_TAKEN, touched: both, handed: new Set() })).unreviewed, [], "a whole review covers both slices");
  assert.deepEqual((await reviewVerdict(ledger.owner, { project: "storytree", increment: MINE, touched: ["code"], handed: new Set() })).unreviewed, []);
  assert.deepEqual((await reviewVerdict(ledger.owner, { project: "storytree", increment: "increment_999999999999", touched: [], handed: new Set() })).unreviewed, []);
});

test("4.49 each unreviewed slice is a problem naming the slice and the command that reviews it", () => {
  assert.deepEqual(reviewProblems(MINE, { standing: [], unreviewed: [] }), []);
  const problems = reviewProblems(MINE, { standing: [], unreviewed: ["code", "test"] });
  assert.equal(problems.length, 2);
  assert.ok(problems[0].includes(`storytree quality brief ${MINE} --slice code`), problems[0]);
  assert.ok(problems[1].includes(`storytree quality brief ${MINE} --slice test`), problems[1]);
});

test("4.48 a connection error on a review ledger client is absorbed rather than thrown as an unhandled error event", () => {
  assert.doesNotThrow(() => ledger.owner.emit("error", new Error("terminating connection due to administrator command")));
});
