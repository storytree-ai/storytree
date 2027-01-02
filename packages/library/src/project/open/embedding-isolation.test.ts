import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { createServer, connect as openSocket, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { addressServer } from "@storytree/database-connection";
import { saveKey } from "@storytree/keys";
import { removeTemp } from "@storytree/test-waits";

import pg from "pg";

import { Knowledge } from "../../knowledge/notes/knowledge.js";
import { chunksOf, renderNote } from "../../knowledge/search/embedding.js";
import type { SchemaRecord } from "../../records/index.js";
import { createTestRole, dropTestDatabases, dropTestRoles, testRoleUrl, testServerUrl, uniqueProjectName, withTestClient } from "../../testing/pg.js";
import { PgVectors, vectorServerIdentity } from "../../knowledge/index.js";
import { connect, type Storytree } from "./storytree.js";

const note = (id: string, term: string): SchemaRecord => ({
  id, type: "definition", version: 1,
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  fields: { term, meaning: `The known shared text for ${term}.` },
});
const alpha = note("known-alpha", "Alpha"), beta = note("known-beta", "Beta");
const key = (record: SchemaRecord): string => {
  const chunks = chunksOf(renderNote(record));
  assert.equal(chunks.length, 1);
  return createHash("sha256").update(chunks[0]!).digest("hex");
};
const good = new Map([[key(alpha), Float32Array.of(1, 0)], [key(beta), Float32Array.of(0, 1)]]);
const poison = new Map([[key(alpha), Float32Array.of(-1, 0)]]);
const domain = { server: "trusted-server", database: "storytree_victim", identity: "123" };

function remote(vectors: ReadonlyMap<string, Float32Array>) {
  const requests: string[][] = [];
  return {
    requests,
    async query(sql: string, params: [string, string[]]) {
      assert.match(sql, /^SELECT key, vector FROM embedding/);
      requests.push([...params[1]]);
      return { rows: params[1].filter(k => vectors.has(k)).map(k => ({
        key: k, vector: Buffer.from(vectors.get(k)!.buffer),
      })) };
    },
  };
}

function search(notes: SchemaRecord[], pool: ReturnType<typeof remote>, cache: string, scope = domain, model = "test/isolation") {
  return new Knowledge({ async list(type: string) { return notes.filter(n => n.type === type); } } as never, "synthetic", {
    vectors: new PgVectors(pool as never, cache, scope),
    embedder: async () => ({ model, async embed(texts) {
      assert.deepEqual(texts, ["question"], "kept chunks need no new embedding");
      return [Float32Array.of(1, 0)];
    } }),
  });
}

for (const method of ["rank", "rankAll"] as const) {
  test(`14.10 · ${method} ignores another server, project or database incarnation's cached remote vectors`, { timeout: 180_000 }, async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "storytree-vector-isolation-"));
    try {
      const baseline = await search([alpha, beta], remote(good), path.join(folder, "baseline.sqlite"))[method]("question");
      assert.deepEqual(baseline.hits.map(({ note, score }) => [note.id, score]), [[alpha.id, 1], [beta.id, 0]]);
      const attackers = [
        { ...domain, server: "attacker-server" },
        { ...domain, database: "storytree_attacker" },
        { ...domain, identity: "122" },
      ];
      for (const [index, attacker] of attackers.entries()) {
        const file = path.join(folder, `${index}.sqlite`);
        await search([alpha], remote(poison), file, attacker)[method]("question");
        const victim = remote(good);
        assert.deepEqual(await search([alpha, beta], victim, file)[method]("question"), baseline);
        assert.deepEqual(victim.requests, [[key(alpha), key(beta)]], "the victim reads its own authoritative vectors");
        const warm = remote(good);
        assert.deepEqual(await search([alpha, beta], warm, file)[method]("question"), baseline);
        assert.deepEqual(warm.requests, [], "a fresh store in the same domain reuses both vectors");
      }
      const file = path.join(folder, "models.sqlite");
      await search([alpha], remote(poison), file, domain, "test/old-model")[method]("question");
      assert.deepEqual(await search([alpha, beta], remote(good), file)[method]("question"), baseline);
    } finally {
      await removeTemp(folder);
    }
  });
}

