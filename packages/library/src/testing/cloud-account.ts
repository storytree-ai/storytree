import { readFileSync } from "node:fs";

import { connect as connectLibrary, type Library } from "../index.js";
import { Knowledge } from "../knowledge/index.js";
import { connect, type Project } from "../project/index.js";
import { createTestRole, dropTestDatabases, dropTestRoles, testRoleUrl as as, uniqueProjectName, withTestClient, withTestClientAs } from "./pg.js";

interface Granted {
  readonly owner: Project;
  readonly ownerPlan: Library;
  readonly ownerSql: (sql: string) => Promise<unknown>;
  readonly cloud: Project;
  readonly cloudPlan: Library;
  readonly cloudSql: (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null; rows: any[] }>;
  readonly role: string;
}

export async function withCloudAccount(body: (granted: Granted) => Promise<void>): Promise<void> {
  const run = uniqueProjectName();
  const [owner, cloud, creator] = [`${run}-owner`, `${run}-cloud`, `${run}-creator`];
  const database = `storytree_${run}`;
  const opened: { close(): Promise<void> }[] = [];
  try {
    await createTestRole(owner, { createdb: false });
    await createTestRole(cloud, { createdb: false });
    await createTestRole(creator, { createdb: true, login: false });
    await withTestClient((client) => client.query(`GRANT "${creator}" TO "${owner}"`));

    const onBox = await connect({ url: as(owner) });
    opened.push(onBox);
    const ownerProject = await onBox.openProject(run);
    await new Knowledge(ownerProject.records, "storytree").setDecisionNumberFloor(1263, { apply: true });
    await ownerProject.transactions.save({ id: "agent-orchestrator", type: "agent", fields: { title: "Orchestrator" } });

    const grants = readFileSync(new URL("../../../library-host/src/cloud-session-grants.sql", import.meta.url), "utf8")
      .replaceAll("storytree_storytree", database).replaceAll(':"cloud_role"', `"${cloud}"`).replaceAll(":'cloud_role'", `'${cloud}'`);
    await withTestClientAs(owner, (client) => client.query(grants), database);

    const [inCloud, ownerLibrary, cloudLibrary] = [await connect({ url: as(cloud) }), await connectLibrary({ url: as(owner) }), await connectLibrary({ url: as(cloud) })];
    opened.push(inCloud, ownerLibrary, cloudLibrary);
    await body({
      owner: ownerProject,
      ownerPlan: await ownerLibrary.openProject(run),
      ownerSql: (sql) => withTestClientAs(owner, (client) => client.query(sql), database),
      cloud: await inCloud.openProject(run),
      cloudPlan: await cloudLibrary.openProject(run),
      cloudSql: (sql, params = []) => withTestClientAs(cloud, (client) => client.query(sql, params), database),
      role: cloud,
    });
  } finally {
    await Promise.allSettled(opened.map((each) => each.close()));
    await dropTestDatabases([database]);
    await dropTestRoles([cloud, owner, creator]);
  }
}
