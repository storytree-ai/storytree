import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";

import { removeTemp } from "@storytree/test-waits";

import { sweep } from "./sweep.mjs";

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);
const STAMP = "increment_0123456789ab-2026-11-01T10-00-00Z";

async function folder(t) {
  const path = await mkdtemp(join(tmpdir(), "sweep-"));
  t.after(() => removeTemp(path));
  return path;
}

async function put(dir, name, text, ageMs) {
  const path = join(dir, name);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, text);
  const when = new Date(NOW - ageMs);
  await utimes(path, when, when);
}

async function listing(dir) {
  const names = [];
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name);
      names.push(`${path.slice(dir.length + 1).replaceAll("\\", "/")} ${(await stat(path)).mtimeMs} ${await readFile(path, "utf8")}`);
    }
  }
  return names.sort();
}

const names = (files) => files.map((one) => one.name).sort();

test("27.1 · deletes lane .log, .log.gz, .err and .session files changed 30 days ago or more, keeps newer ones, briefs, reports, other files and subfolders", async (t) => {
  const dir = await folder(t);
  const old = 30 * DAY;
  const doomed = {
    [`pool-${STAMP}.log.gz`]: "aaaa",
    [`pool-${STAMP}.err`]: "bbbbbbbb",
    [`pool-${STAMP}.session`]: "cccccccccccc",
    [`night-A-${STAMP}.err`]: "dd",
    "gate-0123456789ab.log.gz": "eeeeee",
    [`mintlib-${STAMP}.log.gz`]: "ffffffffff",
  };
  for (const [name, text] of Object.entries(doomed)) await put(dir, name, text, old);
  await put(dir, "pool-increment_aaaaaaaaaaaa-2026-10-01T10-00-00Z.log", "old running log", 60 * DAY);
  const kept = {
    [`pool-increment_bbbbbbbbbbbb-2026-11-20T10-00-00Z.err`]: [old - MINUTE, "29 days and 23 hours 59 minutes"],
    [`pool-increment_cccccccccccc-2026-11-20T10-00-00Z.log.gz`]: [10 * DAY, "ten days"],
    [`pool-increment_0123456789ab-brief.md`]: [90 * DAY, "brief"],
    [`pool-increment_0123456789ab.report.md`]: [90 * DAY, "report"],
    "notes.txt": [90 * DAY, "notes"],
    "AGENTS.md": [90 * DAY, "agents"],
    "other-increment_0123456789ab.log": [90 * DAY, "unnamed lane"],
    "pool-increment_0123456789ab.txt": [90 * DAY, "not a log"],
    "watch/x.log": [90 * DAY, "in a subfolder"],
    "factory-health/old.err": [90 * DAY, "in a subfolder"],
  };
  for (const [name, [age, text]] of Object.entries(kept)) await put(dir, name, text, age);
  const before = await listing(dir);
  const lines = [];
  const result = await sweep({ lanesDir: dir, now: NOW, say: (line) => lines.push(line) });
  const text = lines.join("\n");
  const expected = [...Object.keys(doomed), "pool-increment_aaaaaaaaaaaa-2026-10-01T10-00-00Z.log"].sort();
  assert.deepEqual(names(result.deleted), expected);
  for (const one of result.deleted) {
    const original = doomed[one.name] ?? "old running log";
    assert.equal(one.bytes, Buffer.byteLength(original), `${one.name} reports its bytes`);
    assert.ok(text.includes(one.name), `${one.name} is printed`);
  }
  assert.match(text, /total/i);
  const after = await listing(dir);
  const goneLines = before.filter((entry) => !after.includes(entry));
  assert.equal(goneLines.length, expected.length, "only the deleted files are gone");
  for (const name of Object.keys(kept)) {
    assert.ok(after.some((entry) => entry.startsWith(`${name} `)), `${name} is kept`);
  }
  assert.deepEqual(result.gzipped, []);
});

test("27.2 · gzips a .log unchanged for a day into a .log.gz of the same text and time, and leaves one changed within the day", async (t) => {
  const dir = await folder(t);
  const body = `${"a line of a lane's output\n".repeat(400)}`;
  const day = `pool-increment_aaaaaaaaaaaa-2026-11-05T10-00-00Z.log`;
  const week = `gate-0123456789ab.log`;
  const fresh = `pool-increment_bbbbbbbbbbbb-2026-11-07T10-00-00Z.log`;
  const almost = `night-A-increment_cccccccccccc-2026-11-06T10-00-00Z.log`;
  await put(dir, day, body, DAY);
  await put(dir, week, `${body}week`, 7 * DAY);
  await put(dir, fresh, "still growing", 3 * MINUTE);
  await put(dir, almost, "nearly a day", DAY - MINUTE);
  const originals = { day: (await stat(join(dir, day))).mtimeMs, week: (await stat(join(dir, week))).mtimeMs };
  const lines = [];
  const result = await sweep({ lanesDir: dir, now: NOW, say: (line) => lines.push(line) });
  assert.deepEqual(names(result.gzipped), [day, week].sort());
  assert.equal(result.gzipped.find((one) => one.name === day).bytes, Buffer.byteLength(body));
  assert.deepEqual(result.deleted, []);
  const left = (await readdir(dir)).sort();
  assert.deepEqual(left, [almost, fresh, `${day}.gz`, `${week}.gz`].sort());
  assert.equal(gunzipSync(await readFile(join(dir, `${day}.gz`))).toString("utf8"), body);
  assert.equal(gunzipSync(await readFile(join(dir, `${week}.gz`))).toString("utf8"), `${body}week`);
  assert.equal((await stat(join(dir, `${day}.gz`))).mtimeMs, originals.day);
  assert.equal((await stat(join(dir, `${week}.gz`))).mtimeMs, originals.week);
  assert.equal(await readFile(join(dir, fresh), "utf8"), "still growing");
  const text = lines.join("\n");
  assert.ok(text.includes(day) && text.includes(week), "each gzipped file is printed");
});

