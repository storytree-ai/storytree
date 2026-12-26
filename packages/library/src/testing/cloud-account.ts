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
  readonly factoryPlan: Library | undefined;
}

export async function withCloudAccount(body: (granted: Granted) => Promise<void>, options: { readonly factory?: boolean } = {}): Promise<void> {
  const run = uniqueProjectName();
  const [owner, cloud, creator] = [`${run}-owner`, `${run}-cloud`, `${run}-creator`];
  const database = `storytree_${run}`;
  const factory = options.factory === true ? uniqueProjectName() : undefined;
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
    if (factory !== undefined) {
      await (await onBox.openProject(factory)).lineage.markFactory();
      await ownerProject.lineage.recordFactory(factory);
      await withTestClientAs(owner, (client) => client.query(`
        GRANT CONNECT ON DATABASE "storytree_${factory}" TO "${cloud}";
        GRANT USAGE ON SCHEMA public TO "${cloud}";
        GRANT SELECT ON library_meta, record, record_event, function_description TO "${cloud}";
        ALTER TABLE record ENABLE ROW LEVEL SECURITY;
        ALTER TABLE record_event ENABLE ROW LEVEL SECURITY;
        CREATE POLICY cloud_session_read ON record FOR SELECT TO "${cloud}" USING (true);
        CREATE POLICY cloud_session_read ON record_event FOR SELECT TO "${cloud}" USING (true);
      `), `storytree_${factory}`);
    }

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
      factoryPlan: factory === undefined ? undefined : await ownerLibrary.openProject(factory),
    });
  } finally {
    await Promise.allSettled(opened.map((each) => each.close()));
    await dropTestDatabases(factory === undefined ? [database] : [database, `storytree_${factory}`]);
    await dropTestRoles([cloud, owner, creator]);
  }
}
