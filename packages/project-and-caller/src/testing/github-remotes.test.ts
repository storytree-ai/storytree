import assert from "node:assert/strict";
import { test } from "node:test";

import { GITHUB_REMOTES } from "@storytree/project-and-caller/testing/github-remotes";

test("2.31 · the shared GitHub remotes table names a remote on every row, answers an owner/name pair or none, gives a host only on an SSH GitHub row, repeats no remote and holds a timed row", () => {
  const seen = new Set<string>();
  for (const row of GITHUB_REMOTES) {
    const said = JSON.stringify(row.remote.slice(0, 80));
    assert.equal(typeof row.remote, "string", said);
    assert.equal(seen.has(row.remote), false, `${said} appears twice`);
    seen.add(row.remote);
    if (row.repository !== undefined) {
      assert.equal(typeof row.repository.owner, "string", said);
      assert.equal(typeof row.repository.name, "string", said);
      assert.notEqual(row.repository.owner, "", said);
      assert.notEqual(row.repository.name, "", said);
    }
    if (row.host !== undefined) {
      assert.notEqual(row.repository, undefined, `${said} has a host but no repository`);
      assert.ok(row.remote.startsWith("git@") || row.remote.startsWith("ssh://"), `${said} has a host but is not SSH`);
    }
  }
  assert.ok(GITHUB_REMOTES.some((row) => row.withinMs !== undefined), "no timed row");
});
