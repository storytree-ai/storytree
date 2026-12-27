import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { changedIn, checkOwnerApplies, ownerAppliedChanges, ownerAppliesFor, ownerAppliesReport, unwaitedApplies } from "./owner-applies.mjs";
import { checkout, gate, removeTemp, storytree } from "./testing.mjs";

const owner = (note, holds = true) => ({ releaser: "owner", note, holds });

test("7.17 a change to an owner-applied folder fails until an owner wait names it; Markdown alone, an event wait or another folder's wait does not count", () => {
  const changes = ownerAppliedChanges(["infra/ci-health/main.tf", "infra/ci-health/README.md", "infra/website-publish/README.md", "infra/library-host/host.mjs", "packages/till/src/drawer.ts"]);
  assert.deepEqual(changes, [{ folder: "infra/ci-health", files: ["infra/ci-health/main.tf"] }]);
  assert.deepEqual(ownerAppliedChanges(["infra/evidence-bucket/main.tf", "infra/evidence-bucket/README.md"]), [{ folder: "infra/evidence-bucket", files: ["infra/evidence-bucket/main.tf"] }],
    "the evidence bucket's Terraform is applied by the owner too (ADR-1234)");
  assert.deepEqual(ownerAppliedChanges(["infra/lane-report-bucket/main.tf", "infra/lane-report-bucket/README.md"]), [{ folder: "infra/lane-report-bucket", files: ["infra/lane-report-bucket/main.tf"] }],
    "the lane report bucket's Terraform is applied by the owner too (ADR-1628)");
  assert.deepEqual(unwaitedApplies(changes, {}), changes);
  assert.deepEqual(unwaitedApplies(changes, {
    increment_a: [{ releaser: "event", note: "infra/ci-health applied by CI", holds: true }],
    increment_b: [owner("apply infra/website-publish")],
    increment_c: [owner("apply infra/ci-health", false)],
  }), changes, "an event wait, a wait naming another folder and one no longer holding leave the apply unwaited");
  assert.deepEqual(unwaitedApplies(changes, { increment_d: [owner("After the branch merges, apply infra/ci-health: terraform plan, then apply")] }), []);

  const unwaited = ownerAppliesReport(changes, changes);
  assert.equal(unwaited.code, 1);
  assert.match(unwaited.error, /infra\/ci-health: infra\/ci-health\/main\.tf/);
  assert.match(unwaited.error, /--wait-for owner --wait-note "After <branch> merges, apply infra\/ci-health/);
  assert.equal(ownerAppliesReport(changes, []).code, 0, "an owner wait names every folder");
  assert.equal(ownerAppliesReport(changes, undefined).code, 1, "a library that could not be read fails");
  assert.equal(ownerAppliesReport([], undefined).code, 0, "a branch changing no such folder needs no library");
  assert.equal(ownerAppliesReport(undefined, []).code, 1, "Git that cannot say fails");
});

test("7.17 the gate runs check:owner-applies on a branch changing an owner-applied folder, and leaves it NOT RUN with its reason otherwise", async (t) => {
  const { root, git, write } = checkout(t, { "infra/website-publish/main.tf": "resource {}\n", "infra/website-publish/README.md": "readme\n" }, "claude/dazzling-jones-f96c61");
  const run = (step) => (step === "check:owner-applies" ? 1 : 0);

  write("infra/website-publish/README.md", "readme, reworded\n");
  const prose = await gate(root, run);
  assert.equal(prose.code, 0);
  assert.ok(!prose.calls.includes("check:owner-applies"));
  assert.match(prose.table, /NOT RUN\s+check:owner-applies.*no owner-applied infra folder changed/);

  write("infra/website-publish/main.tf", "resource { changed = true }\n");
  const applied = await gate(root, run);
  assert.equal(applied.code, 1);
  assert.ok(applied.calls.includes("check:owner-applies"));
  assert.match(applied.table, /FAIL\s+check:owner-applies/);

  const changed = await changedIn(storytree);
  const said = [];
  const asked = [];
  const say = { changed, log: (line) => said.push(["log", line]), error: (line) => said.push(["error", line]) };
  const waits = (waitsFor) => async (read) => (asked.push(true), read(waitsFor));
  assert.equal(await checkOwnerApplies(root, waits({}), say), 1);
  assert.match(said.at(-1)[1], /^This branch changes folders the owner applies by hand[^]*infra\/website-publish\/main\.tf/);
  assert.equal(said.at(-1)[0], "error");
  assert.equal(await checkOwnerApplies(root, waits({ increment_a: [owner("apply infra/website-publish")] }), say), 0);
  assert.deepEqual(said.at(-1), ["log", "an owner wait names each owner-applied folder this branch changes (infra/website-publish)"]);
  assert.equal(await checkOwnerApplies(root, async () => undefined, say), 1, "a library that cannot be read fails");
  git("checkout", "--", "infra/website-publish/main.tf");
  asked.length = 0;
  assert.equal(await checkOwnerApplies(root, waits({}), say), 0);
  assert.deepEqual(asked, [], "a branch changing no owner-applied folder reads no library");
  assert.deepEqual(said.at(-1), ["log", "this branch changes no owner-applied infra folder"]);

  const bare = mkdtempSync(path.join(tmpdir(), "owner-applies-bare-"));
  t.after(() => removeTemp(bare));
  assert.equal(ownerAppliesFor(bare, changed).run, true, "a checkout Git cannot read is checked, not passed");
});
