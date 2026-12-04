import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";

import { connect, type Storytree } from "@storytree/library";
import { planUsageStore, recordClaudeStatusLine } from "@storytree/plan-usage";

import { ciTimesAnswers } from "./runtime.js";
import { ciTimesPool } from "./store.js";

const NOW = new Date("2026-11-10T12:00:00Z");

test("6.12 · the page's CI times answer carries the live plan readings as of its clock, and none once their reset has passed", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const server = await connect({ url });
  const project = `t-${randomBytes(4).toString("hex")}`;
  const tag = randomBytes(4).toString("hex");
  await server.openProject(project);
  t.after(async () => {
    try {
      await server.dropProject(project);
    } finally {
      await server.close();
    }
  });
  const isolated: Pick<Storytree, "ownDatabase" | "listProjects" | "openProject"> = {
    listProjects: () => server.listProjects(),
    openProject: (name) => server.openProject(name),
    ownDatabase: (name, options) => server.ownDatabase(`${name}-${tag}`, options),
  };
  await (await ciTimesPool(isolated)).query("INSERT INTO ci_readings (project, repository, read_at) VALUES ($1, 'acme/shop', $2)", [project, NOW]);
  const resets = Date.parse("2026-11-12T12:00:00Z") / 1000;
  await recordClaudeStatusLine(await planUsageStore(isolated), { session_id: "s1", rate_limits: { seven_day: { used_percentage: 42, resets_at: resets } } }, { machine: "laptop", now: new Date("2026-11-10T11:50:00Z") });

  let now = NOW;
  const answers = ciTimesAnswers({ server: () => isolated, library: () => ({ projectFolder: async () => undefined }) }, { now: () => now, record: async () => {} });
  assert.deepEqual((await answers.ciTimes(project))?.usage, [{
    engine: "claude",
    window: "week",
    percent: 42,
    resetsAt: "2026-11-12T12:00:00.000Z",
    source: "Claude Code status line",
    machine: "laptop",
    session: "s1",
    seenAt: "2026-11-10T11:50:00.000Z",
  }]);
  now = new Date("2026-11-12T12:00:00Z");
  assert.deepEqual((await answers.ciTimes(project))?.usage ?? [], []);
});
