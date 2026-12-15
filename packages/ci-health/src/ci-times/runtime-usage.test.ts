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

type Records = { id: string; fields: { status: string; outcome: { pr: string; date: string; disposition: string } } };
const closed = (id: string, pr: string, disposition = "landed", date = "2026-11-09"): Records => ({ id, fields: { status: "closed", outcome: { pr, date, disposition } } });

async function reviewed(t: { after(fn: () => Promise<void>): void }, increments: readonly Records[]) {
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
  const library = { list: async (kind: string) => (kind === "increment" ? increments : []) };
  const isolated: Pick<Storytree, "ownDatabase" | "listProjects" | "openProject"> = {
    listProjects: () => server.listProjects(),
    openProject: async (name) => (name === project ? (library as unknown as Awaited<ReturnType<Storytree["openProject"]>>) : server.openProject(name)),
    ownDatabase: (name, options) => server.ownDatabase(`${name}-${tag}`, options),
  };
  const db = await ciTimesPool(isolated);
  await db.query("INSERT INTO ci_readings (project, repository, read_at) VALUES ($1, 'acme/shop', $2)", [project, NOW]);
  for (const [pull, merged] of [[101, "2026-11-09"], [102, "2026-11-08"], [103, "2026-11-07"], [104, "2026-11-06"], [105, "2026-11-05"], [106, "2026-10-20"], [107, "2026-11-04"]] as const) {
    await db.query("INSERT INTO ci_pulls (project, repository, pull, ready_at, merged_at) VALUES ($1, 'acme/shop', $2, $3, $4)", [project, pull, new Date(`${merged}T08:00:00Z`), new Date(`${merged}T09:00:00Z`)]);
  }
  const frame = (parts?: { reviewRounds?(server: unknown, project: string, increments: readonly string[]): Promise<ReadonlyMap<string, number>>; reviewSlices?(server: unknown, project: string, increments: readonly string[]): Promise<ReadonlyMap<string, { code: number; test: number }>> }[]) => ({
    server: () => isolated,
    library: () => ({ projectFolder: async () => undefined }),
    ...(parts === undefined ? {} : { projectRecords: () => parts }),
  });
  return { project, frame };
}

const slicesOf = (table: ReadonlyMap<string, { code: number; test: number }>) => async (_server: unknown, _name: string, increments: readonly string[]) => new Map(increments.filter((one) => table.has(one)).map((one) => [one, table.get(one)!]));

test("6.20 · the strip's answer gives, for the code slice and the test slice apart, the mean reviews taken per pull request merged in the last 7 days whose landed increment was reviewed in that slice, how many it covers and the most one took, reading rounds through the part's reviewSlices", async (t) => {
  const { project, frame } = await reviewed(t, [
    closed("inc-a", "101"),
    closed("inc-b", "#101"),
    closed("inc-c", "102"),
    closed("inc-d", "103"),
    closed("inc-e", "105", "withdrawn"),
    closed("inc-f", "106"),
    closed("inc-g", "107"),
  ]);
  const slices = new Map([["inc-a", { code: 2, test: 1 }], ["inc-b", { code: 1, test: 0 }], ["inc-c", { code: 1, test: 4 }], ["inc-d", { code: 0, test: 3 }], ["inc-e", { code: 4, test: 4 }], ["inc-f", { code: 9, test: 9 }], ["inc-g", { code: 2, test: 0 }]]);
  const asked: { project: string; increments: string[] }[] = [];
  const answers = ciTimesAnswers(frame([{ reviewSlices: async (server, name, increments) => {
    asked.push({ project: name, increments: [...increments] });
    return slicesOf(slices)(server, name, increments);
  } }]), { now: () => NOW, record: async () => {} });
  const reading = await answers.ciTimes(project);
  assert.deepEqual(reading?.reviews, { code: { mean: 2, pulls: 3, most: 3 }, test: { mean: 8 / 3, pulls: 3, most: 4 } });
  assert.ok(asked.length > 0 && asked.every((one) => one.project === project), "asked of the part, for the project");
  const increments = new Set(asked.flatMap((one) => one.increments));
  for (const landed of ["inc-a", "inc-b", "inc-c", "inc-g"]) assert.ok(increments.has(landed), `${landed} landed in the week, so its rounds are asked`);
  assert.ok(!increments.has("inc-e"), "an increment closed withdrawn is not asked");
});

test("6.20 · a slice with no reviews in the week gives no figure for that slice while the other slice still shows", async (t) => {
  const { project, frame } = await reviewed(t, [closed("inc-a", "101"), closed("inc-c", "102")]);
  const reading = async (table: ReadonlyMap<string, { code: number; test: number }>) => (await ciTimesAnswers(frame([{ reviewSlices: slicesOf(table) }]), { now: () => NOW, record: async () => {} }).ciTimes(project))?.reviews;
  assert.deepEqual(await reading(new Map([["inc-a", { code: 3, test: 0 }], ["inc-c", { code: 1, test: 0 }]])), { code: { mean: 2, pulls: 2, most: 3 } });
  assert.deepEqual(await reading(new Map([["inc-a", { code: 0, test: 2 }], ["inc-c", { code: 0, test: 1 }]])), { test: { mean: 1.5, pulls: 2, most: 2 } });
});

test("6.20 · a pull request whose number an older increment also recorded counts once, with only the reviews of the increment that landed on or after the day the pull request was ready, in each slice", async (t) => {
  const { project, frame } = await reviewed(t, [
    closed("inc-old", "102", "landed", "2026-10-16"),
    closed("inc-own", "102", "landed", "2026-11-08"),
  ]);
  const slices = new Map([["inc-old", { code: 5, test: 6 }], ["inc-own", { code: 2, test: 1 }]]);
  const answers = ciTimesAnswers(frame([{ reviewSlices: slicesOf(slices) }]), { now: () => NOW, record: async () => {} });
  const reading = await answers.ciTimes(project);
  assert.deepEqual(reading?.reviews, { code: { mean: 2, pulls: 1, most: 2 }, test: { mean: 1, pulls: 1, most: 1 } });
});

test("6.20 · with no part offering reviewSlices (one offering only reviewRounds gives no reviews), or none reviewed, the strip's answer has no reviews", async (t) => {
  const { project, frame } = await reviewed(t, [closed("inc-a", "101"), closed("inc-c", "102")]);
  const none = (parts?: Parameters<typeof frame>[0]) => ciTimesAnswers(frame(parts), { now: () => NOW, record: async () => {} }).ciTimes(project);
  for (const reading of [await none(), await none([]), await none([{}]), await none([{ reviewRounds: async () => new Map([["inc-a", 3], ["inc-c", 2]]) }]), await none([{ reviewSlices: async () => new Map() }]), await none([{ reviewSlices: slicesOf(new Map([["inc-a", { code: 0, test: 0 }], ["inc-c", { code: 0, test: 0 }]])) }])]) {
    assert.ok(reading !== undefined);
    assert.equal("reviews" in reading, false);
  }
});
