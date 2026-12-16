import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";

import { connect, type Storytree } from "@storytree/library";
import type { DoorWords, Verb, VerbFamily, VerbInputs, VerbPlace } from "@storytree/library/verbs";
import { createTestRole, dropTestDatabases, dropTestRoles, testRoleUrl, testServerUrl, uniqueProjectName, withTestClient, withTestClientAs } from "@storytree/library/testing/pg";

import { PLAN_USAGE_DATABASE, PLAN_USAGE_SCHEMA, planUsageStore, recordClaudeStatusLine, recordKimiUsage, type PlanUsageDb } from "../index.js";

const PACKAGE = new URL("../../", import.meta.url);

interface Manifest {
  readonly exports: Record<string, string>;
  readonly storytree: { readonly verbs: readonly { readonly from: string; readonly export: string }[] };
}

async function usageVerb(): Promise<Verb<VerbInputs, VerbPlace>> {
  const manifest = JSON.parse(readFileSync(new URL("package.json", PACKAGE), "utf8")) as Manifest;
  for (const { from, export: name } of manifest.storytree?.verbs ?? []) {
    const file = manifest.exports[from];
    if (file === undefined) continue;
    const loaded = (await import(new URL(file, PACKAGE).href)) as Record<string, readonly VerbFamily<VerbPlace>[]>;
    const family = loaded[name]?.find((one) => one.name === "usage");
    if (family?.bare !== undefined) return family.bare;
  }
  throw new Error("package.json's storytree.verbs names no export holding a `usage` family with a bare verb");
}

const words: DoorWords = { door: "command", say: (step) => step.command ?? step.tool! };

type Door = Pick<Storytree, "ownDatabase">;

async function say(door: Door): Promise<string[]> {
  const context = { folder: process.cwd(), project: "storytree", session: "voice", library: undefined, server: door } as never;
  const { text } = await (await usageVerb()).act({}, context, words);
  return text.split("\n").filter((line) => line.trim() !== "");
}

function tagged(server: Storytree, tag: string): Door {
  return { ownDatabase: (name, options) => server.ownDatabase(`${name}-${tag}`, options) };
}

async function database(t: TestContext) {
  const server = await connect({ url: testServerUrl() });
  const tag = uniqueProjectName();
  t.after(async () => {
    await server.close();
    await dropTestDatabases([`${PLAN_USAGE_DATABASE}-${tag}`]);
  });
  const door = tagged(server, tag);
  return { door, db: await planUsageStore(door), tag };
}

const ago = (minutes: number): Date => new Date(Date.now() - minutes * 60_000);
const inDays = (days: number): number => Math.floor(Date.now() / 1000) + days * 86_400;
const claudeWeek = (percent: number, resets = inDays(3)) => ({ session_id: "s1", rate_limits: { seven_day: { used_percentage: percent, resets_at: resets } } });
const kimiOf = (month: number, five: number) => ({
  data: {
    kind: "ok",
    quota: {
      usages: {
        monthTotal: { usedRatio: month, resetAt: new Date((inDays(20)) * 1000).toISOString() },
        limit5h: { usedRatio: five, resetAt: new Date(Date.now() + 3 * 3_600_000).toISOString() },
      },
    },
  },
});

async function seed(db: PlanUsageDb): Promise<void> {
  assert.equal(await recordClaudeStatusLine(db, claudeWeek(66.4), { machine: "laptop", now: ago(7) }), true);
  assert.equal((await recordKimiUsage(db, kimiOf(0.256, 0.092), { machine: "laptop", now: ago(12) })).length, 2);
}

function assertSaid(lines: string[]): void {
  assert.equal(lines.length, 2, lines.join(" | "));
  const [claude, kimi] = lines as [string, string];
  assert.match(claude, /claude/i);
  assert.doesNotMatch(claude, /kimi/i);
  assert.match(claude, /week/i);
  assert.match(claude, /66/);
  assert.doesNotMatch(claude, /66\.4/);
  assert.match(claude, /reset/i);
  assert.match(claude, /(?<!\d)7 ?(m|min|mins|minutes?)\b/i);
  assert.doesNotMatch(claude, /no reading/i);
  assert.match(kimi, /kimi/i);
  assert.doesNotMatch(kimi, /claude/i);
  assert.match(kimi, /month/i);
  assert.match(kimi, /26/);
  assert.doesNotMatch(kimi, /25\.6/);
  assert.match(kimi, /five|5 ?h/i);
  assert.match(kimi, /reset/i);
  assert.match(kimi, /(?<!\d)12 ?(m|min|mins|minutes?)\b/i);
  assert.doesNotMatch(kimi, /no reading/i);
}

