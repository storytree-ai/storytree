import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import { retryStep, type Clock } from "./index.js";

function fakeClock(): Clock & { advance(ms: number): void } {
  let at = 0;
  return {
    now: () => at,
    sleep: async (ms) => {
      at += ms;
    },
    advance: (ms) => {
      at += ms;
    },
  };
}

function fakeTest() {
  const lines: string[] = [];
  return {
    lines,
    filePath: path.join(process.cwd(), "some", "dir", "x.test.ts"),
    diagnostic: (message: string) => {
      lines.push(message);
    },
  };
}

const always = () => true;

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  assert.fail("expected the call to throw");
}

test("4.1 · a step failing with a retryable error is run again once by default and its result returned", async () => {
  const t = fakeTest();
  let calls = 0;
  const result = await retryStep(
    t,
    "the server to answer",
    () => {
      if (++calls === 1) throw new Error("not yet");
      return "answered";
    },
    { retryable: always, clock: fakeClock() },
  );
  assert.equal(result, "answered");
  assert.equal(calls, 2);
});

test("4.1 · a retryable rejection of an async step is retried up to the given number of retries, no further", async () => {
  const succeeds = fakeTest();
  let calls = 0;
  const result = await retryStep(
    succeeds,
    "the port",
    async () => {
      if (++calls < 4) throw new Error(`try ${calls}`);
      return 42;
    },
    { retryable: always, retries: 3, clock: fakeClock() },
  );
  assert.equal(result, 42);
  assert.equal(calls, 4);

  const spent = fakeTest();
  let spentCalls = 0;
  await caught(() =>
    retryStep(
      spent,
      "the port",
      async () => {
        spentCalls++;
        throw new Error("never");
      },
      { retryable: always, retries: 3, clock: fakeClock() },
    ),
  );
  assert.equal(spentCalls, 4, "one first run and three retries");
});

test("4.1 · an error the retryable check refuses is thrown at once, the step not run again and no line printed", async () => {
  const t = fakeTest();
  const refused = new Error("EACCES: not a transient error");
  let calls = 0;
  const seen: unknown[] = [];
  const thrown = await caught(() =>
    retryStep(
      t,
      "the file",
      () => {
        calls++;
        throw refused;
      },
      {
        retryable: (error) => {
          seen.push(error);
          return false;
        },
        retries: 5,
        clock: fakeClock(),
      },
    ),
  );
  assert.equal(thrown, refused);
  assert.equal(calls, 1);
  assert.deepEqual(seen, [refused], "the check judged the error that was thrown");
  assert.deepEqual(t.lines, []);
});

test("4.2 · each retry used prints one line with the file, what, the retry's place, the failed try's whole milliseconds and the error", async () => {
  const t = fakeTest();
  const clock = fakeClock();
  const durations = [100, 250.4];
  let calls = 0;
  const result = await retryStep(
    t,
    "the socket to close",
    () => {
      const duration = durations[calls++];
      if (duration === undefined) return "closed";
      clock.advance(duration);
      throw new Error(`still open ${calls}`);
    },
    { retryable: always, retries: 2, clock },
  );
  assert.equal(result, "closed");
  assert.deepEqual(t.lines, [
    "storytree test retry · some/dir/x.test.ts · the socket to close · retry 1 of 2 after 100 ms · still open 1",
    "storytree test retry · some/dir/x.test.ts · the socket to close · retry 2 of 2 after 250 ms · still open 2",
  ]);
});

test("4.2 · the error in the line is the first line of its message, or String(error) when it has no message", async () => {
  const multiline = fakeTest();
  let first = true;
  await retryStep(
    multiline,
    "x",
    () => {
      if (first) {
        first = false;
        throw new Error("headline\nstack-ish detail\nmore");
      }
    },
    { retryable: always, clock: fakeClock() },
  );
  assert.equal(multiline.lines.length, 1);
  assert.ok(multiline.lines[0]!.endsWith(" · headline"), multiline.lines[0]);

  const bare = fakeTest();
  let again = true;
  await retryStep(
    bare,
    "x",
    () => {
      if (again) {
        again = false;
        throw { toString: () => "a bare thing" };
      }
    },
    { retryable: always, clock: fakeClock() },
  );
  assert.equal(bare.lines.length, 1);
  assert.ok(bare.lines[0]!.endsWith(" · a bare thing"), bare.lines[0]);
});

test("4.2 · a step succeeding first time prints nothing", async () => {
  const t = fakeTest();
  const result = await retryStep(t, "x", () => "fine", { retryable: always, clock: fakeClock() });
  assert.equal(result, "fine");
  assert.deepEqual(t.lines, []);
});

test("4.3 · retries spent, the last run's error is thrown as the same object after one line per retry used", async () => {
  const t = fakeTest();
  const errors = [new Error("first"), new Error("second"), new Error("third")];
  let calls = 0;
  const thrown = await caught(() =>
    retryStep(
      t,
      "the lock",
      () => {
        throw errors[calls++];
      },
      { retryable: always, retries: 2, clock: fakeClock() },
    ),
  );
  assert.equal(thrown, errors[2]);
  assert.equal(calls, 3);
  assert.equal(t.lines.length, 2);
  assert.ok(t.lines[0]!.includes(" · retry 1 of 2 after "), t.lines[0]);
  assert.ok(t.lines[1]!.includes(" · retry 2 of 2 after "), t.lines[1]);
});
