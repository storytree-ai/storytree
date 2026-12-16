import assert from "node:assert/strict";
import { test } from "node:test";

import { GITHUB_REMOTES } from "@storytree/project-and-caller/testing/github-remotes";

import * as setup from "./setup.js";

test("8.31 · isGitHubOrigin says yes for exactly the rows of the shared GitHub remotes table that name a GitHub repository", () => {
  for (const row of GITHUB_REMOTES) {
    const said = JSON.stringify(row.remote.slice(0, 80));
    const started = performance.now();
    const github = setup.isGitHubOrigin(row.remote);
    const took = performance.now() - started;
    assert.equal(github, row.repository !== undefined, said);
    if (row.withinMs !== undefined) assert.ok(took < row.withinMs, `${said} took ${took}ms, over ${row.withinMs}ms`);
  }
});
