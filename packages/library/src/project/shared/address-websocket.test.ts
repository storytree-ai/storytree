import assert from "node:assert/strict";
import dns from "node:dns";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingHttpHeaders } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect as dial, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import { saveKey } from "@storytree/keys";
import { WebSocketServer } from "ws";

import { createTestRole, dropTestDatabases, dropTestRoles, testRoleUrl, testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { addressServer, connectionString } from "./address.js";
import { ConnectionError } from "./connection-error.js";
import { vectorServerIdentity } from "../../knowledge/index.js";
import { proxyFor } from "./websocket.js";

const TLS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "testing", "tls");
const CA = readFileSync(path.join(TLS, "trusted-ca.crt"), "utf8");
const [TOKEN_ID, TOKEN_SECRET] = ["synthetic-id.access", "synthetic-access-secret"];

interface Upgrade {
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
}

async function gate(backend: { host: string; port: number }, refusal?: number): Promise<{ port: number; upgrades: Upgrade[]; close: () => Promise<void> }> {
  const upgrades: Upgrade[] = [];
  const sockets = new Set<Socket>();
  const server = createHttpsServer({ cert: readFileSync(path.join(TLS, "library.crt")), key: readFileSync(path.join(TLS, "library.key")) }, (_request, response) => {
    response.writeHead(426).end();
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on("connection", (socket: Socket) => { sockets.add(socket); socket.on("error", () => {}); });
  server.on("upgrade", (request, socket: Socket, head) => {
    upgrades.push({ url: request.url ?? "", headers: request.headers });
    if (refusal !== undefined) {
      socket.end(`HTTP/1.1 ${refusal} Refused\r\ncontent-length: 0\r\n\r\n`);
      return;
    }
    if (request.headers["cf-access-client-id"] !== TOKEN_ID || request.headers["cf-access-client-secret"] !== TOKEN_SECRET) {
      socket.end("HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n");
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      const pg = dial(backend.port, backend.host);
      pg.on("error", () => ws.terminate());
      ws.on("error", () => pg.destroy());
      pg.on("data", (data) => ws.send(data));
      pg.on("close", () => ws.close());
      ws.on("message", (data) => pg.write(data as Buffer));
      ws.on("close", () => pg.destroy());
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as { port: number }).port,
    upgrades,
    close: () => new Promise((resolve) => { for (const socket of sockets) socket.destroy(); wss.close(); server.close(() => resolve()); }),
  };
}

async function proxy(allow = ["library.test"], refusal = 403): Promise<{ url: string; connects: string[]; close: () => Promise<void> }> {
  const connects: string[] = [];
  const sockets = new Set<Socket>();
  const server = createHttpServer((_request, response) => response.writeHead(405).end());
  server.on("connection", (socket: Socket) => { sockets.add(socket); socket.on("error", () => {}); });
  server.on("connect", (request, socket: Socket, head) => {
    connects.push(request.url ?? "");
    const [host, port] = (request.url ?? "").split(":");
    if (!allow.includes(host!)) {
      socket.end(`HTTP/1.1 ${refusal} Refused\r\ncontent-length: 0\r\n\r\n`);
      return;
    }
    const upstream = dial(Number(port), "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    sockets.add(upstream);
    upstream.on("error", () => socket.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    connects,
    close: () => new Promise((resolve) => { for (const socket of sockets) socket.destroy(); server.close(() => resolve()); }),
  };
}

function home(): string {
  const made = mkdtempSync(path.join(tmpdir(), "storytree-wss-"));
  process.env.STORYTREE_HOME = made;
  for (const name of ["PGPASSWORD", "CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET", "HTTPS_PROXY", "https_proxy", "NO_PROXY", "no_proxy"]) delete process.env[name];
  return made;
}

function saveToken(keys: string): void {
  saveKey("cf-access-client-id", TOKEN_ID, { home: keys });
  saveKey("cf-access-client-secret", TOKEN_SECRET, { home: keys });
}

function testServer(): { host: string; port: number } {
  const url = new URL(testServerUrl());
  return { host: url.hostname.replace(/^\[(.*)\]$/, "$1"), port: Number(url.port || 5432) };
}

test("28.24 a wss:// address is reached through HTTPS_PROXY and the gate with the Access token, at wsproxy's /v1 for 127.0.0.1:5432, signing in by SCRAM with the postgres key", async () => {
  const run = uniqueProjectName();
  const [role, project, keys] = [`${run}-wss`, `storytree_${run}-wss`, home()];
  const [front, agent] = [await gate(testServer()), await proxy()];
  const server = { current: undefined as ReturnType<typeof addressServer> | undefined };
  try {
    await createTestRole(role, { createdb: true });
    saveKey("postgres", new URL(testRoleUrl(role)).password, { home: keys });
    saveToken(keys);
    process.env.HTTPS_PROXY = agent.url;
    server.current = addressServer(`wss://${role}@library.test:${front.port}/postgres`, 30_000, {}, undefined, CA);
    const { admin } = server.current;
    assert.deepEqual((await admin.query<{ who: string }>("SELECT current_user AS who")).rows[0], { who: role });
    await admin.query(`CREATE DATABASE "${project}"`);
    const own = server.current.pool(project);
    assert.deepEqual((await own.query<{ db: string }>("SELECT current_database() AS db")).rows[0], { db: project });
    await own.end();
    assert.match(vectorServerIdentity(admin), /^[0-9a-f]{64}$/);

    assert.ok(agent.connects.length > 0 && agent.connects.every((target) => target === `library.test:${front.port}`), agent.connects.join());
    assert.ok(front.upgrades.length > 0);
    for (const upgrade of front.upgrades) {
      assert.equal(upgrade.url, "/v1?address=127.0.0.1:5432");
      assert.equal(upgrade.headers["cf-access-client-id"], TOKEN_ID);
      assert.equal(upgrade.headers["cf-access-client-secret"], TOKEN_SECRET);
    }
  } finally {
    await server.current?.admin.end().catch(() => {});
    await Promise.all([front.close(), agent.close()]);
    await dropTestDatabases([project]);
    await dropTestRoles([role]);
    await removeTemp(keys);
  }
});

test("28.24 a wss:// address with no Access token is refused before anything is dialled, naming the variable to set and no secret", async () => {
  const keys = home();
  try {
    saveKey("postgres", "synthetic-password", { home: keys });
    process.env.CF_ACCESS_CLIENT_SECRET = TOKEN_SECRET;
    assert.throws(() => addressServer("wss://someone@library.test/postgres"), (error: unknown) => {
      assert.ok(error instanceof ConnectionError, String(error));
      assert.equal(error.problem, "access");
      assert.match(error.message, /CF_ACCESS_CLIENT_ID/);
      assert.match(error.message, /storytree auth set cf-access-client-id/);
      assert.ok(!error.message.includes(TOKEN_SECRET) && !error.message.includes("synthetic-password"), error.message);
      return true;
    });
  } finally {
    delete process.env.CF_ACCESS_CLIENT_SECRET;
    await removeTemp(keys);
  }
});

test("28.24 a wss:// address that sets sslmode or sslrootcert is refused, and has no connection string for psql", async () => {
  const keys = home();
  try {
    saveKey("postgres", "synthetic-password", { home: keys });
    saveToken(keys);
    for (const query of ["?sslmode=verify-full", "?sslrootcert=/tmp/library.crt"]) {
      assert.throws(() => addressServer(`wss://someone@library.test/postgres${query}`), (error: unknown) =>
        error instanceof ConnectionError && error.problem === "config" && /wss:\/\//.test(error.message) && /TLS/.test(error.message));
    }
    assert.throws(() => connectionString({ address: "wss://someone@library.test/postgres" }), (error: unknown) =>
      error instanceof ConnectionError && error.problem === "config" && /WebSocket/.test(error.message));
  } finally {
    await removeTemp(keys);
  }
});

test("28.24 an upgrade the agent proxy refuses and one the gate refuses each say which hop refused it, never showing a secret", async () => {
  const keys = home();
  const front = await gate(testServer());
  const agents = [await proxy([]), await proxy()];
  const opened: ReturnType<typeof addressServer>[] = [];
  try {
    saveKey("postgres", "synthetic-password", { home: keys });
    saveKey("cf-access-client-id", TOKEN_ID, { home: keys });
    saveKey("cf-access-client-secret", "not-the-access-secret", { home: keys });
    const address = `wss://someone@library.test:${front.port}/postgres`;

    process.env.HTTPS_PROXY = agents[0]!.url;
    opened.push(addressServer(address, 5_000, {}, undefined, CA));
    await assert.rejects(opened[0]!.admin.query("SELECT 1"), (error: unknown) => {
      const explained = opened[0]!.explain(error);
      assert.ok(explained instanceof ConnectionError, String(error));
      assert.equal(explained.problem, "unreachable");
      assert.match(explained.message, /HTTPS_PROXY/);
      assert.match(explained.message, /library\.test/);
      assert.ok(!explained.message.includes("not-the-access-secret"), explained.message);
      return true;
    });
    assert.equal(front.upgrades.length, 0);

    process.env.HTTPS_PROXY = agents[1]!.url;
    opened.push(addressServer(address, 5_000, {}, undefined, CA));
    await assert.rejects(opened[1]!.admin.query("SELECT 1"), (error: unknown) => {
      const explained = opened[1]!.explain(error);
      assert.ok(explained instanceof ConnectionError, String(error));
      assert.equal(explained.problem, "access");
      assert.match(explained.message, /Access/);
      assert.match(explained.message, /CF_ACCESS_CLIENT_ID/);
      assert.ok(!explained.message.includes("not-the-access-secret"), explained.message);
      return true;
    });
  } finally {
    await Promise.allSettled(opened.map((server) => server.admin.end()));
    await Promise.all([front.close(), ...agents.map((agent) => agent.close())]);
    await removeTemp(keys);
  }
});

test("28.24 a proxy that answers CONNECT with 502 or 503 is reported as the proxy's refusal naming HTTPS_PROXY, not the library's host being down", async () => {
  const keys = home();
  const front = await gate(testServer());
  try {
    saveKey("postgres", "synthetic-password", { home: keys });
    saveToken(keys);
    for (const status of [502, 503]) {
      const agent = await proxy([], status);
      process.env.HTTPS_PROXY = agent.url;
      const server = addressServer(`wss://someone@library.test:${front.port}/postgres`, 5_000, {}, undefined, CA);
      try {
        await assert.rejects(server.admin.query("SELECT 1"), (error: unknown) => {
          const explained = server.explain(error);
          assert.ok(explained instanceof ConnectionError, String(error));
          assert.equal(explained.problem, "unreachable", explained.message);
          assert.ok(explained.message.startsWith(`The proxy this computer's HTTPS_PROXY names refused to connect to library.test:${front.port} (HTTP ${status}):`), explained.message);
          assert.doesNotMatch(explained.message, /\bdown\b|tunnel|synthetic-/, explained.message);
          return true;
        });
        assert.deepEqual(agent.connects, [`library.test:${front.port}`]);
      } finally {
        await server.admin.end().catch(() => {});
        await agent.close();
      }
    }
    assert.equal(front.upgrades.length, 0);
  } finally {
    await front.close();
    await removeTemp(keys);
  }
});

test("28.24 an upgrade the gate answers 401 is an access refusal giving the status and naming the token's variables, never showing a secret", async () => {
  const keys = home();
  const [front, agent] = [await gate(testServer(), 401), await proxy()];
  let server: ReturnType<typeof addressServer> | undefined;
  try {
    saveKey("postgres", "synthetic-password", { home: keys });
    saveToken(keys);
    process.env.HTTPS_PROXY = agent.url;
    server = addressServer(`wss://someone@library.test:${front.port}/postgres`, 5_000, {}, undefined, CA);
    await assert.rejects(server.admin.query("SELECT 1"), (error: unknown) => {
      const explained = server!.explain(error);
      assert.ok(explained instanceof ConnectionError, String(error));
      assert.equal(explained.problem, "access", explained.message);
      assert.ok(explained.message.startsWith(`library.test:${front.port} refused the connection (HTTP 401): Cloudflare Access did not let it through.`), explained.message);
      assert.match(explained.message, /CF_ACCESS_CLIENT_ID/, explained.message);
      assert.match(explained.message, /CF_ACCESS_CLIENT_SECRET/, explained.message);
      assert.doesNotMatch(explained.message, /synthetic-/, explained.message);
      return true;
    });
    assert.ok(front.upgrades.length > 0, "the gate was never asked");
  } finally {
    await server?.admin.end().catch(() => {});
    await Promise.all([front.close(), agent.close()]);
    await removeTemp(keys);
  }
});

function resolveLibraryHere(t: TestContext): void {
  const lookup = dns.lookup;
  t.mock.method(dns, "lookup", ((hostname: string, options: dns.LookupOptions, done: (...answer: unknown[]) => void) => {
    if (hostname !== "library.test") return lookup(hostname, options, done);
    if (options.all) done(null, [{ address: "127.0.0.1", family: 4 }]);
    else done(null, "127.0.0.1", 4);
  }) as typeof dns.lookup);
}

test("28.24 an upgrade answered 500, 502 or 530, through the agent proxy or direct, says the library's host is down or cannot be reached and to try again, never mentioning the token", async (t) => {
  resolveLibraryHere(t);
  const keys = home();
  const agent = await proxy();
  try {
    saveKey("postgres", "synthetic-password", { home: keys });
    saveToken(keys);
    for (const status of [500, 502, 530]) {
      const front = await gate(testServer(), status);
      try {
        for (const via of [agent.url, undefined]) {
          const how = `HTTP ${status} ${via === undefined ? "direct" : "through the proxy"}`;
          if (via === undefined) delete process.env.HTTPS_PROXY;
          else process.env.HTTPS_PROXY = via;
          const [upgrades, connects] = [front.upgrades.length, agent.connects.length];
          const server = addressServer(`wss://someone@library.test:${front.port}/postgres`, 5_000, {}, undefined, CA);
          try {
            await assert.rejects(server.admin.query("SELECT 1"), (error: unknown) => {
              const explained = server.explain(error);
              assert.ok(explained instanceof ConnectionError, `${how}: ${String(error)}`);
              const said = `${how}: ${explained.message}`;
              assert.equal(explained.problem, "unreachable", said);
              assert.match(explained.message, new RegExp(`HTTP ${status}\\b`), said);
              assert.match(explained.message, /library\.test/, said);
              assert.match(explained.message, /\bdown\b/, said);
              assert.match(explained.message, /cannot be reached/, said);
              assert.match(explained.message, /tunnel/, said);
              assert.match(explained.message, /try again/, said);
              assert.doesNotMatch(explained.message, /token|CF_ACCESS|cf-access|HTTPS_PROXY/i, said);
              assert.doesNotMatch(explained.message, /\bAccess\b|synthetic-/, said);
              return true;
            });
          } finally {
            await server.admin.end().catch(() => {});
          }
          assert.ok(front.upgrades.length > upgrades, `${how}: the gate was never asked`);
          assert.equal(agent.connects.length > connects, via !== undefined, `${how}: the proxy saw ${agent.connects.length - connects} connections`);
        }
      } finally {
        await front.close();
      }
    }
  } finally {
    delete process.env.HTTPS_PROXY;
    await agent.close();
    await removeTemp(keys);
  }
});

test("28.24 a wss:// library that asks for the password in plain text is refused before the password is sent", async () => {
  const keys = home();
  const received: Buffer[] = [];
  const sockets = new Set<Socket>();
  let hungUp: () => void;
  const closed = new Promise<void>((resolve) => { hungUp = resolve; });
  const asker: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => hungUp());
    socket.on("error", () => {});
    socket.on("data", (data) => received.push(data));
    socket.once("data", () => socket.write(Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 3])));
  });
  await new Promise<void>((resolve) => asker.listen(0, "127.0.0.1", resolve));
  const front = await gate({ host: "127.0.0.1", port: (asker.address() as { port: number }).port });
  const agent = await proxy();
  let server: ReturnType<typeof addressServer> | undefined;
  try {
    saveKey("postgres", "synthetic-wss-password", { home: keys });
    saveToken(keys);
    process.env.HTTPS_PROXY = agent.url;
    server = addressServer(`wss://someone@library.test:${front.port}/postgres`, 5_000, {}, undefined, CA);
    await assert.rejects(server.admin.query("SELECT 1"), (error: unknown) => {
      const explained = server!.explain(error);
      assert.ok(explained instanceof ConnectionError, String(error));
      assert.equal(explained.problem, "untrusted-server");
      return true;
    });
    await closed;
    assert.ok(received.length > 0, "the peer heard nothing");
    assert.ok(!Buffer.concat(received).includes("synthetic-wss-password"), "the password was sent");
  } finally {
    await server?.admin.end().catch(() => {});
    for (const socket of sockets) socket.destroy();
    await Promise.all([front.close(), agent.close(), new Promise((resolve) => asker.close(resolve))]);
    await removeTemp(keys);
  }
});

test("28.24 a wss:// address skips HTTPS_PROXY for a loopback host and for a host NO_PROXY names, in its usual forms", () => {
  const proxy = "http://proxy.example:8080";
  const via = (address: string, noProxy?: string, lower = false) =>
    proxyFor(new URL(address), { HTTPS_PROXY: lower ? undefined : proxy, https_proxy: lower ? proxy : undefined, NO_PROXY: lower ? undefined : noProxy, no_proxy: lower ? noProxy : undefined });

  assert.equal(via("wss://library.example/postgres"), proxy, "a remote host goes through the proxy");
  assert.equal(via("wss://library.example/postgres", undefined, true), proxy, "https_proxy is read too");
  assert.equal(proxyFor(new URL("wss://library.example/postgres"), {}), undefined, "no proxy set: direct");
  for (const loopback of ["127.0.0.1", "127.8.9.10", "[::1]", "localhost", "LocalHost", "localhost.", "db.localhost"]) {
    assert.equal(via(`wss://${loopback}:8443/postgres`), undefined, `${loopback} is loopback`);
  }
  assert.equal(via("wss://library.example/postgres", "library.example"), undefined, "a named host");
  assert.equal(via("wss://library.example/postgres", "other.example, library.example"), undefined, "a list, spaced");
  assert.equal(via("wss://library.example/postgres", "LIBRARY.EXAMPLE"), undefined, "any case");
  assert.equal(via("wss://box.library.example/postgres", "library.example"), undefined, "a name covers its subdomains");
  assert.equal(via("wss://box.library.example/postgres", ".library.example"), undefined, "a leading dot is a suffix");
  assert.equal(via("wss://library.example/postgres", ".library.example"), undefined, "and covers the name itself");
  assert.equal(via("wss://box.library.example/postgres", "*.library.example"), undefined, "a leading *. is a suffix");
  assert.equal(via("wss://library.example/postgres", "*"), undefined, "* names every host");
  assert.equal(via("wss://library.example:8443/postgres", "library.example:8443"), undefined, "a host with its port");
  assert.equal(via("wss://library.example/postgres", "library.example:443"), undefined, "wss's own port when none is written");
  assert.equal(via("wss://10.0.0.7/postgres", "10.0.0.7"), undefined, "an address");
  assert.equal(via("wss://[fd00::7]/postgres", "fd00::7"), undefined, "an IPv6 address, bare");
  assert.equal(via("wss://[fd00::7]/postgres", "[fd00::7]:443"), undefined, "an IPv6 address, bracketed with its port");

  assert.equal(via("wss://library.example:8443/postgres", "library.example:9443"), proxy, "another port is not named");
  assert.equal(via("wss://notlibrary.example/postgres", "library.example"), proxy, "a suffix matches at a dot only");
  assert.equal(via("wss://library.example/postgres", "other.example,,"), proxy, "an unnamed host still goes through");
  assert.equal(via("wss://library.example/postgres", ""), proxy, "an empty NO_PROXY names nothing");
});

async function listener(): Promise<{ port: number; dialled: () => number; close: () => Promise<void> }> {
  let dialled = 0;
  const sockets = new Set<Socket>();
  const server = createServer((socket) => { dialled += 1; sockets.add(socket); socket.on("error", () => {}); socket.destroy(); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as { port: number }).port,
    dialled: () => dialled,
    close: () => new Promise((resolve) => { for (const socket of sockets) socket.destroy(); server.close(() => resolve()); }),
  };
}

test("28.24 with HTTPS_PROXY set, a wss:// address on a loopback host or one NO_PROXY names is dialled directly, and a remote one still through the proxy", async () => {
  const keys = home();
  const direct = await listener();
  const agent = await proxy(["library.test", "127.0.0.1"]);
  const opened: ReturnType<typeof addressServer>[] = [];
  const reach = async (address: string) => {
    const server = addressServer(address, 1_500, {}, undefined, CA);
    opened.push(server);
    await assert.rejects(server.admin.query("SELECT 1"));
  };
  try {
    saveKey("postgres", "synthetic-password", { home: keys });
    saveToken(keys);
    process.env.HTTPS_PROXY = agent.url;

    await reach(`wss://someone@127.0.0.1:${direct.port}/postgres`);
    assert.deepEqual(agent.connects, [], "loopback went through the proxy");
    assert.ok(direct.dialled() >= 1, `the loopback listener was dialled ${direct.dialled()} times`);

    process.env.NO_PROXY = "elsewhere.test, .test";
    await reach(`wss://someone@library.test:${direct.port}/postgres`);
    assert.deepEqual(agent.connects, [], "a host NO_PROXY names went through the proxy");

    process.env.NO_PROXY = "elsewhere.test";
    await reach(`wss://someone@library.test:${direct.port}/postgres`);
    assert.ok(agent.connects.length > 0 && agent.connects.every((target) => target === `library.test:${direct.port}`), agent.connects.join());
  } finally {
    await Promise.allSettled(opened.map((server) => server.admin.end()));
    await Promise.all([direct.close(), agent.close()]);
    await removeTemp(keys);
  }
});