test("14.10 · legacy unscoped entries are ignored, and a store without an identity uses only Postgres", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "storytree-vector-legacy-"));
  try {
    const file = path.join(folder, "vectors.sqlite");
    const old = new DatabaseSync(file);
    try {
      old.exec("CREATE TABLE embedding (model TEXT, key TEXT, vector BLOB, PRIMARY KEY (model, key))");
      old.prepare("INSERT INTO embedding VALUES (?, ?, ?)").run("test/isolation", key(alpha), Buffer.from(poison.get(key(alpha))!.buffer));
    } finally { old.close(); }
    const pool = remote(good);
    const result = await search([alpha, beta], pool, file).rank("question");
    assert.deepEqual(result.hits.map(({ note, score }) => [note.id, score]), [[alpha.id, 1], [beta.id, 0]]);
    assert.deepEqual(pool.requests, [[key(alpha), key(beta)]]);
    for (let i = 0; i < 2; i++) {
      const unscoped = remote(poison);
      assert.deepEqual(await new PgVectors(unscoped as never, file).get("test/isolation", [key(alpha)]), poison);
      assert.equal(unscoped.requests.length, 1, "no explicit identity means no shared-cache read");
    }
  } finally {
    await removeTemp(folder);
  }
});

test("14.10 · server domains follow pg endpoint overrides, user and TLS trust without retaining passwords", async () => {
  const pools: pg.Pool[] = [];
  const identity = (config: string | pg.PoolConfig) => {
    const pool = new pg.Pool(typeof config === "string" ? { connectionString: config } : config);
    pools.push(pool);
    return vectorServerIdentity(pool);
  };
  try {
    const base = "postgres://alice:secret-one@victim.invalid:5432/postgres?sslmode=disable";
    const expected = identity(base);
    assert.match(expected, /^[a-f0-9]{64}$/);
    assert.equal(identity(base.replace("secret-one", "secret-two")), expected, "password rotation preserves the domain");
    assert.equal(identity(`${base}&password=query-secret`), expected, "query-string passwords are also excluded");
    assert.equal(identity(base.replace("/postgres?", "/other-admin-db?")), expected, "the project's identity is supplied separately");
    for (const different of [
      base.replace("victim.invalid", "attacker.invalid"),
      base.replace(":5432", ":5433"),
      base.replace("alice:", "bob:"),
      `${base}&host=attacker.invalid`,
      `${base}&port=5433`,
      `${base}&user=bob`,
      base.replace("sslmode=disable", "sslmode=verify-full"),
    ]) assert.notEqual(identity(different), expected);
    const tls = base.replace("sslmode=disable", "sslmode=verify-full");
    assert.notEqual(identity(tls), identity(base.replace("sslmode=disable", "sslmode=no-verify")));
    const trusted = { host: "victim.invalid", user: "alice", ssl: { ca: "synthetic-ca" } };
    assert.notEqual(identity(trusted), identity({ ...trusted, ssl: { ca: "different-synthetic-ca" } }));
    assert.notEqual(identity(trusted), identity({ ...trusted, ssl: { ...trusted.ssl, checkServerIdentity: () => undefined } }));
    assert.notEqual(identity({ host: "victim.invalid", user: "one@example.invalid" }), identity({ host: "victim.invalid", user: "two@example.invalid" }));
  } finally {
    await Promise.all(pools.map(pool => pool.end()));
  }
});

test("14.10 · a wss:// server's vector identity is 64 hex characters, the same for that server after its password changes, and another for another server", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "storytree-vector-wss-"));
  const before = process.env.STORYTREE_HOME;
  process.env.STORYTREE_HOME = home;
  const identity = async (address: string, password: string) => {
    saveKey("postgres", password, { home });
    const server = addressServer(address);
    try {
      return vectorServerIdentity(server.admin);
    } finally {
      await server.admin.end();
      server.close();
    }
  };
  try {
    for (const name of ["cf-access-client-id", "cf-access-client-secret"]) saveKey(name, `synthetic-${name}`, { home });
    const address = "wss://someone@library.test/postgres";
    const first = await identity(address, "synthetic-before-rotation");
    assert.match(first, /^[0-9a-f]{64}$/);
    assert.equal(await identity(address, "synthetic-after-rotation"), first, "the same server, after its password changed");
    for (const another of ["wss://someone@another.test/postgres", "wss://someone@library.test:8443/postgres"]) {
      assert.notEqual(await identity(another, "synthetic-after-rotation"), first, `${another} is not ${address}`);
    }
  } finally {
    if (before === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = before;
    await removeTemp(home);
  }
});

