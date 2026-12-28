import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs, { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { dropTestDatabases } from "@storytree/local-postgres/testing";
import { removeTemp } from "@storytree/test-waits";

import { connect, type ProjectSnapshot, type SnapshotPage } from "../../index.js";

import { BACKUPS_KEPT, backUp, newestSnapshot, readBackup } from "./index.js";

function pagesOf(snapshot: ProjectSnapshot, pageSize = 2): () => AsyncGenerator<SnapshotPage> {
  return async function* () {
    const { records, history, media, healthRuns, ...head } = snapshot;
    yield { head };
    const lists = [["records", records], ["history", history], ["healthRuns", healthRuns ?? []], ["media", media ?? []]] as const;
    for (const [key, rows] of lists) {
      for (let at = 0; at < rows.length; at += pageSize) yield { [key]: rows.slice(at, at + pageSize) } as SnapshotPage;
    }
  };
}

test("39.4 · a backup writes a snapshot of each project to backups/<project>/, keeping that project's newest 14, and each restores", { timeout: 300_000 }, async () => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run the tests via `pnpm test`");
  const fresh = (): string => `t-${randomBytes(4).toString("hex")}`;
  const [site, app, copy] = [fresh(), fresh(), fresh()];
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-backups-"));
  const storytree = await connect({ url });
  try {
    const library = await storytree.openProject(site);
    await library.defineTerm({ term: "Backup", meaning: "Kept by the backup." });
    await library.close();
    await (await storytree.openProject(app)).close();

    mkdirSync(path.join(dir, site));
    const older = Array.from({ length: 15 }, (_, day) => `2026-01-${String(day + 1).padStart(2, "0")}T00-00-00-000Z.json`);
    for (const name of older) writeFileSync(path.join(dir, site, name), "{}");
    writeFileSync(path.join(dir, site, "notes.txt"), "mine");

    const now = new Date("2026-09-27T01:02:03.456Z");
    const written = await backUp({ storytree, projects: [site, app], dir, now });

    const stamp = "2026-09-27T01-02-03-456Z.json";
    assert.deepEqual(written.map((file) => path.relative(dir, file)), [path.join(site, stamp), path.join(app, stamp)]);
    assert.deepEqual(
      readdirSync(path.join(dir, site)).sort(),
      [...older.slice(-(BACKUPS_KEPT - 1)), stamp, "notes.txt"].sort(),
      "the newest 14 snapshots of the project are kept, and its other files are left alone",
    );
    assert.deepEqual(readdirSync(path.join(dir, app)), [stamp]);

    const snapshot = await readBackup(path.join(dir, site, stamp));
    await storytree.restore(copy, snapshot);
    const restored = await storytree.openProject(copy);
    assert.ok((await restored.search("Kept by the backup")).length === 1, "the snapshot file restores");
    await restored.close();
  } finally {
    await storytree.close();
    rmSync(dir, { recursive: true, force: true });
    await dropTestDatabases([site, app, copy].map((name) => `storytree_${name}`));
  }
});

test("39.4 · a snapshot past the longest string JavaScript can build is written whole, in pieces, and reads back", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-backups-large-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const snapshot: ProjectSnapshot = {
    format: "storytree-project-snapshot", version: 1, project: "large", takenAt: "2026-10-26T00:00:00.000Z",
    records: Array.from({ length: 50 }, (_, i) => ({ id: `term_${i}`, type: "term", version: 1, fields: { meaning: `meaning ${i}\n"quoted"` }, createdAt: "now", updatedAt: "now" })),
    history: Array.from({ length: 50 }, (_, i) => ({ seq: i + 1, recordId: `term_${i}`, type: "term", action: "created" as const, record: { meaning: `meaning ${i}` }, at: "then" })),
  };
  const stringify = (value: unknown): string => {
    const text = JSON.stringify(value);
    if (text.length > 400) throw new RangeError("Invalid string length");
    return text;
  };
  const [file] = await backUp({ storytree: { snapshotPages: pagesOf(snapshot) }, projects: ["large"], dir, now: new Date(snapshot.takenAt), stringify });
  assert.ok(file);
  assert.deepEqual(await readBackup(file), snapshot, "the file reads back, piece by piece, as the object restore takes");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), snapshot, "and is still one JSON value");
  const empty: ProjectSnapshot = { ...snapshot, project: "empty", records: [], history: [] };
  const big: ProjectSnapshot = { ...snapshot, project: "big", records: Array.from({ length: 3001 }, (_, i) => ({ ...snapshot.records[0]!, id: `term_${i}`, fields: { meaning: "x".repeat(i === 0 ? 1_200_000 : 1000) } })) };
  const write = fs.writeSync, writes: number[] = [];
  const mock = t.mock.method(fs, "writeSync", ((fd: number, data: string) => { writes.push(data.length); return write(fd, data); }) as typeof write);
  syncBuiltinESMExports();
  const [bigFile] = await backUp({ storytree: { snapshotPages: pagesOf(big, 3001) }, projects: ["big"], dir, now: new Date(snapshot.takenAt) });
  mock.mock.restore();
  syncBuiltinESMExports();
  assert.ok(writes.length > 1 && writes.length < 10 && Math.max(...writes) < 3_000_000, `written in a few pieces: ${writes.length} writes, largest ${Math.max(...writes)}`);
  assert.deepEqual(await readBackup(bigFile!), big);
  const [none] = await backUp({ storytree: { snapshotPages: pagesOf(empty) }, projects: ["empty"], dir, now: new Date(snapshot.takenAt), stringify });
  assert.deepEqual(await readBackup(none!), empty);
});