test("27.3 · cuts factory-health/timer.log to its tail within the limit from a whole line, and leaves one at or under the limit alone", async (t) => {
  const dir = await folder(t);
  const rows = Array.from({ length: 60 }, (_, index) => `tick ${String(index).padStart(4, "0")} ok\n`);
  const original = rows.join("");
  const rowBytes = rows[0].length;
  const limit = 100;
  await put(dir, "factory-health/timer.log", original, 2 * DAY);
  const lines = [];
  const result = await sweep({ lanesDir: dir, now: NOW, timerLogLimit: limit, say: (line) => lines.push(line) });
  const left = await readFile(join(dir, "factory-health", "timer.log"), "utf8");
  assert.ok(Buffer.byteLength(left) <= limit, `at most ${limit} bytes are left, not ${Buffer.byteLength(left)}`);
  assert.ok(Buffer.byteLength(left) > limit - rowBytes, "the longest whole-line tail that fits is kept");
  assert.ok(original.endsWith(left), "what is left is the end of the log");
  assert.equal(original[original.length - left.length - 1], "\n", "it starts right after a newline");
  assert.match(left, /^tick \d{4} ok\n/);
  assert.equal(result.cut.bytes, original.length - left.length);
  assert.match(lines.join("\n"), /timer\.log/);
  assert.match(lines.join("\n"), new RegExp(String(result.cut.bytes)));

  const small = await folder(t);
  const exact = "x".repeat(limit - 1) + "\n";
  await put(small, "factory-health/timer.log", exact, 2 * DAY);
  const same = await sweep({ lanesDir: small, now: NOW, timerLogLimit: limit, say: () => {} });
  assert.equal(same.cut, null);
  assert.equal(await readFile(join(small, "factory-health", "timer.log"), "utf8"), exact);
});

test("27.3 · keeps a whole-line tail when a newline sits at the edge of the tail window", async (t) => {
  const dir = await folder(t);
  const rows = Array.from({ length: 20 }, (_, index) => `row ${String(index).padStart(2, "0")} ok\n`);
  const original = rows.join("");
  assert.equal(rows[0].length, 10);
  await put(dir, "factory-health/timer.log", original, 2 * DAY);
  await sweep({ lanesDir: dir, now: NOW, timerLogLimit: 100, say: () => {} });
  assert.equal(await readFile(join(dir, "factory-health", "timer.log"), "utf8"), rows.slice(10).join(""));

  const last = await folder(t);
  await put(last, "factory-health/timer.log", `${"A".repeat(200)}\nB`, 2 * DAY);
  const result = await sweep({ lanesDir: last, now: NOW, timerLogLimit: 100, say: () => {} });
  assert.equal(await readFile(join(last, "factory-health", "timer.log"), "utf8"), "B");
  assert.equal(result.cut.bytes, 201);
});

test("27.4 · a dry run names what it would delete, gzip and cut, with totals, and leaves every file as it was", async (t) => {
  const dir = await folder(t);
  const doomed = `pool-${STAMP}.err`;
  const packed = `pool-increment_aaaaaaaaaaaa-2026-11-05T10-00-00Z.log`;
  await put(dir, doomed, "gone soon", 45 * DAY);
  await put(dir, packed, "zip me ".repeat(50), 2 * DAY);
  await put(dir, "factory-health/timer.log", "tick ok\n".repeat(40), 2 * DAY);
  const before = await listing(dir);
  const lines = [];
  const result = await sweep({ lanesDir: dir, now: NOW, dryRun: true, timerLogLimit: 100, say: (line) => lines.push(line) });
  assert.deepEqual(await listing(dir), before);
  assert.deepEqual(names(result.deleted), [doomed]);
  assert.deepEqual(names(result.gzipped), [packed]);
  assert.deepEqual(result.cut && { name: result.cut.name.replace(/\\/g, "/").split("/").pop(), bytes: result.cut.bytes }, { name: "timer.log", bytes: 320 - 96 });
  const text = lines.join("\n");
  assert.ok(text.includes(doomed), "the file it would delete is named");
  assert.ok(text.includes(packed), "the file it would gzip is named");
  assert.match(text, /timer\.log/);
  assert.match(text, /total/i);
});
