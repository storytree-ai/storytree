import assert from "node:assert/strict";
import { createServer, connect as openSocket, type AddressInfo, type Socket } from "node:net";
import { mock, test } from "node:test";

import { waitUntil } from "@storytree/test-waits";

import { dropTestDatabases, testServerUrl, uniqueProjectName, withTestClient } from "../testing/pg.js";
import { ConnectionError, type ConnectionProblem } from "./connection-error.js";
import { localServer } from "./server.js";

test("2.14 · a stalled local handshake is refused at ten seconds by default, or at the deadline the caller gives, on both admin and project pools, saying the computer may be busy, and the next call recovers", async () => {
  await refusedAtDeadline({}, 10_000);
  await refusedAtDeadline({ connectTimeoutMs: 4_000 }, 4_000);
});

test("2.15 · a local url naming a connect_timeout longer than the given deadline is given it, as a test run's throwaway server is; one naming a shorter one keeps the given deadline", async () => {
  await refusedAtDeadline({ connectTimeout: "12" }, 12_000);
  await refusedAtDeadline({ connectTimeout: "5" }, 10_000);
});

const realSetTimeout = setTimeout;
const networkClock = { now: () => performance.now(), sleep: (ms: number) => new Promise<void>((resolve) => realSetTimeout(resolve, ms)) };

async function refusedAtDeadline(
  { connectTimeout, connectTimeoutMs }: { readonly connectTimeout?: string; readonly connectTimeoutMs?: number },
  deadlineMs: number,
): Promise<void> {
  const upstream = new URL(testServerUrl());
  upstream.searchParams.delete("connect_timeout");
  const held = new Set<Socket>();
  let stalled = true;
  let stalls = 0;
  const silent = createServer((socket) => {
    held.add(socket);
    socket.on("error", () => {});
    if (stalled) {
      stalls++;
      socket.resume();
    } else {
      const target = openSocket(Number(upstream.port), upstream.hostname);
      held.add(target);
      target.on("error", () => socket.destroy());
      socket.on("close", () => target.destroy());
      socket.pipe(target).pipe(socket);
    }
  });
  await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
  const url = new URL(upstream);
  url.port = String((silent.address() as AddressInfo).port);
  if (connectTimeout !== undefined) url.searchParams.set("connect_timeout", connectTimeout);
  const name = uniqueProjectName();
  await withTestClient((client) => client.query(`CREATE DATABASE "${name}"`));
  const server = localServer(new URL(url.href), connectTimeoutMs);
  const project = server.pool(name);
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    for (const [which, pool, database] of [["admin", server.admin, upstream.pathname.slice(1)], ["project", project, name]] as const) {
      const asked = () => pool.query<{ db: string }>("SELECT current_database() AS db");
      stalled = true;
      const before = stalls;
      let outcome: unknown = "waiting";
      const opening = asked().then(
        () => {
          outcome = "opened";
        },
        (error: unknown) => {
          outcome = server.explain(error);
        },
      );
      await waitUntil(() => stalls > before, 5_000, `the ${which} handshake to reach the silent server`, { clock: networkClock });
      mock.timers.tick(deadlineMs - 1);
      await turns(20);
      assert.equal(outcome, "waiting", `${which}: still waiting just short of ${deadlineMs / 1000} seconds`);
      mock.timers.tick(1);
      await waitUntil(() => outcome !== "waiting", 5_000, `the ${which} handshake to be refused at ${deadlineMs / 1000} seconds`, { clock: networkClock });
      await opening;
      assert.equal(
        refusal(outcome, "timeout").message,
        `storytree isn't reachable: its database took longer than ${deadlineMs / 1000} seconds to answer, and this computer may be busy. ` +
          "Check that the storytree app is responding, then try again.",
        which,
      );
      stalled = false;
      assert.deepEqual((await asked()).rows, [{ db: database }], `${which}: the next call recovers`);
    }
  } finally {
    mock.timers.reset();
    for (const socket of held) socket.destroy();
    await Promise.allSettled([project.end(), server.admin.end()]);
    server.close();
    await new Promise<void>((resolve) => silent.close(() => resolve()));
    await dropTestDatabases([name]);
  }
}

function refusal(error: unknown, problem: ConnectionProblem): ConnectionError {
  assert.ok(error instanceof ConnectionError, `a ConnectionError, not ${String(error)}`);
  assert.equal(error.problem, problem, error.message);
  return error;
}

async function turns(count: number): Promise<void> {
  for (let turn = 0; turn < count; turn++) await new Promise((resolve) => setImmediate(resolve));
}
