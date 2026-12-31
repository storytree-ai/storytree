import assert from "node:assert/strict";
import { test } from "node:test";

import { connect } from "@storytree/library";
import { waitUntil } from "@storytree/test-waits";
import pg from "pg";

import { trunkedProjects } from "../routing/trunks.js";
import { withTempDir } from "./folders.js";
import { databasesOnTestServer, markedProject, projectDatabase, STORYTREE_PROJECT_TURN, STORYTREE_PROJECT_TURN_SESSION, testServerUrl, withStorytreeProject } from "./pg.js";

async function waitsForTurn(client: pg.Client): Promise<boolean> {
  const { rows } = await client.query("SELECT pid FROM pg_stat_activity WHERE application_name = $1 AND wait_event = 'advisory'", [STORYTREE_PROJECT_TURN_SESSION]);
  return rows.length > 0;
}

async function leftBehind(): Promise<{ project: boolean; trunk: boolean }> {
  const storytree = await connect({ url: testServerUrl() });
  try {
    return { project: (await databasesOnTestServer()).includes(projectDatabase("storytree")), trunk: (await trunkedProjects(storytree)).has("storytree") };
  } finally {
    await storytree.close();
  }
}

async function makeProjectAndTrunk(folder: string): Promise<void> {
  const storytree = await connect({ url: testServerUrl() });
  try {
    await markedProject(storytree, folder, "storytree", folder);
  } finally {
    await storytree.close();
  }
  assert.deepEqual(await leftBehind(), { project: true, trunk: true }, "the project and its trunk were made");
}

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
        async () => events.includes("second in") || (await waitsForTurn(watcher)),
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

test("1.25 · after a body that throws, withStorytreeProject passes its error on, leaves no storytree project or trunk behind and gives the turn to the next caller", { timeout: 300_000 }, async () => {
  const failure = new Error("the body failed");
  const next = new pg.Client({ connectionString: testServerUrl() });
  let lost: Error | undefined;
  next.on("error", (error) => { lost ??= error; });
  await next.connect();
  try {
    await withTempDir(async (dir) => {
      await assert.rejects(
        withStorytreeProject(async () => {
          await makeProjectAndTrunk(dir);
          throw failure;
        }),
        (error) => {
          assert.equal(error, failure);
          return true;
        },
      );
    });
    await next.query(STORYTREE_PROJECT_TURN);
    const left = await leftBehind();
    assert.equal(left.project, false, "the project outlived the body that threw");
    assert.equal(left.trunk, false, "the trunk outlived the body that threw");
    assert.equal(lost, undefined, "the next caller's connection was lost");
  } finally {
    await next.end();
  }
});

test("1.25 · a storytree project and trunk left over from before are gone when the body starts", { timeout: 300_000 }, async () => {
  const holder = new pg.Client({ connectionString: testServerUrl() });
  let lost: Error | undefined;
  holder.on("error", (error) => { lost ??= error; });
  await holder.connect();
  let call: Promise<{ project: boolean; trunk: boolean }> | undefined;
  try {
    await withTempDir(async (dir) => {
      await holder.query(STORYTREE_PROJECT_TURN);
      call = withStorytreeProject(leftBehind);
      await waitUntil(() => waitsForTurn(holder), 30_000, "the call to wait for its turn");
      await makeProjectAndTrunk(dir);
      await holder.query("SELECT pg_advisory_unlock_all()");
      assert.deepEqual(await call, { project: false, trunk: false }, "what was left over was still there when the body started");
    });
    assert.equal(lost, undefined, "the holder's connection was lost");
  } finally {
    await holder.end();
    await call?.catch(() => {});
  }
});

test("1.25 · after a body that answers, withStorytreeProject returns its answer and leaves no storytree project or trunk behind", { timeout: 300_000 }, async () => {
  const answer = { said: "the body's answer" };
  const next = new pg.Client({ connectionString: testServerUrl() });
  let lost: Error | undefined;
  next.on("error", (error) => { lost ??= error; });
  await next.connect();
  try {
    await withTempDir(async (dir) => {
      const returned = await withStorytreeProject(async () => {
        await makeProjectAndTrunk(dir);
        return answer;
      });
      assert.equal(returned, answer);
    });
    await next.query(STORYTREE_PROJECT_TURN);
    assert.deepEqual(await leftBehind(), { project: false, trunk: false }, "the project or its trunk outlived the body that answered");
    assert.equal(lost, undefined, "the next caller's connection was lost");
  } finally {
    await next.end();
  }
});
