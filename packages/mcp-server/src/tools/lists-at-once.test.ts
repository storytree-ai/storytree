import assert from "node:assert/strict";
import { test } from "node:test";

import type { Library } from "@storytree/library";
import { withTestClient } from "@storytree/library/testing/pg";
import { projectDatabase } from "@storytree/project-and-caller/testing/pg";
import { waitUntil } from "@storytree/test-waits";

import { agentIn, claudeCode, idOf, type Agent, type Answer } from "../testing/agent.js";
import { planned, withProject } from "../testing/tool-world.js";

async function withAgents(folder: string, count: number, body: (agents: Agent[]) => Promise<void>): Promise<void> {
  const agents: Agent[] = [];
  try {
    while (agents.length < count) {
      const agent = await agentIn(folder, claudeCode(`claude-${agents.length + 1}`));
      agents.push(agent);
      const warm = await agent.call("show_plan");
      assert.equal(warm.isError, false, warm.text);
    }
    await body(agents);
  } finally {
    await Promise.all(agents.map((agent) => agent.close()));
  }
}

async function startedTogether(project: string, start: () => readonly Promise<Answer>[]): Promise<Answer[]> {
  const database = projectDatabase(project);
  return withTestClient((blocker) => withTestClient(async (watcher) => {
    await blocker.query("BEGIN");
    await blocker.query("SELECT pg_advisory_xact_lock(hashtext('storytree.record-writes'))");
    const calls = start();
    const all = Promise.all(calls);
    all.catch(() => undefined);
    await waitUntil(async () => (await watcher.query("SELECT pid FROM pg_stat_activity WHERE datname = $1 AND wait_event = 'advisory' AND backend_type = 'client backend'", [database])).rows.length >= calls.length, 20_000, `${calls.length} tool calls to wait for the write lock of ${database}`);
    await blocker.query("COMMIT");
    const answers = await all;
    for (const answer of answers) assert.equal(answer.isError, false, answer.text);
    return answers;
  }, database), database);
}

async function queued(agent: Agent) {
  const { arc, capability } = await planned(agent);
  const increment = idOf(await agent.call("queue_increment", { arc, title: "Address form", objective: "Build it", body: "Red then green" }));
  return { arc, capability, increment };
}

async function fieldsOf(library: Library, id: string) {
  return (await library.get(id))?.fields as { remedies?: string[]; heldOn?: string[]; links?: string[] };
}

test("10.84 · add_remedies calls made together on one increment from separate library instances all keep their friction", async () => {
  await withProject(async ({ folder, project, library }) => {
    await withAgents(folder, 3, async (agents) => {
      const { increment } = await queued(agents[0]!);
      const frictions: string[] = [];
      for (const title of ["Slow seed", "Slow build", "Slow test"]) {
        frictions.push((await library.writeKnowledge("friction", { title, description: `${title}.`, statement: `${title}.`, evidence: "`pnpm test` timed out", impact: "Work stops." })).id);
      }

      await startedTogether(project, () => frictions.map((friction, index) => agents[index]!.call("add_remedies", { increment, frictions: [friction] })));

      assert.deepEqual([...((await fieldsOf(library, increment)).remedies ?? [])].sort(), [...frictions].sort());
    });
  });
});

test("10.84 · raise_question calls holding one increment, made together from separate library instances, leave it held on every question", async () => {
  await withProject(async ({ folder, project, library }) => {
    await withAgents(folder, 3, async (agents) => {
      const { arc, increment } = await queued(agents[0]!);

      const answers = await startedTogether(project, () => agents.map((agent, index) =>
        agent.call("raise_question", { arc, title: `Which mailer ${index}?`, stakes: "Cost", statement: "Mailgun or SES?", context: "Both work", options: "Mailgun; SES", holds: [increment] })));

      assert.deepEqual([...((await fieldsOf(library, increment)).heldOn ?? [])].sort(), answers.map(idOf).sort());
    });
  });
});

test("9.58 · contracts planned together for one increment by plan_contract from separate library instances all join its links", async () => {
  await withProject(async ({ folder, project, library }) => {
    await withAgents(folder, 3, async (agents) => {
      const { capability, increment } = await queued(agents[0]!);

      const answers = await startedTogether(project, () => agents.map((agent, index) =>
        agent.call("plan_contract", { capability, increment, title: `Refuses a bad address, way ${index}` })));

      assert.deepEqual([...((await fieldsOf(library, increment)).links ?? [])].sort(), answers.map(idOf).sort());
    });
  });
});
