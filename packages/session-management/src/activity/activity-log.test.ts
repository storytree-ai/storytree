import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { connect, type Line, type NewLine } from "@storytree/library";
import { leasesPool, queueOf, takeLease } from "@storytree/leases";
import pg from "pg";

import { withTempDir } from "@storytree/project-and-caller/testing/folders";
import { waitUntil } from "@storytree/test-waits";
import { databasesOnTestServer, dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { selectLines } from "./bounded.js";
import { ACTIVITY_DATABASE, cachedLines, forgetProjectActivity, openActivityLog, type ActivityLog, type LinesCache } from "./index.js";

const WRITER = fileURLToPath(new URL("../testing/activity-writer.ts", import.meta.url));

async function withLog(body: (log: ActivityLog) => Promise<void>): Promise<void> {
  const log = await openActivityLog(testServerUrl());
  try {
    await body(log);
  } finally {
    await log.close();
  }
}

function writeFromAnotherProcess(project: string, session: string, count: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", WRITER, testServerUrl(), project, session, String(count)], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`the writer for ${session} exited ${code}: ${stderr}`))));
  });
}

function commandOf(line: Line): string {
  assert.equal(line.kind, "command-run");
  return line.command;
}

test("2.1 two separate processes write lines for two sessions, and reading from the start returns every line once, in the order written", async () => {
  const project = uniqueProjectName();
  const count = 60;
  await withLog(async (log) => {
    let writing = true;
    const writers = Promise.all(["A", "B"].map((session) => writeFromAnotherProcess(project, session, count))).finally(() => {
      writing = false;
    });
    const followed: Line[] = [];
    let cursor = 0;
    while (writing) {
      const read = await log.since(project, cursor);
      followed.push(...read.lines);
      cursor = read.cursor;
    }
    await writers;
    followed.push(...(await log.since(project, cursor)).lines);

    const all = (await log.since(project, 0)).lines;
    assert.equal(all.length, 2 * count, "every line, once");
    assert.equal(new Set(all.map((line) => line.seq)).size, all.length, "no line twice");
    assert.deepEqual(
      followed.map((line) => line.seq),
      all.map((line) => line.seq),
      "reading along as they wrote saw the same lines, in the same order",
    );
    for (let index = 1; index < all.length; index++) {
      assert.ok(all[index]!.seq > all[index - 1]!.seq, "numbered in the order read back");
    }
    const steps = Array.from({ length: count }, (_, index) => `step ${index + 1}`);
    for (const session of ["A", "B"]) {
      assert.deepEqual(
        all.filter((line) => line.session === session).map(commandOf),
        steps,
        `session ${session}'s lines in the order it wrote them`,
      );
    }
  });
});

test('2.2 reading "since line N" returns only the lines after N, in order, each carrying the number to pass next time', async () => {
  const project = uniqueProjectName();
  await withLog(async (log) => {
    const written: Line[] = [];
    for (let step = 1; step <= 8; step++) {
      written.push(await log.append(project, { session: "s", harness: "codex", source: "hook", kind: "command-run", command: `step ${step}` }));
    }
    const read = await log.since(project, written[4]!.seq);
    assert.deepEqual(read.lines.map(commandOf), ["step 6", "step 7", "step 8"]);
    assert.deepEqual(read.lines, written.slice(5), "each line as appending it returned it");
    assert.equal(read.cursor, written[7]!.seq, "the cursor to pass next time is the last line's number");
    assert.deepEqual(await log.since(project, read.cursor), { lines: [], cursor: read.cursor }, "nothing newer: no lines, the same cursor");
    assert.deepEqual(
      written.map(({ project: of, session, harness, source }) => ({ of, session, harness, source })),
      Array.from({ length: 8 }, () => ({ of: project, session: "s", harness: "codex", source: "hook" })),
    );
  });
});