test("39.4 · a snapshot whose records, history and media hold U+2028 or U+2029 reads back as written, the characters raw in the file", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-backups-separators-"));
  t.after(() => removeTemp(dir));
  const [lineSep, paragraphSep] = ["\u2028", "\u2029"];
  const snapshot: ProjectSnapshot = {
    format: "storytree-project-snapshot", version: 1, project: "separators", takenAt: "2026-12-07T00:00:00.000Z",
    records: [{ id: "term_1", type: "term", version: 1, fields: { meaning: `before${lineSep}after${paragraphSep}end` }, createdAt: "now", updatedAt: "now" }],
    history: [{ seq: 1, recordId: "term_1", type: "term", action: "created", record: { meaning: `history${paragraphSep}line${lineSep}` }, reason: `why${lineSep}`, at: "then" }],
    media: [{ recordId: "term_1", name: `look${lineSep}one${paragraphSep}.png`, type: "image/png", size: 3, sha256: "abc", addedAt: "then", bytes: "AAEC" }],
  };
  const [file] = await backUp({ storytree: { snapshotPages: pagesOf(snapshot) }, projects: ["separators"], dir, now: new Date(snapshot.takenAt) });
  assert.ok(file);
  const raw = readFileSync(file, "utf8");
  assert.ok(raw.includes(lineSep) && raw.includes(paragraphSep), "the file holds both separators raw, as files already written do");
  assert.deepEqual(await readBackup(file), snapshot);
});

test("39.1 · a daily snapshot carries the project's media, a line per file after its history, and restores each file exactly; a snapshot holding none is written as before", { timeout: 300_000 }, async () => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run the tests via `pnpm test`");
  const [site, copy] = [`t-${randomBytes(4).toString("hex")}`, `t-${randomBytes(4).toString("hex")}`];
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-backups-media-"));
  const storytree = await connect({ url });
  try {
    const library = await storytree.openProject(site);
    const note = await library.defineTerm({ term: "Approved look", meaning: "The forest at dusk." });
    const [png, clip] = [randomBytes(2_000), randomBytes(300_000)];
    await library.attachMedia(note.id, { name: "dusk.png", type: "image/png", bytes: png });
    await library.attachMedia(note.id, { name: "dusk.webm", type: "video/webm", bytes: clip });
    await library.close();

    const [file] = await backUp({ storytree, projects: [site], dir, now: new Date("2026-11-05T00:00:00.000Z") });
    const lines = readFileSync(file!, "utf8").split("\n");
    assert.ok(!lines[0]!.includes("dusk"), "the first line holds no media");
    assert.equal(lines.filter((line) => line.includes(`"name":"dusk.`)).length, 2, "a line per file");
    const snapshot = await readBackup(file!);
    assert.deepEqual(snapshot, await storytree.snapshot(site).then((now) => ({ ...now, takenAt: snapshot.takenAt })), "it reads back as the snapshot it was written from");

    await storytree.restore(copy, snapshot);
    const restored = await storytree.openProject(copy);
    assert.deepEqual((await restored.mediaFile(note.id, "dusk.png"))?.bytes, new Uint8Array(png));
    assert.deepEqual((await restored.mediaFile(note.id, "dusk.webm"))?.bytes, new Uint8Array(clip));
    await restored.close();
  } finally {
    await storytree.close();
    rmSync(dir, { recursive: true, force: true });
    await dropTestDatabases([site, copy].map((name) => `storytree_${name}`));
  }
});

