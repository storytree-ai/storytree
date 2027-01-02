import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { resolveKey } from "@storytree/keys";
import { connect } from "@storytree/library";
import { dropTestDatabases } from "@storytree/local-postgres/testing";
import { readExperiment, readLibrary } from "@storytree/project-and-caller";
import { withTempDir } from "@storytree/project-and-caller/testing/folders";
import pg from "pg";

import { armWorkspace, dropArm, makeArm } from "./index.js";
import { grantArm, SHARED_DATABASES } from "./workspaces.js";
import { withAdmin, withLibraryRole, type AsDatabase } from "./testing/pg.js";

function freshExperiment(): string {
  return `t-${Math.floor(Math.random() * 0x1_0000_0000).toString(16).padStart(8, "0")}`;
}

async function onCluster(body: (admin: pg.Client, server: string, real: string, experiment: string, asLibrary: AsDatabase) => Promise<void>): Promise<void> {
  const experiment = freshExperiment();
  const real = `storytree_${experiment}-real`;
  const arms = ["map-reads-on", "map-reads-off"].map((arm) => armWorkspace(experiment, arm, "unused"));
  await withLibraryRole(`${experiment}-library`, async (asLibrary, server) => {
    try {
      await asLibrary("postgres", (client) => client.query(`CREATE DATABASE "${real}"`));
      await asLibrary(real, async (client) => {
        await client.query("CREATE TABLE points (merge int, passed int)");
        await client.query("INSERT INTO points VALUES (1, 7)");
      });
      await asLibrary("postgres", async (admin) => {
        assert.deepEqual(
          (await admin.query("SELECT rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = current_user")).rows,
          [{ rolsuper: false, rolcreatedb: true, rolcreaterole: true }],
          "the arms are made by a role with the box's library role's rights, not a superuser",
        );
        await body(admin, server, real, experiment, asLibrary);
      });
    } finally {
      await dropTestDatabases([...arms.map((arm) => arm.database), real]);
      await withAdmin(async (client) => { for (const { role } of arms) await client.query(`DROP ROLE IF EXISTS "${role}"`); });
    }
  });
}

async function realRows(real: string): Promise<unknown[]> {
  return withAdmin(async (client) => (await client.query("SELECT merge, passed FROM points")).rows, real);
}

test("2.1 · making an arm gives it a role and a database named for it and a home pointing there, whose key opens the arm's own project, and never touches the real project", async () => {
  await onCluster(async (admin, server, real, experiment) => {
    await withTempDir(async (folder) => {
      const home = path.join(folder, "arm");
      const made = await makeArm(admin, server, experiment, "map-reads-off", home);
      assert.equal(made.role, `x-${experiment}-map-reads-off`);
      assert.equal(made.project, made.role);
      assert.equal(made.database, `storytree_${made.role}`);

      assert.deepEqual(readExperiment(home), { name: experiment, arm: "map-reads-off" });
      const library = readLibrary(home);
      assert.equal(library.location, "postgres");
      const address = new URL(library.location === "postgres" ? library.address : "");
      assert.equal(address.username, made.role);
      assert.equal(address.pathname, `/${made.database}`);

      const signedIn = new URL(address.href);
      signedIn.password = resolveKey("postgres", { home, env: {} })!;
      const storytree = await connect({ url: signedIn.href });
      try {
        await storytree.openProject(made.project);
      } finally {
        await storytree.close();
      }
      const owners = await withAdmin(async (client) => (await client.query<{ owner: string }>("SELECT DISTINCT tableowner AS owner FROM pg_tables WHERE schemaname = 'public'")).rows, made.database);
      assert.deepEqual(owners, [{ owner: made.role }]);
      const into = new URL(signedIn.href);
      into.pathname = `/${real}`;
      const intruder = new pg.Client({ connectionString: into.href });
      await intruder.connect();
      try {
        await assert.rejects(intruder.query("SELECT * FROM points"), /permission denied/);
      } finally {
        await intruder.end();
      }
      assert.deepEqual(await realRows(real), [{ merge: 1, passed: 7 }]);

      await assert.rejects(makeArm(admin, server, experiment, "map-reads-off", path.join(folder, "again")), /already made.*drop it first/);
      assert.equal(existsSync(path.join(folder, "again")), false);
    });
  });
});