test("a reader that asks again and again, through a lines cache, fetches a project's log from the start once and then only from its cursor, and sees each line added in between", async () => {
  const project = uniqueProjectName();
  await withLog(async (log) => {
    const asked: number[] = [];
    const watched: ActivityLog = Object.assign(Object.create(log) as ActivityLog, {
      since: (of: string, cursor: number) => (asked.push(cursor), log.since(of, cursor)),
    });
    const cache: LinesCache = new Map();
    await log.append(project, { session: "A", source: "hook", kind: "session-started" });
    const first = await cachedLines(watched, project, cache);
    await log.append(project, { session: "A", source: "hook", kind: "session-ended" });
    const [second, third] = await Promise.all([cachedLines(watched, project, cache), cachedLines(watched, project, cache)]);

    assert.deepEqual(first.map(({ kind }) => kind), ["session-started"]);
    assert.deepEqual(second.map(({ kind }) => kind), ["session-started", "session-ended"], "the line added in between is seen");
    assert.deepEqual(third, second, "two asks at once read each line once");
    assert.deepEqual(asked, [0, first[0]!.seq, second[1]!.seq], "from the start once, then only from the cursor");
  });
});

test("2.12 a log opened in a storytree home whose settings name an experiment and arm stamps both on every line it writes; one opened in a home naming none writes its lines without them", async () => {
  const project = uniqueProjectName();
  await withTempDir(async (home) => {
    writeFileSync(path.join(home, "settings.json"), JSON.stringify({ experiment: { name: "twin-build", arm: "map-reads-off" } }));
    const armed = await openActivityLog(testServerUrl(), { home });
    try {
      await armed.append(project, { session: "lane-1", source: "hook", kind: "file-edited", files: ["a.ts"] });
      await armed.locked(project, async (writer) => {
        await writer.append({ session: "lane-1", source: "tool", kind: "door-answered", door: "tool", verb: "focus", outcome: "denied-by-arm", next: [] });
      });
    } finally {
      await armed.close();
    }
  });
  await withTempDir(async (home) => {
    const plain = await openActivityLog(testServerUrl(), { home });
    try {
      await plain.append(project, { session: "real-1", source: "hook", kind: "file-edited", files: ["b.ts"] });
      const labels = (await plain.since(project, 0)).lines.map((line) => [line.session, line.kind, line.experiment, line.arm]);
      assert.deepEqual(labels, [
        ["lane-1", "file-edited", "twin-build", "map-reads-off"],
        ["lane-1", "door-answered", "twin-build", "map-reads-off"],
        ["real-1", "file-edited", undefined, undefined],
      ]);
    } finally {
      await plain.close();
    }
  });
});

test('2.3 lines written for project "site" never appear when reading project "app"', async () => {
  const site = uniqueProjectName();
  const app = uniqueProjectName();
  await withLog(async (log) => {
    await log.append(site, { session: "s1", source: "hook", kind: "file-edited", files: ["index.html"] });
    const appLine = await log.append(app, { session: "s2", source: "hook", kind: "file-edited", files: ["main.ts"] });
    await log.append(site, { session: "s1", source: "hook", kind: "command-run", command: "npm test" });

    const siteLines = (await log.since(site, 0)).lines;
    assert.deepEqual(siteLines.map((line) => [line.project, line.session, line.kind]), [
      [site, "s1", "file-edited"],
      [site, "s1", "command-run"],
    ]);
    assert.deepEqual((await log.since(app, 0)).lines, [appLine]);
    assert.deepEqual((await log.since(app, appLine.seq)).lines, [], "site's later line is not app's, whatever its number");
  });
});

test("2.6 a line may name the earlier line of its own project's log that caused it, and reads back naming it; one naming a line its project's log does not hold is refused, and nothing is written", async () => {
  const site = uniqueProjectName();
  const app = uniqueProjectName();
  await withLog(async (log) => {
    const request = await log.append(app, { session: "s1", source: "hook", kind: "tool-requested", tool: "open", call: "c1", agent: "orchestrator" });
    const elsewhere = await log.append(site, { session: "s2", source: "hook", kind: "session-started" });
    const called = await log.append(app, { session: "s1", source: "tool", kind: "tool-called", tool: "open", causedBy: request.seq });
    assert.equal((await log.since(app, request.seq)).lines[0]?.causedBy, request.seq);
    assert.equal(called.causedBy, request.seq);

    for (const causedBy of [elsewhere.seq, called.seq + 1_000_000]) {
      await assert.rejects(log.append(app, { session: "s1", source: "tool", kind: "tool-called", tool: "open", causedBy }), /cause/);
      await assert.rejects(log.locked(app, (locked) => locked.append({ session: "s1", source: "tool", kind: "tool-called", tool: "open", causedBy })), /cause/);
    }
    assert.deepEqual((await log.since(app, called.seq)).lines, [], "a refused line is never written");
  });
});

