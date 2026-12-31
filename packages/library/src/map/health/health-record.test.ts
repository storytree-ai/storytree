import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { connect } from "../../project/index.js";
import { MissingReferenceError, NewerSchemaError, type RecordType } from "../../records/index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { withLibrary } from "../../testing/with-library.js";
import { healthId, type HealthEntry } from "./index.js";
import {
  assertTimestamp,
  at,
  BACKENDS,
  byColumn,
  byWriter,
  columnOf,
  countNodes,
  healthFields,
  healthInTree,
  healthRecordsOf,
  later,
  type Library,
  missingNode,
  NO_CONTRACT,
  schemaError,
  smallPlan,
  STATE_OF,
  UNCHECKED,
  UNSTORABLE,
  untyped,
  warmUp,
  withHealth,
} from "./testing/health-record.js";

for (const backend of BACKENDS) describe(backend.label, () => {
  test("5.1 a node with no health entries reads reported: not-checked, verified: not-checked", () => withLibrary(backend, async ({ health, work, flight, records, transactions }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const capability = await work.addCapability({ title: "Email form", story: story.id });
    const contract = await work.addContract({ title: "Rejects a bad email", capability: capability.id });
    const bare = await work.addStory({ title: "Visitor can leave" });
    const empty = await work.addCapability({ title: "Password rules", story: story.id });
    const arc = await flight.createArc({ title: "Launch v1", intent: "An intent", endState: "An end state", stories: [story.id] });
    const before = await transactions.history();

    for (const node of [story, capability, contract, bare, empty]) {
      assert.deepEqual(await health.health(node.id), UNCHECKED, `the ${node.type} "${node.fields.title}"`);
    }
    assert.deepEqual(await health.healthHistory(contract.id), [], "a contract with no entries has no history");

    const tree = await work.projectTree();
    const asGiven = structuredClone(tree);
    assert.deepEqual(await health.annotate(tree), { ...withHealth(tree, () => UNCHECKED), unverified: true });
    assert.deepEqual(tree, asGiven, "annotate leaves the tree it is given unchanged");
    assert.equal(countNodes(tree), 5, "control: the tree holds all five nodes");
    assert.deepEqual(tree.arcs, [{ id: arc.id, title: "Launch v1", stories: [story.id] }], "control: and the arc");
    assert.deepEqual(await health.annotate(), { ...withHealth(tree, () => UNCHECKED), unverified: true });

    assert.deepEqual(await transactions.history(), before, "reading health writes nothing");

    const note = await records.create("definition", { term: "Delivery", meaning: "Mailgun needs a verified domain", links: [story.id] });
    const dropped = await work.addContract({ title: "Accepts a plus address", capability: capability.id });
    await records.retire(dropped.id, "out of scope");
    const history = await transactions.history();
    for (const id of [NO_CONTRACT, contract.id.toUpperCase(), "", arc.id, note.id, dropped.id, ...UNSTORABLE]) {
      assert.deepEqual(await health.health(id), UNCHECKED, `health(${JSON.stringify(id)})`);
      assert.deepEqual(await health.healthHistory(id), [], `healthHistory(${JSON.stringify(id)})`);
    }
    assert.deepEqual(await transactions.history(), history, "reading health writes nothing");
  }));

  test("5.2 after an agent reports a contract passing, it reads reported: passing, verified: not-checked", () => withLibrary(backend, async ({ health, work, transactions }) => {
    const { contract, sibling } = await smallPlan(work);

    const start = Date.now();
    const reported = await health.reportHealth(contract.id, "passing", { by: "agent", note: "3 of 3 cases pass" });
    assertTimestamp(reported.at, start, Date.now());
    assert.deepEqual(
      reported,
      { column: "reported", state: "passing", by: "agent", at: reported.at, note: "3 of 3 cases pass" },
      "the entry as written",
    );
    assert.deepEqual(await health.health(contract.id), {
      reported: { state: "passing", by: "agent", at: reported.at, note: "3 of 3 cases pass" },
      verified: { state: "not-checked" },
    });
    assert.deepEqual(await health.health(sibling.id), UNCHECKED, "the contract beside it has no entry, and still reads not-checked");

    const stored = await healthRecordsOf(transactions, contract.id);
    assert.equal(stored.length, 1, "one health record");
    const record = at(stored, 0);
    assert.deepEqual(record.fields, { node: contract.id, column: "reported", state: "passing", by: "agent", note: "3 of 3 cases pass" });
    assert.equal(record.version, 1);

    const failing = await health.reportHealth(contract.id, "failing");
    assert.deepEqual(failing, { column: "reported", state: "failing", at: failing.at });
    assert.deepEqual(await health.health(contract.id), { reported: { state: "failing", at: failing.at }, verified: { state: "not-checked" } });
    const passing = await health.reportHealth(contract.id, "passing", { by: "agent-b" });
    const latest = { reported: { state: "passing", by: "agent-b", at: passing.at }, verified: { state: "not-checked" } };
    assert.deepEqual(await health.health(contract.id), latest);
    assert.deepEqual((await healthRecordsOf(transactions, contract.id)).map((kept) => kept.id), [record.id], "still one record");
    assert.deepEqual(
      (await transactions.history({ id: record.id })).map((entry) => ({ action: entry.action, fields: entry.record.fields })),
      [
        { action: "created", fields: { node: contract.id, column: "reported", state: "passing", by: "agent", note: "3 of 3 cases pass" } },
        { action: "updated", fields: { node: contract.id, column: "reported", state: "failing" } },
        { action: "updated", fields: { node: contract.id, column: "reported", state: "passing", by: "agent-b" } },
      ],
      "each report is a save of the one record, and its history holds them all",
    );

    const before = await transactions.history();
    for (const state of ["passed", "Passing", "PASSING", "pass", "green", "not checked", "notChecked", "", null, 1, undefined]) {
      await assert.rejects(health.reportHealth(contract.id, untyped(state)), schemaError("health", ["state"]), `state ${String(state)}`);
      await assert.rejects(health.recordVerified(contract.id, untyped(state)), schemaError("health", ["state"]), `state ${String(state)}`);
    }
    await assert.rejects(health.reportHealth(contract.id, "passing", untyped({ by: 7 })), schemaError("health", ["by"]));
    await assert.rejects(health.reportHealth(contract.id, "passing", untyped({ note: ["looks fine"] })), schemaError("health", ["note"]));
    await assert.rejects(health.recordVerified(contract.id, "failing", { by: "story\u0000tree" }), schemaError("health", ["by"]));
    assert.deepEqual(await transactions.history(), before, "none of them wrote anything");
    assert.deepEqual(await health.health(contract.id), latest, "the contract still reads its last entry");
  }));

  test("5.3 after storytree records the same contract verified failing, both columns are kept side by side (reported: passing, verified: failing)", () => withLibrary(backend, async ({ health, work, transactions }) => {
    const { contract, sibling } = await smallPlan(work);

    const reported = await health.reportHealth(contract.id, "passing", { by: "agent" });
    const verified = await health.recordVerified(contract.id, "failing", { by: "storytree", note: "1 of 3 cases fail" });
    assert.deepEqual(verified, { column: "verified", state: "failing", by: "storytree", at: verified.at, note: "1 of 3 cases fail" });
    const sideBySide = {
      reported: { state: "passing", by: "agent", at: reported.at },
      verified: { state: "failing", by: "storytree", at: verified.at, note: "1 of 3 cases fail" },
    };
    assert.deepEqual(await health.health(contract.id), sideBySide, "reported: passing, verified: failing");
    assert.deepEqual(healthInTree(await health.annotate(await work.projectTree())).get(contract.id), sideBySide, "and so in the annotated tree");

    assert.deepEqual(
      (await healthRecordsOf(transactions, contract.id)).map((record) => record.fields).sort(byColumn),
      [
        { node: contract.id, column: "reported", state: "passing", by: "agent" },
        { node: contract.id, column: "verified", state: "failing", by: "storytree", note: "1 of 3 cases fail" },
      ],
    );

    const rereported = await health.reportHealth(contract.id, "failing", { by: "agent", note: "found the bug" });
    const newReport = { state: "failing", by: "agent", at: rereported.at, note: "found the bug" };
    assert.deepEqual(await health.health(contract.id), { reported: newReport, verified: sideBySide.verified });
    const reverified = await health.recordVerified(contract.id, "passing", { by: "storytree" });
    assert.deepEqual(await health.health(contract.id), {
      reported: newReport,
      verified: { state: "passing", by: "storytree", at: reverified.at },
    });
    assert.equal((await healthRecordsOf(transactions, contract.id)).length, 2, "still one record per column");

    const seen = await health.recordVerified(sibling.id, "passing", { by: "storytree" });
    assert.deepEqual(await health.health(sibling.id), {
      reported: { state: "not-checked" },
      verified: { state: "passing", by: "storytree", at: seen.at },
    });
  }));

  test("5.4 a capability or story's health is rolled up from its contracts, column by column: failing if any is failing, passing only if there is one and all are passing, otherwise not-checked", () => withLibrary(backend, async ({ health, work, records }) => {
    const S = await work.addStory({ title: "Visitor can sign up" });
    const A = await work.addCapability({ title: "Email form", story: S.id });
    const A1 = await work.addContract({ title: "Rejects a bad email", capability: A.id });
    const A2 = await work.addContract({ title: "Accepts a plus address", capability: A.id });
    const B = await work.addCapability({ title: "Confirmation link", story: S.id });
    const B1 = await work.addContract({ title: "The link expires", capability: B.id });
    const E = await work.addCapability({ title: "Welcome email", story: S.id });
    const T = await work.addStory({ title: "Visitor can leave" });
    const U = await work.addStory({ title: "Visitor can sign in" });
    const F = await work.addCapability({ title: "Password form", story: U.id });
    const nodes = { S, A, A1, A2, B, B1, E, T, U, F };

    const expectHealth = async (step: string, expected: Readonly<Record<keyof typeof nodes, string>>): Promise<void> => {
      const inTree = healthInTree(await health.annotate(await work.projectTree()));
      for (const [name, node] of Object.entries(nodes)) {
        const letters = expected[name as keyof typeof nodes];
        const want = { reported: STATE_OF[letters.charAt(0)], verified: STATE_OF[letters.charAt(1)] };
        const got = await health.health(node.id);
        if (node.type === "contract") {
          assert.deepEqual({ reported: got.reported.state, verified: got.verified.state }, want, `${step}: contract ${name}`);
        } else {
          assert.deepEqual(got, { reported: { state: want.reported }, verified: { state: want.verified } }, `${step}: ${node.type} ${name}`);
        }
        assert.deepEqual(inTree.get(node.id), got, `${step}: ${name} reads the same in the annotated tree`);
      }
    };

    await expectHealth("nothing written", { S: "--", A: "--", A1: "--", A2: "--", B: "--", B1: "--", E: "--", T: "--", U: "--", F: "--" });

    await health.reportHealth(A1.id, "passing");
    await expectHealth("A1 reported passing; A2 never checked", { S: "--", A: "--", A1: "P-", A2: "--", B: "--", B1: "--", E: "--", T: "--", U: "--", F: "--" });

    await health.reportHealth(A2.id, "passing");
    await expectHealth("A1 and A2 reported passing; B1 never checked keeps S not-checked", { S: "--", A: "P-", A1: "P-", A2: "P-", B: "--", B1: "--", E: "--", T: "--", U: "--", F: "--" });

    await health.reportHealth(B1.id, "passing");
    await expectHealth("every contract of S reported passing; E, with none, holds nothing back but is itself not-checked", { S: "P-", A: "P-", A1: "P-", A2: "P-", B: "P-", B1: "P-", E: "--", T: "--", U: "--", F: "--" });

    await health.recordVerified(A1.id, "failing");
    await expectHealth("A1 verified failing: column by column", { S: "PF", A: "PF", A1: "PF", A2: "P-", B: "P-", B1: "P-", E: "--", T: "--", U: "--", F: "--" });

    await health.reportHealth(A2.id, "failing");
    await expectHealth("A2 reported failing: one failing contract is enough", { S: "FF", A: "FF", A1: "PF", A2: "F-", B: "P-", B1: "P-", E: "--", T: "--", U: "--", F: "--" });

    await health.reportHealth(A2.id, "not-checked");
    await expectHealth("A2 reported not-checked: not passing, and failing still beats not-checked", { S: "-F", A: "-F", A1: "PF", A2: "--", B: "P-", B1: "P-", E: "--", T: "--", U: "--", F: "--" });

    await health.recordVerified(A1.id, "passing");
    await health.recordVerified(A2.id, "passing");
    await health.recordVerified(B1.id, "passing");
    await expectHealth("every contract verified passing, A2 still reported not-checked", { S: "-P", A: "-P", A1: "PP", A2: "-P", B: "PP", B1: "PP", E: "--", T: "--", U: "--", F: "--" });

    await health.reportHealth(A2.id, "passing");
    await expectHealth("every contract passing in both columns", { S: "PP", A: "PP", A1: "PP", A2: "PP", B: "PP", B1: "PP", E: "--", T: "--", U: "--", F: "--" });

    const B2 = await work.addContract({ title: "The link works once", capability: B.id });
    await expectHealth("B2 added, never checked", { S: "--", A: "PP", A1: "PP", A2: "PP", B: "--", B1: "PP", E: "--", T: "--", U: "--", F: "--" });
    await records.retire(B2.id, "covered by B1");
    await expectHealth("B2 retired", { S: "PP", A: "PP", A1: "PP", A2: "PP", B: "PP", B1: "PP", E: "--", T: "--", U: "--", F: "--" });
    await work.editCapability(B.id, { story: U.id });
    await expectHealth("B moved to U", { S: "PP", A: "PP", A1: "PP", A2: "PP", B: "PP", B1: "PP", E: "--", T: "--", U: "PP", F: "--" });
    await health.reportHealth(B1.id, "failing");
    await expectHealth("B1 reported failing, now under U", { S: "PP", A: "PP", A1: "PP", A2: "PP", B: "FP", B1: "FP", E: "--", T: "--", U: "FP", F: "--" });

    await records.retire(U.id, "merged into sign up");
    const inTree = healthInTree(await health.annotate(await work.projectTree()));
    for (const node of [U, B, B1, F]) assert.equal(inTree.has(node.id), false, `${node.fields.title} has left the tree`);
    assert.deepEqual(await health.health(U.id), UNCHECKED);
    assert.deepEqual(await health.health(B.id), { reported: { state: "failing" }, verified: { state: "passing" } });
    assert.deepEqual(await health.health(F.id), UNCHECKED);
    assert.deepEqual(await health.health(S.id), { reported: { state: "passing" }, verified: { state: "passing" } });
  }));

  test("5.5 every reported or verified health entry is kept in history with who wrote it and when, and an entry for a node that does not exist is refused", () => withLibrary(backend, async ({ health, work, flight, records, transactions }) => {
    const { story, capability, contract, sibling } = await smallPlan(work);

    const start = Date.now();
    const written: HealthEntry[] = [];
    written.push(await health.reportHealth(contract.id, "passing", { by: "agent-a", note: "all cases pass locally" }));
    written.push(await health.recordVerified(contract.id, "failing", { by: "storytree", note: "1 of 3 cases fail" }));
    written.push(await health.reportHealth(contract.id, "failing", { by: "agent-b" }));
    const elsewhere = await health.reportHealth(sibling.id, "passing", { by: "agent-a" });
    written.push(await health.recordVerified(contract.id, "passing", { note: "fixed upstream" }));
    written.push(await health.reportHealth(contract.id, "not-checked"));
    written.push(await health.recordVerified(contract.id, "not-checked", { by: "storytree", note: "the suite was not run" }));
    const end = Date.now();

    const history = await health.healthHistory(contract.id);
    assert.deepEqual(history, written, "exactly the entries written, as the writes returned them");
    assert.deepEqual(
      history.map(({ at: _at, ...entry }) => entry),
      [
        { column: "reported", state: "passing", by: "agent-a", note: "all cases pass locally" },
        { column: "verified", state: "failing", by: "storytree", note: "1 of 3 cases fail" },
        { column: "reported", state: "failing", by: "agent-b" },
        { column: "verified", state: "passing", note: "fixed upstream" },
        { column: "reported", state: "not-checked" },
        { column: "verified", state: "not-checked", by: "storytree", note: "the suite was not run" },
      ],
    );
    let previous = start;
    for (const entry of history) {
      assertTimestamp(entry.at, previous, end);
      previous = Date.parse(entry.at);
    }
    assert.deepEqual(await health.healthHistory(sibling.id), [elsewhere], "each contract's history is its own");
    assert.deepEqual(await health.health(contract.id), { reported: columnOf(at(written, 4)), verified: columnOf(at(written, 5)) });

    const kept = (await transactions.history()).filter((entry) => entry.type === "health" && entry.record.fields.node === contract.id);
    assert.deepEqual(
      kept.map((entry) => ({ at: entry.at, actor: entry.actor, fields: entry.record.fields })),
      history.map((entry) => ({ at: entry.at, actor: entry.by, fields: healthFields(contract.id, entry) })),
    );
    const saves = new Map<string, string[]>();
    for (const entry of kept) saves.set(entry.recordId, [...(saves.get(entry.recordId) ?? []), entry.action]);
    assert.deepEqual([...saves.values()], [
      ["created", "updated", "updated"],
      ["created", "updated", "updated"],
    ]);

    const everything = await raceReports({ health, transactions }, contract, history);

    const reportedRecord = at((await healthRecordsOf(transactions, contract.id)).filter((record) => record.fields.column === "reported"), 0);
    await records.retire(reportedRecord.id, "cleared by hand");
    assert.deepEqual(await health.health(contract.id), { reported: { state: "not-checked" }, verified: columnOf(at(written, 5)) });
    assert.deepEqual(await health.healthHistory(contract.id), everything);
    const fresh = await health.reportHealth(contract.id, "failing", { by: "agent-c" });
    assert.deepEqual(await health.healthHistory(contract.id), [...everything, fresh]);
    assert.deepEqual((await health.health(contract.id)).reported, columnOf(fresh));

    await assertRefusesNoLiveContract({ health, work, flight, records, transactions }, { story, capability, contract });

    await records.retire(contract.id, "replaced by a stricter contract");
    assert.deepEqual(await health.healthHistory(contract.id), [...everything, fresh]);
    assert.deepEqual(await health.health(contract.id), UNCHECKED);
    const afterRetiring = await transactions.history();
    await assert.rejects(health.reportHealth(contract.id, "passing"), missingNode(contract.id));
    await assert.rejects(health.recordVerified(contract.id, "passing"), missingNode(contract.id));
    assert.deepEqual(await transactions.history(), afterRetiring, "nothing was written");

    const siblingRecord = at(await healthRecordsOf(transactions, sibling.id), 0);
    await transactions.save({ id: siblingRecord.id, type: "health", version: 2, fields: { ...siblingRecord.fields, state: "failing" } });
    await assert.rejects(health.health(sibling.id), NewerSchemaError);
    await assert.rejects(health.healthHistory(sibling.id), NewerSchemaError);
  }));

  test("5.7 a verified entry carries the kind of skip that left it not checked and the earlier verdict it did not reproduce, read back as written", () => withLibrary(backend, async ({ health, work }) => {
    const { capability, contract, sibling } = await smallPlan(work);
    await work.setProposed(capability.id, false);
    const failed = await health.recordVerified(contract.id, "failing", { by: "storytree test run" });
    const skipped = await health.recordVerified(contract.id, "not-checked", {
      by: "storytree test run",
      note: "not re-run at abc123: 0 of 1 tests ran",
      skip: "owner",
      was: { state: "failing", at: failed.at },
    });
    assert.equal(skipped.skip, "owner");
    assert.deepEqual(skipped.was, { state: "failing", at: failed.at });
    const read = (await health.health(contract.id)).verified;
    assert.equal(read.state, "not-checked");
    assert.equal(read.skip, "owner");
    assert.deepEqual(read.was, { state: "failing", at: failed.at });
    const inTree = (await health.annotate()).stories[0]!.capabilities[0]!.contracts.find(({ id }) => id === contract.id)!;
    assert.deepEqual(inTree.health.verified, read);

    await health.recordVerified(sibling.id, "passing", { by: "storytree test run" });
    const plain = (await health.health(sibling.id)).verified;
    assert.equal("skip" in plain, false, "an entry without a skip has none");
    assert.equal("was" in plain, false, "an entry without an earlier verdict has none");
    await assert.rejects(health.recordVerified(sibling.id, "not-checked", { skip: untyped("because") }), schemaError("health", ["skip"]));
  }));

  test("5.17 a verified entry carries where it was seen, verified locally or read from CI, read back as written; one written without it has none", () => withLibrary(backend, async ({ health, work }) => {
    const { contract, sibling } = await smallPlan(work);
    const local = await health.recordVerified(contract.id, "passing", { by: "factory plugin's tests", source: "local" });
    assert.equal(local.source, "local");
    assert.equal((await health.health(contract.id)).verified.source, "local");
    await health.recordVerified(contract.id, "failing", { by: "the project's CI", source: "ci" });
    const read = (await health.health(contract.id)).verified;
    assert.equal(read.source, "ci");
    assert.deepEqual((await health.healthHistory(contract.id)).map(({ source }) => source), ["local", "ci"]);
    const inTree = (await health.annotate()).stories[0]!.capabilities[0]!.contracts.find(({ id }) => id === contract.id)!;
    assert.deepEqual(inTree.health.verified, read);

    await health.recordVerified(sibling.id, "passing", { by: "storytree test run" });
    assert.equal("source" in (await health.health(sibling.id)).verified, false, "an entry written without a source has none");
    await assert.rejects(health.recordVerified(sibling.id, "passing", { source: untyped("laptop") }), schemaError("health", ["source"]));
  }));

  test("5.25 a verified entry keeps the names of the tests that judged it, read back as written; one written without them has none", () => withLibrary(backend, async ({ health, work }) => {
    const { contract, sibling } = await smallPlan(work);
    const tests = ["4.47 · the fold names its tests", "4.47 · a contract no run judged says neither"];
    const written = await health.recordVerified(contract.id, "passing", { by: "storytree test run", source: "local", tests });
    assert.deepEqual(written.tests, tests);
    const read = (await health.health(contract.id)).verified;
    assert.deepEqual(read.tests, tests);
    const inTree = (await health.annotate()).stories[0]!.capabilities[0]!.contracts.find(({ id }) => id === contract.id)!;
    assert.deepEqual(inTree.health.verified.tests, tests);

    await health.recordVerified(sibling.id, "passing", { by: "storytree test run" });
    assert.equal("tests" in (await health.health(sibling.id)).verified, false, "an entry written without test names has none");
  }));

  test("5.27 a contract's newest verified entry read from CI is kept beside its newest verified entry, so a later local entry never replaces it; one CI never read carries none", () => withLibrary(backend, async ({ health, work }) => {
    const { contract, sibling } = await smallPlan(work);
    const ci = await health.recordVerified(contract.id, "failing", { by: "the project's CI", source: "ci" });
    const local = await health.recordVerified(contract.id, "passing", { by: "storytree test run", source: "local" });
    const read = await health.health(contract.id);
    assert.equal(read.verified.state, "passing", "the newest entry is the local one");
    const { at, ...kept } = read.ci ?? {};
    assert.deepEqual(kept, { state: "failing", by: "the project's CI", source: "ci" }, "CI's stays beside it");
    assert.ok(at !== undefined && at >= ci.at && at <= local.at, "kept when CI wrote it");
    const inTree = (await health.annotate()).stories[0]!.capabilities[0]!.contracts.find(({ id }) => id === contract.id)!;
    assert.deepEqual(inTree.health.ci, read.ci);
    assert.deepEqual((await health.healthHistory(contract.id)).map(({ at }) => at), [ci.at, local.at], "CI's kept copy is no extra entry");

    await health.recordVerified(sibling.id, "passing", { by: "storytree test run", source: "local" });
    assert.equal("ci" in (await health.health(sibling.id)), false, "CI never read it: none");
  }));

  test("5.29 recordVerifiedAll writes in one write each verdict that tells nothing, as recordVerified would, leaves each that would tell for recordVerified, and refuses them all for one that names no live contract", () => withLibrary(backend, async ({ health, work, records, transactions }) => {
    const { capability, contract, sibling } = await smallPlan(work);
    const failing = await work.addContract({ title: "Refuses a blank email", capability: capability.id });
    const mended = await work.addContract({ title: "Trims the email", capability: capability.id });
    await health.recordVerified(mended.id, "failing", { by: "an earlier run" });
    const fyis = (await records.list("fyi")).length;
    const ci = { by: "storytree test run on CI", source: "ci" as const };
    const entries = await health.recordVerifiedAll([
      { contractId: contract.id, state: "passing", options: { ...ci, note: "2/2 tests passed", tests: ["1.1 it does a"] } },
      { contractId: sibling.id, state: "not-checked", options: { ...ci, skip: "owner" } },
      { contractId: failing.id, state: "failing", options: ci },
      { contractId: mended.id, state: "passing", options: ci },
    ]);
    assert.deepEqual(entries.map((entry) => entry?.state), ["passing", "not-checked", undefined, undefined], "the two that tell are left");
    const read = await health.health(contract.id);
    assert.deepEqual({ ...read.verified, at: undefined }, { state: "passing", by: ci.by, source: "ci", note: "2/2 tests passed", tests: ["1.1 it does a"], at: undefined });
    assert.deepEqual({ ...read.ci, at: undefined }, { ...read.verified, at: undefined }, "with CI's copy beside it");
    assert.equal((await health.health(sibling.id)).verified.skip, "owner");
    assert.equal((await health.health(failing.id)).verified.state, "not-checked", "a failing verdict is not written here");
    assert.equal((await health.health(mended.id)).verified.state, "failing", "nor one turning green again");
    assert.equal((await records.list("fyi")).length, fyis, "and nothing is told");

    const before = await transactions.history();
    await assert.rejects(health.recordVerifiedAll([{ contractId: contract.id, state: "passing" }, { contractId: NO_CONTRACT, state: "passing" }]), MissingReferenceError);
    await assert.rejects(health.recordVerifiedAll([{ contractId: contract.id, state: "passing" }, { contractId: capability.id, state: "passing" }]), MissingReferenceError);
    await assert.rejects(health.recordVerifiedAll([{ contractId: contract.id, state: "passing" }, { contractId: contract.id, state: "failing" }]), RangeError);
    assert.deepEqual(await transactions.history(), before, "a refusal writes nothing");
  }));

  test("5.38 single and batched CI writes keep the second ci verdict current, only the created ci history row, and both verified entries", () => withLibrary(backend, async ({ health, work, transactions }) => {
    const { contract, sibling } = await smallPlan(work);
    const ci = { by: "the project's CI", source: "ci" as const };

    const first = await health.recordVerified(contract.id, "failing", { ...ci, note: "single first" });
    const second = await health.recordVerified(contract.id, "passing", { ...ci, note: "single second" });
    const batchFirst = at(await health.recordVerifiedAll([{ contractId: sibling.id, state: "not-checked", options: { ...ci, note: "batch first" } }]), 0);
    assert.ok(batchFirst, "the first batched verdict was written");
    const batchSecond = at(await health.recordVerifiedAll([{ contractId: sibling.id, state: "passing", options: { ...ci, note: "batch second" } }]), 0);
    assert.ok(batchSecond, "the second batched verdict was written");

    for (const { nodeId, first: firstWrite, second: secondWrite } of [
      { nodeId: contract.id, first, second },
      { nodeId: sibling.id, first: batchFirst, second: batchSecond },
    ]) {
      const ciRecord = await transactions.get(healthId(nodeId, "ci"));
      assert.ok(ciRecord, "the ci record exists");
      assert.deepEqual(ciRecord.fields, healthFields(nodeId, secondWrite), "the current ci record holds the second verdict");
      assert.deepEqual((await health.health(nodeId)).ci, { ...columnOf(secondWrite), at: ciRecord.updatedAt }, "health reads that current verdict");
      assert.deepEqual(
        (await transactions.history({ id: ciRecord.id })).map((entry) => ({ action: entry.action, fields: entry.record.fields })),
        [{ action: "created", fields: healthFields(nodeId, firstWrite) }],
        "ci history holds only its creation",
      );
      assert.deepEqual(await health.healthHistory(nodeId), [firstWrite, secondWrite], "verified history still holds both writes");
    }
  }));

  test("5.39 a single write whose state, tests and source equal the column's current ones, any state failing included, updates the current entry but adds no history entry; changing any one of the three adds one", () => withLibrary(backend, async ({ health, work, transactions }) => {
    const { contract, sibling } = await smallPlan(work);
    const verifiedRows = async (id: string): Promise<number> => (await transactions.history({ id: healthId(id, "verified") })).length;

    const first = await health.recordVerified(contract.id, "passing", { by: "run 1", note: "2/2 tests passed", source: "local", tests: ["1.1 · a"] });
    await later();
    const repeat = await health.recordVerified(contract.id, "passing", { by: "run 2", note: "2/2 tests passed, at commit abc123", source: "local", tests: ["1.1 · a"] });
    assert.ok(repeat.at > first.at, "the repeat carries its own time");
    assert.deepEqual(await health.healthHistory(contract.id), [first], "the repeat adds no history entry");
    assert.equal(await verifiedRows(contract.id), 1, "and no row of the record's history");
    assert.deepEqual((await health.health(contract.id)).verified, { state: "passing", by: "run 2", at: repeat.at, note: "2/2 tests passed, at commit abc123", source: "local", tests: ["1.1 · a"] }, "the current entry is the newest write");
    assert.deepEqual(repeat, { column: "verified", state: "passing", by: "run 2", at: repeat.at, note: "2/2 tests passed, at commit abc123", source: "local", tests: ["1.1 · a"] });

    const moreTests = await health.recordVerified(contract.id, "passing", { by: "run 3", source: "local", tests: ["1.1 · a", "1.1 · b"] });
    assert.deepEqual(await health.healthHistory(contract.id), [first, moreTests], "other tests: an entry");
    const fromCi = await health.recordVerified(contract.id, "passing", { by: "run 4", source: "ci", tests: ["1.1 · a", "1.1 · b"] });
    assert.deepEqual(await health.healthHistory(contract.id), [first, moreTests, fromCi], "another source: an entry");
    const failed = await health.recordVerified(contract.id, "failing", { by: "run 5", source: "ci", tests: ["1.1 · a", "1.1 · b"] });
    assert.deepEqual(await health.healthHistory(contract.id), [first, moreTests, fromCi, failed], "another state: an entry");

    await later();
    const stillFailing = await health.recordVerified(contract.id, "failing", { by: "run 6", note: "still failing", source: "ci", tests: ["1.1 · a", "1.1 · b"] });
    assert.deepEqual(await health.healthHistory(contract.id), [first, moreTests, fromCi, failed], "a repeated failing verdict adds no entry either");
    assert.equal(await verifiedRows(contract.id), 4, "and no row of the record's history");
    assert.deepEqual((await health.health(contract.id)).verified, columnOf(stillFailing), "the current entry is its newest write: by, note and time");
    assert.deepEqual(columnOf(stillFailing), { state: "failing", by: "run 6", at: stillFailing.at, note: "still failing", source: "ci", tests: ["1.1 · a", "1.1 · b"] });
    await later();
    const failsAgain = await health.recordVerified(contract.id, "failing", { by: "run 7", source: "ci", tests: ["1.1 · a", "1.1 · b"] });
    assert.deepEqual(await health.healthHistory(contract.id), [first, moreTests, fromCi, failed], "nor does any further failing one");
    assert.deepEqual((await health.health(contract.id)).verified, columnOf(failsAgain), "the current entry is the newest failing write");
    const failingOtherTests = await health.recordVerified(contract.id, "failing", { by: "run 7b", source: "ci", tests: ["1.1 · a"] });
    assert.deepEqual(await health.healthHistory(contract.id), [first, moreTests, fromCi, failed, failingOtherTests], "a failing verdict naming other tests adds one");
    const greenAgain = await health.recordVerified(contract.id, "passing", { by: "run 8", source: "ci", tests: ["1.1 · a", "1.1 · b"] });
    await later();
    const greenOnceMore = await health.recordVerified(contract.id, "passing", { by: "run 9", source: "ci", tests: ["1.1 · a", "1.1 · b"] });
    assert.deepEqual((await health.healthHistory(contract.id)).slice(5), [greenAgain], "a repeated passing one still adds none");
    assert.equal(await verifiedRows(contract.id), 6);
    const read = await health.health(contract.id);
    assert.deepEqual(read.verified, columnOf(greenOnceMore), "the current entry is the newest write");
    assert.deepEqual({ ...read.ci, at: undefined }, { ...columnOf(greenOnceMore), at: undefined }, "and CI's kept copy beside it");

    const bare = await health.recordVerified(sibling.id, "passing", { by: "run 1" });
    await health.recordVerified(sibling.id, "passing", { by: "run 2" });
    assert.deepEqual(await health.healthHistory(sibling.id), [bare], "a write with no tests and no source repeats too");
    const withTests = await health.recordVerified(sibling.id, "passing", { by: "run 3", tests: ["1.2 · a"] });
    assert.deepEqual(await health.healthHistory(sibling.id), [bare, withTests], "naming tests where there were none: an entry");
    const dropped = await health.recordVerified(sibling.id, "passing", { by: "run 4" });
    assert.deepEqual(await health.healthHistory(sibling.id), [bare, withTests, dropped], "naming none where there were some: an entry");
  }));

  test("5.39 a repeated report adds no history entry while the reported column reads the newest, and the other column's entries never count as its current", () => withLibrary(backend, async ({ health, work }) => {
    const { contract } = await smallPlan(work);
    const reported = await health.reportHealth(contract.id, "passing", { by: "agent-a", note: "3 of 3 pass" });
    await later();
    const again = await health.reportHealth(contract.id, "passing", { by: "agent-b", note: "3 of 3 pass again" });
    assert.deepEqual(await health.healthHistory(contract.id), [reported], "the second report is no history entry");
    assert.deepEqual((await health.health(contract.id)).reported, columnOf(again), "but the column reads it");
    assert.ok(again.at > reported.at);

    const verified = await health.recordVerified(contract.id, "passing", { by: "storytree" });
    assert.deepEqual(await health.healthHistory(contract.id), [reported, verified], "a verified write is its own column's first: an entry, whatever was reported");
    const failing = await health.reportHealth(contract.id, "failing", { by: "agent-b" });
    assert.deepEqual(await health.healthHistory(contract.id), [reported, verified, failing]);
    const back = await health.reportHealth(contract.id, "passing", { by: "agent-b" });
    assert.deepEqual(await health.healthHistory(contract.id), [reported, verified, failing, back], "passing again after failing is a change");
    await later();
    const failingAgain = await health.reportHealth(contract.id, "failing", { by: "agent-c", note: "still failing" });
    await later();
    const failingOnceMore = await health.reportHealth(contract.id, "failing", { by: "agent-d", note: "and again" });
    assert.deepEqual(await health.healthHistory(contract.id), [reported, verified, failing, back, failingAgain], "a repeated failing report adds no entry: the turn to failing is the one");
    assert.deepEqual((await health.health(contract.id)).reported, columnOf(failingOnceMore));
  }));

  test("5.39 recordVerifiedAll adds a history entry for each verdict that changes its contract's state, tests or source and none for one that repeats them, updating every current entry", () => withLibrary(backend, async ({ health, work, transactions }) => {
    const { capability, contract, sibling } = await smallPlan(work);
    const third = await work.addContract({ title: "Trims the email", capability: capability.id });
    const ci = { by: "storytree test run on CI", source: "ci" as const };
    const rows = async (id: string): Promise<number> => (await transactions.history({ id: healthId(id, "verified") })).length;

    const firsts = await health.recordVerifiedAll([
      { contractId: contract.id, state: "passing", options: { ...ci, note: "first", tests: ["1.1 · a"] } },
      { contractId: sibling.id, state: "passing", options: { ...ci, note: "first", tests: ["1.2 · a"] } },
      { contractId: third.id, state: "passing", options: { ...ci, note: "first", tests: ["1.3 · a"] } },
    ]);
    assert.deepEqual(firsts.map((entry) => entry?.state), ["passing", "passing", "passing"]);
    await later();
    const seconds = await health.recordVerifiedAll([
      { contractId: contract.id, state: "passing", options: { ...ci, by: "run 2", note: "second", tests: ["1.1 · a"] } },
      { contractId: sibling.id, state: "not-checked", options: { ...ci, note: "second", skip: "owner" } },
      { contractId: third.id, state: "passing", options: { ...ci, note: "second", tests: ["1.3 · a", "1.3 · b"] } },
    ]);
    assert.deepEqual(seconds.map((entry) => entry?.state), ["passing", "not-checked", "passing"], "a repeat is still written");

    assert.deepEqual((await health.healthHistory(contract.id)).map(({ note }) => note), ["first"], "the repeat adds none");
    assert.equal(await rows(contract.id), 1);
    assert.deepEqual((await health.healthHistory(sibling.id)).map(({ state, note }) => [state, note]), [["passing", "first"], ["not-checked", "second"]], "a changed state adds one");
    assert.deepEqual((await health.healthHistory(third.id)).map(({ tests }) => tests), [["1.3 · a"], ["1.3 · a", "1.3 · b"]], "changed tests add one");

    const read = await health.health(contract.id);
    assert.deepEqual({ ...read.verified, at: undefined }, { state: "passing", by: "run 2", note: "second", source: "ci", tests: ["1.1 · a"], at: undefined }, "the current entry is the newest write");
    assert.deepEqual({ ...read.ci, at: undefined }, { ...read.verified, at: undefined }, "and CI's copy");
    assert.equal(read.verified.at, seconds[0]?.at);
    assert.ok(read.verified.at! > firsts[0]!.at);

    await later();
    await health.recordVerifiedAll([{ contractId: contract.id, state: "passing", options: { by: "a local run", source: "local", tests: ["1.1 · a"] } }]);
    assert.deepEqual((await health.healthHistory(contract.id)).map(({ source }) => source), ["ci", "local"], "a changed source adds one");
  }));
});