test("39.2 · a daily snapshot carries the project's health runs and restores them exactly; a snapshot holding none is written as before", { timeout: 300_000 }, async () => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run the tests via `pnpm test`");
  const [site, copy, bare] = [`t-${randomBytes(4).toString("hex")}`, `t-${randomBytes(4).toString("hex")}`, `t-${randomBytes(4).toString("hex")}`];
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-backups-health-"));
  const storytree = await connect({ url });
  try {
    const library = await storytree.openProject(site);
    const story = await library.addStory({ title: "The kettle", description: "It boils water." });
    const capability = await library.addCapability({ story: story.id, title: "1 · Heating" });
    const boil = await library.addContract({ capability: capability.id, title: "1.1 · It reaches the boil" });
    const quiet = await library.addContract({ capability: capability.id, title: "1.2 · It clicks off" });
    await library.recordHealthRun({
      commit: "a".repeat(40), by: "storytree test run on CI", source: "ci", run: "https://github.com/acme/kettle/actions/runs/7",
      verdicts: [{ contract: boil.id, state: "passing", note: "2/2 tests passed" }, { contract: quiet.id, state: "failing", note: "1/2 tests passed" }],
    });
    await library.recordHealthRun({ commit: "b".repeat(40), by: "a local test run", verdicts: [{ contract: quiet.id, state: "passing" }] });
    const ids = [boil.id, quiet.id];
    const before = await library.healthRuns(ids);
    assert.equal(before.length, 2, "the two runs were recorded");
    await library.close();
    await (await storytree.openProject(bare)).close();

    const [file] = await backUp({ storytree, projects: [site], dir, now: new Date("2026-12-08T00:00:00.000Z") });
    const snapshot = await readBackup(file!);
    assert.equal(snapshot.healthRuns?.length, 2, "the file holds both health runs");
    assert.deepEqual(snapshot, await storytree.snapshot(site).then((now) => ({ ...now, takenAt: snapshot.takenAt })), "it reads back as the snapshot it was written from, health runs included");
    assert.deepEqual(JSON.parse(readFileSync(file!, "utf8")), snapshot, "and is still one JSON value");

    await storytree.restore(copy, snapshot);
    const restored = await storytree.openProject(copy);
    assert.deepEqual(await restored.healthRuns(ids), before, "the restored project reads the same runs, oldest first");
    await restored.close();

    const [bareFile] = await backUp({ storytree, projects: [bare], dir, now: new Date("2026-12-08T00:00:00.000Z") });
    assert.equal((await readBackup(bareFile!)).healthRuns, undefined, "a project holding none is written as before");
  } finally {
    await storytree.close();
    await removeTemp(dir);
    await dropTestDatabases([site, copy, bare].map((name) => `storytree_${name}`));
  }
});

