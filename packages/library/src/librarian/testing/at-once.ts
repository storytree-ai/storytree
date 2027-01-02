import { waitUntil } from "@storytree/test-waits";

import { connect, type Library, type Storytree } from "../../index.js";
import { testServerUrl, withTestClient } from "../../testing/pg.js";
import { link } from "../links.js";

export async function startedTogether(project: string, start: () => readonly Promise<unknown>[]): Promise<void> {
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

export async function withInstances(name: string, count: number, body: (instances: Library[]) => Promise<void>): Promise<void> {
  const connections: Storytree[] = [];
  try {
    const instances: Library[] = [];
    while (instances.length < count) {
      const storytree = await connect({ url: testServerUrl() });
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

export function decision(library: Library, title: string) {
  return library.recordDecision({ title, text: `${title}, for every part of the project.`, status: "accepted" });
}

export function research(library: Library, title: string) {
  return library.writeKnowledge("research", { title, description: `${title}, measured`, researched: "2026-12-03", findings: "Cookies are blocked in embedded views." });
}

export type Target = typeof decision | typeof research;

export async function linkedTogether(library: Library, source: string, target: Target): Promise<{ readonly stored: string[]; readonly targets: string[] }> {
  const targets: string[] = [];
  for (const title of ["Cookie behaviour", "Session storage", "Token lifetime"]) targets.push((await target(library, title)).id);
  await withInstances(library.name, 4, async (instances) => {
    await startedTogether(library.name, () => [...targets, targets[0]!].map((to, index) => link(instances[index]!, source, to, undefined, "Linked to follow what it rests on.")));
  });

  const stored = ((await library.get(source))?.fields as { links?: string[] } | undefined)?.links ?? [];
  return { stored, targets };
}