async function raceReports({ health, transactions }: Pick<Library, "health" | "transactions">, contract: { readonly id: string }, history: readonly HealthEntry[]): Promise<HealthEntry[]> {
  await warmUp(transactions);
  const racers = await Promise.all(
    Array.from({ length: 8 }, (_, n) => health.reportHealth(contract.id, "passing", { by: `racer-${n}`, tests: [`racer-${n}`] })),
  );
  const everything = await health.healthHistory(contract.id);
  assert.deepEqual(everything.slice(0, history.length), history, "the earlier entries are untouched");
  const raced = everything.slice(history.length);
  assert.deepEqual([...raced].sort(byWriter), [...racers].sort(byWriter), "every racing entry, once");
  assert.deepEqual((await health.health(contract.id)).reported, columnOf(at(raced, raced.length - 1)));
  return everything;
}

async function assertRefusesNoLiveContract(
  { health, work, flight, records, transactions }: Omit<Library, "cleanup">,
  { story, capability, contract }: Omit<Awaited<ReturnType<typeof smallPlan>>, "sibling">,
): Promise<void> {
  const arc = await flight.createArc({ title: "Launch v1", intent: "An intent", endState: "An end state", stories: [story.id] });
  const note = await records.create("definition", { term: "Delivery", meaning: "Mailgun needs a verified domain" });
  const healthRecord = at(await healthRecordsOf(transactions, contract.id), 0);
  const retired = await work.addContract({ title: "Accepts a plus address", capability: capability.id });
  await records.retire(retired.id, "out of scope");
  const before = await transactions.history();
  const refused: [id: string, found?: RecordType][] = [
    [NO_CONTRACT],
    [retired.id],
    [contract.id.toUpperCase()],
    [""],
    ...UNSTORABLE.map((id): [string] => [id]),
    [story.id, "story"],
    [capability.id, "capability"],
    [arc.id, "arc"],
    [note.id, "definition"],
    [healthRecord.id, "health"],
  ];
  for (const [id, found] of refused) {
    await assert.rejects(health.reportHealth(id, "passing", { by: "agent" }), missingNode(id, found), `reportHealth(${JSON.stringify(id)})`);
    await assert.rejects(health.recordVerified(id, "failing", { by: "storytree" }), missingNode(id, found), `recordVerified(${JSON.stringify(id)})`);
  }
  assert.deepEqual(await transactions.history(), before, "none of them wrote anything");
}

