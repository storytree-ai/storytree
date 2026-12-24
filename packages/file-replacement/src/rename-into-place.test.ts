import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { renameIntoPlace, renameIntoPlaceSync } from "./index.js";

const HELD = ["EPERM", "EACCES", "EBUSY"];
const REFUSED_TWICE_MORE = ["try", "paused", "try", "paused", "try", "paused", "try"];

const refusal = (code: string): Error => Object.assign(new Error(`${code}: rename refused`), { code });

const total = (pauses: readonly number[]): number => pauses.reduce((sum, ms) => sum + ms, 0);

function written(t: TestContext): { from: string; to: string } {
  const folder = mkdtempSync(path.join(tmpdir(), "storytree-rename-"));
  t.after(() => removeTemp(folder));
  const from = path.join(folder, "settings.json.tmp");
  const to = path.join(folder, "settings.json");
  writeFileSync(from, "new");
  writeFileSync(to, "old");
  return { from, to };
}

function assertMoved({ from, to }: { from: string; to: string }, message: string): void {
  assert.equal(readFileSync(to, "utf8"), "new", message);
  assert.equal(existsSync(from), false, message);
}

function counted(): { pauses: number[]; pause: (ms: number) => void } {
  const pauses: number[] = [];
  const pause = (ms: number): void => {
    pauses.push(ms);
    if (pauses.length > 100_000 || total(pauses) > 60_000) throw new Error("still pausing far past the limit");
  };
  return { pauses, pause };
}

test("1.1 · renameIntoPlace tries a rename Windows refuses with EPERM, EACCES or EBUSY again, waiting out a pause before each new try, until the file is moved", async (t) => {
  for (const code of HELD) {
    const files = written(t);
    const events: string[] = [];
    const pauses: number[] = [];
    let refusals = 3;
    await renameIntoPlace(files.from, files.to, {
      platform: "win32",
      rename: async (from, to) => {
        events.push("try");
        if (refusals-- > 0) throw refusal(code);
        renameSync(from, to);
      },
      pause: async (ms) => {
        pauses.push(ms);
        await new Promise<void>((resolve) => setImmediate(resolve));
        events.push("paused");
      },
    });
    assert.deepEqual(events, REFUSED_TWICE_MORE, code);
    assert.ok(pauses.every((ms) => ms > 0), `${code}: ${pauses.join()}`);
    assertMoved(files, code);
  }
});

test("1.1 · renameIntoPlaceSync tries a rename Windows refuses with EPERM, EACCES or EBUSY again, with a pause before each new try, until the file is moved", (t) => {
  for (const code of HELD) {
    const files = written(t);
    const events: string[] = [];
    const pauses: number[] = [];
    let refusals = 3;
    renameIntoPlaceSync(files.from, files.to, {
      platform: "win32",
      rename: (from, to) => {
        events.push("try");
        if (refusals-- > 0) throw refusal(code);
        renameSync(from, to);
      },
      pause: (ms) => {
        pauses.push(ms);
        events.push("paused");
      },
    });
    assert.deepEqual(events, REFUSED_TWICE_MORE, code);
    assert.ok(pauses.every((ms) => ms > 0), `${code}: ${pauses.join()}`);
    assertMoved(files, code);
  }
});

test("1.1 · given no rename of its own, each form moves the file on disk over the old one", async (t) => {
  const promised = written(t);
  await renameIntoPlace(promised.from, promised.to, { platform: "win32" });
  assertMoved(promised, "renameIntoPlace");

  const blocking = written(t);
  renameIntoPlaceSync(blocking.from, blocking.to, { platform: "win32" });
  assertMoved(blocking, "renameIntoPlaceSync");
});

test("1.1 · given no pause of its own, each form still tries again, and the promise form lets the event loop run before it does", async (t) => {
  const promised = written(t);
  const ran: boolean[] = [];
  let turned = false;
  await renameIntoPlace(promised.from, promised.to, {
    platform: "win32",
    rename: (from, to) => {
      ran.push(turned);
      if (ran.length === 1) {
        setImmediate(() => (turned = true));
        throw refusal("EBUSY");
      }
      renameSync(from, to);
    },
  });
  assert.deepEqual(ran, [false, true]);
  assertMoved(promised, "renameIntoPlace");

  const blocking = written(t);
  let tries = 0;
  renameIntoPlaceSync(blocking.from, blocking.to, {
    platform: "win32",
    rename: (from, to) => {
      if (++tries === 1) throw refusal("EBUSY");
      renameSync(from, to);
    },
  });
  assert.equal(tries, 2);
  assertMoved(blocking, "renameIntoPlaceSync");
});

const refusingThrice = (events: string[]): ((from: string, to: string) => void) => {
  let refusals = 3;
  return (from, to) => {
    events.push("try");
    if (refusals-- > 0) throw refusal("EBUSY");
    renameSync(from, to);
  };
};

const WAITED_BETWEEN_TRIES = ["try", "waited", "try", "waited", "try", "waited", "try"];

