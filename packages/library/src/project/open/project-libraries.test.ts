import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";

import { quietFor, waitUntil } from "@storytree/test-waits";

import { databaseOf, databasesContaining, connectedDatabase, metaOf, withStorytree } from "../../testing/project-libraries.js";
import { createTestRole, dropTestDatabases, dropTestRoles, testRoleUrl, testServerUrl, uniqueProjectName, withTestClient } from "../../testing/pg.js";
import { ProjectGoneError, connect, type Project, type Storytree } from "../index.js";

async function withOwnedStorytree(name: string, body: (storytree: Storytree, ownerUrl: string) => Promise<void>): Promise<void> {
  const owner = `${name}-owner`;
  let storytree: Storytree | undefined;
  try {
    await createTestRole(owner, { createdb: true });
    storytree = await connect({ url: testRoleUrl(owner) });
    await body(storytree, testRoleUrl(owner));
  } finally {
    try {
      await storytree?.close();
    } finally {
      await dropTestDatabases([databaseOf(name)]);
      await dropTestRoles([owner]);
    }
  }
}

test("1.1 openProject creates the project's database and its tables, and gives a project set up before a table changed what was added since", async () => {
  const name = uniqueProjectName();
  await withOwnedStorytree(name, async (storytree, ownerUrl) => {
    assert.deepEqual(await databasesContaining(name), [], "precondition: the project has no database yet");

    const project = await storytree.openProject(name);

    assert.equal(project.name, name);
    assert.deepEqual(await databasesContaining(name), [databaseOf(name)], "its database is storytree_<name>");
    assert.equal((await metaOf(databaseOf(name))).project, name);

    const cropColumn = () => withTestClient(async (client) => (await client.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'feedback_screenshot' AND column_name = 'element_jpeg'")).rowCount, databaseOf(name));
    assert.equal(await cropColumn(), 1);
    await withTestClient((client) => client.query("ALTER TABLE feedback_screenshot DROP COLUMN element_jpeg; DELETE FROM library_meta WHERE key = 'schema'"), databaseOf(name));
    assert.equal(await cropColumn(), 0, "precondition: a project set up before the crop");
    const later = await connect({ url: ownerUrl });
    try {
      const reopened = await later.openProject(name);
      assert.equal(await cropColumn(), 1, "the column is added at the next open");
      await reopened.pool.query("INSERT INTO feedback_screenshot (record_id, jpeg, element_jpeg) VALUES ('feedback_000000000001', '\\xffd8', '\\xffd9')");
    } finally {
      await later.close();
    }
  });
});

interface PlanNode {
  readonly "Node Type": string;
  readonly "Relation Name"?: string;
  readonly "Index Name"?: string;
  readonly "Actual Loops": number;
  readonly "Actual Rows": number;
  readonly "Rows Removed by Filter"?: number;
  readonly Plans?: readonly PlanNode[];
}

function nodesOf(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(nodesOf)];
}

test("1.1 · a project set up before retired history entries were indexed reads its retired definitions, oldest first, after its next open by a plan that neither scans record_event sequentially nor goes through a quarter of it", async () => {
  const name = uniqueProjectName();
  const entries = 40_000;
  const every = 500;
  await withOwnedStorytree(name, async (storytree, ownerUrl) => {
    const project = await storytree.openProject(name);
    await withTestClient((client) => client.query(`
      DO $$
      DECLARE added record;
      BEGIN
        FOR added IN SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'record_event' AND indexname NOT IN ('record_event_pkey', 'record_event_record_id_idx') LOOP
          EXECUTE format('DROP INDEX public.%I', added.indexname);
        END LOOP;
      END $$;
      DELETE FROM library_meta WHERE key = 'schema'`), databaseOf(name));
    await project.pool.query(
      `INSERT INTO record_event (record_id, type, action, record)
       SELECT id, type, action, jsonb_build_object('id', id, 'type', type, 'version', 1, 'fields', jsonb_build_object('title', repeat('x', 400)), 'createdAt', '2026-01-01T00:00:00.000Z', 'updatedAt', '2026-01-01T00:00:00.000Z')
         FROM (
           SELECT n, type, action, type || '_' || lpad(n::text, 12, '0') AS id
             FROM (
               SELECT n,
                      CASE WHEN n % $2 = 0 THEN 'definition' WHEN n % $2 = $2 / 2 THEN 'note' WHEN n % 2 = 0 THEN 'definition' ELSE 'research' END AS type,
                      CASE WHEN n % $2 = 0 OR n % $2 = $2 / 2 THEN 'retired' ELSE 'updated' END AS action
                 FROM generate_series(1, $1::int) AS n
             ) AS planned
         ) AS seeded
        ORDER BY n`,
      [entries, every],
    );

    const later = await connect({ url: ownerUrl });
    try {
      const reopened = await later.openProject(name);
      await reopened.pool.query("ANALYZE record_event");
      const query = reopened.pool.query.bind(reopened.pool) as (...asked: unknown[]) => Promise<unknown>;
      const sent: unknown[][] = [];
      reopened.pool.query = ((...asked: unknown[]) => {
        sent.push(asked);
        return query(...asked);
      }) as typeof reopened.pool.query;
      const retired = await reopened.records.history({ types: ["definition"], actions: ["retired"] });
      reopened.pool.query = query as typeof reopened.pool.query;

      assert.deepEqual(
        retired.map((entry) => entry.recordId),
        Array.from({ length: entries / every }, (_, i) => `definition_${String((i + 1) * every).padStart(12, "0")}`),
        "the retired definitions, oldest first",
      );
      const reads = sent.filter(([text]) => typeof text === "string" && /FROM record_event/.test(text));
      assert.equal(reads.length, 1, "one statement reads the history");
      const [text, values] = reads[0] as [string, unknown[]];
      const { rows } = await reopened.pool.query<{ "QUERY PLAN": { Plan: PlanNode }[] }>(`EXPLAIN (ANALYZE, FORMAT JSON) ${text}`, values);
      const plan = nodesOf(rows[0]!["QUERY PLAN"][0]!.Plan);
      const shown = plan.map((node) => `${node["Node Type"]} ${node["Index Name"] ?? node["Relation Name"] ?? ""} rows=${node["Actual Rows"]} removed=${node["Rows Removed by Filter"] ?? 0}`).join("; ");
      const scans = plan.filter((node) => node["Relation Name"] === "record_event");
      assert.ok(scans.length > 0, `the plan reads record_event: ${shown}`);
      for (const node of scans) {
        assert.notEqual(node["Node Type"], "Seq Scan", `record_event is not scanned sequentially: ${shown}`);
        const touched = (node["Actual Rows"] + (node["Rows Removed by Filter"] ?? 0)) * node["Actual Loops"];
        assert.ok(touched < entries / 4, `the read went through ${touched} of the ${entries} history entries: ${shown}`);
      }
    } finally {
      await later.close();
    }
  });
});

test("1.1 · a project made under its own owner role and left behind on schema is not changed by another account's open, which is refused for want of rights, and only its owner's open upgrades it", async () => {
  const name = uniqueProjectName();
  await withOwnedStorytree(name, async (storytree, ownerUrl) => {
    await storytree.openProject(name);
    const cropColumn = () => withTestClient(async (client) => (await client.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'feedback_screenshot' AND column_name = 'element_jpeg'")).rowCount, databaseOf(name));
    const shape = () => withTestClient(
      async (client) => (await client.query<{ shape: string }>("SELECT table_name || '.' || column_name || ':' || data_type AS shape FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1")).rows.map((row) => row.shape),
      databaseOf(name),
    );
    await withTestClient((client) => client.query("ALTER TABLE feedback_screenshot DROP COLUMN element_jpeg; DELETE FROM library_meta WHERE key = 'schema'"), databaseOf(name));
    assert.equal(await cropColumn(), 0, "precondition: a project set up before the crop");
    const behind = await shape();

    const other = await connect({ url: testServerUrl() });
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await assert.rejects(other.openProject(name), (error: unknown) => (error as { code?: unknown }).code === "42501", "refused for want of rights on the project's tables");
      }
    } finally {
      await other.close();
    }
    assert.equal(await cropColumn(), 0, "the other account's open did not add the column");
    assert.deepEqual(await shape(), behind, "the other account's open changed no table");
    assert.equal((await metaOf(databaseOf(name))).schema, undefined, "the other account's open did not record a schema version");

    const owner = await connect({ url: ownerUrl });
    try {
      await (await owner.openProject(name)).close();
    } finally {
      await owner.close();
    }
    assert.equal(await cropColumn(), 1, "its owner's open adds the column");
    assert.notEqual((await metaOf(databaseOf(name))).schema, undefined, "its owner's open records the schema version");
  });
});

test("1.45 · opening a project set up before feedback screenshots moved to media keeps each stored window picture and element crop as media on its record (screenshot.jpg, element.jpg, image/jpeg, with size and SHA-256), once; a record already holding that media is left as it is", async () => {
  const name = uniqueProjectName();
  await withOwnedStorytree(name, async (storytree, ownerUrl) => {
    const project = await storytree.openProject(name);
    const jpeg = (size: number) => Buffer.concat([Buffer.from([0xff, 0xd8]), randomBytes(size - 4), Buffer.from([0xff, 0xd9])]);
    const window = jpeg(350_000);
    const crop = jpeg(4_096);
    const alone = jpeg(120_000);
    const kept = jpeg(90_000);
    const keptCrop = jpeg(2_048);
    const held = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const hex = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
    await project.pool.query("INSERT INTO feedback_screenshot (record_id, jpeg, element_jpeg) VALUES ($1, $2, $3), ($4, $5, NULL), ($6, $7, $8)", [
      "feedback_000000000001", window, crop,
      "feedback_000000000002", alone,
      "feedback_000000000003", kept, keptCrop,
    ]);
    await project.pool.query("INSERT INTO media (record_id, name, type, size, sha256, bytes, added_by) VALUES ($1, 'screenshot.jpg', 'image/png', $2, $3, $4, 'session:replaced')", ["feedback_000000000003", held.length, hex(held), held]);
    await project.pool.query("DELETE FROM library_meta WHERE key = 'schema'");

    const media = () => withTestClient(async (client) => {
      const { rows } = await client.query<{ record_id: string; name: string; type: string; size: number; sha256: string; bytes: Buffer; added_by: string | null }>(
        `SELECT record_id, name, type, size, sha256, bytes, added_by FROM media ORDER BY record_id COLLATE "C", name COLLATE "C"`,
      );
      return rows.map(({ bytes, ...row }) => ({ ...row, storedSha256: hex(bytes) }));
    }, databaseOf(name));
    const row = (record: string, file: string, bytes: Buffer) => ({ record_id: record, name: file, type: "image/jpeg", size: bytes.length, sha256: hex(bytes), storedSha256: hex(bytes) });
    const moved = [
      row("feedback_000000000001", "element.jpg", crop),
      row("feedback_000000000001", "screenshot.jpg", window),
      row("feedback_000000000002", "screenshot.jpg", alone),
      row("feedback_000000000003", "element.jpg", keptCrop),
      { record_id: "feedback_000000000003", name: "screenshot.jpg", type: "image/png", size: held.length, sha256: hex(held), storedSha256: hex(held) },
    ];

    const later = await connect({ url: ownerUrl });
    try {
      await later.openProject(name);
      const after = await media();
      assert.deepEqual(after.map(({ added_by: _, ...each }) => each), moved, "each picture and crop is its record's media, and the one already held is left as it is");
      assert.equal(after[4]!.added_by, "session:replaced");
      assert.equal((await withTestClient(async (client) => (await client.query("SELECT count(*)::int AS n FROM feedback_screenshot")).rows[0].n, databaseOf(name))), 3, "the old table is kept");
    } finally {
      await later.close();
    }

    await withTestClient((client) => client.query("DELETE FROM library_meta WHERE key = 'schema'"), databaseOf(name));
    const again = await connect({ url: ownerUrl });
    try {
      const before = await media();
      await again.openProject(name);
      assert.deepEqual(await media(), before, "opening again copies nothing twice");
    } finally {
      await again.close();
    }
  });
});

test("1.2 opening the same project again succeeds and changes nothing", async () => {
  const name = uniqueProjectName();
  const raced = uniqueProjectName();
  await withStorytree([databaseOf(name), databaseOf(raced)], async (storytree) => {
    const first = await storytree.openProject(name);
    await first.pool.query("INSERT INTO library_meta (key, value) VALUES ('probe', 'saved before reopening')");
    const before = await metaOf(databaseOf(name));
    assert.equal(before.probe, "saved before reopening");

    const later = await connect({ url: testServerUrl() });
    try {
      const again = await later.openProject(name);

      assert.equal(again.name, name);
      assert.deepEqual(await databasesContaining(name), [databaseOf(name)], "no second database");
      assert.deepEqual(await metaOf(databaseOf(name)), before, "its records are untouched");

      const both = await Promise.all([storytree.openProject(raced), later.openProject(raced)]);
      assert.deepEqual(both.map((project) => project.name), [raced, raced]);
      assert.deepEqual(await databasesContaining(raced), [databaseOf(raced)]);
      assert.equal((await metaOf(databaseOf(raced))).project, raced);
    } finally {
      await later.close();
    }
  });
});

test("1.13 closing waits for an opening project and concurrent closers, then releases its connections", async () => {
  const name = uniqueProjectName();
  await withStorytree([databaseOf(name)], async (storytree) => {
    await (await storytree.openProject(name)).close();
    let project: Project | undefined;
    let finishedWhileOpening: boolean[] | undefined;
    try {
      await withTestClient(async (blocker) => {
        await blocker.query("BEGIN");
        await blocker.query("LOCK TABLE library_meta IN ACCESS EXCLUSIVE MODE");
        const pid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
        const opening = storytree.openProject(name).then((opened) => { project = opened; });
        let closing: Promise<void>[] = [];
        try {
          await waitUntil(async () => {
            await blocker.query("SELECT pg_stat_clear_snapshot()");
            const { rows } = await blocker.query(
              "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))", [pid],
            );
            return rows.length > 0;
          }, 5_000, "the project opening to reach the held schema read");
          const finished = [false, false];
          closing = finished.map((_, i) => storytree.close().then(() => { finished[i] = true; }));
          await new Promise((resolve) => setImmediate(resolve));
          finishedWhileOpening = [...finished];
        } finally {
          await blocker.query("ROLLBACK");
          await opening;
          await Promise.all(closing);
        }
      }, databaseOf(name));
      assert.ok(project?.pool.ended, "shutdown includes the project that finished opening during it");
      assert.deepEqual(finishedWhileOpening, [false, false], "neither close finishes while the project is still opening");
      await assert.rejects(project.transactions.get("after-close"), /pool after calling end/);
      await withTestClient(async (observer) => {
        await waitUntil(async () => {
          const { rows } = await observer.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1 AND backend_type = 'client backend'", [databaseOf(name)],
          );
          return rows[0]?.n === 0;
        }, 5_000, "no project connection to be left on Postgres");
      });
    } finally {
      await project?.close();
    }
  });
});