test("5.29 [postgres] recordVerifiedAll writes a story's verdicts in as many round trips to the server for thirty contracts as for two", async () => {
  const name = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    const { work, health, pool } = await storytree.openProject(name);
    const story = await work.addStory({ title: "Visitor can sign up" });
    const capability = await work.addCapability({ title: "Email form", story: story.id });
    const contracts = [];
    for (let n = 0; n < 32; n++) contracts.push((await work.addContract({ title: `Contract ${n}`, capability: capability.id })).id);
    let count = 0;
    const counted = new WeakSet<object>();
    const counting = <T extends { query: (...args: never[]) => unknown }>(client: T): T => {
      if (counted.has(client)) return client;
      counted.add(client);
      const query = client.query.bind(client) as (...args: unknown[]) => unknown;
      client.query = ((...args: unknown[]) => (count++, query(...args))) as T["query"];
      return client;
    };
    type Taken = { query: (...args: never[]) => unknown };
    const connect = pool.connect.bind(pool) as unknown as (done?: (error: unknown, client: Taken | undefined, release: unknown) => void) => Promise<Taken> | undefined;
    pool.connect = ((done?: (error: unknown, client: Taken | undefined, release: unknown) => void) =>
      done === undefined ? connect()!.then(counting) : connect((error, client, release) => done(error, client === undefined ? client : counting(client), release))) as unknown as typeof pool.connect;
    const queries = async (ids: readonly string[]): Promise<number> => {
      count = 0;
      await health.recordVerifiedAll(ids.map((contractId) => ({ contractId, state: "passing" as const, options: { by: "storytree test run on CI", source: "ci" as const } })));
      return count;
    };
    const two = await queries(contracts.slice(0, 2));
    const thirty = await queries(contracts.slice(2));
    assert.ok(two > 0, "control: the queries are counted");
    assert.equal(thirty, two, `thirty contracts take ${thirty} queries, two ${two}`);
    assert.ok(two <= 10, `a few round trips, not a few per contract: ${two}`);
  } finally {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${name}`]);
    }
  }
});

async function inNamedProject(body: (name: string, health: Library["health"]) => Promise<void>): Promise<void> {
  const name = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    await body(name, (await storytree.openProject(name)).health);
  } finally {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${name}`]);
    }
  }
}

