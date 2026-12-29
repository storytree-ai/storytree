import assert from "node:assert/strict";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";

import { start } from "./index.js";
import { freePort, freshCluster, occupy, query, removeRoot, root, serverRunning, started, stopped } from "./testing/cluster.js";

beforeEach(() => nextTurn());

after(() => removeRoot());

const refusedPort = 1;
const noRefusedPort = await whyNoRefusedPort();

test("2.16 · a server start that fails is refused with one line naming pg_ctl's exit code and both log paths, and its cause carries the end of what that start added to each log and no line from before it", async () => {
  const dataDir = await freshCluster("why-port");
  const serverLog = path.join(root, "why-port-server", "postgres.log");
  const toolLog = path.join(root, "why-port-tools", "tools.log");
  mkdirSync(path.dirname(serverLog));
  mkdirSync(path.dirname(toolLog));
  writeFileSync(serverLog, "LOG:  données écrites à l'arrêt, ÉÉÉÉÉÉÉÉÉÉ EARLIER-SERVER-LINE\n".repeat(2_000));
  writeFileSync(toolLog, "pg_ctl: données écrites à l'arrêt, ÉÉÉÉÉÉÉÉÉÉ EARLIER-TOOLS-LINE\n".repeat(2_000));
  const taken = await holdPort();
  try {
    const error = await refusal({ dataDir, port: taken.port, serverLog, toolLog });
    assert.equal(error.message, `pg_ctl start failed with exit code 1; see ${serverLog} and ${toolLog}`);
    const logs = logEnds(error);
    assert.ok(logs.includes("could not create any TCP/IP sockets"), `the server log's reason:\n${logs}`);
    assert.ok(logs.includes("database system is shut down"), `the server log's last line:\n${logs}`);
    assert.ok(logs.includes("pg_ctl: could not start server"), `what the tools log was given:\n${logs}`);
    assert.doesNotMatch(logs, /EARLIER-SERVER-LINE/);
    assert.doesNotMatch(logs, /EARLIER-TOOLS-LINE/);
  } finally {
    await taken.release();
  }
});

test("2.16 · when a failed start added more to the server log than the error can show, its cause carries the last lines, not the first", async () => {
  const dataDir = await freshCluster("why-long");
  breakHba(dataDir, 200);

  const error = await refusal({ dataDir });
  assert.match(error.message, /exit code 1\b/);
  const logs = logEnds(error);
  assert.ok(logs.includes('invalid connection type "broken-0200"'), `the last bad line:\n${logs}`);
  assert.ok(logs.includes("database system is shut down"), `the server log's last line:\n${logs}`);
  assert.equal(logs.includes('invalid connection type "broken-0001"'), false, `the first of what was added is left out:\n${logs}`);
});

test("2.16 · a failed start whose server log cannot be read is still refused with pg_ctl's exit code and both log paths, and the owner record is cleared", async () => {
  const dataDir = await freshCluster("why-unreadable");
  const serverLog = `${dataDir}.log`;
  const taken = await holdPort();
  try {
    const free = await freePort();
    let picked = 0;
    const error = await refusal({
      dataDir,
      pickPort: async () => {
        if (++picked === 1) return taken.port;
        rmSync(serverLog, { force: true });
        mkdirSync(serverLog);
        return free;
      },
    });
    assert.match(error.message, /^pg_ctl start failed with exit code 1; see /);
    assert.ok(error.message.includes(serverLog), error.message);
    assert.ok(error.message.includes(`${dataDir}.tools.log`), error.message);
    assert.equal(picked, 2);
    assert.equal(existsSync(`${dataDir}.owner.json`), false, "the owner record is cleared");
    assert.equal(serverRunning(dataDir), false);
  } finally {
    await taken.release();
  }
});

test("2.17 · a start given no port whose picked port is taken goes ahead on another, as late as the fifth try, and the url, the handoff and the owner record all name the port it runs on", async () => {
  const dataDir = await freshCluster("picked-taken");
  const taken = await holdPort();
  try {
    const free = await freePort();
    const picks = [taken.port, taken.port, taken.port, taken.port, free];
    let picked = 0;
    const server = await started({ dataDir, pickPort: async () => picks[picked++] ?? free });
    assert.equal(server.port, free);
    assert.equal(picked, 5);
    assert.equal(new URL(server.url).port, String(free));
    assert.deepEqual(await query(server.url, "SELECT 1 AS one"), [{ one: 1 }]);
    const handoff = JSON.parse(readFileSync(path.join(`${dataDir}.auth`, "connection.json"), "utf8")) as { port: number; ownerToken: string };
    assert.equal(handoff.port, free, "the handoff names the port it runs on");
    const owner = JSON.parse(readFileSync(`${dataDir}.owner.json`, "utf8")) as { pid: number; port: number; token: string };
    assert.equal(owner.port, free, "the owner record names the port it runs on");
    assert.equal(owner.pid, process.pid);
    assert.equal(owner.token, handoff.ownerToken);
    await stopped(server);
    assert.equal(existsSync(`${dataDir}.owner.json`), false, "stop still clears the record");
  } finally {
    await taken.release();
  }
});

test("2.17 · a start given no port whose picked port the system refuses it with Permission denied goes ahead on another, and the url, the handoff and the owner record all name the port it runs on", { skip: noRefusedPort }, async () => {
  const dataDir = await freshCluster("picked-refused");
  const free = await freePort();
  let picked = 0;
  const server = await started({ dataDir, pickPort: async () => (++picked === 1 ? refusedPort : free) });
  assert.match(readFileSync(`${dataDir}.log`, "utf8"), /could not bind IPv4 address "127\.0\.0\.1": Permission denied/, "the first try was refused its port by the system");
  assert.equal(picked, 2);
  assert.equal(server.port, free);
  assert.equal(new URL(server.url).port, String(free));
  assert.deepEqual(await query(server.url, "SELECT 1 AS one"), [{ one: 1 }]);
  const handoff = JSON.parse(readFileSync(path.join(`${dataDir}.auth`, "connection.json"), "utf8")) as { port: number };
  assert.equal(handoff.port, free, "the handoff names the port it runs on");
  const owner = JSON.parse(readFileSync(`${dataDir}.owner.json`, "utf8")) as { port: number };
  assert.equal(owner.port, free, "the owner record names the port it runs on");
  await stopped(server);
});

