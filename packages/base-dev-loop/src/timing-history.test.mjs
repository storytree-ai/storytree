import assert from "node:assert/strict";
import { test } from "node:test";

import { mainTimingHistory } from "./timing-history.mjs";

const repo = { owner: "storytree-ai", repo: "storytree03" };
const name = "test-timing-history";

const artifact = (id, runId, createdAt, { branch = "main", expired = false, artifactName = name } = {}) => ({
  id,
  name: artifactName,
  expired,
  created_at: createdAt,
  workflow_run: { id: runId, head_branch: branch },
});

function github(artifacts, { fail } = {}) {
  const calls = [];
  return {
    calls,
    rest: {
      actions: {
        listArtifactsForRepo: async (args) => {
          calls.push(args);
          if (fail) throw new Error(fail);
          return { data: { artifacts } };
        },
      },
    },
  };
}

test("4.38 · the newest unexpired artifact of that name from main wins over an expired newer one, a pull request's, another name's and an older main one", async () => {
  const gh = github([
    artifact(1, 101, "2026-12-01T10:00:00Z"),
    artifact(2, 105, "2026-12-02T09:00:00Z", { expired: true }),
    artifact(3, 104, "2026-12-02T08:00:00Z", { branch: "claude/increment-x" }),
    artifact(4, 103, "2026-12-02T07:00:00Z", { artifactName: "other-history" }),
    artifact(5, 102, "2026-12-01T20:00:00Z"),
  ]);
  const found = await mainTimingHistory({ github: gh, repo, name });
  assert.equal(found.runId, 102);
  assert.deepEqual(gh.calls, [{ ...repo, name, per_page: 100 }]);
});

test("4.38 · an empty list, or one holding only expired, pull request and other-name artifacts, finds no run and says no history was found", async () => {
  const none = await mainTimingHistory({ github: github([]), repo, name });
  assert.equal(none.runId, undefined);
  assert.match(none.reason, /no .*history/i);

  const unusable = await mainTimingHistory({
    github: github([
      artifact(1, 101, "2026-12-02T09:00:00Z", { expired: true }),
      artifact(2, 102, "2026-12-02T08:00:00Z", { branch: "claude/increment-x" }),
      artifact(3, 103, "2026-12-02T07:00:00Z", { artifactName: "other-history" }),
    ]),
    repo,
    name,
  });
  assert.equal(unusable.runId, undefined);
  assert.match(unusable.reason, /no .*history/i);
});

test("4.38 · when the Actions API throws, no run is found and the reason names the error", async () => {
  const found = await mainTimingHistory({ github: github([], { fail: "rate limited" }), repo, name });
  assert.equal(found.runId, undefined);
  assert.match(found.reason, /rate limited/);
});