test("39.3 · a daily snapshot carries the project's function descriptions, a line per description after its health runs and before its media, and restores them exactly; a snapshot holding none is written as before", { timeout: 300_000 }, async () => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run the tests via `pnpm test`");
  const [site, copy, bare] = [`t-${randomBytes(4).toString("hex")}`, `t-${randomBytes(4).toString("hex")}`, `t-${randomBytes(4).toString("hex")}`];
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-backups-descriptions-"));
  const storytree = await connect({ url });
  try {
    const library = await storytree.openProject(site);
    const note = await library.defineTerm({ term: "Approved look", meaning: "The forest at dusk." });
    await library.attachMedia(note.id, { name: "dusk.png", type: "image/png", bytes: randomBytes(200) });
    const story = await library.addStory({ title: "The kettle", description: "It boils water." });
    const capability = await library.addCapability({ story: story.id, title: "1 · Heating" });
    const boil = await library.addContract({ capability: capability.id, title: "1.1 · It reaches the boil" });
    await library.recordHealthRun({ commit: "a".repeat(40), by: "a local test run", verdicts: [{ contract: boil.id, state: "passing" }] });
    const described = [
      { hash: "hash-boil", description: "Heats the water until it boils.", model: "describer-1" },
      { hash: "hash-click", description: "Switches the kettle off.", model: "describer-2" },
    ];
    await library.recordFunctionDescriptions(described);
    const hashes = described.map(({ hash }) => hash);
    await library.close();
    await (await storytree.openProject(bare)).close();

    const [file] = await backUp({ storytree, projects: [site], dir, now: new Date("2026-12-17T00:00:00.000Z") });
    const lines = readFileSync(file!, "utf8").split("\n");
    const at = (needle: string): number[] => lines.flatMap((line, index) => (line.includes(needle) ? [index] : []));
    assert.equal(at(`"model":"describer-`).length, 2, "a line per description");
    assert.ok(at(`"state":"passing"`)[0]! < at(`"hash":"hash-boil"`)[0]!, "the descriptions come after the health runs");
    assert.ok(at(`"hash":"hash-click"`).at(-1)! < at(`"name":"dusk.png"`)[0]!, "and before the media");
    const snapshot = await readBackup(file!);
    assert.deepEqual(snapshot.functionDescriptions, described, "the file reads back with both descriptions");
    assert.deepEqual(snapshot, await storytree.snapshot(site).then((now) => ({ ...now, takenAt: snapshot.takenAt })), "it reads back as the snapshot it was written from, descriptions included");
    assert.deepEqual(JSON.parse(readFileSync(file!, "utf8")), snapshot, "and is still one JSON value");

    await storytree.restore(copy, snapshot);
    const restored = await storytree.openProject(copy);
    assert.deepEqual([...(await restored.functionDescriptions(hashes)).values()].sort((x, y) => x.hash.localeCompare(y.hash)), described, "the restored project returns the same description and model for each hash");
    await restored.close();

    const [bareFile] = await backUp({ storytree, projects: [bare], dir, now: new Date("2026-12-17T00:00:00.000Z") });
    assert.equal((await readBackup(bareFile!)).functionDescriptions, undefined, "a project holding none is written as before");
  } finally {
    await storytree.close();
    await removeTemp(dir);
    await dropTestDatabases([site, copy, bare].map((name) => `storytree_${name}`));
  }
});

const stampOf = (now: Date): string => `${now.toISOString().replace(/[:.]/g, "-")}.json`;

test("39.6 · backUp writes each page into the partial file before asking for the next, and the published file reads back as the pages together", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-backups-paged-"));
  t.after(() => removeTemp(dir));
  const row = (id: string) => ({ id, type: "term", version: 1, fields: { meaning: `meaning of ${id}` }, createdAt: "now", updatedAt: "then" });
  const event = (seq: number) => ({ seq, recordId: "term_1", type: "term", action: "created" as const, record: { meaning: `event ${seq}` }, at: "then" });
  const head = { format: "storytree-project-snapshot" as const, version: 1 as const, project: "paged", takenAt: "2026-12-08T00:00:00.000Z" };
  const media = { recordId: "term_1", name: "look.png", type: "image/png", size: 3, sha256: "abc", addedAt: "then", bytes: "AAEC" };
  const script: SnapshotPage[] = [{ head }, { records: [row("term_1"), row("term_2")] }, { records: [row("term_3")] }, { history: [event(1), event(2)] }, { history: [event(3)] }, { media: [media] }];
  const now = new Date(head.takenAt);
  const partial = path.join(dir, "paged", `${stampOf(now)}.partial`);
  const seen: string[] = [];
  const rowsOf = (page: SnapshotPage): readonly unknown[] => "records" in page ? page.records : "history" in page ? page.history : "healthRuns" in page ? page.healthRuns : "functionDescriptions" in page ? page.functionDescriptions : "media" in page ? page.media : [page.head];
  async function* pages(): AsyncGenerator<SnapshotPage> {
    for (const [at, page] of script.entries()) {
      if (at > 0) {
        const written = readFileSync(partial, "utf8");
        const last = at === 1 ? JSON.stringify(head).slice(0, -1) : JSON.stringify(rowsOf(script[at - 1]!).at(-1));
        seen.push(`${at}:${written.includes(last)}`);
      }
      yield page;
    }
  }

  const [file] = await backUp({ storytree: { snapshotPages: () => pages() }, projects: ["paged"], dir, now });

  assert.deepEqual(seen, ["1:true", "2:true", "3:true", "4:true", "5:true"], "before each next page is read, the partial already holds the previous page's last row");
  assert.ok(file);
  const whole: ProjectSnapshot = { ...head, records: [row("term_1"), row("term_2"), row("term_3")], history: [event(1), event(2), event(3)], media: [media] };
  assert.deepEqual(await readBackup(file), whole);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), whole, "and is still one JSON value");
  assert.deepEqual(readdirSync(path.join(dir, "paged")), [stampOf(now)], "no partial is left behind");
});

