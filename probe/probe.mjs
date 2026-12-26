import { appendFileSync, copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = process.env.STORYTREE_DB_PROBE;
if (dir) {
  mkdirSync(dir, { recursive: true });
  const root = fileURLToPath(new URL("..", import.meta.url));
  const out = path.join(dir, `${process.pid}-${Math.round(performance.timeOrigin)}.jsonl`);
  const main = process.argv[1] ?? "";
  const isTest = /\.test\.(ts|mjs|js|mts)$/.test(main);
  if (isTest) process.env.STORYTREE_DB_PROBE_FILE = path.relative(root, path.resolve(main)).replaceAll("\\", "/");
  const file = process.env.STORYTREE_DB_PROBE_FILE;
  const now = () => performance.timeOrigin + performance.now();
  const write = (row) => { try { appendFileSync(out, `${JSON.stringify({ file, pid: process.pid, own: isTest, ...row })}\n`); } catch {} };
  if (isTest) {
    write({ k: "file-start", at: performance.timeOrigin });
    process.on("exit", () => write({ k: "file-end", at: now() }));
  }
  globalThis.__dbKeepRunning = (running, ms) => { try { copyFileSync(running, path.join(dir, `running-${path.basename(running)}`)); write({ k: "unit", ms, running: path.basename(running) }); } catch {} };
  const probe = {
    template: process.env.STORYTREE_DB_PROBE_TEMPLATE || undefined,
    strategy: process.env.STORYTREE_DB_PROBE_STRATEGY,
    async time(k, db, body) {
      const at = now();
      let ok = false;
      try { const value = await body(); ok = true; return value; }
      finally { write({ k, db, at, ms: now() - at, ok }); }
    },
    async create({ admin, server, createDatabase, openTables }, database) {
      const probe = this;
      if (!probe.template || !database.startsWith("storytree_") || !(await onTestServer(admin))) return probe.time("create", database, () => createDatabase(admin, database));
      if (!(await usable(admin, server, createDatabase, openTables))) return probe.time("create", database, () => createDatabase(admin, database));
      return probe.time("copy", database, async () => {
        try { await admin.query(`CREATE DATABASE "${database.replaceAll('"', '""')}" TEMPLATE probe_template${probe.strategy ? ` STRATEGY ${probe.strategy}` : ""}`); copied.add(database); }
        catch (error) { if (error.code !== "42P04" && error.constraint !== "pg_database_datname_index") throw error; }
      });
    },
    async named(pool, database, name) {
      if (copied.delete(database)) await pool.query("INSERT INTO library_meta (key, value) VALUES ('project', $1) ON CONFLICT (key) DO NOTHING", [name]);
    },
  };
  globalThis.__dbProbe = probe;
  const copied = new Set();
  const ready = new WeakMap();
  const testPort = () => (process.env.STORYTREE_TEST_PG_URL ? new URL(process.env.STORYTREE_TEST_PG_URL).port : undefined);
  const onTestServer = async (admin) => testPort() !== undefined && String((await admin.query("SELECT inet_server_port() AS p")).rows[0].p) === testPort();
  const usable = (admin, server, createDatabase, openTables) => {
    let one = ready.get(admin);
    if (one === undefined) ready.set(admin, (one = prepare(admin, server, createDatabase, openTables)));
    return one;
  };
  const prepare = async (admin, server, createDatabase, openTables) => {
    const mine = "SELECT datdba = (SELECT oid FROM pg_roles WHERE rolname = current_user) AS mine FROM pg_database WHERE datname = 'probe_template'";
    let { rows } = await admin.query(mine);
    if (rows.length === 0) {
      const client = await admin.connect();
      try {
        await client.query("SELECT pg_advisory_lock(804901)");
        ({ rows } = await client.query(mine));
        if (rows.length === 0) {
          await probe.time("template", "probe_template", async () => {
            await client.query("DROP DATABASE IF EXISTS probe_building WITH (FORCE)");
            await createDatabase(client, "probe_building");
            const pool = server.pool("probe_building", undefined);
            await openTables(pool, "probe-template", undefined);
            await pool.query("DELETE FROM library_meta WHERE key = 'project'");
            await pool.end();
            for (let tries = 0; ; tries++) {
              try { await client.query("ALTER DATABASE probe_building RENAME TO probe_template"); break; }
              catch (error) { if (tries > 50) throw error; await new Promise((done) => setTimeout(done, 100)); }
            }
          });
          rows = [{ mine: true }];
        }
      } finally {
        await client.query("SELECT pg_advisory_unlock(804901)").catch(() => {});
        client.release();
      }
    }
    return rows[0].mine === true;
  };

  const EDITS = {
    "packages/library/src/project/open/storytree.ts": [
      ["= this.#openProject(name, options);", '= globalThis.__dbProbe.time("open", database_(name), () => this.#openProject(name, options));'],
      ["await createDatabase(admin, database);", "await globalThis.__dbProbe.create({ admin, server: this.#server, createDatabase, openTables }, database);"],
      ["return createDatabaseAs(admin, creator, database);", 'return globalThis.__dbProbe.time("create", database, () => createDatabaseAs(admin, creator, database));'],
      [/await openTables\((pool, name, .*)\);/, 'await globalThis.__dbProbe.time("tables", database, async () => { await globalThis.__dbProbe.named(pool, database, name); await openTables($1); });'],
      [/setUpOwnDatabase\(opened, name, tables, standing\)/, 'globalThis.__dbProbe.time("own-tables", name, () => setUpOwnDatabase(opened, name, tables, standing))'],
      [/await (this\.#server\.admin\.query\(`DROP DATABASE IF EXISTS .*`\));/, 'await globalThis.__dbProbe.time("drop", projectDatabase(name), () => $1);'],
    ],
    "packages/library/src/project/open/tables.ts": [
      ["await applySchema(pool, name);", 'await globalThis.__dbProbe.time("schema", name, () => applySchema(pool, name));'],
    ],
    "packages/local-postgres/src/testing/drop.ts": [
      ["await connect(testAdminUrl());", 'await globalThis.__dbProbe.time("drop-connect", names[0], () => connect(testAdminUrl()));'],
      ["await drop(server, name);", 'await globalThis.__dbProbe.time("drop", name, () => drop(server, name));'],
      ["await drop(client, name);", 'await globalThis.__dbProbe.time("drop", name, () => drop(client, name));'],
    ],
    "packages/base-dev-loop/src/unit-run.mjs": [
      [/\n  cleanup\(\);\n/, "\n  globalThis.__dbKeepRunning(runningFile, Date.now() - started);\n  cleanup();\n"],
    ],
    ...(process.env.STORYTREE_DB_PROBE_DDL ? {
      "packages/base-dev-loop/src/test.mjs": [['fsync: "off",', 'log_statement: "ddl", fsync: "off",']],
    } : {}),
  };
  registerHooks({
    load(url, context, next) {
      const loaded = next(url, context);
      if (!url.startsWith("file:")) return loaded;
      const relative = path.relative(root, fileURLToPath(url.split("?")[0])).replaceAll("\\", "/");
      const edits = EDITS[relative];
      if (edits === undefined || loaded.source == null) return loaded;
      let source = typeof loaded.source === "string" ? loaded.source : Buffer.from(loaded.source).toString("utf8");
      for (const [from, to] of edits) {
        const edited = source.replace(from, typeof from === "string" ? () => to : to);
        if (edited === source) { write({ k: "missed", edit: String(from), relative }); process.stderr.write(`db probe: no match for ${from} in ${relative}\n`); }
        source = edited;
      }
      if (relative.endsWith("open/storytree.ts")) source += "\nfunction database_(name) { return `storytree_${name}`; }\n";
      return { ...loaded, source };
    },
  });
}