test("2.2 · dropping an arm drops its database, role and home, and leaves the real library's records and every other arm as they were", async () => {
  await onCluster(async (admin, server, real, experiment) => {
    await withTempDir(async (folder) => {
      const off = await makeArm(admin, server, experiment, "map-reads-off", path.join(folder, "off"));
      const on = await makeArm(admin, server, experiment, "map-reads-on", path.join(folder, "on"));

      await dropArm(admin, experiment, "map-reads-off", off.home);

      const left = await withAdmin(async (client) => ({
        databases: (await client.query<{ name: string }>("SELECT datname AS name FROM pg_database WHERE datname LIKE $1 ORDER BY 1", [`%${experiment}%`])).rows.map((row) => row.name),
        roles: (await client.query<{ name: string }>("SELECT rolname AS name FROM pg_roles WHERE rolname LIKE $1 ORDER BY 1", [`x-${experiment}%`])).rows.map((row) => row.name),
      }));
      assert.deepEqual(left, { databases: [on.database, real].sort(), roles: [on.role] });
      assert.equal(existsSync(off.home), false);
      assert.deepEqual(readExperiment(on.home), { name: experiment, arm: "map-reads-on" });
      assert.deepEqual(await realRows(real), [{ merge: 1, passed: 7 }]);

      await dropArm(admin, experiment, "map-reads-off", off.home);
    });
  });
});

test("2.2 · dropping an arm that another role made is refused by Postgres to the library's role, and the arm's database, role and home are all still there", async () => {
  await onCluster(async (admin, server, _real, experiment) => {
    await withTempDir(async (folder) => {
      const home = path.join(folder, "off");
      const made = await withAdmin((superuser) => makeArm(superuser, server, experiment, "map-reads-off", home));

      await assert.rejects(dropArm(admin, experiment, "map-reads-off", made.home), { code: "42501", message: /must be owner of database/ });

      const left = await withAdmin(async (client) => (await client.query<{ roles: number; databases: number }>(
        "SELECT (SELECT count(*)::int FROM pg_roles WHERE rolname = $1) AS roles, (SELECT count(*)::int FROM pg_database WHERE datname = $2) AS databases",
        [made.role, made.database],
      )).rows);
      assert.deepEqual(left, [{ roles: 1, databases: 1 }]);
      assert.deepEqual(readExperiment(made.home), { name: experiment, arm: "map-reads-off" });
      assert.ok(resolveKey("postgres", { home: made.home, env: {} }), "the arm's saved password is still in its home");
    });
  });
});

