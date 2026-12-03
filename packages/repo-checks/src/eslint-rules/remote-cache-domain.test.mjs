// Capability 8 · Storytree's own test and gate entries.
import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../oxlint.mjs";
import plugin from "./index.mjs";

const RULE = "storytree/remote-cache-domain";
const rule = plugin.rules["remote-cache-domain"];
const SOURCE = "packages/library/src/knowledge/embeddings.ts";
const BOTH = [`import type { DatabaseSync } from "node:sqlite";`, `import pg from "pg";`].join("\n");
const source = (...lines) => [BOTH, ...lines].join("\n");
const refused = (expected, text, file = SOURCE) => ({ file, text, expected });
const passes = (text, file = SOURCE) => ({ file, text, expected: [] });
const UNDOMAINED = `export const open = (db: DatabaseSync, pool: pg.Pool) => db.exec("CREATE TABLE IF NOT EXISTS embedding_v1 (model TEXT NOT NULL, key TEXT NOT NULL, vector BLOB NOT NULL, PRIMARY KEY (model, key))");`;

test("8.26 · storytree/remote-cache-domain refuses, in a non-test source file under packages/ or apps/ importing both node:sqlite and pg (type, value or dynamic import), a string or template CREATE TABLE whose key holds no domain column (embedding_v1's (model, key), a one-column id key, a domain column outside the key, two in one file each), its message naming the table, escape_a1c726a22ef5 and the source's server, database and project; a (domain, ...) or domain PRIMARY KEY table, a file importing only node:sqlite, a test file and a file outside packages/ and apps/ pass", () => {
  const message = rule?.meta?.messages?.undomained ?? "";
  assert.match(message, /\{\{\s*table\s*\}\}/, "names the table");
  assert.match(message, /escape_a1c726a22ef5/);
  assert.match(message, /\bserver\b/);
  assert.match(message, /\bdatabase\b/);
  assert.match(message, /\bproject\b/);

  const cases = [
    passes(source(`export const open = (db: DatabaseSync, pool: pg.Pool) => db.exec("CREATE TABLE IF NOT EXISTS embedding_v2 (domain TEXT NOT NULL, model TEXT NOT NULL, key TEXT NOT NULL, vector BLOB NOT NULL, PRIMARY KEY (domain, model, key))");`)),
    passes(source(`export const cursor = (db: DatabaseSync, pool: pg.Pool) => db.exec("CREATE TABLE IF NOT EXISTS cursor_v1 (domain TEXT PRIMARY KEY, seq INTEGER NOT NULL)");`)),
    passes(source(
      "export const records = (db: DatabaseSync, pool: pg.Pool) => db.exec(`CREATE TABLE IF NOT EXISTS record_v1 (domain TEXT NOT NULL, id TEXT NOT NULL, type TEXT NOT NULL, version INTEGER NOT NULL,",
      "  PRIMARY KEY (domain, id))`);",
    )),
    passes([`import type { DatabaseSync } from "node:sqlite";`, UNDOMAINED.replace(", pool: pg.Pool", "")].join("\n")),
    passes(source(UNDOMAINED), "packages/library/src/knowledge/embeddings.test.ts"),
    passes(source(UNDOMAINED), "scripts/embeddings.ts"),
    refused([[3, "embedding_v1"]], source(UNDOMAINED)),
    refused([[3, "record_v0"]], source(
      "export const records = (db: DatabaseSync, pool: pg.Pool) => db.exec(`CREATE TABLE IF NOT EXISTS record_v0 (id TEXT NOT NULL, type TEXT NOT NULL, version INTEGER NOT NULL,",
      "  PRIMARY KEY (id, type))`);",
    )),
    refused([[4, "embedding_v1"]], [
      `import type { Pool } from "pg";`,
      `export async function open(file: string, pool: Pool) {`,
      `  const { DatabaseSync } = await import("node:sqlite");`,
      `  new DatabaseSync(file).exec("CREATE TABLE IF NOT EXISTS embedding_v1 (model TEXT NOT NULL, key TEXT NOT NULL, vector BLOB NOT NULL, PRIMARY KEY (model, key))");`,
      `}`,
    ].join("\n"), "apps/desktop/src/cache.ts"),
    refused([[3, "cursor_v0"]], source(`export const cursor = (db: DatabaseSync, pool: pg.Pool) => db.exec("CREATE TABLE cursor_v0 (id TEXT PRIMARY KEY, seq INTEGER NOT NULL)");`)),
    refused([[3, "cursor_v0"]], source(`export const cursor = (db: DatabaseSync, pool: pg.Pool) => db.exec("CREATE TABLE cursor_v0 (domain TEXT NOT NULL, id TEXT PRIMARY KEY, seq INTEGER NOT NULL)");`)),
    refused([[5, "seen_v1"], [6, "kept_v1"]], [
      `import { DatabaseSync } from "node:sqlite";`,
      `export const open = async (file: string) => {`,
      `  const pg = await import("pg");`,
      `  const db = new DatabaseSync(file);`,
      `  db.exec("CREATE TABLE IF NOT EXISTS seen_v1 (id TEXT PRIMARY KEY)");`,
      `  db.exec("CREATE TABLE IF NOT EXISTS kept_v1 (id TEXT PRIMARY KEY)");`,
      `  return pg;`,
      `};`,
    ].join("\n"), "packages/library/src/project/record-cache.ts"),
  ];

  const results = oxlint.ruleHits(cases.map(({ file, text }) => ({ file, text })));
  assert.equal(results.length, cases.length);
  cases.forEach(({ file, expected }, index) => {
    const hits = results[index].filter(({ rule: id }) => id === RULE);
    assert.deepEqual(hits.map(({ line }) => line), expected.map(([line]) => line), `${file}: hit lines`);
    hits.forEach((hit, at) => {
      const [, table] = expected[at];
      assert.match(hit.message, new RegExp(`\\b${table}\\b`), `${file}: names ${table}`);
      assert.match(hit.message, /escape_a1c726a22ef5/);
      assert.match(hit.message, /\bserver\b/);
      assert.match(hit.message, /\bdatabase\b/);
      assert.match(hit.message, /\bproject\b/);
    });
  });
});
