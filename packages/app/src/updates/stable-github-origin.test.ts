import assert from "node:assert/strict";
import test from "node:test";
import { GITHUB_REMOTES } from "@storytree/project-and-caller/testing/github-remotes";
import * as github from "./stable-github.js";

const STORYTREE = { owner: "storytree-ai", name: "storytree" };
const ACCEPTED = [
  "https://github.com/storytree-ai/storytree",
  "https://github.com/storytree-ai/storytree.git",
  "git@github.com:storytree-ai/storytree",
  "git@github.com:storytree-ai/storytree.git",
  "git@github.com-storytree:storytree-ai/storytree",
  "git@github.com-storytree:storytree-ai/storytree.git",
];
const REFUSED = [
  "git@github.com.evil.example:storytree-ai/storytree",
  "https://github.com.evil.example/storytree-ai/storytree",
  "git@github.com:storytree-ai/storytree-website",
];

test("4.54 · A release pin's origin guard accepts storytree-ai/storytree through an SSH host alias and refuses a lookalike host", () => {
  const guard = github.storytreeOrigin;
  assert.equal(typeof guard, "function", "stable-github exports storytreeOrigin");
  for (const row of GITHUB_REMOTES) {
    const wanted = row.repository?.owner === STORYTREE.owner && row.repository.name === STORYTREE.name;
    assert.equal(guard(row.remote), wanted, `${JSON.stringify(row.remote.slice(0, 80))} should be ${wanted ? "accepted" : "refused"}`);
  }
  for (const remote of ACCEPTED) assert.equal(guard(remote), true, `${remote} should be accepted`);
  for (const remote of REFUSED) assert.equal(guard(remote), false, `${remote} should be refused`);
});
