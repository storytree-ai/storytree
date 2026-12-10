import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import { dropTestDatabases } from "@storytree/local-postgres/testing";
import pg from "pg";

export const MINE = "increment_a1a1a1a1a1a1";
export const WHOLE_TAKEN = "increment_b2b2b2b2b2b2";
export const OTHERS_ONLY = "increment_c3c3c3c3c3c3";
export const RETAKEN = "increment_d4d4d4d4d4d4";
export const HANDED = "contract_e5e5e5e5e5e5";
export const NOT_HANDED = "contract_f6f6f6f6f6f6";

const SCHEMA = [
  `CREATE TABLE quality_hits (
    id bigserial PRIMARY KEY,
    project text NOT NULL,
    change text NOT NULL,
    slice text NOT NULL,
    check_id text NOT NULL,
    file text NOT NULL,
    line integer NOT NULL,
    found text NOT NULL,
    answer text,
    accepted boolean NOT NULL DEFAULT false,
    reason text
  )`,
  `CREATE TABLE quality_briefs (
    project text NOT NULL,
    change text NOT NULL,
    iteration integer NOT NULL,
    taken_at timestamptz,
    brief jsonb,
    PRIMARY KEY (project, change, iteration)
  )`,
  `ALTER TABLE quality_hits ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE quality_briefs ENABLE ROW LEVEL SECURITY`,
];

export async function createLedger() {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run these tests through `pnpm test`, which starts a local Postgres");
  const admin = process.env.STORYTREE_TEST_PG_ADMIN_URL || url;
  const database = `t-${randomBytes(4).toString("hex")}-quality`;
  const creator = new pg.Client({ connectionString: url });
  await creator.connect();
  try {
    await creator.query(`CREATE DATABASE "${database}"`);
  } finally {
    await creator.end();
  }
  const at = new URL(url);
  at.pathname = `/${database}`;
  const pool = new pg.Pool({ connectionString: at.href });
  for (const statement of SCHEMA) await pool.query(statement);
  return {
    url,
    admin,
    database,
    pool,
    as(user, password) {
      const asUser = new URL(at.href);
      [asUser.username, asUser.password] = [user, password];
      return new pg.Pool({ connectionString: asUser.href });
    },
    async close() {
      await pool.end();
      await dropTestDatabases([database]);
    },
  };
}

async function hit(pool, { project = "storytree", change, answer = null, accepted = false, check = "tests-pin-contract", file = "packages/till/src/drawer.mjs", line = 7, found }) {
  const slice = change.endsWith("/code") ? "code" : change.endsWith("/test") ? "test" : "whole";
  const { rows } = await pool.query(
    "INSERT INTO quality_hits (project, change, slice, check_id, file, line, found, answer, accepted) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id::text AS id",
    [project, change, slice, check, file, line, found, answer, accepted],
  );
  return rows[0].id;
}

async function brief(pool, { project = "storytree", change, iteration = 1, taken }) {
  await pool.query("INSERT INTO quality_briefs (project, change, iteration, taken_at) VALUES ($1, $2, $3, $4)", [project, change, iteration, taken ? new Date("2026-12-01T10:00:00Z") : null]);
}

export async function seedLedger(pool) {
  const ids = {};
  ids.unanswered = await hit(pool, { change: `${MINE}/code`, file: "packages/till/src/drawer.mjs", line: 7, check: "code-correctness", found: "the drawer opens twice" });
  ids.rejected = await hit(pool, { change: `${MINE}/test`, file: "packages/till/src/drawer.test.mjs", line: 12, check: "test-weakening", answer: "rejected", found: "a test asserts nothing" });
  ids.acceptedRejection = await hit(pool, { change: MINE, answer: "rejected", accepted: true, found: "a rejection the reviewer accepted" });
  ids.fixed = await hit(pool, { change: `${MINE}/code`, answer: "fixed", found: "a fixed finding" });
  ids.otherProject = await hit(pool, { project: "other", change: MINE, found: "another project's finding" });
  ids.coveringHanded = await hit(pool, { change: MINE, check: "covering-test", file: "packages/till/src/receipt.mjs", line: 3, found: `contract ${HANDED} has no test that covers it` });
  ids.coveringOther = await hit(pool, { change: MINE, check: "covering-test", file: "packages/till/src/receipt.mjs", line: 4, found: `contract ${NOT_HANDED} has no test that covers it` });
  ids.notCovering = await hit(pool, { change: `${MINE}/code`, check: "code-correctness", file: "packages/till/src/receipt.mjs", line: 5, found: `contract ${HANDED} is read wrongly` });
  ids.otherIncrement = await hit(pool, { change: `${OTHERS_ONLY}/test`, found: "another increment's finding" });
  ids.whole = await hit(pool, { change: MINE, check: "out-of-kind", file: "README.md", line: 1, found: "the whole change forgot the till" });

  await brief(pool, { change: `${MINE}/code`, taken: true });
  await brief(pool, { change: `${MINE}/test`, taken: false });
  await brief(pool, { change: WHOLE_TAKEN, taken: true });
  await brief(pool, { project: "other", change: `${OTHERS_ONLY}/code`, taken: true });
  await brief(pool, { change: `${OTHERS_ONLY}/test`, taken: true, iteration: 1 });
  await brief(pool, { change: `${RETAKEN}/test`, taken: false, iteration: 1 });
  await brief(pool, { change: `${RETAKEN}/test`, taken: true, iteration: 2 });
  return ids;
}