test("1.1 · given no pause of its own, the promise form sets a timer as long as the pause an injected one is handed, which keeps the process alive, and tries again only once it fires", async (t) => {
  const injected = written(t);
  const { pauses: handed, pause } = counted();
  await renameIntoPlace(injected.from, injected.to, { platform: "win32", rename: refusingThrice([]), pause });
  assert.equal(handed.length, 3);
  assert.ok(handed.every((ms) => ms > 0), handed.join());

  const files = written(t);
  const events: string[] = [];
  const asked: number[] = [];
  const pending: { fire: () => void; handle: NodeJS.Timeout }[] = [];
  const timer = globalThis.setTimeout;
  const timers = t.mock.method(globalThis, "setTimeout", ((fire: () => void, ms: number) => {
    const handle = timer(() => {}, 60_000);
    asked.push(ms);
    pending.push({ fire, handle });
    return handle;
  }) as unknown as typeof setTimeout);
  t.after(() => pending.forEach(({ handle }) => clearTimeout(handle)));
  let outcome: unknown = "still waiting";
  void renameIntoPlace(files.from, files.to, { platform: "win32", rename: refusingThrice(events) }).then(
    () => (outcome = "moved"),
    (error: unknown) => (outcome = error),
  );
  for (let turns = 0; turns < 10 && outcome === "still waiting"; turns++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const waiting = pending.shift();
    if (!waiting) continue;
    events.push(waiting.handle.hasRef() ? "waited" : "waited on a timer the process would not stay for");
    clearTimeout(waiting.handle);
    waiting.fire();
  }
  timers.mock.restore();
  assert.equal(outcome, "moved", String(outcome));
  assert.deepEqual(events, WAITED_BETWEEN_TRIES);
  assert.deepEqual(asked, handed);
  assertMoved(files, "renameIntoPlace");
});

test("1.1 · given no pause of its own, the blocking form blocks on a wait that nothing cuts short, as long as the pause an injected one is handed, between one try and the next", (t) => {
  const injected = written(t);
  const { pauses: handed, pause } = counted();
  renameIntoPlaceSync(injected.from, injected.to, { platform: "win32", rename: refusingThrice([]), pause });
  assert.equal(handed.length, 3);
  assert.ok(handed.every((ms) => ms > 0), handed.join());

  const files = written(t);
  const events: string[] = [];
  const asked: number[] = [];
  const woke: string[] = [];
  const wait = Atomics.wait;
  const waits = t.mock.method(Atomics, "wait", ((array: Int32Array, index: number, value: number, ms: number) => {
    asked.push(ms);
    woke.push(wait(array, index, value, 0));
    events.push("waited");
    return "timed-out";
  }) as unknown as typeof Atomics.wait);
  renameIntoPlaceSync(files.from, files.to, { platform: "win32", rename: refusingThrice(events) });
  waits.mock.restore();
  assert.deepEqual(events, WAITED_BETWEEN_TRIES);
  assert.deepEqual(woke, ["timed-out", "timed-out", "timed-out"]);
  assert.deepEqual(asked, handed);
  assertMoved(files, "renameIntoPlaceSync");
});

test("1.2 · renameIntoPlace throws the last refusal of a file still held once its pauses add up to 10 seconds", async () => {
  const { pauses, pause } = counted();
  const refusals: Error[] = [];
  const thrown = await renameIntoPlace("from", "to", {
    platform: "win32",
    rename: async () => {
      refusals.push(refusal("EPERM"));
      throw refusals.at(-1);
    },
    pause: async (ms) => pause(ms),
  }).then(() => "resolved", (error: unknown) => error);
  assert.strictEqual(thrown, refusals.at(-1), String(thrown));
  assert.equal(total(pauses), 10_000);
  assert.equal(refusals.length, pauses.length + 1);
});

test("1.2 · renameIntoPlaceSync throws the last refusal of a file still held once its pauses add up to 1 second", () => {
  const { pauses, pause } = counted();
  const refusals: Error[] = [];
  let thrown: unknown = "returned";
  try {
    renameIntoPlaceSync("from", "to", {
      platform: "win32",
      rename: () => {
        refusals.push(refusal("EBUSY"));
        throw refusals.at(-1);
      },
      pause,
    });
  } catch (error) {
    thrown = error;
  }
  assert.strictEqual(thrown, refusals.at(-1), String(thrown));
  assert.equal(total(pauses), 1_000);
  assert.equal(refusals.length, pauses.length + 1);
});

const AT_ONCE: readonly { platform: NodeJS.Platform; error: Error }[] = [
  ...["ENOENT", "EXDEV", "ENOTEMPTY", "EEXIST"].map((code) => ({ platform: "win32" as const, error: refusal(code) })),
  { platform: "win32", error: new Error("an error with no code") },
  ...(["linux", "darwin"] as const).flatMap((platform) => HELD.map((code) => ({ platform, error: refusal(code) }))),
];

test("1.3 · renameIntoPlace throws any other error, and any refusal off Windows, after one try and no pause", async () => {
  for (const { platform, error } of AT_ONCE) {
    const { pauses, pause } = counted();
    let tries = 0;
    const thrown = await renameIntoPlace("from", "to", {
      platform,
      rename: async () => {
        tries++;
        throw error;
      },
      pause: async (ms) => pause(ms),
    }).then(() => "resolved", (caught: unknown) => caught);
    const which = `${platform}: ${error.message}`;
    assert.strictEqual(thrown, error, which);
    assert.equal(tries, 1, which);
    assert.deepEqual(pauses, [], which);
  }
});

test("1.3 · renameIntoPlaceSync throws any other error, and any refusal off Windows, after one try and no pause", () => {
  for (const { platform, error } of AT_ONCE) {
    const { pauses, pause } = counted();
    let tries = 0;
    const which = `${platform}: ${error.message}`;
    assert.throws(
      () =>
        renameIntoPlaceSync("from", "to", {
          platform,
          rename: () => {
            tries++;
            throw error;
          },
          pause,
        }),
      (thrown) => thrown === error,
      which,
    );
    assert.equal(tries, 1, which);
    assert.deepEqual(pauses, [], which);
  }
});
