import assert from "node:assert/strict";
import { test } from "node:test";

import { appShutdown } from "./stopping.js";

function parts(failing: readonly string[] = []) {
  const calls: string[] = [];
  const errors: string[] = [];
  const step = (name: string) => async () => {
    calls.push(name);
    if (failing.includes(name)) throw new Error(`${name} broke`);
  };
  const held: {
    backups?: { stop(): void };
    journey?: { finish(): Promise<void> };
    reads?: { close(): Promise<void> };
    library?: { close(): Promise<void> };
    postgres?: { stop(): Promise<void> } | Promise<{ stop(): Promise<void> }>;
  } = {
    backups: { stop: () => { calls.push("backups"); } },
    journey: { finish: step("journey") },
    reads: { close: step("reads") },
    library: { close: step("library") },
    postgres: { stop: step("postgres") },
  };
  const shutdown = appShutdown({
    backups: { held: () => held.backups },
    journey: { held: () => held.journey },
    reads: { held: () => held.reads, letGo: () => { delete held.reads; } },
    library: { held: () => held.library, letGo: () => { delete held.library; } },
    postgres: { held: () => held.postgres, letGo: () => { delete held.postgres; } },
    error: (line) => errors.push(line),
  });
  return { calls, errors, held, shutdown };
}

test("1.43 quitting stops the journey, then the page reads, then the library, then Postgres, once however often it is asked, and lets each go", async () => {
  const { calls, held, shutdown } = parts();
  assert.equal(shutdown.stopping(), false);
  const first = shutdown.shutdown();
  assert.equal(shutdown.stopping(), true, "a shutdown has begun as soon as it is asked for");
  const second = shutdown.shutdown();
  await Promise.all([first, second]);
  assert.deepEqual(calls.filter((call) => call !== "backups"), ["journey", "reads", "library", "postgres"], "the parts stop once, in order");
  assert.equal(calls.filter((call) => call === "backups").length, 2, "the backups are told to stop each time");
  assert.deepEqual(Object.keys(held), ["backups", "journey"], "the reads, the library and Postgres are let go once stopped");
});

test("1.43 a part that fails to stop is said, and the next stops all the same", async () => {
  const { calls, errors, shutdown } = parts(["reads", "library", "postgres"]);
  await shutdown.shutdown();
  assert.deepEqual(calls, ["backups", "journey", "reads", "library", "postgres"]);
  assert.deepEqual(errors, ["closing the projects: reads broke", "closing the library: library broke", "stopping Postgres: postgres broke"]);
});

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

function quitWhilePostgresStarts() {
  const app = parts();
  delete app.held.backups;
  delete app.held.reads;
  delete app.held.library;
  let started!: (postgres: { stop(): Promise<void> }) => void;
  let refused!: (error: Error) => void;
  const starting = new Promise<{ stop(): Promise<void> }>((resolve, reject) => {
    started = resolve;
    refused = reject;
  });
  starting.catch(() => {});
  app.held.postgres = starting;
  return { ...app, started, refused };
}

test("1.51 · a quit while Postgres is still starting waits for it, then stops it, once, however often the quit is asked", async () => {
  const { calls, errors, held, shutdown, started } = quitWhilePostgresStarts();
  let ended = false;
  const first = shutdown.shutdown();
  const second = shutdown.shutdown();
  void first.finally(() => { ended = true; }).catch(() => {});
  await turn();
  assert.equal(ended, false, "the shutdown ended while Postgres was still starting");
  assert.deepEqual(calls, ["journey"]);
  started({ stop: async () => { await turn(); calls.push("postgres"); } });
  await Promise.all([first, second]);
  assert.deepEqual(calls, ["journey", "postgres"], "Postgres is stopped, once, before the shutdown ends");
  assert.deepEqual(errors, []);
  assert.deepEqual(Object.keys(held), ["journey"], "Postgres is let go once stopped");
});

test("1.51 · a quit while Postgres is still starting ends without an error when that start fails, having nothing to stop", async () => {
  const { calls, errors, shutdown, refused } = quitWhilePostgresStarts();
  let ended = false;
  const done = shutdown.shutdown();
  void done.finally(() => { ended = true; }).catch(() => {});
  await turn();
  assert.equal(ended, false, "the shutdown ended while Postgres was still starting");
  refused(new Error("pg_ctl start failed"));
  await assert.doesNotReject(done);
  assert.deepEqual(calls, ["journey"]);
  assert.deepEqual(errors, []);
});
