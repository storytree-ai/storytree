import assert from "node:assert/strict";
import { execFile } from "node:child_process";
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
const SCRIPT = join(import.meta.dirname, "sweep.mjs");

async function folder(t) {
  const path = await mkdtemp(join(tmpdir(), "sweep-"));
  t.after(() => removeTemp(path));
  return path;
}

async function put(dir, name, text, ageMs, now = NOW) {
  const path = join(dir, name);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, text);
  const when = new Date(now - ageMs);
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

async function sweepable(dir, stamp) {
  await put(dir, `pool-${stamp}.err`, "old enough to delete", 45 * DAY, Date.now());
  await put(dir, `gate-${stamp}.log`, "old enough to gzip", 2 * DAY, Date.now());
}

async function sandbox(t) {
  const root = await folder(t);
  const home = join(root, "home");
  const lanes = join(home, "storytree-lanes");
  const bin = join(root, "bin");
  const calls = join(root, "calls");
  await mkdir(bin);
  for (const [name, then] of [["loginctl", "echo Linger=yes"], ["systemctl", ""]]) {
    await writeFile(join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${calls}'\n${then}\n`, { mode: 0o755 });
  }
  await sweepable(lanes, STAMP);
  const run = (args) => new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, ...args], { cwd: home, env: { HOME: home, USERPROFILE: home, PATH: bin } }, (error, stdout, stderr) => {
      resolve({ status: error ? error.code : 0, stdout, stderr, said: `${args.join(" ")}\n${stdout}${stderr}` });
    });
  });
  const called = () => readFile(calls, "utf8").catch((error) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  return { home, lanes, run, called };
}

async function attempt(t, args) {
  const box = await sandbox(t);
  const before = await listing(box.home);
  const run = await box.run(args);
  return { ...run, before, after: await listing(box.home), calls: await box.called() };
}

const files = async (dir) => (await readdir(dir)).sort();

test("27.5 · --help, alone, beside other arguments or after install, prints the usage, exits 0, and sweeps and installs nothing", async (t) => {
  const cases = [
    ["--help"],
    ["--dry-run", "--help"],
    ["--lanes", "storytree-lanes", "--help"],
    ["--unknown", "--help"],
    ["install", "--help"],
    ["install", "--dry-run", "--help"],
  ];
  const runs = await Promise.all(cases.map((args) => attempt(t, args)));
  for (const run of runs) {
    assert.equal(run.status, 0, run.said);
    assert.deepEqual(run.after, run.before, `the home is left as it was: ${run.said}`);
    assert.equal(run.calls, "", `no timer is installed: ${run.said}`);
    assert.equal(run.stderr, "", run.said);
    assert.equal(run.stdout, runs[0].stdout, `the same usage: ${run.said}`);
  }
  for (const named of [/\bsweep/i, /--dry-run/, /--lanes/, /\binstall\b/]) assert.match(runs[0].stdout, named);
  assert.doesNotMatch(runs[0].stdout, /^(DRY RUN|total:)/m);
});

test("27.6 · an argument the command does not know, or a --lanes with no folder, is named beside the usage on stderr with exit 1, and nothing is swept or installed", async (t) => {
  const cases = [
    [["--dry-runs"], "--dry-runs"],
    [["--lanes=storytree-lanes"], "--lanes=storytree-lanes"],
    [["yesterday"], "yesterday"],
    [["--dry-run", "--verbose"], "--verbose"],
    [["--lanes", "storytree-lanes", "more-lanes"], "more-lanes"],
    [["--lanes"], "--lanes"],
    [["--lanes", "--dry-run"], "--lanes"],
    [["install", "--verbose"], "--verbose"],
    [["install", "--lanes", "storytree-lanes"], "--lanes"],
  ];
  const [help, ...runs] = await Promise.all([attempt(t, ["--help"]), ...cases.map(([args]) => attempt(t, args))]);
  const usage = help.stdout.trim();
  for (const [index, run] of runs.entries()) {
    const unknown = cases[index][1];
    assert.equal(run.status, 1, run.said);
    assert.deepEqual(run.after, run.before, `the home is left as it was: ${run.said}`);
    assert.equal(run.calls, "", `no timer is installed: ${run.said}`);
    assert.equal(run.stdout, "", run.said);
    assert.match(usage, /--lanes/, `--help gives the usage: ${help.said}`);
    assert.ok(run.stderr.includes(usage), `the usage is on stderr: ${run.said}`);
    assert.ok(run.stderr.replace(usage, "").includes(unknown), `${unknown} is named beside the usage: ${run.said}`);
  }
});