test("2.4 the log never shows up in the library's list of projects, and writing lines leaves the library's own records and change feed untouched", async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  try {
    const library = await storytree.openProject(project);
    await library.addStory({ title: "Visitor can sign up" });
    const before = await library.changesSince(0);
    const tree = await library.projectTree();

    await withLog(async (log) => {
      await log.append(project, { session: "s", harness: "claude-code", source: "hook", kind: "session-started", folder: "/work/site", how: "startup" });
      await log.append(project, { session: "s", source: "tool", kind: "claimed", capability: "capability_1", reason: "building the email form" });
      await log.append(project, { session: "s", source: "tool", kind: "note-read", note: "memory_1", found: "search", read: "peek" });
    });

    assert.deepEqual(await library.changesSince(before.cursor), { changes: [], cursor: before.cursor }, "the change feed is untouched");
    assert.deepEqual(await library.projectTree(), tree, "the records are untouched");

    assert.ok((await databasesOnTestServer()).includes(ACTIVITY_DATABASE), "the log lives on the same server");
    const projects = await storytree.listProjects();
    assert.ok(projects.includes(project));
    assert.equal(
      projects.some((name) => `storytree_${name}` === ACTIVITY_DATABASE || name === ACTIVITY_DATABASE),
      false,
      "the log's database is not listed as a project",
    );
  } finally {
    await storytree.close();
    await dropTestProjects([project]);
  }
});

test("2.22 · ActivityLog.leases returns the lease pool on its own server whether the log was opened with the test server URL or an existing Storytree server, and an independent pool sees each lease written", async () => {
  const storytree = await connect({ url: testServerUrl() });
  try {
    for (const openedWith of ["url", "server"] as const) {
      const log = await openActivityLog(openedWith === "url" ? testServerUrl() : storytree);
      try {
        const key = `activity-leases-${openedWith}-${uniqueProjectName()}`;
        const session = `activity-${openedWith}`;
        const lease = await takeLease({
          db: await log.leases(),
          key,
          capacity: 1,
          holder: { reason: "activity lease pool", machine: "mint", pid: process.pid, session },
          alive: () => true,
        });
        const independent = await leasesPool(storytree);
        assert.deepEqual(
          (await queueOf(independent, key)).map((entry) => ({ key: entry.key, session: entry.session, ticket: entry.ticket })),
          [{ key, session, ticket: lease.ticket }],
          `${openedWith}: the independently opened lease pool sees the ticket written through the log`,
        );
        await lease.release();
        assert.deepEqual(await queueOf(independent, key), []);
      } finally {
        await log.close();
      }
    }
  } finally {
    await storytree.close();
  }
});

