import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { ProjectSnapshot, SnapshotPage } from "../../index.js";
import { backUp } from "./index.js";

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

for (const mask of [0o022, 0o077]) for (const existing of [false, true]) {
  test(`39.5 · automatic snapshots are private from their first write with umask ${mask.toString(8)} and ${existing ? "existing" : "new"} backup folders`, posix, async (t) => {
    const home = fs.mkdtempSync(path.join(tmpdir(), "storytree-backup-privacy-"));
    const dir = path.join(home, "backups"), folder = path.join(dir, "synthetic");
    const previousMask = process.umask(mask);
    t.after(() => { process.umask(previousMask); fs.rmSync(home, { recursive: true, force: true }); });
    fs.chmodSync(home, 0o755);
    const retained = path.join(folder, "2026-10-07T00-00-00-000Z.json");
    const stale = `${retained}.partial`, notes = path.join(folder, "notes.txt");
    if (existing) {
      fs.mkdirSync(folder, { recursive: true });
      for (const directory of [dir, folder]) fs.chmodSync(directory, 0o755);
      for (const file of [retained, stale, notes]) {
        fs.writeFileSync(file, "kept");
        fs.chmodSync(file, 0o644);
      }
    }
    const write = fs.writeSync;
    const partial = path.join(folder, `${stamp}.partial`);
    let observed = false;
    const observeWrite = ((fd: number, data: string) => {
      if (!observed) {
        assert.equal(mode(partial), 0o600, "the partial is private before it contains data, before publication");
        assert.equal(mode(dir), 0o700);
        assert.equal(mode(folder), 0o700);
        assert.equal(fs.existsSync(path.join(folder, stamp)), false, "the final name is not published during the write");
      }
      observed = true;
      return write(fd, data);
    }) as typeof write;
    const mock = t.mock.method(fs, "writeSync", observeWrite);
    syncBuiltinESMExports();
    t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
    const written = await backUp({ dir, projects: ["synthetic"], now: new Date(snapshot.takenAt), storytree: { snapshotPages: pagesOf(snapshot) } });
    assert.equal(observed, true);
    assert.deepEqual(written, [path.join(folder, stamp)]);
    assert.equal(mode(written[0]!), 0o600);
    assert.deepEqual(JSON.parse(fs.readFileSync(written[0]!, "utf8")), snapshot);
    assert.equal(fs.readdirSync(folder).some(name => name.endsWith(".partial")), false);
    assert.equal(mode(home), 0o755, "only the backup tree is repaired");
    if (existing) {
      assert.equal(mode(retained), 0o600);
      assert.equal(fs.readFileSync(retained, "utf8"), "kept");
      assert.equal(mode(notes), 0o644, "unrelated files are left alone");
      assert.equal(fs.readFileSync(notes, "utf8"), "kept");
    }
  });
}

test("39.5 · a backup repairs the retained snapshots and partials of a project it is not taking, removed ones included, and leaves unrelated files alone", posix, async (t) => {
  const home = fs.mkdtempSync(path.join(tmpdir(), "storytree-backup-repair-gone-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, "backups"), gone = path.join(dir, "gone");
  fs.mkdirSync(gone, { recursive: true });
  const retained = path.join(gone, "2026-10-07T00-00-00-000Z.json");
  const stale = `${retained}.partial`, notes = path.join(gone, "notes.txt");
  for (const file of [retained, stale, notes]) {
    fs.writeFileSync(file, "kept");
    fs.chmodSync(file, 0o644);
  }
  for (const directory of [dir, gone]) fs.chmodSync(directory, 0o755);

  await backUp({ dir, projects: ["synthetic"], now: new Date(snapshot.takenAt), storytree: { snapshotPages: pagesOf(snapshot) } });

  for (const directory of [dir, gone]) assert.equal(mode(directory), 0o700, directory);
  for (const file of [retained, stale]) {
    assert.equal(mode(file), 0o600, file);
    assert.equal(fs.readFileSync(file, "utf8"), "kept");
  }
  assert.equal(mode(notes), 0o644);
});

test("39.5 · a linked backup folder is refused: nothing is written through it and the folder it points to keeps its permissions", posix, async (t) => {
  const home = fs.mkdtempSync(path.join(tmpdir(), "storytree-backup-link-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const outside = path.join(home, "unrelated"), dir = path.join(home, "backups");
  fs.mkdirSync(outside);
  fs.chmodSync(outside, 0o755);
  for (const link of [dir, path.join(dir, "synthetic")]) {
    fs.symlinkSync(outside, link);
    await assert.rejects(backUp({ dir, projects: ["synthetic"], now: new Date(snapshot.takenAt), storytree: { snapshotPages: pagesOf(snapshot) } }), /not a directory/);
    assert.equal(mode(outside), 0o755);
    assert.deepEqual(fs.readdirSync(outside), []);
    fs.unlinkSync(link);
    fs.mkdirSync(dir, { recursive: true });
  }
});
