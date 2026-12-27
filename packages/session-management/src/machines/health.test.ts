import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { setSetting } from "@storytree/project-and-caller";
import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { VerbRefusal, type DoorWords } from "@storytree/library/verbs";

import { concernsOf, healthSaid, linuxReadings, windowsReadings, type DiskBlocks, type LinuxSources, type WindowsSources } from "./health.js";
import { healthVerb } from "./verbs.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
const LIMITS = { memoryGB: 6, load: 12, diskPercent: 85 };
const NOW = new Date("2026-10-21T12:00:00Z");
const GB = 1024 ** 3;

function disk(size: number, used: number): DiskBlocks {
  return { bsize: 4096, blocks: (size * GB) / 4096, bfree: ((size - used) * GB) / 4096, bavail: ((size - used) * GB) / 4096 };
}

function linux(availableGB: number, load15: number, diskUsedGB: number): LinuxSources {
  return {
    now: NOW,
    uptimeSeconds: 2 * 86_400,
    meminfo: `MemTotal:       ${32 * 1024 * 1024} kB\nMemFree:          100000 kB\nMemAvailable:   ${availableGB * 1024 * 1024} kB\n`,
    loadavg: [1, 2, load15],
    disk: () => disk(100, diskUsedGB),
  };
}

function windows(freeGB: number, queue: string, diskUsedGB: number): WindowsSources {
  return { now: NOW, uptimeSeconds: 3600, freeBytes: freeGB * GB, totalBytes: 16 * GB, queue: () => queue, drive: "C:\\", disk: () => disk(200, diskUsedGB) };
}

test("11.5 · On Linux, machine health reads the boot time, MemAvailable, the 15-minute load and the root disk, and names a concern for memory under its limit, load over it and a disk fuller than it, or a reading it could not take", () => {
  const healthy = linuxReadings(linux(20, 3, 40));
  assert.equal(healthy.bootedAt.toISOString(), "2026-10-19T12:00:00.000Z");
  assert.deepEqual([healthy.memory?.availableGB, healthy.memory?.totalGB, healthy.load?.value, healthy.disk?.path, healthy.disk?.fullPercent], [20, 32, 3, "/", 40]);
  assert.deepEqual(concernsOf(healthy, LIMITS), []);

  const strained = linuxReadings(linux(4, 14.5, 90));
  assert.deepEqual(concernsOf(strained, LIMITS), [
    "memory: 4.0 GB available, under 6 GB",
    "load: 15-minute load 14.50, over 12",
    "disk: / 90% full, over 85%",
  ]);
  assert.deepEqual(concernsOf(strained, { memoryGB: 3, load: 15, diskPercent: 95 }), [], "the limits are what decide");

  const unread = linuxReadings({ ...linux(20, 3, 40), meminfo: "", disk: () => { throw new Error("EACCES: statfs /"); } });
  assert.deepEqual(concernsOf(unread, LIMITS), ["unread memory: /proc/meminfo gives no MemAvailable and MemTotal", "unread disk /: EACCES: statfs /"]);
});

test("11.6 · On Windows, machine health reads the boot time, the memory available, the processor queue and the system drive, and names a concern for each past its limit, or a queue PowerShell could not give", () => {
  const healthy = windowsReadings(windows(10, "2\r\n", 50));
  assert.equal(healthy.platform, "Windows");
  assert.equal(healthy.bootedAt.toISOString(), "2026-10-21T11:00:00.000Z");
  assert.deepEqual([healthy.memory?.availableGB, healthy.load?.what, healthy.load?.value, healthy.disk?.path, healthy.disk?.fullPercent], [10, "processor queue", 2, "C:\\", 25]);
  assert.deepEqual(concernsOf(healthy, LIMITS), []);

  const strained = windowsReadings(windows(2, "13", 190));
  assert.deepEqual(concernsOf(strained, LIMITS), [
    "memory: 2.0 GB available, under 6 GB",
    "load: processor queue 13, over 12",
    "disk: C:\\ 95% full, over 85%",
  ]);

  const failed = windowsReadings({ ...windows(10, "", 50), queue: () => { throw new Error("spawn powershell.exe ENOENT"); } });
  assert.deepEqual(concernsOf(failed, LIMITS), ["unread processor queue: spawn powershell.exe ENOENT"]);
  assert.deepEqual(concernsOf(windowsReadings(windows(10, "Access denied", 50)), LIMITS), ['unread processor queue: PowerShell said "Access denied", not a number']);
});

