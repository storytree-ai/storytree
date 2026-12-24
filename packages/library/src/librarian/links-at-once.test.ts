import assert from "node:assert/strict";
import { test } from "node:test";

import { waitUntil } from "@storytree/test-waits";

import { connect, type Library, type Storytree } from "../index.js";
import { testServerUrl, withLibrary, withTestClient } from "../testing/pg.js";
import { link } from "./links.js";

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

async function withInstances(name: string, count: number, body: (instances: Library[]) => Promise<void>): Promise<void> {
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

function decision(library: Library, title: string) {
  return library.recordDecision({ title, text: `${title}, for every part of the project.`, status: "accepted" });
}

function research(library: Library, title: string) {
  return library.writeKnowledge("research", { title, description: `${title}, measured`, researched: "2026-12-03", findings: "Cookies are blocked in embedded views." });
}

async function arcFor(library: Library) {
  return library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors can sign up" });
}

const SOURCES: readonly { readonly kind: string; readonly from: (library: Library) => Promise<string>; readonly target: typeof decision | typeof research }[] = [
  { kind: "note", target: decision, from: async (library) => (await decision(library, "Send through Mailgun")).id },
  {
    kind: "question",
    target: decision,
    from: async (library) => (await library.raiseQuestion({ arc: (await arcFor(library)).id, title: "Which mailer?", stakes: "Cost", statement: "Mailgun or SES?", context: "Both work", options: "Mailgun; SES" })).id,
  },
  { kind: "arc", target: research, from: async (library) => (await arcFor(library)).id },
  { kind: "increment", target: research, from: async (library) => (await library.addIncrement({ arc: (await arcFor(library)).id, title: "Address form", objective: "Build it", body: "Red then green" })).id },
];

for (const { kind, from, target } of SOURCES) {
  test(`35.15 · links made together from one ${kind} by separate library instances are all on it, the link made twice stored once`, async () => {
    await withLibrary(async (library) => {
      const source = await from(library);
      const targets: string[] = [];
      for (const title of ["Cookie behaviour", "Session storage", "Token lifetime"]) targets.push((await target(library, title)).id);
      await withInstances(library.name, 4, async (instances) => {
        await startedTogether(library.name, () => [...targets, targets[0]!].map((to, index) => link(instances[index]!, source, to, undefined, "Linked to follow what it rests on.")));
      });

      const stored = ((await library.get(source))?.fields as { links?: string[] } | undefined)?.links ?? [];
      assert.deepEqual([...stored].sort(), [...targets].sort());
    });
  });
}
