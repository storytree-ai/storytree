// Capability 3 · Hooks
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { quietFor } from "@storytree/test-waits";

import { alreadyGiven, type Given } from "./given-once.js";
import { givenWithinTime } from "./hooks.js";

interface Looked {
  readonly context: readonly string[];
  readonly given: readonly Given[];
}

test("3.7, 9.9 · a prompt lookup cut off by its time limit returns nothing and leaves the definitions and context-nudge ledgers without its ids, even after it settles; the same lookup in time returns its answer and records both", async (t) => {
  const session = `given-within-time-${process.pid}-${Date.now()}`;
  const definition = `definition-${session}`;
  t.after(() => {
    for (const ledger of ["definitions", "context-nudges"]) rmSync(path.join(tmpdir(), `storytree-${ledger}`, `${session}.json`), { force: true });
  });
  const answer: Looked = {
    context: ["[storytree] Definitions …", "[storytree] start fresh …"],
    given: [
      { ledger: "definitions", ids: [definition] },
      { ledger: "context-nudges", ids: ["start-fresh"] },
    ],
  };

  const given = () => ({ definition: alreadyGiven(session, definition, "definitions"), startFresh: alreadyGiven(session, "start-fresh", "context-nudges") });

  let answerLate: (looked: Looked) => void = () => undefined;
  const late = new Promise<Looked | undefined>((resolve) => (answerLate = resolve));
  assert.equal(await givenWithinTime(session, late, 1), undefined);
  answerLate(answer);
  await late;
  await quietFor(() => given().definition || given().startFresh, 200, "a cut-off lookup's ids recorded in the definitions or context-nudge ledger");
  assert.deepEqual(given(), { definition: false, startFresh: false });

  assert.equal(await givenWithinTime(session, Promise.resolve(answer), 1_000), answer);
  assert.deepEqual(given(), { definition: true, startFresh: true });
});

type Failure = { readonly stage: string; readonly error: unknown };

function failures(): { readonly seen: Failure[]; readonly failed: (stage: string, error: unknown) => void } {
  const seen: Failure[] = [];
  return { seen, failed: (stage, error) => void seen.push({ stage, error }) };
}

test("3.23 · a prompt lookup that rejects returns undefined and reports the stage prompt-lookup once with the lookup's own error; one that answers in time reports nothing", async () => {
  const session = `given-within-time-failed-${process.pid}-${Date.now()}`;
  const broke = new Error("definitions lookup refused: connection reset");
  const rejected = failures();
  assert.equal(await givenWithinTime<Looked>(session, Promise.reject(broke), 1_000, rejected.failed), undefined);
  assert.equal(rejected.seen.length, 1, JSON.stringify(rejected.seen));
  assert.equal(rejected.seen[0]!.stage, "prompt-lookup");
  assert.equal(rejected.seen[0]!.error, broke);

  const healthy = failures();
  const answer: Looked = { context: ["[storytree] Definitions …"], given: [] };
  assert.equal(await givenWithinTime(session, Promise.resolve(answer), 1_000, healthy.failed), answer);
  assert.deepEqual(healthy.seen, []);
});

test("3.23 · a prompt lookup cut off by its time limit returns undefined and reports the stage prompt-lookup once with an Error naming the limit in ms, and not again when the lookup later rejects", async () => {
  const session = `given-within-time-limit-${process.pid}-${Date.now()}`;
  const timed = failures();
  let rejectLate: (error: Error) => void = () => undefined;
  const late = new Promise<Looked | undefined>((_resolve, reject) => (rejectLate = reject));
  assert.equal(await givenWithinTime(session, late, 20, timed.failed), undefined);
  assert.equal(timed.seen.length, 1, JSON.stringify(timed.seen));
  assert.equal(timed.seen[0]!.stage, "prompt-lookup");
  assert.ok(timed.seen[0]!.error instanceof Error, String(timed.seen[0]!.error));
  assert.match((timed.seen[0]!.error as Error).message, /\b20 ?ms\b/);

  rejectLate(new Error("rejected after the limit"));
  await late.catch(() => undefined);
  await quietFor(() => timed.seen.length > 1, 200, "a second prompt-lookup failure reported after the limit already was");
  assert.equal(timed.seen.length, 1);
});
