import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";

import type { Line, NewLine } from "@storytree/library";
import { createTestRole, dropTestRoles, withTestClient } from "@storytree/library/testing/pg";
import { testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import type pg from "pg";

import { ACTIVITY_DATABASE, openActivityLog, type ActivityLog } from "../activity/index.js";
import { CLAIM_KINDS, claimsFrom, LogFold, standingFrom } from "../fold/readings.js";
import { standing, STANDING_CLAIMS } from "./standing.js";

const PROJECT = uniqueProjectName();
const CLAIM_INDEX = "activity_claim_on_idx";
const IDS = 400;
const ROUNDS = 6;
const HISTORY_CLAIM_LINES = IDS * (2 * ROUNDS + 1);

const HISTORY = `
INSERT INTO activity (project, session, source, kind, detail)
SELECT $1,
  CASE WHEN n = 2 * $3::int + 1 AND i % 10 = 0 THEN 'stranger' ELSE 'lane-' || i END,
  'tool',
  CASE WHEN filler > 0 THEN 'turn-ended' WHEN n = 2 * $3::int + 1 AND i % 10 <> 0 THEN 'closed' WHEN n % 2 = 1 AND n <= 2 * $3::int THEN 'claimed' ELSE 'released' END,
  CASE
    WHEN filler > 0 THEN jsonb_build_object('pad', repeat('x', 1800))
    WHEN n = 2 * $3::int + 1 AND i % 10 <> 0 THEN jsonb_build_object('increment', 'increment-old-' || i, 'disposition', 'landed')
    WHEN n % 2 = 1 AND n <= 2 * $3::int THEN jsonb_build_object('increment', 'increment-old-' || i, 'reason', 'build it')
    ELSE jsonb_build_object('increment', 'increment-old-' || i)
  END
FROM generate_series(1, $2::int) AS i, generate_series(1, 2 * $3::int + 1) AS n, generate_series(0, 3) AS filler
ORDER BY n, i, filler`;

const STANDING: readonly (readonly [string, string, string | undefined, string | undefined])[] = [
  ["increment-handed-on", "pull-request-7", "feat-handed", undefined],
  ["capability-under-a-strangers-release", "under-kept", undefined, "increment-parent-kept"],
  ["increment-retaken", "second-lane", undefined, undefined],
  ["increment-released-by-a-stranger", "holder", undefined, undefined],
  ["increment-another-holder-named", "worker-two", undefined, undefined],
  ["capability-landed-by-another", "builder-two", undefined, undefined],
];

let log: ActivityLog;
let whole: Line[];

async function writeEdges(): Promise<void> {
  const write = (session: string, line: Record<string, unknown>) => log.append(PROJECT, { session, source: "tool", ...line } as NewLine);
  const claim = (session: string, part: Record<string, unknown>) => write(session, { kind: "claimed", reason: "build it", ...part });

  for (let round = 0; round < 3; round++) {
    await claim(`early-${round}`, { increment: "increment-handed-on", branch: `early-${round}` });
    await write(`early-${round}`, { kind: "released", increment: "increment-handed-on" });
  }
  await claim("handing-lane", { increment: "increment-handed-on", branch: "feat-handed" });
  await write("stranger", { kind: "released", increment: "increment-handed-on" });
  await claim("pull-request-7", { increment: "increment-handed-on", takenOverFrom: "handing-lane" });

  await claim("under-closed", { capability: "capability-under-a-close", under: "increment-parent-closed" });
  await write("closer", { kind: "closed", increment: "increment-parent-closed", disposition: "landed" });

  await claim("under-released", { capability: "capability-under-its-holders-release", under: "increment-parent-released" });
  await write("under-released", { kind: "released", increment: "increment-parent-released" });

  await claim("under-kept", { capability: "capability-under-a-strangers-release", under: "increment-parent-kept" });
  await write("stranger", { kind: "released", increment: "increment-parent-kept" });

  await claim("first-lane", { increment: "increment-retaken" });
  await write("closer", { kind: "closed", increment: "increment-retaken", disposition: "failed" });
  await claim("second-lane", { increment: "increment-retaken" });

  await claim("gone-lane", { increment: "increment-closed-then-released" });
  await write("closer", { kind: "closed", increment: "increment-closed-then-released", disposition: "withdrawn" });
  await write("stranger", { kind: "released", increment: "increment-closed-then-released" });

  await claim("holder", { increment: "increment-released-by-a-stranger" });
  await write("stranger", { kind: "released", increment: "increment-released-by-a-stranger" });

  await claim("done-lane", { increment: "increment-released-twice" });
  await write("done-lane", { kind: "released", increment: "increment-released-twice" });
  await write("stranger", { kind: "released", increment: "increment-released-twice" });

  await claim("worker", { increment: "increment-holder-named" });
  await write("manager", { kind: "released", increment: "increment-holder-named", holder: "worker", reason: "stuck" });

  await claim("worker-two", { increment: "increment-another-holder-named" });
  await write("manager", { kind: "released", increment: "increment-another-holder-named", holder: "someone-else", reason: "stuck" });

  await claim("builder", { capability: "capability-landed" });
  await write("builder", { kind: "landed", capability: "capability-landed" });
  await claim("builder-two", { capability: "capability-landed-by-another" });
  await write("builder", { kind: "landed", capability: "capability-landed-by-another" });

  await claim("merged-lane", { increment: "increment-merged" });
  await write("watcher", { kind: "merged", increment: "increment-merged", holder: "merged-lane", branch: "feat-merged", pr: 8 });
}

before(async () => {
  log = await openActivityLog(testServerUrl());
  await withTestClient(async (client) => {
    await client.query(HISTORY, [PROJECT, IDS, ROUNDS]);
  }, ACTIVITY_DATABASE);
  await writeEdges();
  await withTestClient(async (client) => {
    await client.query("ANALYZE activity");
  }, ACTIVITY_DATABASE);
  whole = await log.lines(PROJECT, { kinds: CLAIM_KINDS });
});

after(async () => {
  await withTestClient(async (client) => {
    await client.query("DELETE FROM activity WHERE project = $1", [PROJECT]);
  }, ACTIVITY_DATABASE);
  await log.close();
});

function assertFullFoldsClaims(read: readonly Line[]): void {
  const now = new Date();
  assert.deepEqual(LogFold.fromBounded(whole, read).claims({ now }), claimsFrom(whole, { now }), "who holds what, as a fold of the whole log gives it");
  assert.deepEqual([...standingFrom(read)].map(([id, held]) => [id, held.session, held.handedOn, held.under]), STANDING, "the claims that stand");
}

interface PlanNode {
  readonly "Node Type": string;
  readonly "Relation Name"?: string;
  readonly "Index Name"?: string;
  readonly "Actual Loops": number;
  readonly "Actual Rows": number;
  readonly "Rows Removed by Filter"?: number;
  readonly "Rows Removed by Index Recheck"?: number;
  readonly "Shared Hit Blocks": number;
  readonly "Shared Read Blocks": number;
  readonly Plans?: readonly PlanNode[];
}

async function explain(client: pg.Client, text: string, values: readonly unknown[]): Promise<PlanNode> {
  const { rows } = await client.query<{ "QUERY PLAN": { Plan: PlanNode }[] }>(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${text}`, [...values]);
  return rows[0]!["QUERY PLAN"][0]!.Plan;
}

function nodesOf(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(nodesOf)];
}

function executedScans(plan: PlanNode): PlanNode[] {
  return nodesOf(plan).filter((node) => node["Actual Loops"] > 0 && (node["Relation Name"] === "activity" || node["Index Name"]?.startsWith("activity_") === true));
}

function scansShown(plan: PlanNode): string {
  return executedScans(plan).map((node) => `${node["Node Type"]} ${node["Index Name"] ?? node["Relation Name"]} rows=${node["Actual Rows"]} loops=${node["Actual Loops"]}`).join("; ");
}

function pagesOf(plan: PlanNode): number {
  return plan["Shared Hit Blocks"] + plan["Shared Read Blocks"];
}

function assertGoesByTheClaimIndex(plan: PlanNode): void {
  const shown = scansShown(plan);
  const scans = executedScans(plan);
  assert.ok(scans.some((node) => node["Index Name"] === CLAIM_INDEX), `the read goes by ${CLAIM_INDEX}: ${shown}`);
  for (const node of scans) {
    const touched = node["Actual Rows"] + (node["Rows Removed by Filter"] ?? 0) + (node["Rows Removed by Index Recheck"] ?? 0);
    assert.ok(touched < HISTORY_CLAIM_LINES / 4, `a ${node["Node Type"]} went through ${touched} of the ${HISTORY_CLAIM_LINES} claim lines in one scan: ${shown}`);
  }
}

test("5.140 · On a log of thousands of claims since ended and a few standing, reading who holds what gives a full fold's claims, goes by the claimed ids' index, makes no scan of every claim line and fetches fewer pages than one pass over them", async () => {
  assertFullFoldsClaims(await standing(log.reading(PROJECT)));
  await withTestClient(async (client) => {
    const onePass = await explain(client, "SELECT seq, session, detail FROM activity WHERE project = $1 AND kind = ANY ($2)", [PROJECT, CLAIM_KINDS]);
    const read = await explain(client, STANDING_CLAIMS.text, [PROJECT, ...STANDING_CLAIMS.values]);
    assertGoesByTheClaimIndex(read);
    assert.ok(pagesOf(read) < pagesOf(onePass), `the read fetched ${pagesOf(read)} pages, one pass over the claim lines ${pagesOf(onePass)}`);
  }, ACTIVITY_DATABASE);
});

async function claimIndexOn(client: pg.Client): Promise<string | undefined> {
  const { rows } = await client.query<{ indexdef: string }>("SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = $1", [CLAIM_INDEX]);
  return rows[0]?.indexdef.replace(" ON public.activity ", " ON pg_temp.activity ");
}

async function onOwnCopyOfTheLog(body: (client: pg.Client) => Promise<void>): Promise<void> {
  await withTestClient(async (client) => {
    await client.query("CREATE TEMP TABLE activity (LIKE public.activity)");
    try {
      await client.query("INSERT INTO pg_temp.activity SELECT * FROM public.activity WHERE project = $1", [PROJECT]);
      await client.query("CREATE INDEX ON pg_temp.activity (project, kind, seq)");
      await body(client);
    } finally {
      await client.query("RESET ROLE");
      await client.query("RESET statement_timeout");
      await client.query("DROP TABLE pg_temp.activity");
    }
  }, ACTIVITY_DATABASE);
}

async function readAs(client: pg.Client, role: string | undefined): Promise<{ read: Line[]; plan: PlanNode }> {
  await client.query("ANALYZE pg_temp.activity");
  if (role !== undefined) await client.query(`SET ROLE "${role}"`);
  await client.query("SET statement_timeout = '8s'");
  const plan = await explain(client, STANDING_CLAIMS.text, [PROJECT, ...STANDING_CLAIMS.values]);
  const { rows } = await client.query<{ seq: string }>(STANDING_CLAIMS.text, [PROJECT, ...STANDING_CLAIMS.values]);
  const bySeq = new Map(whole.map((line) => [line.seq, line]));
  return { read: rows.map((row) => bySeq.get(Number(row.seq))!), plan };
}

function assertNeverOnePassForEachId(plan: PlanNode): void {
  for (const node of executedScans(plan)) {
    assert.ok(node["Actual Loops"] < IDS / 8, `a ${node["Node Type"]} of the log ran ${node["Actual Loops"]} times: ${scansShown(plan)}`);
  }
}

function cloudPolicy(role: string): string {
  const grants = readFileSync(new URL("../../../library-host/src/cloud-session-activity-grants.sql", import.meta.url), "utf8");
  const policy = /CREATE POLICY cloud_session_project ON activity [^;]*;/.exec(grants)?.[0];
  assert.ok(policy !== undefined, "the grants file gives the cloud account its policy on the log");
  return policy.replaceAll(':"cloud_role"', `"${role}"`).replaceAll(":'cloud_project'", `'${PROJECT}'`);
}

async function limitTo(client: pg.Client, roles: readonly string[], policies: readonly string[]): Promise<void> {
  for (const role of roles) await client.query(`GRANT SELECT ON pg_temp.activity TO "${role}"`);
  await client.query("ALTER TABLE pg_temp.activity ENABLE ROW LEVEL SECURITY");
  for (const policy of policies) await client.query(policy);
}

async function withRoles(names: readonly string[], body: () => Promise<void>): Promise<void> {
  try {
    for (const name of names) await createTestRole(name, { createdb: false });
    await body();
  } finally {
    await dropTestRoles([...names]);
  }
}

test("5.140 · An account whose row-level policy lets it see every row, beside a cloud account the log limits, reads a full fold's claims by the claimed ids' index", async () => {
  const [voice, cloud] = [`${PROJECT}-voice`, `${PROJECT}-other-cloud`];
  await withRoles([voice, cloud], () => onOwnCopyOfTheLog(async (client) => {
    const index = await claimIndexOn(client);
    if (index !== undefined) await client.query(index);
    await limitTo(client, [voice, cloud], [`CREATE POLICY voice_reads ON pg_temp.activity FOR SELECT TO "${voice}" USING (true)`, cloudPolicy(cloud)]);
    const { read, plan } = await readAs(client, voice);
    assertFullFoldsClaims(read);
    assertGoesByTheClaimIndex(plan);
  }));
});

test("5.141 · On a log with no index on the claimed id, reading who holds what gives a full fold's claims and runs no scan of the log once for each id", async () => {
  await onOwnCopyOfTheLog(async (client) => {
    const { read, plan } = await readAs(client, undefined);
    assertFullFoldsClaims(read);
    assertNeverOnePassForEachId(plan);
  });
});

test("5.141 · From a cloud session's account, whose policy keeps the claimed ids' index from serving it, reading who holds what gives a full fold's claims and runs no scan of the log once for each id", async () => {
  const cloud = `${PROJECT}-cloud`;
  await withRoles([cloud], () => onOwnCopyOfTheLog(async (client) => {
    const index = await claimIndexOn(client);
    if (index !== undefined) await client.query(index);
    await limitTo(client, [cloud], [cloudPolicy(cloud)]);
    const { read, plan } = await readAs(client, cloud);
    assertFullFoldsClaims(read);
    assertNeverOnePassForEachId(plan);
    assert.ok(index !== undefined, `the log has ${CLAIM_INDEX}, so only the policy keeps it from serving this account`);
  }));
});
