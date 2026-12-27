import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { DEFAULT_SEEDS, fc, propertyCheck } from "./index.js";
import { QUICK_RUNS } from "./quick-tier.js";

function tally(t: TestContext): string {
  const dir = mkdtempSync(path.join(tmpdir(), "property-checks-"));
  t.after(() => removeTemp(dir));
  return path.join(dir, "tally");
}

const always = () => fc.property(fc.integer(), () => true);
const REPLAY = /STORYTREE_PROPERTY_SEED=(-?\d+) STORYTREE_PROPERTY_PATH=(\S+)/;

test("1.1 · a check refuses to run with no test context, an unnumbered test or no reason it exists, naming what is missing", async (t) => {
  const io = { env: {}, tallyPath: tally(t) };
  await assert.rejects(async () => propertyCheck(undefined as unknown as TestContext, { why: { judged: "parsing is easy to get wrong" } }, always(), io), /test context/);

  for (const name of ["a check in a test named without its contract", "1.1 without its separator"]) {
    await t.test(name, async (unnumbered) => {
      await assert.rejects(async () => propertyCheck(unnumbered, { why: { judged: "parsing is easy to get wrong" } }, always(), io), /contract number/);
    });
  }

  for (const why of [{}, { judged: "" }] as never[]) {
    await assert.rejects(async () => propertyCheck(t, { why }, always(), io), (error: Error) => {
      assert.match(error.message, /why/);
      assert.match(error.message, /pattern/);
      assert.match(error.message, /judged/);
      return true;
    });
  }

  await propertyCheck(t, { why: { judged: "parsing is easy to get wrong" } }, always(), io);
  await propertyCheck(t, { why: { pattern: "pattern_off-by-one" } }, always(), io);
});

test("1.2 · a failing check names its counterexample, seed, path and replay line, and that seed and path replay the same input alone", async (t) => {
  const failing = (seen: number[]) =>
    fc.property(fc.integer({ min: 0, max: 1_000_000 }), (n) => {
      seen.push(n);
      return n <= 1000;
    });

  let message = "";
  await assert.rejects(async () => propertyCheck(t, { why: { judged: "a bound is easy to get wrong" } }, failing([]), { env: {}, tallyPath: tally(t) }), (error: Error) => {
    message = error.message;
    return true;
  });
  assert.match(message, /Counterexample: \[1001\]/, "fast-check's shrunk counterexample");
  const replay = REPLAY.exec(message);
  assert.ok(replay, `the replay line is in the failure:\n${message}`);
  const [, seed = "", replayPath = ""] = replay;
  assert.ok(DEFAULT_SEEDS.includes(Number(seed)), `the seed named (${seed}) is one the quick tier ran`);
  assert.match(message, new RegExp(`seed: ${seed}, path: "${replayPath}"`), "fast-check's own seed and path");

  const seen: number[] = [];
  await assert.rejects(
    async () => propertyCheck(t, { why: { judged: "a bound is easy to get wrong" } }, failing(seen), { env: { STORYTREE_PROPERTY_SEED: seed, STORYTREE_PROPERTY_PATH: replayPath }, tallyPath: tally(t) }),
    /Counterexample: \[1001\]/,
  );
  assert.equal(seen[0], 1001, "the replay's first input is the counterexample");
  assert.ok(
    seen.every((n) => n <= 1001),
    `only that path ran, no other seed's inputs: ${seen.join(", ")}`,
  );
});

async function failureOf(t: TestContext, property: fc.IRawProperty<unknown>): Promise<string> {
  let message = "";
  await assert.rejects(async () => propertyCheck(t, { why: { judged: "several assertions share one property" } }, property, { env: {}, tallyPath: tally(t) }), (error: Error) => {
    message = error.message;
    return true;
  });
  return message;
}

const bounded = (inputs: fc.Arbitrary<number>) =>
  fc.property(inputs, (n) => {
    assert.ok(n >= -1000, `the floor broke at ${n}`);
    assert.ok(n <= 1000, `the ceiling broke at ${n}`);
  });

test("1.3 · a failing check says which assertion failed, with that assertion's message for the shrunk counterexample beside the counterexample and replay line", async (t) => {
  const cases = [
    { inputs: fc.integer({ min: 0, max: 1_000_000 }), shrunk: 1001, failed: "the ceiling broke at 1001", held: /floor broke/ },
    { inputs: fc.integer({ min: -1_000_000, max: 0 }), shrunk: -1001, failed: "the floor broke at -1001", held: /ceiling broke/ },
  ];
  for (const { inputs, shrunk, failed, held } of cases) {
    const message = await failureOf(t, bounded(inputs));
    assert.ok(message.includes(failed), `the failure carries "${failed}":\n${message}`);
    assert.doesNotMatch(message, held, "the assertion that held is not named");
    assert.ok(message.includes(`Counterexample: [${shrunk}]`), `the counterexample is still there:\n${message}`);
    assert.match(message, REPLAY, "the replay line is still there");
  }
});

test("1.3 · a failing check whose property threw a string, not an Error, shows that string", async (t) => {
  const message = await failureOf(
    t,
    fc.property(fc.integer({ min: 0, max: 1_000_000 }), (n) => {
      if (n > 1000) throw `the ledger overflowed at ${n}`;
    }),
  );
  assert.ok(message.includes("the ledger overflowed at 1001"), `the failure carries the thrown text:\n${message}`);
});

test("1.3 · a failing check that threw nothing, every input skipped by fc.pre, is fast-check's own report and the replay line, with nothing added", async (t) => {
  const skipsAll = () =>
    fc.property(fc.integer(), () => {
      fc.pre(false);
    });
  const [seed = Number.NaN] = DEFAULT_SEEDS;
  const report = fc.defaultReportMessage(fc.check(skipsAll(), { seed, numRuns: QUICK_RUNS }));
  assert.match(report ?? "", /too many pre-condition failures/, "the run failed by skipping, not by throwing");

  const lines = (await failureOf(t, skipsAll())).split("\n");
  assert.equal(lines.slice(0, -1).join("\n"), report);
  assert.ok(lines.at(-1)?.startsWith(`Replay it alone: STORYTREE_PROPERTY_SEED=${seed} `), `the last line is the replay line: ${lines.at(-1)}`);
});