test("27.6 · with no argument the command sweeps the home's lanes folder, --lanes <dir> sweeps that folder instead, and --dry-run changes neither", async (t) => {
  const other = "increment_ffffffffffff-2026-11-01T10-00-00Z";
  const swept = async (args) => {
    const box = await sandbox(t);
    const elsewhere = join(box.home, "elsewhere");
    await sweepable(elsewhere, other);
    const before = await listing(box.home);
    const run = await box.run(args);
    assert.equal(run.status, 0, run.said);
    return { ...run, before, after: await listing(box.home), lanes: await files(box.lanes), elsewhere: await files(elsewhere) };
  };
  const [bare, pointed, dry, dryPointed] = await Promise.all([
    swept([]),
    swept(["--lanes", "elsewhere"]),
    swept(["--dry-run"]),
    swept(["--dry-run", "--lanes", "elsewhere"]),
  ]);
  const untouched = (stamp) => [`gate-${stamp}.log`, `pool-${stamp}.err`];
  assert.deepEqual(bare.lanes, [`gate-${STAMP}.log.gz`], bare.said);
  assert.deepEqual(bare.elsewhere, untouched(other), bare.said);
  assert.deepEqual(pointed.elsewhere, [`gate-${other}.log.gz`], pointed.said);
  assert.deepEqual(pointed.lanes, untouched(STAMP), pointed.said);
  assert.deepEqual(dry.after, dry.before, dry.said);
  assert.ok(dry.stdout.includes(`DRY RUN delete pool-${STAMP}.err`), dry.said);
  assert.deepEqual(dryPointed.after, dryPointed.before, dryPointed.said);
  assert.ok(dryPointed.stdout.includes(`DRY RUN delete pool-${other}.err`), dryPointed.said);
});

test("27.6 · install and install --dry-run are still accepted, and the service installed runs the sweep with no argument", { skip: process.platform === "win32" && "platform:posix: the stand-in loginctl and systemctl are shell scripts" }, async (t) => {
  const [dry, real] = await Promise.all([sandbox(t), sandbox(t)]);
  const [before, kept] = [await listing(dry.home), await listing(real.lanes)];
  const [rehearsed, installed] = await Promise.all([dry.run(["install", "--dry-run"]), real.run(["install"])]);
  assert.equal(rehearsed.status, 0, rehearsed.said);
  assert.match(rehearsed.stdout, /^DRY RUN write .*storytree-lanes-sweep\.timer$/m, rehearsed.said);
  assert.deepEqual(await listing(dry.home), before, rehearsed.said);
  assert.doesNotMatch(await dry.called(), /^systemctl /m, rehearsed.said);
  assert.equal(installed.status, 0, installed.said);
  const service = await readFile(join(real.home, ".config", "systemd", "user", "storytree-lanes-sweep.service"), "utf8");
  assert.equal(service.split("\n").find((line) => line.startsWith("ExecStart=")), `ExecStart=${process.execPath} ${SCRIPT}`);
  assert.match(await real.called(), /^systemctl --user enable --now storytree-lanes-sweep\.timer$/m, installed.said);
  assert.deepEqual((await listing(real.lanes)).filter((entry) => !entry.startsWith("sweep/")), kept, installed.said);
});

test("27.7 · with no --lanes the sweep sweeps the lanes folder the pool configuration names, and the timer it installs logs there", { skip: process.platform === "win32" && "platform:posix: the stand-in loginctl and systemctl are shell scripts" }, async (t) => {
  const other = "increment_ffffffffffff-2026-11-01T10-00-00Z";
  const box = await sandbox(t);
  const elsewhere = join(box.home, "pool-elsewhere");
  await sweepable(elsewhere, other);
  await mkdir(join(box.home, ".storytree"));
  await writeFile(join(box.home, ".storytree", "agent-pool.json"), JSON.stringify({ lanes: "~/pool-elsewhere" }));

  const swept = await box.run([]);
  assert.equal(swept.status, 0, swept.said);
  assert.deepEqual(await files(elsewhere), [`gate-${other}.log.gz`], swept.said);
  assert.deepEqual(await files(box.lanes), [`gate-${STAMP}.log`, `pool-${STAMP}.err`], swept.said);

  const installed = await box.run(["install"]);
  assert.equal(installed.status, 0, installed.said);
  const service = await readFile(join(box.home, ".config", "systemd", "user", "storytree-lanes-sweep.service"), "utf8");
  const log = join(elsewhere, "sweep", "sweep.log");
  assert.deepEqual(service.split("\n").filter((line) => line.startsWith("Standard")), [`StandardOutput=append:${log}`, `StandardError=append:${log}`]);
});
