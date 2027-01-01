import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { resolveKey } from "@storytree/keys";
import { VerbRefusal, type DoorWords } from "@storytree/library/verbs";
import { withTempDir } from "@storytree/project-and-caller/testing/folders";
import pg from "pg";

import { ARM_FAMILY } from "./arm-verbs.js";
import { EXPERIMENT_FAMILIES } from "./record/verbs.js";
import { LIBRARY_ROLE, withLibraryBox } from "./testing/library-box.js";
import { SHARED_DATABASES } from "./workspaces.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

test("2.4 · Experiments declares `experiment arm make`, `grant` and `drop`, which act on the cluster holding the caller's library on this machine and are refused, making nothing, where the library is not there", async () => {
  const [family] = EXPERIMENT_FAMILIES;
  assert.deepEqual(family!.verbs.map((one) => (one.command as { name: string }).name), ["freeze"], "the experiment family's own verbs: freeze, no curves, points or run");
  assert.deepEqual(family!.families!.map((one) => one.name).sort(), ["arm", "bench"], "its subfamilies are arm and bench: no task");
  assert.ok(family!.families!.includes(ARM_FAMILY), "arm is among them");
  const arm = ARM_FAMILY;
  assert.deepEqual([family!.name, arm.name, ...arm.verbs.map((one) => (one.command as { name: string }).name)], ["experiment", "arm", "make", "grant", "drop"]);

  const before = process.env.STORYTREE_HOME;
  await withTempDir(async (home) => {
    process.env.STORYTREE_HOME = home;
    try {
      for (const one of arm.verbs) {
        await assert.rejects(
          one.act({ experiment: "twin-build", arm: "map-reads-off", home: undefined }, { folder: home }, WORDS),
          (error: unknown) => error instanceof VerbRefusal && /cluster that holds your library, on this machine/.test(error.message),
        );
      }
    } finally {
      if (before === undefined) delete process.env.STORYTREE_HOME;
      else process.env.STORYTREE_HOME = before;
    }
  });
});

test("2.6 · The arm verbs make, grant and drop an arm signed in to the cluster as the library's own role, no superuser, with its saved password, never as this machine's own user over the local socket", async () => {
  await withLibraryBox(async ({ home, superuser }) => {
    const [make, grant, drop] = ["make", "grant", "drop"].map((name) => ARM_FAMILY.verbs.find((one) => (one.command as { name: string }).name === name)!);
    const inputs = { experiment: "twin-build", arm: "map-reads-off", home: undefined };
    const role = "x-twin-build-map-reads-off";
    const armHome = path.join(home, "experiments", role);
    const shared = SHARED_DATABASES.map((one) => one.database);
    const standing = () => superuser("postgres", async (client) => (await client.query<{ roles: number; owner: string | null }>(
      "SELECT (SELECT count(*)::int FROM pg_roles WHERE rolname = $1) AS roles, (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = $2) AS owner",
      [role, `storytree_${role}`],
    )).rows[0]);

    const made = (await make!.act(inputs, { folder: home }, WORDS)).data as unknown as { home: string; address: string; granted: string[] };
    assert.deepEqual(made.granted, shared);
    assert.equal(made.home, armHome);
    assert.deepEqual(await standing(), { roles: 1, owner: role });
    const creator = await superuser("postgres", async (client) => (await client.query<{ holds: boolean }>(
      "SELECT pg_has_role($1, $2, 'MEMBER WITH ADMIN OPTION') AS holds",
      [LIBRARY_ROLE, role],
    )).rows[0]!.holds);
    assert.equal(creator, true, "the library's role made the arm's role, so it holds the admin option on it");

    const armReads = async (database: string): Promise<unknown[]> => {
      const url = new URL(made.address);
      url.password = resolveKey("postgres", { home: armHome, env: {} })!;
      url.pathname = `/${database}`;
      const client = new pg.Client({ connectionString: url.href });
      client.on("error", () => {});
      await client.connect();
      try {
        return (await client.query("SELECT project FROM lines")).rows;
      } finally {
        await client.end();
      }
    };
    for (const database of shared) assert.deepEqual(await armReads(database), [{ project: "storytree" }]);

    for (const database of shared) await superuser(database, (client) => client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM "${role}"`));
    await assert.rejects(armReads(shared[0]!), /permission denied/);
    const granted = (await grant!.act({ experiment: inputs.experiment, arm: inputs.arm }, { folder: home }, WORDS)).data as unknown as { granted: string[] };
    assert.deepEqual(granted.granted, shared);
    for (const database of shared) assert.deepEqual(await armReads(database), [{ project: "storytree" }]);

    await drop!.act(inputs, { folder: home }, WORDS);
    assert.deepEqual(await standing(), { roles: 0, owner: null });
    assert.equal(existsSync(armHome), false);
    for (const database of shared) {
      assert.deepEqual(await superuser(database, async (client) => (await client.query("SELECT project FROM lines")).rows), [{ project: "storytree" }]);
    }
  });
});
