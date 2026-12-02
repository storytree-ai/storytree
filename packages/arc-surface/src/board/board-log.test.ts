import assert from "node:assert/strict";
import { test } from "node:test";
import { inCi, pullOf } from "./board-log.js";

test("3.34 · a claim held for a pull request names its number in its holder's name, and a pull request is in CI while it waits in the merge queue or its checks are pending", () => {
  assert.equal(pullOf("pull-request-12"), 12);
  assert.equal(pullOf("pull-request-0"), 0);
  for (const other of ["s1", "pull-request-", "pull-request-12x", "my-pull-request-12", "pull-request-1.5"]) assert.equal(pullOf(other), undefined, other);
  assert.equal(inCi({ checks: "pending", queued: false }), true);
  assert.equal(inCi({ checks: "passing", queued: true }), true);
  assert.equal(inCi({ queued: true }), true);
  for (const checks of ["passing", "failing", undefined] as const) assert.equal(inCi({ ...(checks === undefined ? {} : { checks }), queued: false }), false, String(checks));
});
