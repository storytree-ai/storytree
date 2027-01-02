import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { ProjectSnapshot, SnapshotPage } from "@storytree/library";
import { keepBackups } from "./backups.js";

function pagesOf(snapshot: ProjectSnapshot, pageSize = 2): () => AsyncGenerator<SnapshotPage> {
  return async function* () {
    const { records, history, media, ...head } = snapshot;
    yield { head };
    const lists = [["records", records], ["history", history], ["media", media ?? []]] as const;
    for (const [key, rows] of lists) {
      for (let at = 0; at < rows.length; at += pageSize) yield { [key]: rows.slice(at, at + pageSize) } as SnapshotPage;
    }
  };
}

const posix = { skip: process.platform === "win32" ? "platform:posix: POSIX modes do not prove Windows ACL privacy" : false };
const mode = (file: string): number => fs.statSync(file).mode & 0o777;
const stamp = "2026-10-08T00-00-00-000Z.json";
const snapshot: ProjectSnapshot = {
  format: "storytree-project-snapshot", version: 1, project: "synthetic", takenAt: "2026-10-08T00:00:00.000Z",
  records: [{ id: "term_synthetic", type: "term", version: 1, fields: { meaning: "current private text" }, createdAt: "now", updatedAt: "now" }],
  history: [{ seq: 1, recordId: "term_synthetic", type: "term", action: "created", record: { meaning: "historical private text" }, at: "then" }],
};

test("1.52 · startup repairs retained snapshots and partials even when a fresh snapshot is reused or its project is gone", posix, async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.parse("2026-10-08T01:00:00.000Z") });
  const home = fs.mkdtempSync(path.join(tmpdir(), "storytree-backup-repair-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, "backups"), owned: string[] = [];
  for (const project of ["fresh", "gone"]) {
    const folder = path.join(dir, project);
    fs.mkdirSync(folder, { recursive: true });
    fs.chmodSync(folder, 0o755);
    for (const suffix of ["", ".partial"]) {
      const file = path.join(folder, stamp + suffix);
      fs.writeFileSync(file, JSON.stringify(snapshot) + "\n");
      fs.chmodSync(file, 0o644);
      owned.push(file);
    }
  }
  fs.chmodSync(dir, 0o755);
  const logs: string[] = [];
  let taken = 0;
  const backups = keepBackups({ dir, log: line => logs.push(line), storytree: {
    listProjects: async () => ["fresh"], snapshotPages: async function* () { taken++; yield* pagesOf(snapshot)(); },
  } });
  t.after(() => backups.stop());
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(logs, []);
  assert.equal(taken, 0, "privacy repair must not defeat startup freshness reuse");
  assert.equal(backups.canRestart(), true);
  assert.equal(mode(dir), 0o700);
  for (const file of owned) {
    assert.equal(mode(path.dirname(file)), 0o700);
    assert.equal(mode(file), 0o600);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), snapshot);
  }
});