test("2.7 a bounded read sends only the lines it asks for, oldest first: by kind, session, cursor and time window, by a field's value, values or absence, by a field carried, the latest for each key, the newest or oldest few, and inside folders whatever their case or slashes, with the fields it never reads left out", async () => {
  const project = uniqueProjectName();
  await withLog(async (log) => {
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const write = (line: Record<string, unknown>, minutesAgo = 0) => log.append(project, { source: "hook", ...line } as NewLine, minutesAgo === 0 ? {} : { at: at(minutesAgo) });
    const old = await write({ session: "A", kind: "command-started", command: "x".repeat(2_000), call: "c1", folder: "C:\\Work\\Site" }, 120);
    const finish = await write({ session: "A", kind: "command-run", command: "x".repeat(2_000), call: "c1", folder: "C:\\Work\\Site\\pkg" }, 119);
    const edit = await write({ session: "B", kind: "file-edited", files: ["src/a.ts"], folder: "/work/other", machine: "mint", transcript: "/t/b.jsonl" }, 30);
    const call = await write({ session: "B", kind: "tool-requested", tool: "open", call: "call-9", agent: "orchestrator", folder: "/work/other" }, 20);
    const state1 = await write({ session: "W", kind: "branch-state", of: "feat", open: true, how: "ahead" }, 10);
    const state2 = await write({ session: "W", kind: "branch-state", of: "feat", open: false, how: "merged", pr: 4 }, 5);
    const other = await write({ session: "W", kind: "branch-state", of: "fix", open: true, how: "ahead" }, 4);
    const seqs = (lines: readonly Line[]) => lines.map((line) => line.seq);

    assert.deepEqual(seqs(await log.lines(project, { kinds: ["branch-state"] })), [state1.seq, state2.seq, other.seq], "by kind, oldest first");
    assert.deepEqual(seqs(await log.lines(project, { sessions: ["A", "B"], after: old.seq })), [finish.seq, edit.seq, call.seq], "by session, after a cursor");
    assert.deepEqual(seqs(await log.lines(project, { since: at(25) })), [call.seq, state1.seq, state2.seq, other.seq], "written since a time");
    assert.deepEqual(seqs(await log.lines(project, { until: at(10) })), [old.seq, finish.seq, edit.seq, call.seq, state1.seq], "written at a time or earlier");
    assert.deepEqual(seqs(await log.lines(project, { since: at(25), until: at(10) })), [call.seq, state1.seq], "written inside a window");
    assert.deepEqual(seqs(await log.lines(project, { where: { call: "call-9" } })), [call.seq], "by a field's value");
    assert.deepEqual(seqs(await log.lines(project, { where: { of: ["fix", "none"] } })), [other.seq], "by one of a field's values");
    assert.deepEqual(seqs(await log.lines(project, { where: { machine: null, session: "B" } })), [call.seq], "by a field's absence");
    assert.deepEqual(seqs(await log.lines(project, { has: ["transcript"] })), [edit.seq], "by a field carried");
    assert.deepEqual(seqs(await log.lines(project, { kinds: ["branch-state"], latestBy: ["of"] })), [state2.seq, other.seq], "the latest for each key");
    assert.deepEqual(seqs(await log.lines(project, { newest: 2 })), [state2.seq, other.seq], "the newest few, oldest first");
    assert.deepEqual(seqs(await log.lines(project, { oldest: 2 })), [old.seq, finish.seq], "the oldest few");
    assert.deepEqual(seqs(await log.lines(project, { within: ["c:/work/site/"] })), [old.seq, finish.seq], "inside a folder, whatever its case or slashes");
    assert.deepEqual(seqs(await log.lines(project, { within: ["/work/oth"] })), [], "a folder's name is no prefix of another's");

    const [slim] = await log.lines(project, { kinds: ["command-started"], omit: ["command"] });
    assert.deepEqual({ ...slim, command: undefined }, { ...old, command: undefined });
    assert.equal((slim as { command?: string }).command, undefined, "a field left out is not sent");
    assert.deepEqual(await log.lines(project, { sessions: [] }), [], "no sessions, no lines");
  });
});

test("2.8 a read inside folders, latest line per session, on a log of many lines elsewhere is served by an index: it never scans the project's whole log", async () => {
  const project = uniqueProjectName();
  const url = new URL(testServerUrl());
  url.pathname = `/${ACTIVITY_DATABASE}`;
  await withLog(async (log) => {
    const inside = await log.append(project, { session: "A", source: "hook", kind: "turn-ended", folder: "C:\\Work\\Tree\\pkg" } as NewLine);
    const client = new pg.Client({ connectionString: url.href });
    await client.connect();
    try {
      await client.query(
        `INSERT INTO activity (project, session, source, kind, folder, detail)
         SELECT $1, 's' || (i % 50), 'hook', 'turn-ended', '/work/other-' || (i % 200), '{}'::jsonb FROM generate_series(1, 50000) AS i`,
        [project],
      );
      await client.query("ANALYZE activity");
      const read = selectLines(project, { within: ["c:/work/tree"], latestBy: ["session"], omit: ["command", "files", "transcript"] });
      const { rows } = await client.query<{ "QUERY PLAN": string }>(`EXPLAIN ${read.text}`, read.values);
      const plan = rows.map((row) => row["QUERY PLAN"]).join("\n");
      assert.doesNotMatch(plan, /Seq Scan on activity/, plan);
      assert.deepEqual((await log.lines(project, { within: ["c:/work/tree"], latestBy: ["session"] })).map((line) => line.seq), [inside.seq]);
    } finally {
      await client.query("DELETE FROM activity WHERE project = $1", [project]);
      await client.end();
    }
  });
});