test("11.7 · `storytree machine health` reads the machine against the limits in settings: concerns come first and refuse, so the command exits 1, offering no next step, and a healthy machine answers with each reading", async () => {
  await withTempDir(async (home) => {
    const strained = linuxReadings(linux(4, 3, 40));
    const refused = await healthVerb(() => strained).act({}, { folder: home, home }, WORDS).then(() => undefined, (error: unknown) => error);
    assert.ok(refused instanceof VerbRefusal, "a concern refuses");
    assert.equal(refused.misuse, false);
    assert.deepEqual(refused.next, [], "it offers no `settings show`: each concern names its limit (ADR-1090)");
    assert.match(refused.message, /^1 concern on [^\n]+:\n {2}- memory: 4\.0 GB available, under 6 GB\n\nLinux, up since 2026-10-19 12:00 UTC\nmemory: 4\.0 GB available of 32\.0 GB\nload: 15-minute load 3\ndisk: \/ 40% full, 60\.0 GB free of 100\.0 GB$/);

    setSetting("health-memory", "3", home);
    const answer = await healthVerb(() => strained).act({}, { folder: home, home }, WORDS);
    assert.match(answer.text, /^No concerns on [^\n]+\.\n\nLinux, up since/);
    assert.deepEqual(answer.data?.concerns, []);
  });
  assert.equal(healthSaid(linuxReadings(linux(20, 3, 40)), [], "mint").split("\n")[0], "No concerns on mint.");
});

const DAY_MS = 24 * 60 * 60_000;

function secondsAgo(days: number): number {
  return Math.floor((Date.now() - days * DAY_MS) / 1000);
}

function headReflog(folder: string): string {
  return path.resolve(folder, git(folder, "rev-parse", "--git-path", "logs/HEAD").trim());
}

function dateReflog(folder: string, days: number, newestDays = days): void {
  const log = headReflog(folder);
  const entries = readFileSync(log, "utf8").trimEnd().split("\n");
  const dated = entries.map((entry, at) => entry.replace(/> \d+ /, `> ${secondsAgo(at === entries.length - 1 ? newestDays : days)} `));
  writeFileSync(log, `${dated.join("\n")}\n`);
}

function ageFile(file: string, days: number): void {
  const then = new Date(Date.now() - days * DAY_MS);
  utimesSync(file, then, then);
}

function writeAged(folder: string, file: string, days: number): void {
  const target = path.join(folder, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, `${file}\n`);
  ageFile(target, days);
}

function ageHeadFile(folder: string, days: number): void {
  ageFile(path.resolve(folder, git(folder, "rev-parse", "--git-path", "HEAD").trim()), days);
}

function commitDated(folder: string, message: string, days: number): void {
  execFileSync("git", ["-c", "user.name=storytree test", "-c", "user.email=test@storytree.invalid", "commit", "-q", "--allow-empty", "-m", message], {
    cwd: folder,
    env: { ...process.env, GIT_COMMITTER_DATE: `${secondsAgo(days)} +0000` },
    stdio: "ignore",
  });
}

