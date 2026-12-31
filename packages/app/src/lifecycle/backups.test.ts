import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs, { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { contractHealth } from "@storytree/contract-health";
import { connect } from "@storytree/library";
import { dropTestDatabases } from "@storytree/local-postgres/testing";
import { quietFor, removeTemp, waitUntil } from "@storytree/test-waits";

import type { ProjectSnapshot, SnapshotPage } from "@storytree/library";

import { BACKUP_EVERY_MS, BACKUPS_KEPT, backUp, keepBackups, readBackup } from "./backups.js";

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

test("10.1 the app writes a snapshot of each project to backups/<project>/, keeping that project's newest 14, and each restores", { timeout: 300_000 }, async () => {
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

    assert.equal(BACKUP_EVERY_MS, 24 * 60 * 60 * 1000, "once a day");
  } finally {
    await storytree.close();
    rmSync(dir, { recursive: true, force: true });
    await dropTestDatabases([site, app, copy].map((name) => `storytree_${name}`));
  }
});

test("10.1 a snapshot past the longest string JavaScript can build is written whole, in pieces, and reads back", async (t) => {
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

test("10.1 a snapshot whose records, history and media hold U+2028 or U+2029 reads back as written, the characters raw in the file", async (t) => {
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

test("10.2 a daily snapshot carries the project's media, a line per file after its history, and restores each file exactly; a snapshot holding none is written as before", { timeout: 300_000 }, async () => {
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

test("10.4 · a daily snapshot carries the project's health runs and restores them exactly; a snapshot holding none is written as before", { timeout: 300_000 }, async () => {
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
    await contractHealth(library).recordHealthRun({
      commit: "a".repeat(40), by: "storytree test run on CI", source: "ci", run: "https://github.com/acme/kettle/actions/runs/7",
      verdicts: [{ contract: boil.id, state: "passing", note: "2/2 tests passed" }, { contract: quiet.id, state: "failing", note: "1/2 tests passed" }],
    });
    await contractHealth(library).recordHealthRun({ commit: "b".repeat(40), by: "a local test run", verdicts: [{ contract: quiet.id, state: "passing" }] });
    const ids = [boil.id, quiet.id];
    const before = await contractHealth(library).healthRuns(ids);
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
    assert.deepEqual(await contractHealth(restored).healthRuns(ids), before, "the restored project reads the same runs, oldest first");
    await restored.close();

    const [bareFile] = await backUp({ storytree, projects: [bare], dir, now: new Date("2026-12-08T00:00:00.000Z") });
    assert.equal((await readBackup(bareFile!)).healthRuns, undefined, "a project holding none is written as before");
  } finally {
    await storytree.close();
    await removeTemp(dir);
    await dropTestDatabases([site, copy, bare].map((name) => `storytree_${name}`));
  }
});

test("10.5 · a daily snapshot carries the project's function descriptions, a line per description after its health runs and before its media, and restores them exactly; a snapshot holding none is written as before", { timeout: 300_000 }, async () => {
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
    await contractHealth(library).recordHealthRun({ commit: "a".repeat(40), by: "a local test run", verdicts: [{ contract: boil.id, state: "passing" }] });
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

test("10.1 a start reuses a project's successful snapshot under a day old, and takes the next at its day mark", { timeout: 300_000 }, async (t) => {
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
});

const stampOf = (now: Date): string => `${now.toISOString().replace(/[:.]/g, "-")}.json`;

test("10.3 · backUp writes each page into the partial file before asking for the next, and the published file reads back as the pages together", async (t) => {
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

test("10.3 · a page read that throws partway publishes no snapshot for that project and leaves the project's older snapshot", async (t) => {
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

test("10.3 · keepBackups logs a failed page read as one backups: line and the next daily mark still takes a snapshot", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-backups-armed-"));
  t.after(() => removeTemp(dir));
  const logs: string[] = [];
  let reads = 0;
  const backups = keepBackups({ dir, log: (line) => logs.push(line), storytree: {
    listProjects: async () => ["failing"],
    snapshotPages: async function* () {
      reads++;
      yield { head: { format: "storytree-project-snapshot", version: 1, project: "failing", takenAt: "2026-12-08T00:00:00.000Z" } };
      throw new Error("page read failed");
    },
  } });
  t.after(() => backups.stop());

  await waitUntil(() => logs.length === 1, 10_000, "the failure is logged");
  assert.deepEqual(logs, ["backups: page read failed"]);
  assert.equal(backups.canRestart(), true, "a failed take releases the restart hold");
  t.mock.timers.tick(BACKUP_EVERY_MS);
  await waitUntil(() => reads >= 2, 10_000, "a later take runs");
  assert.ok(reads >= 2);
});

test("10.3 · a backup that fails after its first page was read ends the page read it started, and rejects with the failure", async (t) => {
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