test("2.11 a line appended for a hook event is not added again when the log holds a line exactly like it, of the same event, that came the other way within two minutes of its time; the same way twice adds it twice", async () => {
  const project = uniqueProjectName();
  await withLog(async (log) => {
    const line: NewLine = { session: "s1", harness: "claude-code", source: "hook", kind: "turn-ended", folder: "/site" };
    const command = { key: "event-a", via: "command" } as const;
    const tool = { key: "event-a", via: "tool" } as const;
    const kept = await log.append(project, line, { event: command });
    assert.equal((await log.append(project, line, { event: tool })).seq, kept.seq, "the other way's delivery is the line already kept");
    await log.append(project, { ...line, folder: "/elsewhere" }, { event: tool });
    await log.append(project, line, { event: { key: "event-b", via: "tool" } });
    await log.append(project, line, { event: command });
    const later = new Date(Date.parse(kept.at) + 3 * 60_000).toISOString();
    await log.append(project, line, { event: tool, at: later });
    const lines = (await log.since(project, 0)).lines;
    assert.deepEqual(lines.map((written) => written.folder), ["/site", "/elsewhere", "/site", "/site", "/site"], "a different line, another event, the same way again and the other way past the window each add one");
  });
});

test("2.11 · a command-run delivered one way and stored without its command, its started line being held, is not added again when the same event comes the other way, and the same holds when the first was stored with its command before the started line came", async () => {
  const project = uniqueProjectName();
  await withLog(async (log) => {
    const base = { session: "s1", harness: "claude-code", source: "hook", folder: "/site" } as const;
    const command = "pnpm gate --reason a-long-reason-for-this-run";
    const started = (call: string): NewLine => ({ ...base, kind: "command-started", command, call });
    const run = (call: string): NewLine => ({ ...base, kind: "command-run", command, call });

    await log.append(project, started("c1"));
    const stripped = await log.append(project, run("c1"), { event: { key: "event-1", via: "command" } });
    assert.equal((await log.append(project, run("c1"), { event: { key: "event-1", via: "tool" } })).seq, stripped.seq, "the other way's delivery is the stored line");

    const whole = await log.append(project, run("c2"), { event: { key: "event-2", via: "command" } });
    await log.append(project, started("c2"));
    assert.equal((await log.append(project, run("c2"), { event: { key: "event-2", via: "tool" } })).seq, whole.seq, "stored whole, delivered again once its started line is held");

    const runs = (await log.lines(project, { kinds: ["command-run"] })).map((one) => (one.kind === "command-run" ? [one.call, one.command] : []));
    assert.deepEqual(runs, [["c1", command], ["c2", command]], "one run each");
  });
});

async function countingRoundTrips(body: () => Promise<void>): Promise<number> {
  const query = pg.Client.prototype.query;
  let sent = 0;
  pg.Client.prototype.query = function (this: pg.Client, ...args: unknown[]) {
    sent += 1;
    return (query as (...given: unknown[]) => unknown).apply(this, args);
  } as typeof query;
  try {
    await body();
  } finally {
    pg.Client.prototype.query = query;
  }
  return sent;
}

test("2.13 lines written earlier, appended as one batch, go in at their own times and in order in a few round trips however many they are; a line exactly like one the log holds at that time, or like an earlier one of the batch, is added once, and a line of an event that came the other way within two minutes is kept once", async () => {
  const project = uniqueProjectName();
  await withLog(async (log) => {
    const line = (folder: string): NewLine => ({ session: "s1", harness: "claude-code", source: "hook", kind: "turn-ended", folder });
    const start = Date.parse("2026-11-02T00:00:00.000Z");
    const at = (seconds: number): string => new Date(start + seconds * 1_000).toISOString();
    const command = { key: "event-a", via: "command" } as const;
    const tool = { key: "event-a", via: "tool" } as const;
    await log.append(project, line("/held"), { at: at(0), once: true });
    await log.append(project, line("/evented"), { at: at(0), event: command });
    await log.appendMany(project, [
      { line: line("/new"), at: at(1) },
      { line: line("/held"), at: at(0) },
      { line: line("/held"), at: at(2) },
      { line: line("/evented"), at: at(3), event: tool },
      { line: line("/new"), at: at(1) },
      { line: line("/twice"), at: at(4), event: tool },
      { line: line("/twice"), at: at(5), event: command },
      { line: line("/twice"), at: at(6), event: tool },
    ]);
    const lines = (await log.since(project, 0)).lines.slice(2);
    assert.deepEqual(lines.map((written) => [written.folder, written.at]), [["/new", at(1)], ["/held", at(2)], ["/twice", at(4)], ["/twice", at(6)]],
      "the held line at its time, the other way's delivery and the batch's own repeats are not added again; the same way twice adds two");

    const one = await countingRoundTrips(() => log.appendMany(project, [{ line: line("/one"), at: at(10) }]));
    const many = await countingRoundTrips(() => log.appendMany(project, Array.from({ length: 100 }, (_, index) => ({ line: line(`/many-${index}`), at: at(20 + index) }))));
    assert.equal(many, one, "a hundred lines take the round trips one does");
    assert.ok(one <= 4, `a batch is a few round trips, not ${one}`);
    assert.deepEqual((await log.since(project, 0)).lines.slice(-100).map((written) => written.folder), Array.from({ length: 100 }, (_, index) => `/many-${index}`), "in the order given");

    const count = (await log.since(project, 0)).lines.length;
    await assert.rejects(log.appendMany(project, [{ line: line("/caused"), at: at(200) }, { line: { ...line("/dangling"), causedBy: 999_999_999 }, at: at(201) }]), /its cause, line 999999999, is not a line of/);
    await assert.rejects(log.appendMany(project, [{ line: line("/untimed"), at: "yesterday" }]), RangeError);
    assert.equal((await log.since(project, 0)).lines.length, count, "a batch with a dangling cause or a time that is not one writes nothing");
  });
});

