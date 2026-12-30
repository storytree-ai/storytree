import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { connect } from "@storytree/library";
import { dropTestDatabases } from "@storytree/local-postgres/testing";
import { workRecords } from "@storytree/work-records";
import pg from "pg";

import { branchTree, branchVerdict, capabilitiesOf, staleProblems, unlistedCapabilities } from "./capability-list.mjs";
import { MINE, createLedger, seedLedger } from "../testing/review-ledger.mjs";
import { checkout, tree, survey } from "./testing/fixtures.mjs";

test("4.1 a branch that changes a capability its increment does not list fails, naming the capability and its files", async (t) => {
  const root = checkout(t);
  const changed = ["packages/till/src/receipt.ts", "packages/till/src/receipt.test.ts", "packages/till/src/helper.ts", "README.md"];
  const owners = await capabilitiesOf(root, changed, tree, { survey });
  assert.deepEqual(Object.fromEntries(owners), {
    "packages/till/src/receipt.ts": "cap-receipts",
    "packages/till/src/receipt.test.ts": "cap-receipts",
    "packages/till/src/helper.ts": "cap-drawer",
  });
  const unlisted = unlistedCapabilities(owners, ["cap-drawer"], tree);
  assert.deepEqual(unlisted, [{ capability: "cap-receipts", title: "The till 2 · Receipts", files: ["packages/till/src/receipt.ts", "packages/till/src/receipt.test.ts"] }]);
  assert.deepEqual(unlistedCapabilities(owners, ["cap-drawer", "cap-receipts"], tree), [], "a branch inside its list passes");
  assert.equal(unlistedCapabilities(owners, [], tree).length, 2, "an empty list holds every capability the branch changes");
});

test("4.1 a changed capability.json whose text before the change is not given is held by every capability it names, as the edit hook places it, and each one the increment does not list fails with that file", async (t) => {
  const root = checkout(t);
  const json = "packages/till/src/capability.json";
  const receipt = "packages/till/src/receipt.ts";
  const owners = await capabilitiesOf(root, [json, receipt], tree, { survey });
  assert.deepEqual(Object.fromEntries(owners), { [json]: ["cap-drawer", "cap-receipts"], [receipt]: "cap-receipts" });
  assert.deepEqual(unlistedCapabilities(owners, ["cap-drawer"], tree), [{ capability: "cap-receipts", title: "The till 2 · Receipts", files: [json, receipt] }]);
  assert.deepEqual(unlistedCapabilities(owners, ["cap-receipts"], tree), [{ capability: "cap-drawer", title: "The till 1 · The drawer", files: [json] }]);
  assert.deepEqual(unlistedCapabilities(owners, ["cap-drawer", "cap-receipts"], tree), []);
  assert.deepEqual(unlistedCapabilities(owners, [], tree).map(({ capability, files }) => [capability, files]), [["cap-drawer", [json]], ["cap-receipts", [json, receipt]]]);
});

