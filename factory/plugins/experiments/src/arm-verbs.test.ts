import assert from "node:assert/strict";
import { userInfo } from "node:os";
import { test } from "node:test";

import { VerbRefusal, type DoorWords } from "@storytree/library/verbs";
import { withTempDir } from "@storytree/project-and-caller/testing/folders";

import { ARM_FAMILY, localAdmin } from "./arm-verbs.js";
import { EXPERIMENT_FAMILIES } from "./record/verbs.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

test("2.4 · Experiments declares `experiment arm make`, `grant` and `drop`, which act on the cluster holding the caller's library on this machine and are refused, making nothing, where the library is not there", async () => {
  const [family] = EXPERIMENT_FAMILIES;
  assert.deepEqual(family!.verbs.map((one) => (one.command as { name: string }).name), ["freeze"], "the experiment family's own verbs: freeze, no curves, points or run");
  assert.deepEqual(family!.families!.map((one) => one.name).sort(), ["arm", "bench"], "its subfamilies are arm and bench: no task");
  assert.ok(family!.families!.includes(ARM_FAMILY), "arm is among them");
  const arm = ARM_FAMILY;
  assert.deepEqual([family!.name, arm.name, ...arm.verbs.map((one) => (one.command as { name: string }).name)], ["experiment", "arm", "make", "grant", "drop"]);

  const before = process.env.STORYTREE_HOME;
  await withTempDir(async (home) => {
    process.env.STORYTREE_HOME = home;
    try {
      for (const one of arm.verbs) {
        await assert.rejects(
          one.act({ experiment: "twin-build", arm: "map-reads-off", home: undefined }, { folder: home }, WORDS),
          (error: unknown) => error instanceof VerbRefusal && /cluster that holds your library, on this machine/.test(error.message),
        );
      }
    } finally {
      if (before === undefined) delete process.env.STORYTREE_HOME;
      else process.env.STORYTREE_HOME = before;
    }
  });
});

test("2.6 · The arm verbs sign in to the cluster as this machine's own user over its local socket, with no password, never as the library's role", () => {
  const admin = localAdmin("postgres://storytree_library@127.0.0.1:5433/storytree", "storytree-activity");
  assert.equal(admin.user, userInfo().username);
  assert.notEqual(admin.user, "storytree_library");
  assert.equal(admin.password, undefined);
  assert.equal(admin.host, "/var/run/postgresql");
  assert.equal(admin.port, 5433);
  assert.equal(admin.database, "storytree-activity");
});