test("2.17 · sessionLines reads the lines that decide each session named, however long ago it began, as a page's start reads them, and nothing of any other", async () => {
  const project = uniqueProjectName();
  await withLog(async (log) => {
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const write = (line: Record<string, unknown>, minutesAgo: number) => log.append(project, { source: "hook", folder: "/work", ...line } as NewLine, { at: at(minutesAgo) });
    const days = 3 * 24 * 60;
    const started = await write({ session: "back", kind: "session-started" }, days);
    const named = await write({ session: "back", kind: "session-named", title: "Fix the rail" }, days - 1);
    await write({ session: "other", kind: "session-started" }, days);
    const prompt = await write({ session: "back", kind: "prompt-submitted" }, 1);

    assert.deepEqual((await log.sessionLines(project, ["back"])).map((line) => line.seq), [started.seq, named.seq, prompt.seq], "its start, its name and its latest, and nothing of another session");
    assert.deepEqual(await log.sessionLines(project, []), [], "no session named reads nothing");
  });
});

test("2.16 a page's start reads every line of the kinds asked, the lines that decide each session in view and each claim holder, the standing claims, and the cursor of the log's latest line, and nothing of a session long quiet", async () => {
  const project = uniqueProjectName();
  await withLog(async (log) => {
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const write = (line: Record<string, unknown>, minutesAgo: number) => log.append(project, { source: "hook", folder: "/work", ...line } as NewLine, { at: at(minutesAgo) });
    const days = 3 * 24 * 60;
    await write({ session: "quiet", kind: "session-started" }, days);
    const quietClaim = await write({ session: "quiet", kind: "claimed", increment: "increment_000000000001", reason: "old work" }, days - 1);
    const quietRelease = await write({ session: "quiet", kind: "released", increment: "increment_000000000001" }, days - 2);
    const read = await write({ session: "quiet", kind: "note-read", note: "principle_000000000001", found: "id", read: "whole" }, days - 3);
    const holderStart = await write({ session: "holder", kind: "session-started" }, days);
    const held = await write({ session: "holder", kind: "claimed", increment: "increment_000000000002", reason: "still mine" }, days - 1);
    const recentStart = await write({ session: "recent", kind: "session-started" }, 5);
    const prompt = await write({ session: "recent", kind: "prompt-submitted" }, 4);
    const last = await write({ session: "quiet", kind: "command-started", command: "pnpm gate", call: "c1" }, days - 4);

    const start = await log.start(project, { kinds: ["claimed", "released", "note-read"] });
    assert.deepEqual(start.lines.map((line) => line.seq), [quietClaim.seq, quietRelease.seq, read.seq, held.seq], "every line of the kinds asked, oldest first");
    assert.deepEqual(start.claims.map((line) => line.seq), [held.seq], "the standing claim, not the one released");
    assert.deepEqual(start.sessions.map((line) => line.seq), [holderStart.seq, held.seq, recentStart.seq, prompt.seq], "the lines that decide the holder and the session in view, and nothing of a session long quiet");
    assert.equal(start.cursor, last.seq, "the cursor of the log's latest line");
    assert.deepEqual(await log.start(uniqueProjectName(), { kinds: ["claimed"] }), { lines: [], sessions: [], claims: [], cursor: 0 }, "an empty log starts at 0");
  });
});