test("39.6 · a page read that throws partway publishes no snapshot for that project and leaves the project's older snapshot", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-backups-failed-"));
  t.after(() => removeTemp(dir));
  const older = "2026-01-01T00-00-00-000Z.json";
  mkdirSync(path.join(dir, "failing"));
  writeFileSync(path.join(dir, "failing", older), "{}\n");
  const head = { format: "storytree-project-snapshot" as const, version: 1 as const, project: "failing", takenAt: "2026-12-08T00:00:00.000Z" };
  async function* failing(): AsyncGenerator<SnapshotPage> {
    yield { head };
    yield { records: [{ id: "term_1", type: "term", version: 1, fields: {}, createdAt: "now", updatedAt: "now" }] };
    throw new Error("page read failed");
  }

  await assert.rejects(backUp({ storytree: { snapshotPages: () => failing() }, projects: ["failing"], dir, now: new Date(head.takenAt) }), /page read failed/);

  assert.deepEqual(readdirSync(path.join(dir, "failing")).filter((entry) => entry.endsWith(".json")), [older], "no snapshot is published for the failed read");
});

test("39.6 · a backup that fails after its first page was read ends the page read it started, and rejects with the failure", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-backups-ended-"));
  t.after(() => removeTemp(dir));
  writeFileSync(path.join(dir, "blocked"), "a file where the project's folder belongs");
  const head = { format: "storytree-project-snapshot" as const, version: 1 as const, project: "blocked", takenAt: "2026-12-08T00:00:00.000Z" };
  const events: string[] = [];
  async function* pages(): AsyncGenerator<SnapshotPage> {
    try {
      events.push("opened");
      yield { head };
      events.push("second page asked for");
      yield { records: [] };
    } finally {
      events.push("ended");
    }
  }

  await assert.rejects(backUp({ storytree: { snapshotPages: () => pages() }, projects: ["blocked"], dir, now: new Date(head.takenAt) }), (error: NodeJS.ErrnoException) => error.code === "EEXIST");

  assert.deepEqual(events, ["opened", "ended"], "the read was started, never asked for a second page, and was ended");
});

test("39.4 · a backup with pruning turned off (keep: Infinity) keeps every older snapshot, well past 14", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-backups-unpruned-"));
  t.after(() => removeTemp(dir));
  const folder = path.join(dir, "kept");
  mkdirSync(folder);
  const older = Array.from({ length: 40 }, (_, at) => stampOf(new Date(Date.UTC(2026, 0, 1 + at))));
  for (const name of older) writeFileSync(path.join(folder, name), "{}\n");
  writeFileSync(path.join(folder, "notes.txt"), "mine");
  const head = { format: "storytree-project-snapshot" as const, version: 1 as const, project: "kept", takenAt: "2026-12-08T00:00:00.000Z" };

  const written = await backUp({ storytree: { snapshotPages: pagesOf({ ...head, records: [], history: [] }) }, projects: ["kept"], dir, now: new Date(head.takenAt), keep: Infinity });

  assert.deepEqual(written, [path.join(folder, stampOf(new Date(head.takenAt)))]);
  assert.deepEqual(readdirSync(folder).sort(), [...older, stampOf(new Date(head.takenAt)), "notes.txt"].sort());
});

test("39.4 · a one-line snapshot file, as a deletion wrote before the one writer, reads back as it was", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-backups-one-line-"));
  t.after(() => removeTemp(dir));
  const snapshot: ProjectSnapshot = {
    format: "storytree-project-snapshot", version: 1, project: "old", takenAt: "2026-12-08T00:00:00.000Z",
    records: [{ id: "term_1", type: "term", version: 1, fields: { meaning: "a long meaning ".repeat(20_000) }, createdAt: "now", updatedAt: "now" }],
    history: [{ seq: 1, recordId: "term_1", type: "term", action: "created", record: { meaning: "first\u2028line\nsecond" }, at: "then" }],
    healthRuns: [{ commit: "a".repeat(40), at: "then", by: "a local test run", verdicts: [{ contract: "contract_1", state: "passing" }] }],
    functionDescriptions: [{ hash: "hash-boil", description: "Heats the water.", model: "describer-1" }],
    media: [{ recordId: "term_1", name: "look.png", type: "image/png", size: 3, sha256: "abc", addedAt: "then", bytes: "AAEC" }],
  };
  const file = path.join(dir, stampOf(new Date(snapshot.takenAt)));
  writeFileSync(file, JSON.stringify(snapshot) + "\n");

  assert.deepEqual(await readBackup(file), snapshot);
});

