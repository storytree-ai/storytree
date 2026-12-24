import assert from "node:assert/strict";
import { test } from "node:test";

import { connect, type Library, type SchemaRecord, type Storytree } from "@storytree/library";
import { testServerUrl as serverUrl, withTestClient } from "@storytree/library/testing/pg";
import { waitUntil } from "@storytree/test-waits";

import { reinforceFriction, route } from "./index.js";
import { withLibrary } from "./testing/pg.js";

async function withInstances(name: string, count: number, body: (instances: Library[]) => Promise<void>): Promise<void> {
  const connections: Storytree[] = [];
  try {
    const instances: Library[] = [];
    while (instances.length < count) {
      const storytree = await connect({ url: serverUrl() });
      connections.push(storytree);
      const instance = await storytree.openProject(name);
      await instance.search("");
      instances.push(instance);
    }
    await body(instances);
  } finally {
    await Promise.all(connections.map((storytree) => storytree.close()));
  }
}

async function startedTogether(project: string, start: () => readonly Promise<unknown>[]): Promise<void> {
  const database = `storytree_${project}`;
  await withTestClient((blocker) => withTestClient(async (watcher) => {
    await blocker.query("BEGIN");
    await blocker.query("SELECT pg_advisory_xact_lock(hashtext('storytree.record-writes'))");
    const calls = start();
    const all = Promise.all(calls);
    all.catch(() => undefined);
    await waitUntil(async () => (await watcher.query("SELECT pid FROM pg_stat_activity WHERE datname = $1 AND wait_event = 'advisory' AND backend_type = 'client backend'", [database])).rows.length >= calls.length, 20_000, `${calls.length} calls to wait for the write lock of ${database}`);
    await blocker.query("COMMIT");
    await all;
  }, database), database);
}

function friction(library: Library, title: string) {
  return library.writeKnowledge("friction", {
    title,
    description: `${title}.`,
    statement: `${title}.`,
    evidence: "`pnpm seed:library` printed: Quit the app, then run `pnpm seed:library` again.",
    impact: "Work stops.",
  });
}

async function fieldsOf(library: Library, id: string) {
  return ((await library.get(id)) as SchemaRecord<"friction">).fields;
}

test("1.27 · recurrences filed together on one friction report from separate library instances are all on it", async () => {
  await withLibrary(async (library) => {
    const report = await friction(library, "Seed refused");
    const evidence = [1, 2, 3, 4].map((number) => `src/seed.ts: Error on run ${number}`);
    await withInstances(library.name, evidence.length, async (instances) => {
      await startedTogether(library.name, () => evidence.map((said, index) => reinforceFriction(instances[index]!, report.id, { branch: `claude/lane-${index}`, evidence: said })));
    });

    assert.deepEqual(((await fieldsOf(library, report.id)).reinforcedBy ?? []).map((one) => [one.branch, one.evidence]).sort(), evidence.map((said, index) => [`claude/lane-${index}`, said]).sort());
  });
});

test("1.27 · themes routed together over one shared report from separate library instances each leave their link on it", async () => {
  await withLibrary(async (library) => {
    const shared = await friction(library, "Seed refused everywhere");
    const leads: string[] = [];
    for (const title of ["Seed refused on Linux", "Seed refused on Windows", "Seed refused on macOS"]) leads.push((await friction(library, title)).id);
    await withInstances(library.name, leads.length, async (instances) => {
      await startedTogether(library.name, () => leads.map((lead, index) => route(instances[index]!, lead, "nothing", "A one-off", { theme: [shared.id] })));
    });

    assert.deepEqual([...((await fieldsOf(library, shared.id)).links ?? [])].sort(), [...leads].sort());
  });
});
