import assert from "node:assert/strict";
import { test } from "node:test";

import { connect, type Library, type Storytree } from "@storytree/library";
import { testServerUrl, uniqueProjectName, withTestClient } from "@storytree/library/testing/pg";
import type { DoorWords, Verb, VerbInputs } from "@storytree/library/verbs";
import { waitUntil } from "@storytree/test-waits";
import { workRecords } from "@storytree/work-records";

import { stubSessions } from "./testing/sessions.js";
import { ARC_FAMILIES, type ArcVerbContext } from "./index.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
const COUNT = 3;

async function startedTogether(project: string, start: () => readonly Promise<unknown>[]): Promise<void> {
  const database = `storytree_${project}`;
  await withTestClient((blocker) => withTestClient(async (watcher) => {
    await blocker.query("BEGIN");
    await blocker.query("SELECT pg_advisory_xact_lock(hashtext('storytree.record-writes'))");
    const calls = start();
    const all = Promise.all(calls);
    all.catch(() => undefined);
    await waitUntil(async () => (await watcher.query("SELECT pid FROM pg_stat_activity WHERE datname = $1 AND wait_event = 'advisory' AND backend_type = 'client backend'", [database])).rows.length >= calls.length, 20_000, `${calls.length} commands to wait for the write lock of ${database}`);
    await blocker.query("COMMIT");
    await all;
  }, database), database);
}

async function withContexts(body: (library: Library, project: string, contexts: ArcVerbContext[]) => Promise<void>): Promise<void> {
  const project = uniqueProjectName();
  const connections: Storytree[] = [];
  try {
    const libraries: Library[] = [];
    while (libraries.length <= COUNT) {
      const storytree = await connect({ url: testServerUrl() });
      connections.push(storytree);
      const library = await storytree.openProject(project);
      await library.search("");
      libraries.push(library);
    }
    const [own, ...others] = libraries as [Library, ...Library[]];
    const contexts = others.map((library, index): ArcVerbContext => ({ library, sessions: stubSessions(), project, session: `person:${index}`, folder: "/work", writer: { actor: `person:${index}` } }));
    await body(own, project, contexts);
  } finally {
    try {
      await connections[0]?.dropProject(project);
    } finally {
      await Promise.all(connections.map((storytree) => storytree.close()));
    }
  }
}

function verbOf(family: "arc increment" | "question", name: string): Verb<VerbInputs, ArcVerbContext> {
  const found = family === "question"
    ? ARC_FAMILIES.find((one) => one.name === "question")!
    : ARC_FAMILIES.find((one) => one.name === "arc")!.families!.find((one) => one.name === "increment")!;
  return found.verbs.find((one) => "name" in one.command && one.command.name === name) as Verb<VerbInputs, ArcVerbContext>;
}

async function queued(library: Library) {
  const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const work = await workRecords(library).addIncrement({ arc: arc.id, title: "Mail", objective: "Send", body: "…" });
  return { arc: arc.id, increment: work.id };
}

async function fieldsOf(library: Library, id: string) {
  return (await library.get(id))?.fields as { remedies?: string[]; heldOn?: string[] };
}

test("3.68 · `arc increment edit --remedies` runs started together on one increment from separate library instances all keep their friction", async () => {
  await withContexts(async (library, project, contexts) => {
    const { increment } = await queued(library);
    const remedies: string[] = [];
    for (const title of ["Slow mail", "Slow build", "Slow test"]) {
      remedies.push((await library.writeKnowledge("principle", { title, description: "Delay", statement: "Retry on timeout", why: "Mail times out", howToApply: "Retry twice" })).id);
    }

    await startedTogether(project, () => contexts.map(async (context, index) => verbOf("arc increment", "edit").act({ increment, remedies: remedies[index]! } as never, context, WORDS)));

    assert.deepEqual([...((await fieldsOf(library, increment)).remedies ?? [])].sort(), [...remedies].sort());
  });
});

test("3.68 · `question new --hold` runs started together on one increment from separate library instances leave it held on every question", async () => {
  await withContexts(async (library, project, contexts) => {
    const { arc, increment } = await queued(library);

    await startedTogether(project, () => contexts.map(async (context, index) =>
      verbOf("question", "new").act({ arc, title: `Which mailer ${index}?`, stakes: "Sign-up waits", statement: "Mailgun or SES?", context: "Both free", options: "Mailgun or SES", hold: [increment] } as never, context, WORDS)));

    const asked = (await workRecords(library).questions(arc)).map((question) => question.id);
    assert.equal(asked.length, COUNT);
    assert.deepEqual([...((await fieldsOf(library, increment)).heldOn ?? [])].sort(), asked.sort());
  });
});
