import assert from "node:assert/strict";
import { test } from "node:test";

import { connect, type Library } from "@storytree/library";
import { connect as connectProject, LIBRARY_SCHEMA } from "../project/index.js";
import { MemoryTransactions, SchemaRecords } from "../records/index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../testing/pg.js";

for (const backend of ["memory", "public postgres"] as const) {
  test(`7.5 [${backend}] get/list read an old arc upgraded, and history keeps its original write`, async () => {
    const name = uniqueProjectName();
    const server = backend === "memory" ? undefined : await connectProject({ url: testServerUrl() });
    const api = backend === "memory" ? undefined : await connect({ url: testServerUrl() });
    try {
      const project = await server?.openProject(name);
      const transactions = project?.transactions ?? new MemoryTransactions();
      const records = project?.records ?? new SchemaRecords(transactions, LIBRARY_SCHEMA);
      const reader: Pick<Library, "get" | "list" | "history"> = await api?.openProject(name) ?? records;
      const old = await transactions.save({ id: "old-arc", type: "arc", version: 1, fields: { title: "Launch", description: "Ship sign-up" } });
      const before = await transactions.history();
      const upgraded = await reader.get(old.id);
      assert.equal(upgraded?.type, "arc");
      assert.equal(upgraded?.version, 2);
      assert.equal(upgraded?.type === "arc" && upgraded.fields.intent, "Ship sign-up");
      assert.deepEqual(await reader.list("arc"), [upgraded]);
      assert.deepEqual((await reader.history({ id: old.id }))[0]?.record, old);
      assert.deepEqual(await transactions.history(), before, "reads write nothing");

      upgraded!.fields.title = "Changed locally";
      const unchanged = await reader.get(old.id);
      assert.equal(unchanged?.type === "arc" && unchanged.fields.title, "Launch");
    } finally {
      await api?.close();
      await server?.close();
      if (server !== undefined) await dropTestDatabases([`storytree_${name}`]);
    }
  });
}
