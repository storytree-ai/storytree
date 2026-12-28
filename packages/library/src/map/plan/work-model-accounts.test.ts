import assert from "node:assert/strict";
import { test } from "node:test";

import { withCloudAccount } from "../../testing/cloud-account.js";
import { schemaError } from "./testing/work-model.js";

const LANE = { actor: "session:lane" };
const OWNER = { actor: "session:owner" };

test("4.69 · setAnchor by an account that may not write the anchor answers null: where no anchor is made yet, none is and nothing is written; a live anchor and its history are unchanged", async () => {
  await withCloudAccount(async ({ ownerPlan, cloudPlan }) => {
    const id = "project-anchor";
    assert.equal(await cloudPlan.setAnchor({ what: "A blog builder" }, LANE), null, "not yet made");
    assert.equal(await ownerPlan.get(id), null, "no anchor was made");
    assert.deepEqual(await ownerPlan.history({ id }), [], "nothing was written");

    await ownerPlan.setAnchor({ what: "A shop builder", audience: "Small shops" }, OWNER);
    const written = await ownerPlan.get(id);
    const history = await ownerPlan.history({ id });
    assert.notEqual(written, null, "the anchor is live");

    assert.equal(await cloudPlan.setAnchor({ what: "A blog builder" }, LANE), null, "live");
    assert.deepEqual(await ownerPlan.get(id), written, "the anchor is unchanged");
    assert.deepEqual(await ownerPlan.history({ id }), history, "nothing was written");
  });
});

test("4.69 · setPrCutover by an account that may not write the cut-over answers null: where none is made yet, none is and nothing is written; a live cut-over and its history are unchanged; the owner's first write of an unreadable time is still refused as its schema says", async () => {
  await withCloudAccount(async ({ ownerPlan, cloudPlan }) => {
    const id = "pr-cutover";
    assert.equal(await cloudPlan.setPrCutover({ at: "2026-10-02T00:00:00.000Z", repository: "acme/store" }, LANE), null, "not yet made");
    assert.equal(await ownerPlan.get(id), null, "no cut-over was made");
    assert.deepEqual(await ownerPlan.history({ id }), [], "nothing was written");

    await assert.rejects(ownerPlan.setPrCutover({ at: "yesterday", repository: "acme/shop" }, OWNER), schemaError("prCutover", ["at"]));

    await ownerPlan.setPrCutover({ at: "2026-10-01T00:00:00.000Z", repository: "acme/shop" }, OWNER);
    const written = await ownerPlan.get(id);
    const history = await ownerPlan.history({ id });
    assert.notEqual(written, null, "the cut-over is live");

    assert.equal(await cloudPlan.setPrCutover({ repository: "acme/store" }, LANE), null, "live");
    assert.deepEqual(await ownerPlan.get(id), written, "the cut-over is unchanged");
    assert.deepEqual(await ownerPlan.history({ id }), history, "nothing was written");
  });
});
