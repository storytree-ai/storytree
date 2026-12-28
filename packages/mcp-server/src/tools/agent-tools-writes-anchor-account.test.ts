import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { connect } from "@storytree/library";
import { withCloudAccount } from "@storytree/library/testing/cloud-account";
import { testRoleUrl } from "@storytree/library/testing/pg";
import { setLibrary } from "@storytree/project-and-caller";
import { withTempDir, writeMarker } from "@storytree/project-and-caller/testing/folders";
import { approveCheckout, testServerUrl } from "@storytree/project-and-caller/testing/pg";
import { ACTIVITY_DATABASE, forgetProjectActivity } from "@storytree/session-management";
import { changeSharedTables } from "@storytree/session-management/testing/shared-tables";

import { claudeCode, withAgent, type Agent } from "../testing/agent.js";

const OWNER = { actor: "session:owner" };
const ID = "project-anchor";

async function asCloudSession(role: string, project: string, body: (agent: Agent) => Promise<void>): Promise<void> {
  const signedIn = new URL(testRoleUrl(role));
  const password = decodeURIComponent(signedIn.password);
  signedIn.password = "";
  const grants = readFileSync(new URL("../../../library-host/src/cloud-session-activity-grants.sql", import.meta.url), "utf8")
    .replaceAll(':"cloud_role"', `"${role}"`).replaceAll(":'cloud_role'", `'${role}'`).replaceAll(":'cloud_project'", `'${project}'`);
  const before = { STORYTREE_HOME: process.env.STORYTREE_HOME, PGPASSWORD: process.env.PGPASSWORD };
  const onBox = await connect({ url: testServerUrl() });
  try {
    await forgetProjectActivity(onBox, project);
    await changeSharedTables(ACTIVITY_DATABASE, (client) => client.query(grants));
    await withTempDir(async (dir) => {
      const [home, folder] = [path.join(dir, "home"), path.join(dir, "site")];
      mkdirSync(folder);
      writeMarker(folder, `${JSON.stringify({ project })}\n`);
      process.env.STORYTREE_HOME = home;
      process.env.PGPASSWORD = password;
      setLibrary(["postgres", signedIn.href], home);
      await approveCheckout(folder, project, home);
      await withAgent(folder, claudeCode("cloud-1", { dataDir: path.join(home, "pgdata") }), body);
    });
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    try {
      await forgetProjectActivity(onBox, project);
      await changeSharedTables(ACTIVITY_DATABASE, (client) => client.query(`DROP OWNED BY "${role}"`));
    } finally {
      await onBox.close();
    }
  }
}

function assertSaysWhoCannotAndWhere(said: string): void {
  assert.match(said, /\baccount\b/i, said);
  assert.match(said, /\b(may not|cannot|can't) write\b/i, said);
  assert.match(said.replaceAll(ID, ""), /\banchor\b/i, said);
  assert.match(said, /library['’]s host\b/i, said);
  assert.match(said, /owner['’]s (own )?computer\b/i, said);
}

test("9.63 · edit_plan on project-anchor by a session whose account may not write a live anchor is refused saying so and where it can be done, the anchor and its history unchanged", async () => {
  await withCloudAccount(async ({ ownerPlan, cloudPlan, role }) => {
    await ownerPlan.setAnchor({ what: "A shop builder", audience: "Small shops" }, OWNER);
    const written = await ownerPlan.get(ID);
    const history = await ownerPlan.history({ id: ID });

    await asCloudSession(role, cloudPlan.name, async (agent) => {
      const plan = await agent.call("show_plan");
      assert.equal(plan.isError, false, plan.text);

      const answer = await agent.call("edit_plan", { id: ID, what: "A blog builder" });

      assert.equal(answer.isError, true, answer.text);
      assertSaysWhoCannotAndWhere(answer.text);
    });

    assert.deepEqual(await ownerPlan.get(ID), written, "the anchor is unchanged");
    assert.deepEqual(await ownerPlan.history({ id: ID }), history, "nothing was written");
  });
});

test("9.63 · edit_plan on project-anchor by a session whose account may not write it, before the anchor is made, is refused saying so and where it can be done, with no anchor made", async () => {
  await withCloudAccount(async ({ ownerPlan, cloudPlan, role }) => {
    await asCloudSession(role, cloudPlan.name, async (agent) => {
      const answer = await agent.call("edit_plan", { id: ID, what: "A blog builder" });

      assert.equal(answer.isError, true, answer.text);
      assertSaysWhoCannotAndWhere(answer.text);
    });

    assert.equal(await ownerPlan.get(ID), null, "no anchor was made");
    assert.deepEqual(await ownerPlan.history({ id: ID }), [], "nothing was written");
  });
});
