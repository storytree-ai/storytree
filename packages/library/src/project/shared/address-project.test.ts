import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { saveKey } from "@storytree/keys";
import { connect, type Storytree } from "@storytree/library";
import { removeTemp } from "@storytree/test-waits";

import { createTestRole, dropTestDatabases, dropTestRoles, testServerUrl, uniqueProjectName } from "../../testing/pg.js";

function address(user: string): string {
  const url = new URL(testServerUrl());
  url.username = user;
  url.password = "";
  return url.href;
}

function home(): string {
  const made = mkdtempSync(path.join(tmpdir(), "storytree-address-"));
  process.env.STORYTREE_HOME = made;
  delete process.env.PGPASSWORD;
  return made;
}

test("28.19 a library at a Postgres address, its password the postgres key, opens, writes and reads a project", async () => {
  const run = uniqueProjectName();
  const [role, project, keys] = [`${run}-pw`, `${run}-address`, home()];
  let storytree: Storytree | undefined;
  try {
    await createTestRole(role, { createdb: true, password: "right-secret" });
    saveKey("postgres", "right-secret", { home: keys });
    storytree = await connect({ address: address(role) });
    const library = await storytree.openProject(project);
    await library.addStory({ title: "Reached by address", description: "Its password a key." });
    assert.deepEqual((await library.projectTree()).stories.map((story) => story.title), ["Reached by address"]);
  } finally {
    await storytree?.close();
    await dropTestDatabases([`storytree_${project}`]);
    await dropTestRoles([role]);
    await removeTemp(keys);
  }
});