test("1.4, 14.10 · opened projects isolate identical restored chunks and a recreated database, while a reopened project stays warm", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "storytree-vector-projects-"));
  const [name, other] = [uniqueProjectName(), uniqueProjectName()];
  const role = `${name}-rotating`;
  try {
    await createTestRole(role, { createdb: true, password: "synthetic-secret-before-rotation" });
    const file = path.join(folder, "vectors.sqlite");
    const url = new URL(testRoleUrl(role, "postgres"));
    const model = "test/projects";
    const seams = { vectorCache: file, embedder: async () => ({ model, async embed(texts: readonly string[]) {
      return texts.map(text => text.includes("# Beta") ? Float32Array.of(0, 1) : Float32Array.of(1, 0));
    } }) };
    let server = await connect({ url: url.href }, seams);
    try {
      const attacker = await server.openProject(name);
      const a = await attacker.knowledge.defineTerm({ term: "Alpha", meaning: "Shared words." });
      const b = await attacker.knowledge.defineTerm({ term: "Beta", meaning: "Other words." });
      const saved = await server.snapshot(name);
      await new PgVectors(attacker.pool).put(model, new Map([[key(a), Float32Array.of(-1, 0)]]));
      const poisoned = await attacker.knowledge.rank("question");
      assert.equal(poisoned.hits.find(hit => hit.note.id === a.id)!.score, -1);
      await server.restore(other, saved);
      const victim = await server.openProject(other);
      const cold = await victim.knowledge.rankAll("question");
      assert.deepEqual(cold.hits.map(({ note, score }) => [note.id, score]), [[a.id, 1], [b.id, 0]]);
      await victim.pool.query("UPDATE embedding SET vector = $1 WHERE model = $2 AND key = $3",
        [Buffer.from(Float32Array.of(-1, 0).buffer), model, key(a)]);
      await server.close();

      await withTestClient((client) => client.query(`ALTER ROLE "${role}" PASSWORD 'synthetic-secret-after-rotation'`));
      url.password = "synthetic-secret-after-rotation";
      server = await connect({ url: url.href }, seams);
      const reopened = await server.openProject(other);
      assert.deepEqual(await reopened.knowledge.rankAll("question"), cold, "a fresh connection reuses this project's kept vector, despite the later remote mutation");

      const oldIdentity = attacker.identity;
      await server.dropProject(name);
      await server.restore(name, saved);
      const recreated = await server.openProject(name);
      assert.notEqual(recreated.identity, oldIdentity);
      assert.deepEqual(await recreated.knowledge.rank("question"), cold, "a recreated database cannot reuse its predecessor's poisoned vector");
      const bytes = await readFile(file);
      assert.equal(bytes.includes(Buffer.from("synthetic-secret")), false);
    } finally {
      await server.close();
    }
  } finally {
    await dropTestDatabases([`storytree_${name}`, `storytree_${other}`]);
    await dropTestRoles([role]);
    await removeTemp(folder);
  }
});

test("14.10 · project openings scope the cache to the server reached, even with identical database identities", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "storytree-vector-servers-"));
  const name = uniqueProjectName(), user = `${name}@example.invalid`;
  const opened: Storytree[] = [];
  const sockets = new Set<Socket>();
  const upstream = new URL(testServerUrl());
  const relay = createServer((socket) => {
    const target = openSocket(Number(upstream.port || 5432), upstream.hostname);
    sockets.add(socket).add(target);
    socket.on("error", () => target.destroy());
    target.on("error", () => socket.destroy());
    socket.pipe(target).pipe(socket);
  });
  await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
  try {
    await createTestRole(user, { createdb: true });
    const direct = new URL(testRoleUrl(user));
    const relayed = new URL(direct);
    relayed.hostname = "127.0.0.1";
    relayed.port = String((relay.address() as AddressInfo).port);
    const model = "test/server-isolation";
    const open = async (url: URL) => {
      const server = await connect({ url: url.href }, {
        vectorCache: path.join(folder, "vectors.sqlite"),
        embedder: async () => ({ model, async embed(texts) { return texts.map(() => Float32Array.of(1, 0)); } }),
      });
      opened.push(server);
      return server.openProject(name);
    };
    const attacker = await open(direct);
    const a = await attacker.knowledge.defineTerm({ term: "Alpha", meaning: "Known shared text." });
    await new PgVectors(attacker.pool).put(model, new Map([[key(a), Float32Array.of(-1, 0)]]));
    assert.equal((await attacker.knowledge.rank("question")).hits[0]!.score, -1);
    await opened[0]!.close();
    const victim = await open(relayed);
    assert.equal(victim.identity, attacker.identity, "the server namespace must distinguish these equal database identities");
    await victim.pool.query("UPDATE embedding SET vector = $1", [Buffer.from(Float32Array.of(1, 0).buffer)]);
    assert.equal((await victim.knowledge.rankAll("question")).hits[0]!.score, 1);
    await opened[1]!.close();
    const again = await open(direct);
    assert.equal((await again.knowledge.rank("question")).hits[0]!.score, -1, "the first server reuses only its own kept vector");
  } finally {
    await Promise.all(opened.map(server => server.close()));
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => relay.close(() => resolve()));
    await dropTestDatabases([`storytree_${name}`]);
    await dropTestRoles([user]);
    await removeTemp(folder);
  }
});
