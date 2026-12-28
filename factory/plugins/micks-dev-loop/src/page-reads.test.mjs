import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import * as desktopLag from "./page-reads.mjs";
import { removeTemp } from "./testing.mjs";

const NEWER = "NewerSchemaError: record schema 5 is newer than this code's 4";
const newerSchema = () => Object.assign(new Error("record schema 5 is newer than this code's 4"), { name: "NewerSchemaError" });

test("8.53 pnpm lag:desktop --chromium's page that never comes ready fails naming each read that threw and its error, beside the wait's timeout, and keeps them in not-ready.json under the run's folder", async (t) => {
  const out = mkdtempSync(path.join(tmpdir(), "lag-not-ready-"));
  t.after(() => removeTemp(out));
  const thrown = newerSchema();
  const reads = desktopLag.countedReads({
    projectTree: async () => { throw thrown; },
    holds: () => { throw Object.assign(new Error("holds are gone"), { name: "RangeError" }); },
    boardArcs: async () => [{ id: "arc_a" }],
  });
  assert.deepEqual(Object.keys(reads.answers).sort(), ["boardArcs", "holds", "projectTree"]);
  assert.deepEqual(await reads.answers.boardArcs("lag"), [{ id: "arc_a" }]);
  await assert.rejects(reads.answers.projectTree("lag"), (error) => error === thrown);
  await assert.rejects(async () => reads.answers.holds("lag"), { name: "RangeError", message: "holds are gone" });
  assert.deepEqual(reads.failed, [{ channel: "projectTree", error: NEWER }, { channel: "holds", error: "RangeError: holds are gone" }]);
  assert.deepEqual(reads.calls.map((call) => call.channel), ["boardArcs", "projectTree", "holds"]);
  assert.ok(reads.calls.every((call) => typeof call.at === "number" && typeof call.ended === "number"));

  const folder = path.join(out, "standard", "against");
  mkdirSync(folder, { recursive: true });
  const message = await desktopLag.comeReady(async () => { throw new Error("page.waitForFunction: Timeout 180000ms exceeded"); }, { failed: reads.failed, out: folder }).then(
    () => assert.fail("comeReady resolved for a page that never came ready"),
    (error) => error.message,
  );
  assert.ok(message.includes("page.waitForFunction: Timeout 180000ms exceeded"), message);
  assert.ok(message.includes(`projectTree (${NEWER})`), message);
  assert.ok(message.includes("holds (RangeError: holds are gone)"), message);
  assert.ok(!message.includes("boardArcs"), message);
  assert.deepEqual(JSON.parse(readFileSync(path.join(folder, "not-ready.json"), "utf8")), {
    reason: "page.waitForFunction: Timeout 180000ms exceeded",
    failed: reads.failed,
  });

  const reasons = desktopLag.notReadyReasons(out);
  assert.equal(reasons.length, 1);
  assert.ok(reasons[0].includes(path.join("standard", "against")), reasons[0]);
  assert.ok(!reasons[0].includes(out), reasons[0]);
  assert.ok(reasons[0].includes(`projectTree (${NEWER})`) && reasons[0].includes("holds (RangeError: holds are gone)"), reasons[0]);
});

test("8.53 pnpm lag:desktop --chromium's page that never comes ready with no read failed says no read failed, and one that comes ready writes nothing", async (t) => {
  const out = mkdtempSync(path.join(tmpdir(), "lag-not-ready-"));
  t.after(() => removeTemp(out));
  await desktopLag.comeReady(async () => undefined, { failed: [], out });
  assert.equal(existsSync(path.join(out, "not-ready.json")), false);
  assert.deepEqual(desktopLag.notReadyReasons(out), []);
  const message = await desktopLag.comeReady(async () => { throw new Error("Timeout 180000ms exceeded"); }, { failed: [], out }).then(
    () => assert.fail("comeReady resolved for a page that never came ready"),
    (error) => error.message,
  );
  assert.ok(message.includes("Timeout 180000ms exceeded") && message.includes("no read failed"), message);
  assert.deepEqual(JSON.parse(readFileSync(path.join(out, "not-ready.json"), "utf8")), { reason: "Timeout 180000ms exceeded", failed: [] });
});
