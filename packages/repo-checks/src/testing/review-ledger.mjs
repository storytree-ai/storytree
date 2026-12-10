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

async function open(connectionString) {
  const client = new pg.Client({ connectionString });
  client.on("error", () => {});
  await client.connect();
  return client;
}

export async function createLedger() {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run these tests through `pnpm test`, which starts a local Postgres");
  const admin = process.env.STORYTREE_TEST_PG_ADMIN_URL || url;
  const database = `t-${randomBytes(4).toString("hex")}-quality`;
  const creator = new pg.Client({ connectionString: url });
  creator.on("error", () => {});
  await creator.connect();
  try {
    await creator.query(`CREATE DATABASE "${database}"`);
  } finally {
    await creator.end();
  }
  const at = new URL(url);
  at.pathname = `/${database}`;
  const owner = await open(at.href);
  for (const statement of SCHEMA) await owner.query(statement);
  return {
    url,
    admin,
    database,
    owner,
    async as(user, password) {
      const asUser = new URL(at.href);
      [asUser.username, asUser.password] = [user, password];
      return open(asUser.href);
    },
    async close() {
      await owner.end();
      await dropTestDatabases([database]);
    },
  };
}

async function hit(client, { project = "storytree", change, answer = null, accepted = false, check = "tests-pin-contract", file = "packages/till/src/drawer.mjs", line = 7, found }) {
  const slice = change.endsWith("/code") ? "code" : change.endsWith("/test") ? "test" : "whole";
  const { rows } = await client.query(
    "INSERT INTO quality_hits (project, change, slice, check_id, file, line, found, answer, accepted) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id::text AS id",
    [project, change, slice, check, file, line, found, answer, accepted],
  );
  return rows[0].id;
}

async function brief(client, { project = "storytree", change, iteration = 1, taken }) {
  await client.query("INSERT INTO quality_briefs (project, change, iteration, taken_at) VALUES ($1, $2, $3, $4)", [project, change, iteration, taken ? new Date("2026-12-01T10:00:00Z") : null]);
}

export async function seedLedger(client) {
  const ids = {};
  ids.unanswered = await hit(client, { change: `${MINE}/code`, file: "packages/till/src/drawer.mjs", line: 7, check: "code-correctness", found: "the drawer opens twice" });
  ids.rejected = await hit(client, { change: `${MINE}/test`, file: "packages/till/src/drawer.test.mjs", line: 12, check: "test-weakening", answer: "rejected", found: "a test asserts nothing" });
  ids.acceptedRejection = await hit(client, { change: MINE, answer: "rejected", accepted: true, found: "a rejection the reviewer accepted" });
  ids.fixed = await hit(client, { change: `${MINE}/code`, answer: "fixed", found: "a fixed finding" });
  ids.otherProject = await hit(client, { project: "other", change: MINE, found: "another project's finding" });
  ids.coveringHanded = await hit(client, { change: MINE, check: "covering-test", file: "packages/till/src/receipt.mjs", line: 3, found: `contract ${HANDED} has no test that covers it` });
  ids.coveringOther = await hit(client, { change: MINE, check: "covering-test", file: "packages/till/src/receipt.mjs", line: 4, found: `contract ${NOT_HANDED} has no test that covers it` });
  ids.notCovering = await hit(client, { change: `${MINE}/code`, check: "code-correctness", file: "packages/till/src/receipt.mjs", line: 5, found: `contract ${HANDED} is read wrongly` });
  ids.otherIncrement = await hit(client, { change: `${OTHERS_ONLY}/test`, found: "another increment's finding" });
  ids.whole = await hit(client, { change: MINE, check: "out-of-kind", file: "README.md", line: 1, found: "the whole change forgot the till" });

  await brief(client, { change: `${MINE}/code`, taken: true });
  await brief(client, { change: `${MINE}/test`, taken: false });
  await brief(client, { change: WHOLE_TAKEN, taken: true });
  await brief(client, { project: "other", change: `${OTHERS_ONLY}/code`, taken: true });
  await brief(client, { change: `${OTHERS_ONLY}/test`, taken: true, iteration: 1 });
  await brief(client, { change: `${RETAKEN}/test`, taken: false, iteration: 1 });
  await brief(client, { change: `${RETAKEN}/test`, taken: true, iteration: 2 });
  return ids;
}
