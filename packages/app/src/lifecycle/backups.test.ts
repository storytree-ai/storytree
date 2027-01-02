import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { readBackup } from "@storytree/library";
import { quietFor, removeTemp, waitUntil } from "@storytree/test-waits";

import { BACKUP_EVERY_MS, keepBackups } from "./backups.js";

test("1.52 · a start reuses a project's successful snapshot under a day old, and takes the next at its day mark", { timeout: 300_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.parse("2026-10-06T12:00:00.000Z") });
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-backups-due-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const hour = 60 * 60 * 1000;
  const file = (hoursAgo: number): string => `${new Date(Date.now() - hoursAgo * hour).toISOString().replace(/[:.]/g, "-")}.json`;
  const put = (project: string, name: string, text = "{}\n"): void => {
    mkdirSync(path.join(dir, project), { recursive: true });
    writeFileSync(path.join(dir, project, name), text);
  };
  put("fresh", file(23));
  put("stale", file(25));
  put("partial", file(30));
  put("partial", file(1), "{\"records\":[");
  const taken: string[] = [];
  const backups = keepBackups({ dir, log: () => {}, storytree: {
    listProjects: async () => ["fresh", "stale", "none", "partial"],
    snapshotPages: async function* (project) { taken.push(project); yield { head: { format: "storytree-project-snapshot", version: 1, project, takenAt: new Date().toISOString() } }; },
  } });
  t.after(() => backups.stop());
  const untilTaken = (count: number) => waitUntil(() => taken.length >= count, 10_000, `${count} snapshots taken`);
  await untilTaken(3);
  assert.deepEqual(taken, ["stale", "none", "partial"], "a start takes no new snapshot of a project whose newest successful one is under a day old");
  t.mock.timers.tick(hour - 1);
  await quietFor(() => taken.length > 3, 200, "a snapshot before the day mark");
  t.mock.timers.tick(1);
  await untilTaken(4);
  assert.deepEqual(taken.slice(3), ["fresh"], "the reused snapshot's day mark takes the next");
  t.mock.timers.tick(23 * hour);
  await untilTaken(7);
  assert.deepEqual(taken.slice(4), ["stale", "none", "partial"], "while running, every project still gets one a day");
  assert.equal(BACKUP_EVERY_MS, 24 * 60 * 60 * 1000, "once a day");
});

test("1.53 · keepBackups logs a failed page read as one backups: line and the next daily mark still takes a snapshot", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-backups-armed-"));
  t.after(() => removeTemp(dir));
  const logs: string[] = [];
  const head = { format: "storytree-project-snapshot" as const, version: 1 as const, project: "failing", takenAt: "2026-12-08T00:00:00.000Z" };
  const record = { id: "term_1", type: "term", version: 1, fields: { meaning: "kept on the second read" }, createdAt: "now", updatedAt: "now" };
  let reads = 0;
  const backups = keepBackups({ dir, log: (line) => logs.push(line), storytree: {
    listProjects: async () => ["failing"],
    snapshotPages: async function* () {
      reads++;
      yield { head };
      if (reads === 1) throw new Error("page read failed");
      yield { records: [record] };
    },
  } });
  t.after(() => backups.stop());

  await waitUntil(() => logs.length === 1, 10_000, "the failure is logged");
  assert.deepEqual(logs, ["backups: page read failed"]);
  assert.equal(backups.canRestart(), true, "a failed take releases the restart hold");
  t.mock.timers.tick(BACKUP_EVERY_MS);
  await waitUntil(() => logs.length === 2, 10_000, "the next daily mark takes a snapshot");
  assert.deepEqual(logs, ["backups: page read failed", `backups: 1 project snapshot in ${dir}`]);
  const published = readdirSync(path.join(dir, "failing"));
  assert.equal(published.length, 1, published.join(", "));
  assert.match(published[0]!, /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.json$/);
  assert.deepEqual(await readBackup(path.join(dir, "failing", published[0]!)), { ...head, records: [record], history: [] });
});
