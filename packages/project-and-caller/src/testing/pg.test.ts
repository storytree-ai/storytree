import assert from "node:assert/strict";
import { test } from "node:test";

import { connect } from "@storytree/library";
import { waitUntil } from "@storytree/test-waits";
import pg from "pg";

import { databasesOnTestServer, projectDatabase, STORYTREE_PROJECT_TURN, STORYTREE_PROJECT_TURN_SESSION, testServerUrl, withStorytreeProject } from "./pg.js";

test("1.24 · two overlapping withStorytreeProject calls never overlap in their bodies: the second body starts only after the first has ended", { timeout: 300_000 }, async () => {
  const events: string[] = [];
  let enter!: () => void;
  const entered = new Promise<void>((resolve) => { enter = resolve; });
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  const watcher = new pg.Client({ connectionString: testServerUrl() });
  let lost: Error | undefined;
  watcher.on("error", (error) => { lost ??= error; });
  await watcher.connect();
  try {
    const first = withStorytreeProject(async () => {
      events.push("first in");
      enter();
      await released;
      events.push("first out");
    });
    await Promise.race([entered, first]);
    const second = withStorytreeProject(async () => {
      events.push("second in");
      events.push("second out");
    });
    try {
      await waitUntil(
        async () => events.includes("second in") || (await watcher.query("SELECT pid FROM pg_stat_activity WHERE application_name = $1 AND wait_event = 'advisory'", [STORYTREE_PROJECT_TURN_SESSION])).rows.length > 0,
        30_000,
        "the second call to start its body or to wait for its turn",
      );
      assert.deepEqual(events, ["first in"], "the second body started while the first was still running");
    } finally {
      release();
      await Promise.all([first, second]);
    }
    assert.deepEqual(events, ["first in", "first out", "second in", "second out"]);
    assert.equal(lost, undefined, "the watcher lost its connection");
  } finally {
    await watcher.end();
  }
});

test("1.25 · after a body that throws, withStorytreeProject passes its error on, leaves no storytree project behind and gives the turn to the next caller", { timeout: 300_000 }, async () => {
  const failure = new Error("the body failed");
  const next = new pg.Client({ connectionString: testServerUrl() });
  let lost: Error | undefined;
  next.on("error", (error) => { lost ??= error; });
  await next.connect();
  try {
    await assert.rejects(
      withStorytreeProject(async () => {
        const storytree = await connect({ url: testServerUrl() });
        try {
          await (await storytree.openProject("storytree")).close();
        } finally {
          await storytree.close();
        }
        assert.ok((await databasesOnTestServer()).includes(projectDatabase("storytree")), "the body made the project");
        throw failure;
      }),
      (error) => {
        assert.equal(error, failure);
        return true;
      },
    );
    await next.query(STORYTREE_PROJECT_TURN);
    assert.equal((await databasesOnTestServer()).includes(projectDatabase("storytree")), false, "the project outlived the body that threw");
    assert.equal(lost, undefined, "the next caller's connection was lost");
  } finally {
    await next.end();
  }
});
