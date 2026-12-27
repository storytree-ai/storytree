import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { runHolds } from "./holds.mjs";
import { reach } from "./reach.mjs";
import { removeTemp, storytree } from "./testing.mjs";

const factory = fileURLToPath(new URL("../../..", import.meta.url));

test("13.7 the plugin's manifest contributes the heavy-run lease as its run hold: taking it holds the machine's lease, and its release lets it go", async (t) => {
  const { standIn } = await reach(storytree, "@storytree/plugin-loader", ["@storytree/base-dev-loop"]);
  const { connect } = await reach(storytree, "@storytree/library");
  const { leasesPool, queueOf } = await reach(storytree, "@storytree/leases", ["@storytree/session-management"]);
  const { parts, failed } = standIn({ parts: [], owners: [], graph: {} }, "runHolds", { folder: factory, plugins: { "micks-dev-loop": "micks-dev-loop" } });
  assert.deepEqual(failed, {});
  assert.deepEqual(parts.map((hold) => hold.name), ["heavy-run lock"]);
  assert.deepEqual(parts.map((hold) => hold.name), runHolds.map((hold) => hold.name), "the manifest mounts every hold holds.mjs declares, and no other");

  const home = mkdtempSync(path.join(tmpdir(), "micks-holds-"));
  assert.ok(process.env.STORYTREE_TEST_PG_URL, "run through `pnpm test`, which provides the test Postgres");
  const url = new URL(process.env.STORYTREE_TEST_PG_URL);
  const password = decodeURIComponent(url.password);
  url.password = "";
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ library: { location: "postgres", address: url.href } }));
  const previous = { home: process.env.STORYTREE_HOME, holder: process.env.STORYTREE_HEAVY_LOCK_HOLDER, password: process.env.PGPASSWORD };
  process.env.STORYTREE_HOME = home;
  process.env.PGPASSWORD = password;
  delete process.env.STORYTREE_HEAVY_LOCK_HOLDER;
  const server = await connect({ url: process.env.STORYTREE_TEST_PG_URL });
  const db = await leasesPool(server);
  const key = `heavy-runs:${hostname()}:${home}`;
  const tickets = () => queueOf(db, key);
  t.after(async () => {
    for (const [name, value] of [["STORYTREE_HOME", previous.home], ["STORYTREE_HEAVY_LOCK_HOLDER", previous.holder], ["PGPASSWORD", previous.password]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await db.query("DELETE FROM lease_tickets WHERE key = $1", [key]);
    await server.close();
    await removeTemp(home);
  });
  const release = await parts[0].take({ root: factory, what: "the hold's test" });
  const [held] = await tickets();
  assert.ok(held?.heldAt, "the run hold granted a lease");
  assert.match(held.reason, /the hold's test/);
  assert.equal(process.env.STORYTREE_HEAVY_LOCK_HOLDER, held.ticket);
  await release();
  assert.deepEqual(await tickets(), []);
});
