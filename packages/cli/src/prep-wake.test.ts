// Capability 18 · Scheduled processes
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { SESSION_ENV, WATCHED_HARNESSES, type WatchedHarness } from "@storytree/project-and-caller/caller";
import { SCHEDULE_FAMILIES } from "@storytree/session-management/schedules/verbs";
import { removeTemp } from "@storytree/test-waits";

import { parseArgs } from "./args.js";
import type { Context } from "./door.js";
import { family } from "./mount.js";

const prepWake = family(SCHEDULE_FAMILIES[0] as Parameters<typeof family>[0]).verbs.find((one) => one.name === "prep-wake")!;

const listener: Context = (() => {
  const caller = { library: { name: "p", list: async () => [] }, project: "p", session: "listener", folder: "/work", log: { lines: async () => [] } } as unknown as Awaited<ReturnType<Context["activityContext"]>>;
  return { cwd: "/work", out: () => {}, activityContext: async () => caller } as unknown as Context;
})();

async function fromTheListener<T>(work: () => Promise<T>): Promise<T> {
  const names = [...(WATCHED_HARNESSES as readonly WatchedHarness[]).flatMap((harness) => harness.shellSession === undefined ? [] : [harness.shellSession]), SESSION_ENV];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  try {
    return await work();
  } finally {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  }
}

test("18.5 · the voice listener, which has no agent session in its environment, runs `schedule prep-wake <ids> --held <why>` and is not refused: the ids wait in the prep folder's pending list and nothing starts", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "prep-wake-listener-"));
  try {
    const ids = ["question_000000000001", "question_000000000002"];
    const woke = await fromTheListener(() => prepWake.act(parseArgs([...ids, "--held", "voice run 7 holds the box", "--dir", dir], [], "/work"), listener));

    assert.ok(woke.text.includes("voice run 7 holds the box"), woke.text);
    assert.deepEqual(await readdir(dir), ["pending.json"], "no run was started");
    assert.deepEqual(JSON.parse(await readFile(path.join(dir, "pending.json"), "utf8")), ids);
  } finally {
    await removeTemp(dir);
  }
});

test("18.5 · the voice listener's end-mark wake, `schedule prep-wake` with no ids and no agent session in its environment, is not refused: with nothing raised, pending or running it says there is nothing to start and starts nothing", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "prep-wake-listener-"));
  try {
    const woke = await fromTheListener(() => prepWake.act(parseArgs(["--dir", dir], [], "/work"), listener));

    assert.equal(woke.text, "question prep: nothing to start.");
    assert.deepEqual(await readdir(dir), [], "no run was started and nothing is pending");
  } finally {
    await removeTemp(dir);
  }
});