test("1.13 closing refuses new openings and every caller waits for an own-database client to return", async () => {
  const name = uniqueProjectName();
  const own = `${name}-own`;
  await withStorytree([databaseOf(name), own], async (storytree) => {
    await (await storytree.openProject(name)).close();
    const pool = await storytree.ownDatabase(own);
    const client = await pool.connect();
    const finished = [false, false];
    const closing = finished.map((_, i) => storytree.close().then(() => { finished[i] = true; }));
    try {
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(finished, [false, false], "both closers wait for the checked-out connection");
      await assert.rejects(storytree.openProject(name), /closed/i);
      await assert.rejects(storytree.ownDatabase(own), /closed/i);
    } finally {
      client.release();
      await Promise.all(closing);
    }
    assert.ok(pool.ended);
    await assert.rejects(storytree.openProject(name), /closed/i);
    await assert.rejects(storytree.ownDatabase(own), /closed/i);
  });
});

test("1.2 reopening while a record write is in flight does not deadlock (PR 75 macOS CLI incident)", async () => {
  const name = uniqueProjectName();
  await withOwnedStorytree(name, async (storytree, ownerUrl) => {
    const project = await storytree.openProject(name);
    await project.pool.query("DELETE FROM library_meta WHERE key = 'schema'");
    const later = await connect({ url: ownerUrl });
    try {
      await withTestClient(async (writer) => {
        await writer.query("BEGIN");
        await writer.query("SET LOCAL statement_timeout = '5s'");
        await writer.query("SELECT pg_advisory_xact_lock(hashtext('storytree.record-writes'))");
        const pid = (await writer.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
        await writer.query("SELECT id FROM record WHERE id = 'during-open' FOR UPDATE");
        await writer.query("INSERT INTO record_event (record_id, type, action, record) VALUES ('during-open', 'decision', 'created', '{}'::jsonb)");
        const opening = later.openProject(name).then(() => undefined, (error: unknown) => error);
        try {
          await waitUntil(async () => {
            const { rows } = await project.pool.query(
              "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))",
              [pid],
            );
            return rows.length > 0;
          }, 5_000, "the second open to reach the in-flight write");
          const saved = await writer.query("INSERT INTO record (id, type, version, fields, created_at, updated_at) VALUES ('during-open', 'decision', 1, '{}'::jsonb, now(), now())")
            .then(() => writer.query("COMMIT"))
            .then(() => undefined, async (error: unknown) => { await writer.query("ROLLBACK"); return error; });
          const opened = await opening;
          assert.equal(saved, undefined, "the in-flight write completes");
          assert.equal(opened, undefined, "the concurrent open completes");
          assert.equal((await project.transactions.get("during-open"))?.id, "during-open");
        } finally {
          await writer.query("ROLLBACK");
          await opening;
        }
      }, databaseOf(name));
    } finally {
      await later.close();
    }
  });
});

test("1.3 listProjects returns exactly the storytree projects, sorted, and no other database", async () => {
  const run = uniqueProjectName();
  const site = `${run}-site`;
  const app = `${run}-app`;
  const others = [run, `storytree-${run}`, `Storytree_${run}`, `xstorytree_${run}`];
  await withStorytree([databaseOf(site), databaseOf(app), ...others], async (storytree) => {
    await withTestClient(async (client) => {
      for (const database of others) await client.query(`CREATE DATABASE "${database}"`);
    });
    await storytree.openProject(site);
    await storytree.openProject(app);

    const listed = await storytree.listProjects();

    const token = run.slice("t-".length);
    assert.deepEqual(listed.filter((project) => project.includes(token)), [app, site]);
    assert.deepEqual(listed, [...listed].sort(), "the list is sorted");
  });
});

test("1.12 dropProject deletes a project's database and every record in it; it is listed no more, and an unknown project is refused", async () => {
  const run = uniqueProjectName();
  const site = `${run}-site`;
  const kept = `${run}-kept`;
  await withStorytree([databaseOf(site), databaseOf(kept)], async (storytree) => {
    const library = await storytree.openProject(site);
    await library.pool.query("INSERT INTO library_meta (key, value) VALUES ('drop-probe', 'here')");
    await storytree.openProject(kept);

    await storytree.dropProject(site);

    assert.deepEqual(await databasesContaining(run.slice("t-".length)), [databaseOf(kept)], "only its own database goes");
    assert.equal((await storytree.listProjects()).includes(site), false);
    await assert.rejects(storytree.dropProject(site), /no project/);
  });
});

test("1.12 dropProject waits out a connection to the project it may not end, and deletes the project once that connection has gone", async () => {
  const site = uniqueProjectName();
  await withStorytree([databaseOf(site)], async (storytree) => {
    await storytree.openProject(site);
    let dropped: Promise<unknown> = Promise.resolve();
    await withTestClient(async () => {
      let settled = false;
      dropped = storytree.dropProject(site).then(() => undefined, (error: unknown) => error).finally(() => (settled = true));
      await quietFor(() => settled, 600, "the drop finishing while a connection it may not end is still open");
    }, databaseOf(site));

    assert.equal(await dropped, undefined);
    assert.deepEqual(await databasesContaining(site.slice("t-".length)), []);
  });
});

test("1.12 a project once deleted is not made again by an open that only reaches an existing project: it is refused as gone, and no database appears", async () => {
  const run = uniqueProjectName();
  const site = `${run}-site`;
  await withStorytree([databaseOf(site)], async (storytree) => {
    await (await storytree.openProject(site)).close();
    await (await storytree.openProject(site, { create: false })).close();
    await storytree.dropProject(site);

    await assert.rejects(storytree.openProject(site, { create: false }), (error: unknown) => error instanceof ProjectGoneError && error.project === site);
    assert.deepEqual(await databasesContaining(run.slice("t-".length)), [], "nothing is made again");
  });
});

test("1.12 a project whose database a drop has marked invalid is refused as gone by an open that only reaches an existing project, and no usable database is made again", async () => {
  const site = uniqueProjectName();
  await withStorytree([databaseOf(site)], async (storytree) => {
    await (await storytree.openProject(site)).close();
    await withTestClient((client) => client.query("UPDATE pg_database SET datconnlimit = -2 WHERE datname = $1", [databaseOf(site)]));

    await assert.rejects(storytree.openProject(site, { create: false }), (error: unknown) => error instanceof ProjectGoneError && error.project === site);
    const usable = await withTestClient(async (client) => (await client.query("SELECT 1 FROM pg_database WHERE datname = $1 AND datconnlimit <> -2", [databaseOf(site)])).rowCount);
    assert.equal(usable, 0, "nothing is made again");
  });
});

test("1.12 an open that only reaches an existing project, racing that project's deletion, opens it or is refused as gone", async () => {
  const run = uniqueProjectName();
  const sites = Array.from({ length: 20 }, (_, index) => `${run}-site-${index}`);
  await withStorytree(sites.map(databaseOf), async (storytree) => {
    for (const site of sites) {
      await (await storytree.openProject(site)).close();
      const [opened] = await Promise.allSettled([storytree.openProject(site, { create: false }), storytree.dropProject(site)]);
      if (opened.status === "fulfilled") await opened.value.close();
      else assert.ok(opened.reason instanceof ProjectGoneError && opened.reason.project === site, `refused as gone, not ${String(opened.reason)}`);
    }
  });
});

test("1.12 a connection a caller holds when another computer deletes its project fails its next query, and the process does not crash", async () => {
  const site = `${uniqueProjectName()}-site`;
  await withStorytree([databaseOf(site)], async (storytree) => {
    const project = await storytree.openProject(site);
    const held = await project.pool.connect();
    try {
      const ended = new Promise((resolve) => held.once("end", resolve));
      await dropTestDatabases([databaseOf(site)]);
      await ended;
      await assert.rejects(held.query("SELECT 1"));
    } finally {
      held.release(true);
      await project.close();
    }
  });
});

test("1.4 a record saved in one project cannot be read from another", async () => {
  const run = uniqueProjectName();
  const site = `${run}-site`;
  const app = `${run}-app`;
  await withStorytree([databaseOf(site), databaseOf(app)], async (storytree) => {
    const siteLibrary = await storytree.openProject(site);
    const appLibrary = await storytree.openProject(app);
    const probe = "SELECT value FROM library_meta WHERE key = 'isolation-probe'";

    await siteLibrary.pool.query("INSERT INTO library_meta (key, value) VALUES ('isolation-probe', 'saved in site')");

    const values = async (project: Project) => (await project.pool.query<{ value: string }>(probe)).rows.map((row) => row.value);
    assert.deepEqual(await values(siteLibrary), ["saved in site"], "site reads its own record");
    assert.deepEqual(await values(appLibrary), [], "app cannot read site's record");
    assert.equal((await metaOf(databaseOf(app)))["isolation-probe"], undefined, "app's database holds only its own records");
    assert.equal(await connectedDatabase(siteLibrary), databaseOf(site));
    assert.equal(await connectedDatabase(appLibrary), databaseOf(app));
  });
});

test("1.5 a bad project name is refused before anything touches the server, and the error names the rule", async () => {
  const offline = await connect({ url: "postgres://postgres@127.0.0.1:1/postgres" });
  try {
    const refused = [
      "",
      "Site",
      "my_site",
      "my site",
      "-site",
      "site-",
      "my--site",
      "x".repeat(41),
      "sité",
      "site\n",
      "../site",
      undefined as unknown as string,
    ];
    for (const name of refused) {
      await assert.rejects(
        offline.openProject(name),
        (error: unknown) => {
          assert.ok(error instanceof Error, `the refusal of ${JSON.stringify(name)} is an Error`);
          assert.match(error.message, /lower-case letters, digits and single hyphens/, `for ${JSON.stringify(name)}`);
          assert.match(error.message, /1.40 characters/, `for ${JSON.stringify(name)}`);
          assert.match(error.message, /start(s|ing) with a letter or digit/, `for ${JSON.stringify(name)}`);
          return true;
        },
        `${JSON.stringify(name)} should be refused`,
      );
    }
    await assert.rejects(offline.openProject("a"), { code: "ECONNREFUSED" });
  } finally {
    await offline.close();
  }

  const run = uniqueProjectName();
  const longest = `${run}-${"x".repeat(29)}`;
  const digitFirst = `9-${run}`;
  assert.equal(longest.length, 40);
  await withStorytree([databaseOf(longest), databaseOf(digitFirst)], async (storytree) => {
    for (const name of [longest, digitFirst]) {
      assert.equal((await storytree.openProject(name)).name, name);
    }
    assert.deepEqual(await databasesContaining(run), [databaseOf(digitFirst), databaseOf(longest)]);
  });
});