test("4.1 given a capability.json's text before the change, it is held only by the capabilities of the entries the change touched, old and new, so an increment listing just those passes and one that edits the default line is held by the default's owners", async (t) => {
  const root = checkout(t);
  const json = "packages/till/src/capability.json";
  const labels = { stories: [{ id: "story-till", title: "The till", capabilities: [{ id: "cap-drawer", title: "1 · The drawer" }, { id: "cap-receipts", title: "2 · Receipts" }, { id: "cap-labels", title: "3 · Labels" }] }] };
  const write = (declaration) => writeFileSync(path.join(root, json), JSON.stringify(declaration));
  const before = (declaration) => ({ readBase: (file) => (file === json ? JSON.stringify(declaration) : undefined) });

  write({ exceptions: { "drawer.ts": "1 · The drawer", "receipt.ts": "2 · Receipts", "label.ts": "3 · Labels" } });
  const renamed = await capabilitiesOf(root, [json], labels, { survey, ...before({ exceptions: { "drawer.ts": "1 · The drawer", "receipt.ts": "2 · Receipts", "label.ts": "2 · Receipts" } }) });
  assert.deepEqual(Object.fromEntries(renamed), { [json]: ["cap-receipts", "cap-labels"] }, "one exception's value changed: its old and new capability, not the drawer's unchanged entry");
  assert.deepEqual(unlistedCapabilities(renamed, ["cap-receipts", "cap-labels"], labels), [], "an increment listing only those passes");
  assert.deepEqual(unlistedCapabilities(renamed, ["cap-drawer"], labels).map(({ capability }) => capability), ["cap-receipts", "cap-labels"]);

  const unchanged = await capabilitiesOf(root, [json], labels, { survey, ...before({ exceptions: { "drawer.ts": "1 · The drawer", "receipt.ts": "2 · Receipts", "label.ts": "3 · Labels" } }) });
  assert.deepEqual(Object.fromEntries(unchanged), {}, "an edit that changes no entry places the file on no capability");

  const added = await capabilitiesOf(root, [json], labels, { survey, ...before({ exceptions: { "drawer.ts": "1 · The drawer", "receipt.ts": "2 · Receipts" } }) });
  assert.deepEqual(Object.fromEntries(added), { [json]: ["cap-labels"] }, "an exception added is held by its capability alone");

  write({ capability: "3 · Labels", exceptions: { "drawer.ts": "1 · The drawer", "receipt.ts": "2 · Receipts" } });
  const dropped = await capabilitiesOf(root, [json], labels, { survey, ...before({ capability: "3 · Labels", exceptions: { "drawer.ts": "1 · The drawer", "receipt.ts": "2 · Receipts", "label.ts": "2 · Receipts" } }) });
  assert.deepEqual(Object.fromEntries(dropped), { [json]: ["cap-receipts"] }, "an exception removed is held by its old capability alone, and the unchanged default line adds none");

  write({ capability: "2 · Receipts", exceptions: { "drawer.ts": "1 · The drawer" } });
  const redefaulted = await capabilitiesOf(root, [json], labels, { survey, ...before({ capability: "3 · Labels", exceptions: { "drawer.ts": "1 · The drawer" } }) });
  assert.deepEqual(Object.fromEntries(redefaulted), { [json]: ["cap-labels", "cap-receipts"] }, "the default line changed: the old and new default's capability");

  write({ capability: "2 · Receipts", exceptions: { "drawer.ts": "1 · The drawer" } });
  const created = await capabilitiesOf(root, [json], labels, { survey, readBase: () => undefined });
  assert.deepEqual(Object.fromEntries(created), { [json]: ["cap-receipts", "cap-drawer"] }, "a capability.json with no text before has every entry changed");
});

test("4.2 a branch's checks read the plan with its increment's pending changes laid over, and each pending change written against an older record is a problem naming both entries", async () => {
  const asked = [];
  const library = { projectTree: async (options) => (asked.push(options), tree) };
  assert.equal(await branchTree(library, "claude/increment-ca8ba53211b7-f8f424", {}), tree);
  await branchTree(library, "claude/dazzling-jones-f96c61", {});
  assert.deepEqual(asked, [{ pendingOf: "increment_ca8ba53211b7" }, { pendingOf: undefined }], "the branch's increment, or none");

  assert.deepEqual(staleProblems("increment_ca8ba53211b7", []), []);
  const [problem, ...rest] = staleProblems("increment_ca8ba53211b7", [
    { record: "contract_aaaaaaaaaaaa", type: "contract", base: 41, moved: { seq: 57, action: "updated", at: "2026-10-11T01:00:00.000Z", actor: "session:other" } },
  ]);
  assert.deepEqual(rest, []);
  assert.match(problem, /contract contract_aaaaaaaaaaaa/);
  assert.match(problem, /history entry 41.*entry 57 \(updated 2026-10-11T01:00:00\.000Z by session:other\)/);
});

async function query(url, sql, database) {
  const at = new URL(url);
  if (database !== undefined) at.pathname = `/${database}`;
  const client = new pg.Client({ connectionString: at.href });
  await client.connect();
  try {
    return await client.query(sql);
  } finally {
    await client.end();
  }
}