test("39.6 · a snapshot already at the name is refused with EEXIST and left as it was, and the page read is ended", { timeout: 300_000 }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-backups-taken-"));
  t.after(() => removeTemp(dir));
  const head = { format: "storytree-project-snapshot" as const, version: 1 as const, project: "taken", takenAt: "2026-12-08T00:00:00.000Z" };
  const folder = path.join(dir, "taken");
  const taken = stampOf(new Date(head.takenAt));
  const older = "2026-01-01T00-00-00-000Z.json";
  mkdirSync(folder);
  writeFileSync(path.join(folder, taken), "the snapshot already there");
  writeFileSync(path.join(folder, older), "{}\n");
  const events: string[] = [];
  async function* pages(): AsyncGenerator<SnapshotPage> {
    try {
      events.push("opened");
      yield { head };
      yield { records: [] };
    } finally {
      events.push("ended");
    }
  }

  await assert.rejects(backUp({ storytree: { snapshotPages: () => pages() }, projects: ["taken"], dir, now: new Date(head.takenAt) }), { code: "EEXIST" });

  assert.equal(readFileSync(path.join(folder, taken), "utf8"), "the snapshot already there");
  assert.deepEqual(readdirSync(folder).filter((entry) => entry.endsWith(".json")).sort(), [older, taken], "nothing else was published or removed");
  assert.deepEqual(events, ["opened", "ended"]);
});

test("39.6 · a snapshot that appears at the name while the pages are read is refused with EEXIST and left as it was, and no partial stays behind", { timeout: 300_000 }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-backups-appeared-"));
  t.after(() => removeTemp(dir));
  const head = { format: "storytree-project-snapshot" as const, version: 1 as const, project: "appeared", takenAt: "2026-12-08T00:00:00.000Z" };
  const folder = path.join(dir, "appeared");
  const taken = stampOf(new Date(head.takenAt));
  const events: string[] = [];
  async function* pages(): AsyncGenerator<SnapshotPage> {
    try {
      yield { head };
      writeFileSync(path.join(folder, taken), "another writer's snapshot");
      events.push("appeared");
      yield { records: [] };
    } finally {
      events.push("ended");
    }
  }

  await assert.rejects(backUp({ storytree: { snapshotPages: () => pages() }, projects: ["appeared"], dir, now: new Date(head.takenAt) }), { code: "EEXIST" });

  assert.equal(readFileSync(path.join(folder, taken), "utf8"), "another writer's snapshot");
  assert.deepEqual(readdirSync(folder), [taken], "no partial stays behind");
  assert.deepEqual(events, ["appeared", "ended"]);
});

test("39.6 · a cut-short or partial file is not counted: the newest snapshot is the newest whole one", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-backups-cut-"));
  t.after(() => removeTemp(dir));
  const folder = path.join(dir, "cut");
  mkdirSync(folder);
  writeFileSync(path.join(folder, "2026-10-09T00-00-00-000Z.json"), `{"format":"storytree-project-snapshot","records":[\n`);
  writeFileSync(path.join(folder, "2026-10-08T00-00-00-000Z.json"), `{"format":"storytree-project-snapshot","records":[\n{"id":"term_1"}`);
  writeFileSync(path.join(folder, "2026-10-10T00-00-00-000Z.json.partial"), "{}\n");

  assert.equal(newestSnapshot(dir, "cut"), undefined, "no file there is whole");
  writeFileSync(path.join(folder, "2026-10-07T13-45-12-345Z.json"), "{}\n");
  writeFileSync(path.join(folder, "2026-10-06T00-00-00-000Z.json"), "{}\n");
  assert.deepEqual(newestSnapshot(dir, "cut"), new Date("2026-10-07T13:45:12.345Z"));
});