test("2.17 · a start whose picked ports are all taken is refused with its error after five tries, and the owner record is cleared", async () => {
  const dataDir = await freshCluster("picked-all-taken");
  const taken = await holdPort();
  try {
    const free = await freePort();
    let picked = 0;
    const { message } = await refusal({ dataDir, pickPort: async () => (++picked <= 5 ? taken.port : free) });
    assert.match(message, /exit code 1\b/);
    assert.equal(picked, 5);
    assert.equal(existsSync(`${dataDir}.owner.json`), false, "the owner record is cleared");
    assert.equal(existsSync(path.join(`${dataDir}.auth`, "connection.json")), false);
    assert.equal(serverRunning(dataDir), false);
  } finally {
    await taken.release();
  }
});

test("2.17 · a picked-port start that fails for another reason is not tried again, even after a try that found its port taken, and the owner record is cleared", async () => {
  const dataDir = await freshCluster("picked-other-reason");
  const taken = await holdPort();
  try {
    const free = await freePort();
    let picked = 0;
    const { message } = await refusal({
      dataDir,
      pickPort: async () => {
        if (++picked === 1) return taken.port;
        breakHba(dataDir, 1);
        return free;
      },
    });
    assert.match(message, /exit code 1\b/);
    assert.equal(picked, 2);
    assert.match(readFileSync(`${dataDir}.log`, "utf8"), /could not load .*pg_hba\.conf/, "the second try failed on its sign-in rules");
    assert.equal(existsSync(`${dataDir}.owner.json`), false, "the owner record is cleared");
    assert.equal(serverRunning(dataDir), false);
  } finally {
    await taken.release();
  }
});

test("2.17 · a start whose server log is gone when it tries another port still goes ahead on that port", async () => {
  const dataDir = await freshCluster("picked-log-gone");
  const serverLog = path.join(root, "picked-log-gone-server", "postgres.log");
  mkdirSync(path.dirname(serverLog));
  chmodSync(path.dirname(serverLog), 0o777);
  const taken = await holdPort();
  try {
    const free = await freePort();
    let picked = 0;
    const server = await started({
      dataDir,
      serverLog,
      pickPort: async () => {
        if (++picked === 1) return taken.port;
        rmSync(serverLog);
        return free;
      },
    });
    assert.equal(picked, 2);
    assert.equal(server.port, free);
    assert.deepEqual(await query(server.url, "SELECT 1 AS one"), [{ one: 1 }]);
    await stopped(server);
  } finally {
    await taken.release();
  }
});

test("2.17 · a started server runs with lc_messages C, not the value the cluster's postgresql.conf sets", async () => {
  const dataDir = await freshCluster("messages-conf");
  appendFileSync(path.join(dataDir, "postgresql.conf"), "\nlc_messages = 'POSIX'\n");
  const server = await started({ dataDir });
  assert.deepEqual(await query(server.url, "SHOW lc_messages"), [{ lc_messages: "C" }]);
  await stopped(server);
});

test("2.17 · an asked-for port that is taken is refused, never swapped for a picked one", async () => {
  const dataDir = await freshCluster("asked-taken");
  const taken = await holdPort();
  try {
    const free = await freePort();
    let picked = 0;
    const { message } = await refusal({ dataDir, port: taken.port, pickPort: async () => (picked++, free) });
    assert.match(message, /exit code 1\b/);
    assert.equal(picked, 0);
    assert.match(readFileSync(`${dataDir}.log`, "utf8"), /could not create any TCP\/IP sockets/);
    assert.equal(existsSync(`${dataDir}.owner.json`), false);
    assert.equal(serverRunning(dataDir), false);
  } finally {
    await taken.release();
  }
});

async function refusal(options: Parameters<typeof start>[0]): Promise<Error> {
  const error: unknown = await started(options).then(
    () => assert.fail("the start was not refused"),
    (error: unknown) => error,
  );
  assert.ok(error instanceof Error, String(error));
  return error;
}

function whyNoRefusedPort(): Promise<string | false> {
  if (process.platform === "win32") return Promise.resolve("platform:posix: Windows refuses no port to an ordinary user by its number");
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", (error: NodeJS.ErrnoException) =>
      resolve(error.code === "EACCES" ? false : `privilege: binding 127.0.0.1:${refusedPort} failed with ${error.code}, not a refusal`),
    );
    server.listen(refusedPort, "127.0.0.1", () =>
      server.close(() => resolve(`privilege: this process may bind 127.0.0.1:${refusedPort}, so the system refuses it no port`)),
    );
  });
}

function logEnds(error: Error): string {
  assert.ok(error.cause instanceof Error, `the refusal has no cause holding the logs' ends: ${error.message}`);
  return error.cause.message;
}

async function holdPort(): Promise<{ port: number; release(): Promise<void> }> {
  const server = await occupy();
  return {
    port: (server.address() as { port: number }).port,
    release: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function breakHba(dataDir: string, lines: number): void {
  const broken = Array.from({ length: lines }, (_, line) => `broken-${String(line + 1).padStart(4, "0")} all all 127.0.0.1/32 scram-sha-256\n`);
  appendFileSync(path.join(dataDir, "pg_hba.conf"), broken.join(""));
}