test("4.3 CI's plan-read account, granted exactly packages/library-host/src/plan-read-grants.sql, reaches the check's verdict, stale pending changes included, as the owner does, and writes nothing", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run these tests through `pnpm test`, which starts a local Postgres");
  const admin = process.env.STORYTREE_TEST_PG_ADMIN_URL || url;
  const run = randomBytes(4).toString("hex");
  const [name, role, password] = [`t-${run}`, `ci_plan_read_${run}`, randomBytes(16).toString("hex")];
  const database = `storytree_${name}`;
  const root = checkout(t);
  const opened = [];
  try {
    const owner = await connect({ url });
    opened.push(owner);
    const library = await owner.openProject(name);
    opened.push(library);
    const story = await library.addStory({ title: "The till", description: "Taking payment." });
    const drawer = await library.addCapability({ title: "1 · The drawer", story: story.id });
    await library.addCapability({ title: "2 · Receipts", story: story.id });
    const arc = await workRecords(library).createArc({ title: "Cash", intent: "Hold cash.", endState: "It is held." });
    const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "Rename the drawer", objective: "Rename it", body: "Rename.", capabilities: [drawer.id] });
    await workRecords(library).advanceIncrement(increment.id, "active");
    await workRecords(library).pendChange(increment.id, { record: drawer.id, fields: { title: "1 · The cash drawer" } });
    await library.editCapability(drawer.id, { title: "1 · The till drawer" });

    await query(admin, `CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
    const grants = readFileSync(new URL("../../../library-host/src/plan-read-grants.sql", import.meta.url), "utf8")
      .replaceAll("storytree_storytree", database).replaceAll("ci_plan_read", role);
    await query(url, grants, database);

    const asCi = new URL(url);
    [asCi.username, asCi.password] = [role, password];
    const ci = await connect({ url: asCi.href });
    opened.push(ci);
    const onCi = await ci.openProject(name);
    opened.push(onCi);

    const branch = `claude/increment-${increment.id.slice("increment_".length)}-a1b2c3`;
    const changed = ["packages/till/src/drawer.ts", "packages/till/src/receipt.ts"];
    const verdict = await branchVerdict(library, root, branch, changed, { survey });
    assert.deepEqual(verdict.unlisted.map(({ files }) => files), [["packages/till/src/receipt.ts"]]);
    assert.equal(verdict.stale.length, 1, "the pending change was read before the drawer changed");
    assert.deepEqual(await branchVerdict(onCi, root, branch, changed, { survey }), verdict, "CI reads what the owner reads");

    await assert.rejects(onCi.addStory({ title: "Refunds", description: "Written by CI?" }), /permission denied|row-level security/);
  } finally {
    for (const each of opened.reverse()) await each.close().catch(() => {});
    await dropTestDatabases([database]);
    await query(admin, `DROP ROLE IF EXISTS ${role}`);
  }
});

test("4.3 CI's review-read account, granted exactly packages/library-host/src/review-read-grants.sql, reaches the review verdict as the owner does, sees no other project's rows, reads no other column, and writes nothing", async (t) => {
  const { reviewVerdict } = await import("./review-standing.mjs");
  const ledger = await createLedger();
  const [role, password] = [`ci_plan_read_${randomBytes(4).toString("hex")}`, randomBytes(16).toString("hex")];
  let asCi;
  t.after(async () => {
    await asCi?.end().catch(() => {});
    await ledger.close();
    await query(ledger.admin, `DROP ROLE IF EXISTS ${role}`);
  });
  await seedLedger(ledger.owner);
  await query(ledger.admin, `CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
  const grants = readFileSync(new URL("../../../library-host/src/review-read-grants.sql", import.meta.url), "utf8")
    .replaceAll("storytree-quality", ledger.database).replaceAll("ci_plan_read", role);
  await query(ledger.url, grants, ledger.database);
  asCi = await ledger.as(role, password);

  const asked = { project: "storytree", increment: MINE, touched: ["code", "test"], handed: new Set() };
  const asOwner = await reviewVerdict(ledger.owner, asked);
  assert.ok(asOwner.standing.length > 0 && asOwner.unreviewed.length > 0, "the seeded ledger gives the check something to find");
  assert.deepEqual(await reviewVerdict(asCi, asked), asOwner, "CI reads what the owner reads");

  const seen = await asCi.query("SELECT DISTINCT project FROM quality_hits UNION SELECT DISTINCT project FROM quality_briefs ORDER BY 1");
  assert.deepEqual(seen.rows, [{ project: "storytree" }], "no other project's rows");
  const other = await reviewVerdict(asCi, { ...asked, project: "other" });
  assert.deepEqual(other, { standing: [], unreviewed: ["code", "test"] }, "another project's finding is not visible");

  await assert.rejects(asCi.query("INSERT INTO quality_hits (project, change, slice, check_id, file, line, found) VALUES ('storytree', 'x', 'whole', 'c', 'f', 1, 'forged')"), /permission denied/);
  await assert.rejects(asCi.query("UPDATE quality_hits SET answer = 'fixed' WHERE project = 'storytree'"), /permission denied/);
  await assert.rejects(asCi.query("INSERT INTO quality_briefs (project, change, iteration, taken_at) VALUES ('storytree', 'x', 1, now())"), /permission denied/);
  await assert.rejects(asCi.query("UPDATE quality_briefs SET taken_at = now() WHERE project = 'storytree'"), /permission denied/);
  await assert.rejects(asCi.query("SELECT reason FROM quality_hits"), /permission denied/, "a column the check does not read");
  await assert.rejects(asCi.query("SELECT brief FROM quality_briefs"), /permission denied/, "a column the check does not read");
  assert.deepEqual((await ledger.owner.query("SELECT count(*)::int AS forged FROM quality_hits WHERE found = 'forged'")).rows, [{ forged: 0 }]);
  assert.deepEqual((await reviewVerdict(ledger.owner, asked)).standing, asOwner.standing, "nothing CI tried changed the ledger");
});