test("2.18 · doorTally counts a window's door-answered lines on the server, its sessions, its first line and each verb's calls, and sends whole only each refusal with its session's next line and each pointed call with its session's next command", async () => {
  const project = uniqueProjectName();
  await withLog(async (log) => {
    const since = new Date(Date.now() - 60 * 60_000).toISOString();
    let minute = 50;
    const door = (session: string, verb: string, more: Record<string, unknown> = {}) =>
      log.append(project, { source: "tool", session, kind: "door-answered", door: "command", verb, outcome: "answered", next: [], ...more } as NewLine, { at: new Date(Date.now() - (minute -= 1) * 60_000).toISOString() });
    await log.append(project, { source: "tool", session: "before", kind: "door-answered", door: "command", verb: "storytree arc show", outcome: "unknown", word: "list", next: [] } as NewLine, { at: new Date(Date.now() - 2 * 60 * 60_000).toISOString() });
    const first = await door("a", "storytree arc show");
    const refused = await door("a", "storytree arc", { outcome: "unknown", word: "list", next: ["storytree arc show"] });
    const afterRefusal = await door("a", "show_plan", { door: "tool" });
    await door("a", "storytree arc show");
    const pointed = await door("b", "storytree arc show", { word: "list", pointedFrom: "storytree arc" });
    await door("b", "show_plan", { door: "tool" });
    const nextCommand = await door("b", "storytree adr list");
    await door("b", "storytree arc show");
    const last = await door("c", "storytree", { outcome: "unknown", word: "plan" });
    await log.append(project, { source: "hook", session: "c", kind: "prompt-submitted" } as NewLine);

    const tally = await log.doorTally(project, since);
    assert.equal(tally.sessions, 3, "the sessions that wrote a door-answered line in the window");
    assert.equal(tally.first, first.at, "the window's first line");
    assert.deepEqual(Object.fromEntries(tally.calls), { "storytree arc show": 4, "storytree arc": 1, show_plan: 2, "storytree adr list": 1, storytree: 1 });
    assert.deepEqual(tally.steps.map((line) => line.seq), [refused.seq, afterRefusal.seq, pointed.seq, nextCommand.seq, last.seq], "each refusal and its next line, each pointed call and its next command, and nothing else");
    assert.deepEqual(await log.doorTally(project, new Date().toISOString()), { sessions: 0, calls: new Map(), steps: [] }, "a window with no line counts nothing");
  });
});

const POOL_IDLE_IN_TRANSACTION_MS = 10_000;

const LOCK_HOLDER_IDLE = `SELECT a.state, extract(epoch FROM now() - a.state_change) * 1000 AS idle_ms
  FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
  WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 2
    AND l.classid = hashtext('storytree.activity')::oid AND l.objid = hashtext($1)::oid`;

test("2.19 · a locked write whose work waits on other work until its connection has sat idle in its transaction past the pool's 10 s limit still commits: locked resolves with the work's answer, and the line reads back as appended", { timeout: 60_000 }, async () => {
  const project = uniqueProjectName();
  const watcher = new pg.Client({ connectionString: testServerUrl() });
  await watcher.connect();
  try {
    await withLog(async (log) => {
      const written = await log.locked(project, async (locked) => {
        await waitUntil(async () => {
          const holder = (await watcher.query<{ state: string; idle_ms: string }>(LOCK_HOLDER_IDLE, [project])).rows[0];
          if (holder === undefined) throw new Error("the locked write's connection was ended while its work waited");
          return holder.state === "idle in transaction" && Number(holder.idle_ms) > POOL_IDLE_IN_TRANSACTION_MS + 500;
        }, 30_000, "the locked write's connection to sit idle in its transaction past the pool's limit");
        return locked.append({ session: "slow", source: "tool", kind: "command-run", command: "advance the increment" });
      });
      assert.equal(commandOf(written), "advance the increment");
      assert.deepEqual((await log.since(project, 0)).lines, [written], "the slow work's line is committed, and nothing else is");
    });
  } finally {
    await watcher.end();
  }
});

const LOCK_HOLDER_PORT = `SELECT a.client_port
  FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
  WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 2
    AND l.classid = hashtext('storytree.activity')::oid AND l.objid = hashtext($1)::oid`;

