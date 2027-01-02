import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { later, OBSERVED, smallPlan } from "../../map/health/testing/health-record.js";
import { withLibrary } from "../../testing/with-library.js";
import { BACKENDS } from "../in-flight/testing/work-in-flight.js";

for (const backend of BACKENDS) describe(backend.label, () => {
  test("5.29 recordVerifiedAll tells nothing of the verdicts it writes or leaves", () => withLibrary(backend, async ({ health, work, records }) => {
    const { capability, contract, sibling } = await smallPlan(work);
    const failing = await work.addContract({ title: "Refuses a blank email", capability: capability.id });
    const mended = await work.addContract({ title: "Trims the email", capability: capability.id });
    await health.recordVerified(mended.id, "failing", { by: "an earlier run" });
    const fyis = (await records.list("fyi")).length;
    assert.equal(fyis, 1, "control: a red recorded on its own is told");
    const ci = { by: "storytree test run on CI", source: "ci" as const };

    const entries = await health.recordVerifiedAll([
      { contractId: contract.id, state: "passing", options: { ...ci, note: "2/2 tests passed", tests: ["1.1 it does a"] } },
      { contractId: sibling.id, state: "not-checked", options: { ...ci, skip: "owner" } },
      { contractId: failing.id, state: "failing", options: ci },
      { contractId: mended.id, state: "passing", options: ci },
    ]);

    assert.deepEqual(entries.map((entry) => entry?.state), ["passing", "not-checked", undefined, undefined], "the two that tell are left");
    assert.equal((await records.list("fyi")).length, fyis, "and nothing is told");
  }));

  test("5.31 a live reading that turns red tells the owner, as one that turns green again does; a first passing reading tells nothing", () => withLibrary(backend, async ({ health, work, records }) => {
    const { capability, contract, sibling } = await smallPlan(work);
    await work.setProposed(capability.id, false);
    await health.recordVerified(sibling.id, "passing");
    await work.editContract(contract.id, { proof: OBSERVED });
    const told = async () => (await records.list("fyi")).filter(({ fields }) => fields.about === contract.id).map(({ fields }) => fields.title);

    await health.recordObserved(contract.id, "passing", { machine: "mint", evidence: "12 lines from mint and the laptop read back in order" });
    assert.deepEqual(await told(), [], "a passing reading tells nothing");

    await later();
    await health.recordObserved(contract.id, "failing", { machine: "laptop", evidence: "the box's lines did not reach the laptop" });
    assert.deepEqual(await told(), ["Red: 1.1 · Rejects a bad email"], "a reading that turns red tells the owner, as a test run's verdict does");
    await later();
    await health.recordObserved(contract.id, "passing", { machine: "mint", evidence: "seen again" });
    assert.deepEqual((await told()).toSorted(), ["Green again: 1.1 · Rejects a bad email", "Red: 1.1 · Rejects a bad email"], "and one that turns green again");
  }));
});