function refusedAsMissing(kind: "contract" | "capability", id: string, project: string): { name: string; message: string } {
  return { name: "MissingReferenceError", message: `field "node" names "${id}": there is no ${kind} with that id in project "${project}" (it is missing or retired)` };
}

test("5.45 [postgres] each way of writing a contract's health, for an id that is not in the library, is refused naming the project whose library was searched", async () => {
  await inNamedProject(async (name, health) => {
    const writes: Readonly<Record<string, () => Promise<unknown>>> = {
      reportHealth: () => health.reportHealth(NO_CONTRACT, "passing", { by: "agent" }),
      recordVerified: () => health.recordVerified(NO_CONTRACT, "failing", { by: "storytree" }),
      recordVerifiedAll: () => health.recordVerifiedAll([{ contractId: NO_CONTRACT, state: "passing" }]),
      recordObserved: () => health.recordObserved(NO_CONTRACT, "passing", { machine: "the Mint box", evidence: "one real run" }),
      markVerifiedPending: () => health.markVerifiedPending(NO_CONTRACT),
    };
    for (const [door, write] of Object.entries(writes)) await assert.rejects(write(), refusedAsMissing("contract", NO_CONTRACT, name), door);
  });
});

test("5.45 [postgres] a capability's unclaimed reading, for an id that is not in the library, is refused naming the project whose library was searched", async () => {
  await inNamedProject(async (name, health) => {
    const missing = "capability_000000000000";
    await assert.rejects(health.recordUnclaimed(missing, "failing", { by: "a local test run" }), refusedAsMissing("capability", missing, name));
  });
});
