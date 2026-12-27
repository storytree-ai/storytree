import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { setLibrary } from "@storytree/project-and-caller";
import { ConnectionError, type ConnectOptions, type Storytree } from "@storytree/library";

import { openAppLibrary } from "./open-where-set.js";

const address = "postgres://me@db.example.com:5432/postgres?sslmode=require";
const connected = { close: async () => {} } as unknown as Storytree;

function withHome(body: (home: string) => Promise<void>): () => Promise<void> {
  return async () => {
    const home = mkdtempSync(path.join(tmpdir(), "storytree-app-library-"));
    try {
      await body(home);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  };
}

test("1.9 with the library set to a Postgres address, the app starts no local Postgres and connects to the address", withHome(async (home) => {
  setLibrary(["postgres", address], home);
  let started = 0;
  const asked: ConnectOptions[] = [];
  const opened = await openAppLibrary({
    home,
    startLocal: async () => { started += 1; return { url: "postgres://postgres@127.0.0.1:1/postgres", stop: async () => {} }; },
    connect: async (options) => { asked.push(options); return connected; },
    stopped: () => false,
  });
  assert.equal(started, 0);
  assert.deepEqual([...asked], [{ address }]);
  assert.equal(opened.storytree, connected);
  assert.equal(opened.postgres, undefined);

  setLibrary(["local"], home);
  const local = await openAppLibrary({
    home,
    startLocal: async () => { started += 1; return { url: "postgres://postgres:s3cret-pass@127.0.0.1:1/postgres", stop: async () => {} }; },
    connect: async (options) => { asked.push(options); return connected; },
    stopped: () => false,
  });
  assert.equal(started, 1);
  assert.deepEqual(asked.at(-1), { url: "postgres://postgres:s3cret-pass@127.0.0.1:1/postgres" } satisfies ConnectOptions);
  assert.ok(local.postgres !== undefined);
  assert.equal(local.where, "postgres://postgres@127.0.0.1:1/postgres");
}));

test("1.10 an unreachable Postgres-address library is said in the refusal's own words, and the local library is never opened instead", withHome(async (home) => {
  setLibrary(["postgres", address], home);
  const refusal = new ConnectionError("unreachable", "Storytree could not reach db.example.com:5432. Check that the server is running and this network can reach it, then try again.");
  let started = 0;
  await assert.rejects(
    openAppLibrary({
      home,
      startLocal: async () => { started += 1; return { url: "postgres://postgres@127.0.0.1:1/postgres", stop: async () => {} }; },
      connect: async () => { throw refusal; },
      stopped: () => false,
    }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.ok(error.message.includes(address), error.message);
      assert.ok(error.message.includes(refusal.message), error.message);
      return true;
    },
  );
  assert.equal(started, 0);
}));

test("1.51 · a library that opens after the app has begun to stop is closed again, with the Postgres started for it, and is not handed on", withHome(async (home) => {
  const later = () => new Promise<void>((resolve) => setImmediate(resolve));
  const openStopping = async (during: "postgres start" | "connect") => {
    let stopped = false;
    const done: string[] = [];
    const library = { close: async () => { await later(); done.push("library closed"); } } as unknown as Storytree;
    await assert.rejects(
      openAppLibrary({
        home,
        startLocal: async () => {
          done.push("postgres started");
          if (during === "postgres start") stopped = true;
          return { url: "postgres://postgres@127.0.0.1:1/postgres", stop: async () => { await later(); done.push("postgres stopped"); } };
        },
        connect: async () => {
          done.push("connected");
          if (during === "connect") stopped = true;
          return library;
        },
        stopped: () => stopped,
      }),
      { message: "The app is stopping, so its library is not opened." },
      `a stop during the ${during} still handed the library on`,
    );
    return done;
  };

  setLibrary(["local"], home);
  assert.deepEqual(await openStopping("postgres start"), ["postgres started", "postgres stopped"]);
  assert.deepEqual(await openStopping("connect"), ["postgres started", "connected", "library closed", "postgres stopped"]);

  setLibrary(["postgres", address], home);
  assert.deepEqual(await openStopping("connect"), ["connected", "library closed"]);
}));