test("11.9 · `storytree machine health` lists each worktree under the main checkout's .claude/worktrees idle 7 days that has commits on no origin branch or uncommitted or untracked files, with its path, branch, unpushed commit count, uncommitted file count and idle days, counting each file in a wholly untracked folder and leaving out a worktree where one of those was edited 1 day ago, still after git gc has rewritten or emptied its HEAD reflog, and the listing alone does not refuse", async () => {
  await withTempDir(async (dir) => {
    const repo = path.join(dir, "site");
    const origin = path.join(dir, "origin.git");
    git(dir, "init", "-q", "-b", "main", repo);
    writeFileSync(path.join(repo, "a.txt"), "a\n");
    git(repo, "add", "a.txt");
    git(repo, "commit", "-q", "-m", "first");
    git(dir, "init", "-q", "--bare", "-b", "main", origin);
    git(repo, "remote", "add", "origin", origin);
    git(repo, "push", "-q", "origin", "main");
    const tree = (parent: string, name: string) => {
      const folder = path.join(parent, name);
      git(repo, "worktree", "add", "-q", "-b", `claude/${name}`, folder, "main");
      return folder;
    };
    const trees = path.join(repo, ".claude", "worktrees");
    const commit = (folder: string, count: number) => {
      for (let n = 0; n < count; n++) git(folder, "commit", "-q", "--allow-empty", "-m", `work ${n} on ${path.basename(folder)}`);
    };

    const ahead = tree(trees, "ahead");
    commit(ahead, 2);
    const dirty = tree(trees, "dirty");
    commit(dirty, 1);
    git(dirty, "push", "-q", "origin", "HEAD:refs/heads/claude/dirty");
    writeFileSync(path.join(dirty, "a.txt"), "changed\n");
    writeFileSync(path.join(dirty, "one.txt"), "1\n");
    writeFileSync(path.join(dirty, "two.txt"), "2\n");
    for (const file of ["notes/one.txt", "notes/two.txt", "notes/deeper/three.txt"]) writeAged(dirty, file, 9);
    for (const folder of ["notes/deeper", "notes"]) ageFile(path.join(dirty, folder), 9);
    const edited = tree(trees, "edited");
    writeAged(edited, "draft/old.txt", 10);
    writeAged(edited, "draft/deeper/fresh.txt", 1);
    for (const folder of ["draft/deeper", "draft"]) ageFile(path.join(edited, folder), 10);
    const deleted = tree(trees, "deleted");
    commit(deleted, 1);
    git(deleted, "push", "-q", "origin", "HEAD:refs/heads/claude/deleted");
    rmSync(path.join(deleted, "a.txt"));
    const pushed = tree(trees, "pushed");
    commit(pushed, 1);
    git(pushed, "push", "-q", "origin", "HEAD:refs/heads/claude/pushed");
    const recent = tree(trees, "recent");
    commit(recent, 1);
    const outside = tree(dir, "outside");
    commit(outside, 1);

    const oldHead = tree(trees, "old-head");
    commitDated(oldHead, "work on old-head", 120);
    const oldCommit = tree(trees, "old-commit");
    commitDated(oldCommit, "work on old-commit", 100);

    dateReflog(ahead, 9);
    dateReflog(dirty, 12);
    ageFile(path.join(dirty, "a.txt"), 9);
    ageFile(path.join(dirty, "one.txt"), 8 + 2 / 24);
    ageFile(path.join(dirty, "two.txt"), 11);
    dateReflog(edited, 10);
    dateReflog(deleted, 10);
    dateReflog(pushed, 8);
    dateReflog(recent, 30, 1);
    dateReflog(outside, 8);
    dateReflog(oldHead, 100);
    ageHeadFile(oldHead, 100);
    dateReflog(oldCommit, 100);
    ageHeadFile(oldCommit, 120);
    git(repo, "-c", "gc.reflogExpire=90.days", "-c", "gc.reflogExpireUnreachable=30.days", "gc", "-q");
    for (const folder of [oldHead, oldCommit]) assert.equal(readFileSync(headReflog(folder), "utf8"), "", "git gc emptied the reflog");

    const answer = await healthVerb(() => linuxReadings(linux(20, 3, 40))).act({}, { folder: pushed, home: dir }, WORDS);

    assert.deepEqual(answer.data?.concerns, [], "a listing is not a concern");
    assert.match(answer.text, /^No concerns on [^\n]+\./);
    const listed = answer.text.split("\n").filter((line) => line.includes(path.join(".claude", "worktrees"))).map((line) => line.trim().split(/\s{2,}/));
    assert.deepEqual(
      listed.sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      [
        [ahead, "claude/ahead", "2 unpushed", "0 uncommitted", "idle 9 days"],
        [deleted, "claude/deleted", "0 unpushed", "1 uncommitted", "idle 10 days"],
        [dirty, "claude/dirty", "0 unpushed", "6 uncommitted", "idle 8 days"],
        [oldCommit, "claude/old-commit", "1 unpushed", "0 uncommitted", "idle 100 days"],
        [oldHead, "claude/old-head", "1 unpushed", "0 uncommitted", "idle 100 days"],
      ],
    );
    assert.equal(answer.text.includes(outside), false, "a worktree outside .claude/worktrees is not listed");
  });
});
