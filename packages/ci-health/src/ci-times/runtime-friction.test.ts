import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";

import { connect, type Storytree } from "@storytree/library";

import { ciTimesAnswers } from "./runtime.js";
import { ciTimesPool } from "./store.js";

const NOW = new Date("2026-11-10T12:00:00Z");

const filed = (id: string, createdAt: string, recurrences: readonly string[] = []) => ({
  id,
  type: "friction",
  createdAt,
  fields: { title: id, state: "open", ...(recurrences.length === 0 ? {} : { reinforcedBy: recurrences.map((date) => ({ branch: "fix/x", date, evidence: "#1: again" })) }) },
});

async function withFriction(t: { after(fn: () => Promise<void>): void }, list: (kind: string) => Promise<unknown[]>) {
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
  const library = { list, factoryLibrary: () => undefined };
  const isolated: Pick<Storytree, "ownDatabase" | "listProjects" | "openProject"> = {
    listProjects: () => server.listProjects(),
    openProject: async (name) => (name === project ? (library as unknown as Awaited<ReturnType<Storytree["openProject"]>>) : server.openProject(name)),
    ownDatabase: (name, options) => server.ownDatabase(`${name}-${tag}`, options),
  };
  await (await ciTimesPool(isolated)).query("INSERT INTO ci_readings (project, repository, read_at) VALUES ($1, 'acme/shop', $2)", [project, NOW]);
  let now = NOW;
  const answers = ciTimesAnswers({ server: () => isolated, library: () => ({ projectFolder: async () => undefined }) }, { now: () => now, record: async () => {} });
  return { project, answers, at: (to: Date) => { now = to; } };
}

test("6.21 · the page's CI times answer carries the friction week of the project's library as of its clock, shown at 0 too", async (t) => {
  const records = [
    filed("in-week", "2026-11-05T08:00:00.000Z"),
    filed("old", "2026-11-01T08:00:00.000Z", ["2026-11-09", "2026-11-02"]),
  ];
  const { project, answers, at } = await withFriction(t, async (kind) => (kind === "friction" ? records : []));
  assert.deepEqual((await answers.ciTimes(project))?.friction, { filed: 1, recurrences: 1 });
  at(new Date("2026-11-30T12:00:00Z"));
  assert.deepEqual((await answers.ciTimes(project))?.friction, { filed: 0, recurrences: 0 });
});

test("6.21 · when the friction cannot be read the answer is still given, without friction", async (t) => {
  let closed = false;
  const { project, answers } = await withFriction(t, async (kind) => {
    if (kind === "friction" && closed) throw new Error("the library is closed");
    return [];
  });
  assert.deepEqual((await answers.ciTimes(project))?.friction, { filed: 0, recurrences: 0 });
  closed = true;
  const reading = await answers.ciTimes(project);
  assert.equal(reading?.repository, "acme/shop");
  assert.equal("friction" in reading!, false);
});