test("2.1 · `storytree usage` says one line per engine, Claude then Kimi, each with its window's rounded percent, its reset and how long ago it was read", async (t) => {
  const { door, db } = await database(t);
  await seed(db);
  assertSaid(await say(door));
});

test("2.1 · an engine with no live reading says \"no reading\" on its own line, in its place in the Claude-then-Kimi order", async (t) => {
  const { door, db } = await database(t);
  const none = await say(door);
  assert.equal(none.length, 2, none.join(" | "));
  assert.match(none[0]!, /claude.*no reading/i);
  assert.match(none[1]!, /kimi.*no reading/i);

  assert.equal(await recordKimiUsage(db, kimiOf(0.256, 0.092), { machine: "laptop", now: ago(12) }).then((recorded) => recorded.length), 2);
  const kimiOnly = await say(door);
  assert.equal(kimiOnly.length, 2, kimiOnly.join(" | "));
  assert.match(kimiOnly[0]!, /claude.*no reading/i);
  assert.match(kimiOnly[1]!, /kimi/i);
  assert.match(kimiOnly[1]!, /26/);
  assert.doesNotMatch(kimiOnly[1]!, /no reading/i);
});

test("2.1 · Kimi with no live reading says \"no reading\" after Claude's line, and a reading whose reset has passed counts as none", async (t) => {
  const { door, db } = await database(t);
  assert.equal(await recordClaudeStatusLine(db, claudeWeek(66.4), { machine: "laptop", now: ago(7) }), true);
  const claudeOnly = await say(door);
  assert.equal(claudeOnly.length, 2, claudeOnly.join(" | "));
  assert.match(claudeOnly[0]!, /claude/i);
  assert.match(claudeOnly[0]!, /66/);
  assert.doesNotMatch(claudeOnly[0]!, /no reading/i);
  assert.match(claudeOnly[1]!, /kimi.*no reading/i);

  assert.equal(await recordClaudeStatusLine(db, claudeWeek(80, Math.floor(Date.now() / 1000) - 60), { machine: "laptop", now: ago(5) }), true);
  const expired = await say(door);
  assert.equal(expired.length, 2, expired.join(" | "));
  assert.match(expired[0]!, /claude.*no reading/i);
  assert.doesNotMatch(expired[0]!, /80/);
});

function inZone(t: TestContext, zone: string): void {
  const before = process.env.TZ;
  process.env.TZ = zone;
  t.after(() => {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  });
}

const at = (iso: string): number => Math.floor(Date.parse(iso) / 1000);

test("2.1 · `storytree usage` says each reset as the local weekday and unpadded hour with a padded minute for a week and five-hour window, and as the local month and day for a month window", async (t) => {
  inZone(t, "Asia/Kolkata");
  const { door, db } = await database(t);
  assert.equal(await recordClaudeStatusLine(db, claudeWeek(66.4, at("2099-03-06T03:30:00Z")), { machine: "laptop", now: ago(7) }), true);
  const kimi = kimiOf(0.256, 0.092);
  kimi.data.quota.usages.monthTotal.resetAt = "2099-03-04T20:05:00Z";
  kimi.data.quota.usages.limit5h.resetAt = "2099-03-05T14:07:00Z";
  assert.equal((await recordKimiUsage(db, kimi, { machine: "laptop", now: ago(12) })).length, 2);
  assert.deepEqual(await say(door), [
    "Claude: week 66%, resets Fri 9:00, read 7 min ago",
    "Kimi: month 26%, resets Mar 5; five hours 9%, resets Thu 19:37, read 12 min ago",
  ]);
});

test("2.1 · `storytree usage` says how long ago a reading was read as just now under a minute, minutes up to 89, hours up to 35 and days from 36 hours", async (t) => {
  const { door, db } = await database(t);
  const cases: readonly (readonly [minutes: number, said: string])[] = [
    [0, "just now"],
    [1, "1 min ago"],
    [89, "89 min ago"],
    [90, "2 h ago"],
    [180, "3 h ago"],
    [35 * 60, "35 h ago"],
    [36 * 60, "2 days ago"],
    [72 * 60, "3 days ago"],
  ];
  for (const [minutes, said] of cases) {
    assert.equal(await recordClaudeStatusLine(db, claudeWeek(50), { machine: "laptop", now: ago(minutes) }), true);
    const lines = await say(door);
    assert.match(lines[0]!, new RegExp(`, read ${said}$`), `${minutes} minutes: ${lines[0]}`);
  }
});