test("2.23 · a locked write whose client stops reading the answer to a large read gives up the project's lock within about 30 s: the next writer's append proceeds inside 45 s and reads back as appended, and the stalled locked rejects once its connection is read again", { timeout: 120_000 }, async (t) => {
  const project = uniqueProjectName();
  const activity = new URL(testServerUrl());
  activity.pathname = `/${ACTIVITY_DATABASE}`;
  const watcher = new pg.Client({ connectionString: activity.href });
  watcher.on("error", () => undefined);
  await watcher.connect();
  let stalledSocket: net.Socket | undefined;
  try {
    await watcher.query("SET tcp_user_timeout = '30s'");
    const honoured = (await watcher.query<{ tcp_user_timeout: string }>("SHOW tcp_user_timeout")).rows[0]?.tcp_user_timeout;
    if (honoured === "0") {
      t.skip("platform:win32: this Postgres server cannot bound a stalled send, since its OS has no TCP_USER_TIMEOUT (it reads 0 after SET tcp_user_timeout = '30s'); the library's server is Postgres 16 on Linux, where this runs");
      return;
    }
    await watcher.query(
      `INSERT INTO activity (project, session, source, kind, detail)
       SELECT $1, 'bulk', 'hook', 'turn-ended', jsonb_build_object('filler', repeat('x', 100000)) FROM generate_series(1, 400)`,
      [project],
    );
    await withLog(async (log) => {
      let stalled!: () => void;
      const holding = new Promise<void>((resolve) => (stalled = resolve));
      const outcome = log.locked(project, async (locked) => {
        const port = (await watcher.query<{ client_port: number }>(LOCK_HOLDER_PORT, [project])).rows[0]?.client_port;
        const handles = (process as unknown as { _getActiveHandles(): unknown[] })._getActiveHandles();
        stalledSocket = handles.find((handle): handle is net.Socket => handle instanceof net.Socket && handle.localPort === port);
        assert.ok(stalledSocket, `the locked write's own socket, at local port ${port}`);
        stalledSocket.pause();
        const read = locked.lines(["turn-ended"]);
        stalled();
        return read;
      }).then(() => undefined, (error: unknown) => error);
      await holding;
      try {
        const next = await log.append(project, { session: "next", source: "tool", kind: "command-run", command: "proceed" }, { lockWaitMs: 45_000 });
        assert.equal(commandOf(next), "proceed");
      } finally {
        stalledSocket!.resume();
      }
      assert.ok((await outcome) instanceof Error, "the stalled locked write was ended, not committed");
    });
  } finally {
    await watcher.query("DELETE FROM activity WHERE project = $1", [project]);
    await watcher.end();
  }
});

const LOCK_WAITERS = `SELECT count(*)::int AS waiting FROM pg_locks
  WHERE locktype = 'advisory' AND NOT granted AND objsubid = 2
    AND classid = hashtext('storytree.activity')::oid AND objid = hashtext($1)::oid`;

test("2.24 · forgetProjectActivity takes the project's lock as a locked write does: it waits while a locked write holds it, and deletes after that write commits, so the line the write appended is deleted too", { timeout: 60_000 }, async () => {
  const project = uniqueProjectName();
  const watcher = new pg.Client({ connectionString: testServerUrl() });
  watcher.on("error", () => undefined);
  await watcher.connect();
  const server = await connect({ url: testServerUrl() });
  let forgetting: Promise<unknown> | undefined;
  try {
    await withLog(async (log) => {
      await log.append(project, { session: "before", source: "tool", kind: "command-run", command: "earlier" });
      await log.locked(project, async (locked) => {
        forgetting = forgetProjectActivity(server, project).then(() => undefined, (error: unknown) => error);
        await waitUntil(
          async () => ((await watcher.query<{ waiting: number }>(LOCK_WAITERS, [project])).rows[0]?.waiting ?? 0) > 0,
          15_000,
          "forgetProjectActivity to wait for the project's lock the locked write holds",
        );
        await locked.append({ session: "during", source: "tool", kind: "command-run", command: "appended while forget waits" });
      });
      assert.equal(await forgetting, undefined, "forgetProjectActivity finished without an error");
      assert.deepEqual((await log.since(project, 0)).lines, [], "the lines from before and from the locked write are all deleted");
    });
  } finally {
    await forgetting;
    await server.close();
    await watcher.end();
  }
});
