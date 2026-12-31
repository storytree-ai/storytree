import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";

import { connect, type Line, type NewLine, type Storytree } from "@storytree/library";
import { createTestRole, dropTestRoles, withTestClient } from "@storytree/library/testing/pg";
import { testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { waitUntil } from "@storytree/test-waits";
import type pg from "pg";

import * as activity from "../activity/activity-log.js";
import { ACTIVITY_DATABASE, openActivityLog, type ActivityLog, type LogQuery } from "../activity/index.js";
import { CLAIM_KINDS, claimsFrom, LogFold, standingFrom } from "../fold/readings.js";
import * as claimsRead from "./standing.js";
import { standing } from "./standing.js";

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

async function claimsReadThrough(client: pg.Client): Promise<{ read: Line[]; sent: LogQuery }> {
  const reads = activity.readsOn(client, PROJECT);
  const sent: LogQuery[] = [];
  const read = await standing({
    ...reads,
    read: (query) => {
      sent.push(query);
      return reads.read(query);
    },
  });
  assert.equal(sent.length, 1, "one statement is sent for the claims");
  return { read, sent: sent[0]! };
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

test("5.140 · On a log of thousands of claims since ended and a few standing, reading who holds what gives a full fold's claims, goes by the claimed ids' index, makes no scan of every claim line and fetches under half the pages of the one-pass read", async () => {
  await withTestClient(async (client) => {
    const { read: lines, sent } = await claimsReadThrough(client);
    assertFullFoldsClaims(lines);
    const onePass = await explain(client, "SELECT seq, session, detail FROM activity WHERE project = $1 AND kind = ANY ($2)", [PROJECT, CLAIM_KINDS]);
    const onePassRead = await explain(client, claimsRead.STANDING_CLAIMS.text, [PROJECT, ...claimsRead.STANDING_CLAIMS.values]);
    const read = await explain(client, sent.text, [PROJECT, ...sent.values]);
    assertGoesByTheClaimIndex(read);
    assert.ok(pagesOf(read) < pagesOf(onePass), `the read fetched ${pagesOf(read)} pages, one pass over the claim lines ${pagesOf(onePass)}`);
    assert.ok(pagesOf(read) < pagesOf(onePassRead) / 2, `the read fetched ${pagesOf(read)} pages, the one-pass read ${pagesOf(onePassRead)}`);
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
  const { read, sent } = await claimsReadThrough(client);
  return { read, plan: await explain(client, sent.text, [PROJECT, ...sent.values]) };
}

function assertWalkNotPlanned(plan: PlanNode): void {
  const walks = nodesOf(plan).filter((node) => node["Node Type"] === "Recursive Union");
  assert.equal(walks.length, 0, "the statement sent for the claims has no walk through the ids in its plan, run or not");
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

test("5.141 · On a log with no index on the claimed id, reading who holds what gives a full fold's claims by a statement that plans no walk through the ids and runs no scan of the log once for each id", async () => {
  await onOwnCopyOfTheLog(async (client) => {
    const { read, plan } = await readAs(client, undefined);
    assertFullFoldsClaims(read);
    assertWalkNotPlanned(plan);
    assertNeverOnePassForEachId(plan);
  });
});

test("5.141 · From a cloud session's account, whose policy keeps the claimed ids' index from serving it, reading who holds what gives a full fold's claims by a statement that plans no walk through the ids and runs no scan of the log once for each id", async () => {
  const cloud = `${PROJECT}-cloud`;
  await withRoles([cloud], () => onOwnCopyOfTheLog(async (client) => {
    const index = await claimIndexOn(client);
    if (index !== undefined) await client.query(index);
    await limitTo(client, [cloud], [cloudPolicy(cloud)]);
    const { read, plan } = await readAs(client, cloud);
    assertFullFoldsClaims(read);
    assertWalkNotPlanned(plan);
    assertNeverOnePassForEachId(plan);
    assert.ok(index !== undefined, `the log has ${CLAIM_INDEX}, so only the policy keeps it from serving this account`);
  }));
});

function recordingServer(server: Storytree, sent: string[]): Storytree {
  const record = <On extends pg.Pool | pg.PoolClient>(on: On) => (text: string, values?: unknown[]) => {
    sent.push(text);
    return on.query(text, values);
  };
  return {
    ownDatabase: async (...asked: Parameters<Storytree["ownDatabase"]>) => {
      const pool = await server.ownDatabase(...asked);
      const connectRecorded = async () => {
        const client = await pool.connect();
        const hear = () => undefined;
        client.on("error", hear);
        return {
          query: record(client),
          release: (broken?: boolean) => {
            client.off("error", hear);
            client.release(broken);
          },
        };
      };
      return { query: record(pool), connect: connectRecorded };
    },
  } as unknown as Storytree;
}

const TRANSACTION_STEP = /^\s*(BEGIN|COMMIT|ROLLBACK|SET)\b|pg_advisory_xact_lock/;

test("5.140 · Once an opened log's first read of the claims has finished, reads outside the claim lock and under it, at once and in turn, ask nothing more whether the claimed ids' index serves it: one question in all, and every read goes by the walk", async () => {
  const server = await connect({ url: testServerUrl() });
  try {
    for (const firstUnderTheLock of [false, true]) {
      const sent: string[] = [];
      const opened = await openActivityLog(recordingServer(server, sent));
      const outside = () => standing(opened.reading(PROJECT));
      const underTheLock = () => opened.locked(PROJECT, (locked) => standing(locked));
      const [first, other] = firstUnderTheLock ? [underTheLock, outside] : [outside, underTheLock];

      const alone = await first();
      const together = await Promise.all([outside(), underTheLock(), outside(), underTheLock()]);
      const inTurn = [await other(), await first()];
      for (const read of [alone, ...together, ...inTurn]) assertFullFoldsClaims(read);

      const claimReads = [claimsRead.STANDING_CLAIMS, claimsRead.STANDING_BY_INDEX].map((query) => query?.text);
      const asked = sent.filter((text) => !claimReads.includes(text) && !TRANSACTION_STEP.test(text));
      assert.equal(asked.length, 1, `the log opened ${firstUnderTheLock ? "and first read under the lock" : "and first read outside it"} asked ${asked.length} times: ${asked.join(" | ")}`);
      assert.deepEqual(sent.filter((text) => claimReads.includes(text)), Array.from({ length: 7 }, () => claimsRead.STANDING_BY_INDEX?.text), "every read of the claims goes by the walk");
      await opened.close();
    }
  } finally {
    await server.close();
  }
});

test("5.140 · A freshly opened log given more claim reads under the lock at once than its pool has connections, with reads outside the lock beside them, finishes every one with a full fold's claims", { timeout: 90_000 }, async () => {
  const server = await connect({ url: testServerUrl() });
  const opened = await openActivityLog(server);
  const pool = await server.ownDatabase(ACTIVITY_DATABASE);
  const connections = pool.options.max ?? 10;
  const reads = [
    ...Array.from({ length: connections + 2 }, () => opened.locked(PROJECT, (locked) => standing(locked))),
    ...Array.from({ length: 3 }, () => standing(opened.reading(PROJECT))),
  ];
  let finished: PromiseSettledResult<Line[]>[] | undefined;
  const settling = Promise.allSettled(reads).then((results) => (finished = results));
  try {
    const results = await waitUntil(() => finished, 10_000, `${connections + 2} claim reads under the lock and 3 outside it to finish on a pool of ${connections}`);
    for (const result of results) {
      assert.ok(result.status === "fulfilled", String(result.status === "rejected" && result.reason));
      assertFullFoldsClaims(result.value);
    }
  } finally {
    if (finished === undefined) {
      pool.options.max = connections + reads.length;
      await Promise.all(reads.map(() => pool.query("SELECT 1")));
      await settling;
    }
    await opened.close();
    await server.close();
  }
});