async function readOnlyRole(t: TestContext, tag: string): Promise<{ role: string; snapshot: () => Promise<unknown> }> {
  const database_ = `${PLAN_USAGE_DATABASE}-${tag}`;
  const role = `${tag}-voice`;
  await createTestRole(role, { createdb: false });
  t.after(() => dropTestRoles([role]));
  await withTestClient(async (client) => {
    await client.query(`REVOKE ALL ON DATABASE "${database_}" FROM PUBLIC`);
    await client.query(`GRANT CONNECT ON DATABASE "${database_}" TO "${role}"`);
  });
  await withTestClient(async (client) => {
    await client.query("REVOKE ALL ON SCHEMA public FROM PUBLIC");
    await client.query(`GRANT USAGE ON SCHEMA public TO "${role}"`);
    await client.query(`GRANT SELECT ON storytree_setup, plan_usage TO "${role}"`);
  }, database_);
  const snapshot = () => withTestClient(async (client) => ({
    readings: (await client.query("SELECT * FROM plan_usage ORDER BY engine, usage_window, machine")).rows,
    setup: (await client.query("SELECT * FROM storytree_setup ORDER BY digest")).rows,
    tables: (await client.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name")).rows,
  }), database_);
  return { role, snapshot };
}

test("2.2 · as a role granted only CONNECT, USAGE on public and SELECT on storytree_setup and plan_usage, `storytree usage` says the same readings and writes nothing", async (t) => {
  const { db, tag } = await database(t);
  await seed(db);
  const database_ = `${PLAN_USAGE_DATABASE}-${tag}`;
  const { role, snapshot } = await readOnlyRole(t, tag);

  await assert.rejects(
    withTestClientAs(role, (client) => client.query("INSERT INTO plan_usage (engine, usage_window, machine, percent, resets_at, source, seen_at) VALUES ('claude', 'week', 'x', 1, now(), 's', now())"), database_),
    /permission denied/,
  );

  const before = await snapshot();

  const restricted = await connect({ url: testRoleUrl(role) });
  t.after(() => restricted.close());
  assertSaid(await say(tagged(restricted, tag)));

  assert.deepEqual(await snapshot(), before);
});

test("2.2 · opening a database whose storytree_setup lacks a merged statement's digest as the read-only role says the readings and writes nothing, and a writer opening it afterwards applies the statement", async (t) => {
  const { db, tag } = await database(t);
  await seed(db);
  const database_ = `${PLAN_USAGE_DATABASE}-${tag}`;
  const appended = PLAN_USAGE_SCHEMA.at(-1)!;
  const digest = createHash("md5").update(appended).digest("hex");
  await withTestClient(async (client) => {
    await client.query("DROP TABLE plan_usage_history");
    assert.equal((await client.query("DELETE FROM storytree_setup WHERE digest = $1", [digest])).rowCount, 1);
  }, database_);
  const { role, snapshot } = await readOnlyRole(t, tag);
  const before = await snapshot();

  const warn = t.mock.method(console, "warn", () => undefined);
  const restricted = await connect({ url: testRoleUrl(role) });
  t.after(() => restricted.close());
  assertSaid(await say(tagged(restricted, tag)));
  const again = await connect({ url: testRoleUrl(role) });
  t.after(() => again.close());
  assertSaid(await say(tagged(again, tag)));
  assert.deepEqual(await snapshot(), before);
  const said = warn.mock.calls.map((call) => String(call.arguments[0])).filter((line) => line.includes(database_));
  assert.equal(said.length, 1, said.join(" | "));
  assert.match(said[0]!, new RegExp(`Database "${database_}"'s tables are behind this storytree's.*opens them as they stand`));
  warn.mock.restore();

  const writer = await connect({ url: testServerUrl() });
  t.after(() => writer.close());
  await planUsageStore(tagged(writer, tag));
  await withTestClient(async (client) => {
    const digests = (await client.query<{ digest: string }>("SELECT digest FROM storytree_setup")).rows.map((row) => row.digest);
    assert.ok(digests.includes(digest), "the writer's open did not record the appended statement's digest");
    assert.equal((await client.query("SELECT to_regclass('public.plan_usage_history') AS found")).rows[0]!.found, "plan_usage_history");
  }, database_);
});
