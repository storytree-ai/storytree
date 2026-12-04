import assert from "node:assert/strict";
import { test } from "node:test";

import { laneFailed } from "./recovery.mjs";

test("1.27 · a lane failed with no recovery (the out-of-memory path) is recorded, leaves no residue at its first failure and refused edits never throw, and at the third leaves the one no-more-offering residue naming each failure", async () => {
  const told = [];
  const said = [];
  let refuse = true;
  const storytree = async (args) => {
    told.push(args);
    if (args[0] === "library") return "The breakdown.";
    if (args[0] === "arc" && refuse) throw new Error("refused");
    return "";
  };
  const base = { increment: "increment_abc", project: "storytree", why: "killed out of memory (its scope's limit, 1 bytes)", logs: ["/lanes/three.log"], lane: undefined,
    started: "2026-10-06T00:00:00.000Z", storytree, day: "2026-10-06", dated: (line) => said.push(line), cwd: "/work", git: async () => "" };
  const failure = (n) => ({ at: `2026-10-0${n}T00:00:00.000Z`, why: `failure ${n}`, logs: [`/lanes/${n}.log`] });

  await laneFailed({ ...base, failed: async () => [failure(1)] });
  assert.deepEqual(told.filter((args) => args[0] === "arc"), []);
  assert.ok(said.some((line) => line.endsWith("failed (killed out of memory (its scope's limit, 1 bytes)): 1 of 3")));

  told.length = 0; refuse = false;
  await laneFailed({ ...base, failed: async () => [failure(1), failure(2), failure(3)] });
  const edits = told.filter((args) => args[0] === "arc");
  assert.equal(edits.length, 1);
  assert.match(edits[0][5], /^The breakdown\.\n\nResidue \(lane runner, 2026-10-06\): this increment's pool lanes failed 3 times, so the pool offers it no more/);
  assert.match(edits[0][5], /Each failure: 1\. 2026-10-01T00:00:00\.000Z: failure 1 \(\/lanes\/1\.log\); 2\. 2026-10-02T00:00:00\.000Z: failure 2 \(\/lanes\/2\.log\); 3\. 2026-10-03T00:00:00\.000Z: failure 3 \(\/lanes\/3\.log\)\. Read those logs and any worktree they left before starting again\.$/);
});