test("2.3 · an experiment or arm name that is not lower-case words and hyphens, or one too long, is refused before anything is made; a home naming another arm is never removed", async () => {
  assert.equal(armWorkspace("twin-build", "reviewer-off", "home").role, "x-twin-build-reviewer-off", "any arm an experiment names, none held in code");
  assert.throws(() => armWorkspace("twin-build", "Map_Reads", "home"), /arm's name.*lower-case.*Map_Reads/);
  assert.throws(() => armWorkspace("Twin_Build", "map-reads-off", "home"), /lower-case/);
  assert.throws(() => armWorkspace("a-very-long-experiment-name-indeed", "map-reads-off", "home"), /40 characters/);
  await onCluster(async (admin, server, _real, experiment) => {
    await withTempDir(async (folder) => {
      const on = await makeArm(admin, server, experiment, "map-reads-on", path.join(folder, "on"));
      await assert.rejects(dropArm(admin, experiment, "map-reads-off", on.home), /not the home of arm "map-reads-off"/);
      assert.deepEqual(readExperiment(on.home), { name: experiment, arm: "map-reads-on" });
    });
  });
});

function standIns(experiment: string) {
  return [
    { database: `${experiment}-activity`, write: true },
    { database: `${experiment}-quality`, write: true },
    { database: `${experiment}-trunks`, write: false },
  ] as const;
}

async function signedInAs(made: { home: string; address: string }, database: string): Promise<pg.Client> {
  const url = new URL(made.address);
  url.password = resolveKey("postgres", { home: made.home, env: {} })!;
  url.pathname = `/${encodeURIComponent(database)}`;
  const client = new pg.Client({ connectionString: url.href });
  await client.connect();
  return client;
}

test("2.1 · a make that fails part way throws that failure and undoes what it made: the database, the role with its grants in a shared database, and the home", async () => {
  await onCluster(async (admin, server, _real, experiment, asLibrary) => {
    const shared = standIns(experiment);
    const { role, database } = armWorkspace(experiment, "map-reads-on", ".");
    try {
      for (const one of shared) await asLibrary("postgres", (client) => client.query(`CREATE DATABASE "${one.database}"`));
      await withTempDir(async (folder) => {
        const home = path.join(folder, "on");
        const standing = async () => ({
          ...await withAdmin(async (client) => (await client.query<{ roles: number; databases: number }>(
            "SELECT (SELECT count(*)::int FROM pg_roles WHERE rolname = $1) AS roles, (SELECT count(*)::int FROM pg_database WHERE datname = $2) AS databases",
            [role, database],
          )).rows[0]!),
          home: existsSync(home),
        });
        const failure = new Error("The shared quality database is not reached.");
        let atFailure: unknown;
        const onDatabase = async <T>(name: string, body: (one: pg.Client) => Promise<T>): Promise<T> => {
          if (name === shared[1].database && atFailure === undefined) {
            atFailure = await standing();
            throw failure;
          }
          return asLibrary(name, body);
        };

        await assert.rejects(makeArm(admin, server, experiment, "map-reads-on", home, { onDatabase, shared }), (error) => error === failure);

        assert.deepEqual(atFailure, { roles: 1, databases: 1, home: true }, "the make failed after its role, database and home were made");
        assert.deepEqual(await standing(), { roles: 0, databases: 0, home: false });
      });
    } finally {
      await dropTestDatabases(shared.map((one) => one.database));
    }
  });
});

test("2.5 · An arm's role reads and adds to the server's shared activity and QA databases and reads its routing, never deleting there; granted by make, again by grant, revoked by drop", async () => {
  assert.deepEqual(
    SHARED_DATABASES,
    [{ database: "storytree-activity", write: true }, { database: "storytree-quality", write: true }, { database: "storytree-trunks", write: false }],
    "the shared databases an arm is granted by default: activity and quality added to, trunks read, the experiments points database none",
  );
  await onCluster(async (admin, server, _real, experiment, asLibrary) => {
    const shared = standIns(experiment);
    for (const { database } of shared) {
      await asLibrary("postgres", (client) => client.query(`CREATE DATABASE "${database}"`));
      await asLibrary(database, async (client) => {
        await client.query("CREATE TABLE storytree_setup (digest text PRIMARY KEY)");
        await client.query("CREATE TABLE lines (seq bigserial PRIMARY KEY, project text, answer text)");
        await client.query("INSERT INTO lines (project) VALUES ('storytree')");
      });
    }
    const absent = `${experiment}-absent`;
    const options = { onDatabase: asLibrary, shared: [...shared, { database: absent, write: true }] };
    try {
      await withTempDir(async (folder) => {
        const made = await makeArm(admin, server, experiment, "map-reads-on", path.join(folder, "on"), options);
        assert.deepEqual(made.granted, shared.map((one) => one.database), "a shared database the server lacks is skipped");

        const lane = async () => {
          for (const { database, write } of shared) {
            const client = await signedInAs(made, database);
            try {
              await client.query("SELECT digest FROM storytree_setup");
              assert.equal((await client.query<{ project: string }>("SELECT project FROM lines ORDER BY seq")).rows[0]!.project, "storytree");
              if (write) {
                await client.query("INSERT INTO lines (project) VALUES ($1)", [made.project]);
                await client.query("UPDATE lines SET answer = 'fixed' WHERE project = $1", [made.project]);
              } else {
                await assert.rejects(client.query("INSERT INTO lines (project) VALUES ($1)", [made.project]), /permission denied/);
              }
              await assert.rejects(client.query("DELETE FROM lines"), /permission denied/);
              await assert.rejects(client.query("INSERT INTO storytree_setup VALUES ('forged')"), /permission denied/);
            } finally {
              await client.end();
            }
          }
        };
        await lane();

        await asLibrary(shared[0].database, (client) => client.query("CREATE TABLE later (project text)"));
        const later = await signedInAs(made, shared[0].database);
        try {
          await later.query("INSERT INTO later VALUES ($1)", [made.project]);
        } finally {
          await later.end();
        }

        for (const { database } of shared) await withAdmin((client) => client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM "${made.role}"`), database);
        await assert.rejects(lane(), /permission denied/);
        await grantArm(admin, experiment, "map-reads-on", options);
        await grantArm(admin, experiment, "map-reads-on", options);
        await lane();

        await dropArm(admin, experiment, "map-reads-on", made.home, options);
        const roles = await withAdmin(async (client) => (await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [made.role])).rows);
        assert.deepEqual(roles, []);
        const kept = await withAdmin(async (client) => (await client.query<{ project: string }>("SELECT project FROM lines ORDER BY seq")).rows.map((row) => row.project), shared[0].database);
        assert.deepEqual(kept, ["storytree", made.project, made.project], "the shared lines, the lane's two included, stay when the arm is dropped");
      });
    } finally {
      await dropTestDatabases(shared.map((one) => one.database));
    }
  });
});

test("2.7 · In a shared database with row-level security, an arm's role reaches its own project's rows: make and grant give it a policy on each row-secured table, drop removes them", async () => {
  assert.deepEqual(SHARED_DATABASES.filter((one) => !one.write).map((one) => one.database), ["storytree-trunks"], "SELECT-only policies are made in storytree-trunks alone");
  await onCluster(async (admin, server, _real, experiment, asLibrary) => {
    const trunks = `${experiment}-trunks`;
    const quality = `${experiment}-quality`;
    const role = armWorkspace(experiment, "map-reads-on", ".").role;
    await asLibrary("postgres", (client) => client.query(`CREATE DATABASE "${trunks}"`));
    await asLibrary("postgres", (client) => client.query(`CREATE DATABASE "${quality}"`));
    await asLibrary(trunks, async (client) => {
      await client.query("CREATE TABLE trunks (project text, approved bool)");
      await client.query("ALTER TABLE trunks ENABLE ROW LEVEL SECURITY");
      await client.query("CREATE POLICY lanes ON trunks TO pg_monitor USING (true)");
      await client.query("INSERT INTO trunks VALUES ('storytree', true), ($1, true)", [role]);
    });
    await asLibrary(quality, async (client) => {
      await client.query("CREATE TABLE quality_briefs (seq bigserial PRIMARY KEY, project text, body text)");
      await client.query("ALTER TABLE quality_briefs ENABLE ROW LEVEL SECURITY");
      await client.query("CREATE POLICY lanes ON quality_briefs TO pg_monitor USING (true)");
      await client.query("INSERT INTO quality_briefs (project, body) VALUES ('storytree', 'theirs')");
      await client.query("CREATE TABLE notes (body text)");
      await client.query("ALTER TABLE notes ENABLE ROW LEVEL SECURITY");
      await client.query("CREATE TABLE lines (project text)");
    });
    const policies = (database: string) => withAdmin(async (client) => (await client.query(
      "SELECT tablename, policyname, roles::text[] AS roles, cmd, qual, with_check FROM pg_policies ORDER BY tablename, policyname",
    )).rows, database);
    const armPolicies = (database: string) => withAdmin(async (client) => (await client.query(
      "SELECT tablename, cmd FROM pg_policies WHERE $1::name = ANY(roles) ORDER BY tablename",
      [role],
    )).rows, database);
    const before = { trunks: await policies(trunks), quality: await policies(quality) };
    const options = { onDatabase: asLibrary, shared: [{ database: quality, write: true }, { database: trunks, write: false }] };
    try {
      await withTempDir(async (folder) => {
        const made = await makeArm(admin, server, experiment, "map-reads-on", path.join(folder, "on"), options);
        assert.equal(made.role, role);

        const reader = await signedInAs(made, trunks);
        try {
          assert.deepEqual((await reader.query("SELECT project, approved FROM trunks")).rows, [{ project: role, approved: true }]);
        } finally {
          await reader.end();
        }
        const writer = await signedInAs(made, quality);
        try {
          await writer.query("INSERT INTO quality_briefs (project, body) VALUES ($1, 'mine')", [role]);
          assert.deepEqual((await writer.query("SELECT project, body FROM quality_briefs ORDER BY seq")).rows, [{ project: role, body: "mine" }]);
          await assert.rejects(writer.query("INSERT INTO quality_briefs (project, body) VALUES ('storytree', 'forged')"), /row-level security/);
          await assert.rejects(writer.query("UPDATE quality_briefs SET project = 'storytree' WHERE project = $1", [role]), /row-level security/);
          assert.equal((await writer.query("UPDATE quality_briefs SET body = 'taken' WHERE project = 'storytree'")).rowCount, 0);
        } finally {
          await writer.end();
        }

        await grantArm(admin, experiment, "map-reads-on", options);
        await grantArm(admin, experiment, "map-reads-on", options);
        assert.deepEqual(await armPolicies(trunks), [{ tablename: "trunks", cmd: "SELECT" }]);
        assert.deepEqual(await armPolicies(quality), [{ tablename: "quality_briefs", cmd: "ALL" }]);

        await dropArm(admin, experiment, "map-reads-on", made.home, options);
        assert.deepEqual({ trunks: await policies(trunks), quality: await policies(quality) }, before);
        assert.deepEqual(await withAdmin(async (client) => (await client.query("SELECT project, body FROM quality_briefs ORDER BY seq")).rows, quality), [{ project: "storytree", body: "theirs" }, { project: role, body: "mine" }]);
        assert.deepEqual(await withAdmin(async (client) => (await client.query("SELECT project FROM trunks ORDER BY project")).rows, trunks), [{ project: "storytree" }, { project: role }]);
      });
    } finally {
      await dropTestDatabases([trunks, quality]);
    }
  });
});
