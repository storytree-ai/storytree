import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { removeTemp, waitUntil } from "@storytree/test-waits";

import { connect, type Storytree } from "@storytree/library";
import { createTestRole, dropTestRoles, testRoleUrl, uniqueProjectName, withTestClient, withTestClientAs } from "@storytree/library/testing/pg";

import { withLibrary } from "../testing/pg.js";
import { branchCheckout, clean, cutNextLane, DIFF, LANE_FILE, plan } from "../testing/review-fixtures.js";
import { forgetProjectQuality, LEDGER_DATABASE, openLedger, openReviews, worktreeChange } from "../index.js";
import { killListing } from "../mutation/kill.js";

const TABLES = ["quality_mutations", "quality_runs", "quality_hits", "quality_briefs", "quality_arid", "quality_kills"];

async function lockingTheLedger<T>(client: { query(sql: string): Promise<unknown> }, step: () => Promise<T>): Promise<T> {
  await client.query("BEGIN");
  try {
    await client.query(`LOCK TABLE ${TABLES.join(", ")} IN ACCESS EXCLUSIVE MODE`);
    const value = await step();
    await client.query("COMMIT");
    return value;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function despiteDeadlocks<T>(step: () => Promise<T>): Promise<T> {
  const done = await waitUntil(() => step().then((value) => ({ value }), (error: unknown) => {
    const code = (error as { code?: unknown }).code;
    if (code === "40P01" || code === "40001") return undefined;
    throw error;
  }), 10_000, "a step on the shared ledger that loses no lock");
  return done.value;
}

test("16.6 · The cloud sessions' account runs the review loop's writes for its project through the ledger's own writes, and is refused another project's rows, any removal and any change to the tables", async () => {
  await withLibrary(async (library, onBox) => {
    const project = library.name;
    const other = uniqueProjectName();
    const cloud = `${project}-cloud`;
    let inCloud: Storytree | undefined;
    try {
      await createTestRole(cloud, { createdb: false });
      const { increment, contracts, checks } = await plan(library);
      const ownerLedger = await openLedger(onBox);
      const { hits: [othersHit] } = await ownerLedger.record({ project: other, review: "box", packages: ["library"], ran: [{ check: "c", hits: [{ package: "library", file: "a.ts", line: 1 }] }] });
      const KILL = "INSERT INTO quality_kills (project, hit, change, test, red, failing, file, line, what) VALUES ($1, $2, $3, 'a.test.ts', true, '[\"t\"]', 'a.ts', 1, 'flip')";
      await withTestClient((client) => client.query(KILL, [other, othersHit!.id, increment]), LEDGER_DATABASE);
      const grants = readFileSync(new URL("./cloud-session-grants.sql", import.meta.url), "utf8")
        .replaceAll(':"cloud_role"', `"${cloud}"`).replaceAll(":'cloud_role'", `'${cloud}'`).replaceAll(":'cloud_project'", `'${project}'`);
      await despiteDeadlocks(() => withTestClient((client) => lockingTheLedger(client, () => client.query(grants)), LEDGER_DATABASE));

      inCloud = await connect({ url: testRoleUrl(cloud) });
      const reviews = await openReviews(inCloud);
      const ledger = await openLedger(inCloud);

      await reviews.brief(library, increment, DIFF);
      const file = "packages/forest-world/src/camera.test.ts";
      const { hits: [fixed, rejected] } = await reviews.take(project, increment, clean(checks, contracts, { [checks[0]!]: [{ file, line: 2, found: "a" }, { file, line: 3, found: "b" }] }));
      await ledger.answer(project, fixed!.id, { answer: "fixed" });
      await ledger.answer(project, rejected!.id, { answer: "rejected", reason: "BASE is a worked number" });
      const second = await reviews.brief(library, increment, DIFF);
      await reviews.take(project, increment, { ...clean(checks, contracts, {}, 2), rejections: second.judge.map((hit) => ({ hit, accepted: true, why: "the reason holds on the diff" })) });
      assert.deepEqual(await reviews.standing(project, increment), []);
      assert.equal((await ledger.rows(project)).hits.length, 2);
      assert.deepEqual((await ownerLedger.rows(project)).hits.map(({ answer, accepted }) => [answer, accepted]), [["fixed", false], ["rejected", true]], "the owner reads what the cloud wrote");

      const dir = branchCheckout();
      try {
        await reviews.brief(library, increment, worktreeChange(dir));
        const { hits: [onBranch] } = await reviews.take(project, increment, clean(checks, contracts, { [checks[0]!]: [{ file: LANE_FILE, line: 2, found: "b" }] }, 3));
        const back = cutNextLane(dir);
        assert.deepEqual((await reviews.brief(library, increment, worktreeChange(dir))).apart, [3]);
        assert.deepEqual(await reviews.standing(project, increment), []);
        back();
        await reviews.brief(library, increment, worktreeChange(dir));
        assert.deepEqual((await reviews.standing(project, increment)).map(({ id }) => id), [onBranch!.id]);
      } finally {
        await removeTemp(dir);
      }

      const sql = (statement: string, values: unknown[] = []) => withTestClientAs(cloud, (client) => client.query(statement, values), LEDGER_DATABASE);
      for (let twice = 0; twice < 2; twice++) {
        await sql(`INSERT INTO quality_mutations (project, change, iteration, report) VALUES ($1, $2, 1, '{}')
          ON CONFLICT (project, change, iteration) DO UPDATE SET report = EXCLUDED.report, at = now()`, [project, increment]);
        await sql(`INSERT INTO quality_arid (project, file, source, hit, reason) VALUES ($1, 'a.ts', 'x', $2, 'arid')
          ON CONFLICT (project, file, source) DO UPDATE SET hit = EXCLUDED.hit, reason = EXCLUDED.reason, at = now()`, [project, rejected!.id]);
      }

      assert.equal(await killListing(inCloud, project, increment), undefined);
      await sql(KILL, [project, rejected!.id, increment]);
      assert.equal(await killListing(inCloud, project, increment), `Kill runs, the latest of each hit's and of each break planted with no hit, against one test file (\`quality kill\`):\n  hit ${rejected!.id}  a.test.ts  red: t`);

      assert.deepEqual(await ledger.rows(other), { runs: [], hits: [] });
      await assert.rejects(ledger.record({ project: other, review: "cloud", packages: ["library"], ran: [{ check: "c", hits: [] }] }), /row-level security/);
      await assert.rejects(ledger.answer(other, othersHit!.id, { answer: "fixed" }));
      assert.equal(await killListing(inCloud, other, increment), undefined);
      await assert.rejects(sql(KILL, [other, othersHit!.id, increment]), /row-level security/);
      await assert.rejects(sql("INSERT INTO quality_briefs (project, change, iteration, brief) VALUES ($1, 'x', 1, '{}')", [other]), /row-level security/);

      await assert.rejects(forgetProjectQuality(inCloud, project), /permission denied/);
      for (const table of TABLES) {
        await assert.rejects(sql(`DELETE FROM ${table}`), /permission denied/, table);
        await assert.rejects(sql(`TRUNCATE ${table}`), /permission denied/, table);
      }
      for (const ddl of [
        "CREATE TABLE cloud_own (n int)",
        "ALTER TABLE quality_hits DISABLE ROW LEVEL SECURITY",
        "DROP POLICY cloud_session_project ON quality_hits",
        "DROP TABLE quality_briefs",
        "ALTER TABLE quality_hits ADD COLUMN IF NOT EXISTS cloud text",
      ]) {
        await assert.rejects(sql(ddl), /must be owner|permission denied/, ddl);
      }
      assert.deepEqual((await ownerLedger.rows(other)).hits.map(({ answer }) => answer), ["unanswered"], "the other project's hit is as the owner left it");
    } finally {
      await despiteDeadlocks(() => withTestClient((client) => lockingTheLedger(client, async () => {
        await client.query(`DROP OWNED BY "${cloud}"`);
        for (const table of TABLES) {
          await client.query(`DELETE FROM ${table} WHERE project = ANY ($1)`, [[project, other]]);
          await client.query(`ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`);
        }
      }), LEDGER_DATABASE));
      await inCloud?.close();
      await dropTestRoles([cloud]);
    }
  });
});
