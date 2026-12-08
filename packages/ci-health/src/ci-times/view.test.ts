import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import { test } from "node:test";

import { connect } from "@storytree/library";
import { removeTemp } from "@storytree/test-waits";

import { ciTimesReading, type CiTimesReading } from "./reading.js";
import type { ActionsReader } from "./record.js";
import { ciTimesAnswers, recordFromFolder, RECORD_AFTER_MS } from "./runtime.js";
import { ciTimesPool, type CiTimesDb } from "./store.js";
import { mountCiTimes, renderCiTimes, type CiTimesHost } from "./view.js";

const NOW = new Date("2026-11-10T12:00:00Z");
const READING: CiTimesReading = {
  repository: "acme/shop",
  readAt: "2026-11-10T11:57:00.000Z",
  toMerge: { median: 36.4, was: 57, merged: 40, days: [50, 60, null, 55, 57, 58, 70, 40, 36, 30, 36, 38, 35, 33] },
  run: { median: 13.2, bound: "win32", runs: 120 },
  legs: { checks: 12.5, queue: 14, pulls: [] },
  queue: { reds: 22, runs: 100 },
  now: { inCi: 2, inQueue: 1 },
};

const lines = (html: string) => html.split("</span><span class=\"ci-times-item\"").map((line) => line.split(/<[^<>]*>/).join("").replace(/^[^>]*>/, ""));

function host(): CiTimesHost {
  class Sheet { text = ""; replaceSync(text: string) { this.text = text; } }
  return { hidden: false, innerHTML: "", title: "", ownerDocument: { adoptedStyleSheets: [], defaultView: { CSSStyleSheet: Sheet } } };
}

test("6.6 The map's bottom-left strip shows only the median time to merge and its sparkline, with only their hover, when the reading has no cycles, and no strip with nothing recorded", async (t) => {
  const expected = "To merge 36 min ▅▆·▅▆▆█▃▂▁▂▂▂▂";
  const shown = host();
  const block = mountCiTimes(shown, { read: async () => READING, now: () => NOW });
  await tick();
  assert.equal(shown.hidden, false);
  assert.deepEqual({ strip: lines(shown.innerHTML), hover: shown.title }, {
    strip: [expected],
    hover: [
      "acme/shop, the last 7 days against the 7 before.",
      "To merge: ready for review to merged, the median of 40 pull requests this week; the bars, each day's median over two weeks, last week's dimmed.",
    ].join("\n"),
  });
  for (const removed of [/57 min last week/, /Run 13 min|Run:/, /Windows slowest|slowest:/, /Queue reds 22%|Queue reds:/, /In CI 2|In CI and in queue:/, /in queue 1/]) {
    assert.doesNotMatch(shown.innerHTML, removed);
    assert.doesNotMatch(shown.title, removed);
  }
  assert.match((shown.ownerDocument.adoptedStyleSheets as unknown as { text: string }[]).map(({ text }) => text).join(""), /\.ci-times \{ position: absolute; left: calc\(var\(--rail-width, 0px\) \+ 12px\); bottom: 8px/,
    "pinned to the map's bottom-left, beside the rail");
  block.stop();
  assert.deepEqual(shown.ownerDocument.adoptedStyleSheets, [], "stopped, it takes its styles away");

  const empty = host();
  const none = mountCiTimes(empty, { read: async () => undefined, now: () => NOW });
  t.after(() => none.stop());
  await tick();
  assert.equal(empty.hidden, true, "nothing recorded shows no strip");
  assert.equal(empty.innerHTML, "");
});

const CYCLES = { runs: 2.26, failed: 0.66 };
const CYCLES_LINE = "2.3 runs to merge, 0.7 failed";

test("6.6 · with the CI cycle count of 6.19 the strip shows it after time to merge as its own item, '<runs> runs to merge, <failed> failed', each mean to one decimal and shown when zero", () => {
  const MERGE = "To merge 36 min ▅▆·▅▆▆█▃▂▁▂▂▂▂";
  assert.deepEqual(lines(renderCiTimes({ ...READING, cycles: CYCLES }, NOW)), [MERGE, CYCLES_LINE]);
  assert.deepEqual(lines(renderCiTimes({ ...READING, cycles: { runs: 3, failed: 0 } }, NOW)), [MERGE, "3.0 runs to merge, 0.0 failed"]);
  assert.deepEqual(lines(renderCiTimes({ ...READING, cycles: { runs: 0, failed: 0 } }, NOW)), [MERGE, "0.0 runs to merge, 0.0 failed"]);
  assert.deepEqual(lines(renderCiTimes(READING, NOW)), [MERGE], "no cycles, no item");
});

test("6.6 · the cycle count sits between time to merge and the plan usage gauges", () => {
  const usage = [
    { engine: "kimi" as const, window: "month" as const, percent: 7, resetsAt: "2026-12-02T12:00:00.000Z", source: "Kimi Code CLI usage route", machine: "mint", seenAt: "2026-11-10T09:00:00.000Z" },
    { engine: "claude" as const, window: "week" as const, percent: 42, resetsAt: "2026-11-12T12:00:00.000Z", source: "Claude Code status line", machine: "laptop", session: "s1", seenAt: "2026-11-10T11:50:00.000Z" },
  ];
  const html = renderCiTimes({ ...READING, cycles: CYCLES, usage }, NOW);
  assert.deepEqual(lines(renderCiTimes({ ...READING, cycles: CYCLES, usage }, NOW)), ["To merge 36 min ▅▆·▅▆▆█▃▂▁▂▂▂▂", CYCLES_LINE, "Claude", "Kimi"]);
  assert.ok(html.indexOf(CYCLES_LINE) < html.indexOf('role="meter"'), "the cycle count comes before the first gauge");
});

test("6.6 · the hover says, after the to-merge line, that the cycle count is the mean per pull request merged in the last 7 days of every CI run it took, checks and merge-queue runs, re-runs counted, and how many failed", async () => {
  const shown = host();
  const block = mountCiTimes(shown, { read: async () => ({ ...READING, cycles: CYCLES }), now: () => NOW });
  await tick();
  block.stop();
  const hover = shown.title.split("\n");
  assert.equal(hover.length, 3);
  assert.equal(hover[0], "acme/shop, the last 7 days against the 7 before.");
  assert.match(hover[1]!, /^To merge: /);
  for (const part of [/mean/, /pull request/, /7 days/, /every CI run/, /checks/, /merge.queue/, /re-run/, /failed/]) assert.match(hover[2]!, part);
  assert.doesNotMatch(hover[2]!, /median/);
});

const REVIEWS = { mean: 2.5, pulls: 4, most: 5 };

test("6.6 · with the review cycle count of 6.20 the strip shows it after the CI cycle count as its own item, '<mean> reviews to merge' to one decimal, and before the plan usage items", () => {
  const MERGE = "To merge 36 min ▅▆·▅▆▆█▃▂▁▂▂▂▂";
  const usage = [{ engine: "claude" as const, window: "week" as const, percent: 42, resetsAt: "2026-11-12T12:00:00.000Z", source: "Claude Code status line", machine: "laptop", session: "s1", seenAt: "2026-11-10T11:50:00.000Z" }];
  const html = renderCiTimes({ ...READING, cycles: CYCLES, reviews: REVIEWS, usage }, NOW);
  assert.deepEqual(lines(renderCiTimes({ ...READING, cycles: CYCLES, reviews: REVIEWS, usage }, NOW)), [MERGE, CYCLES_LINE, "2.5 reviews to merge", "Claude"]);
  assert.match(html, /<span class="ci-times-item" data-ci-times="usage" data-engine="claude" role="meter" aria-label="Claude" aria-valuenow="42" aria-valuemin="0" aria-valuemax="100" aria-valuetext="42% used">/);
  assert.deepEqual(lines(renderCiTimes({ ...READING, reviews: { mean: 3, pulls: 1, most: 3 } }, NOW)), [MERGE, "3.0 reviews to merge"]);
  assert.deepEqual(lines(renderCiTimes({ ...READING, cycles: CYCLES }, NOW)), [MERGE, CYCLES_LINE], "no reviews, no item");
});

test("6.6 · the hover says, after the runs-to-merge line, that the review count is reviews taken (code and test slices) per pull request merged in the last 7 days with a reviewed increment, the pull requests covered, the most one took, and that answering turns are not counted", async () => {
  const shown = host();
  const block = mountCiTimes(shown, { read: async () => ({ ...READING, cycles: CYCLES, reviews: REVIEWS }), now: () => NOW });
  await tick();
  block.stop();
  const hover = shown.title.split("\n");
  assert.equal(hover.length, 4);
  assert.match(hover[2]!, /^Runs to merge: /);
  for (const part of [/reviews taken/, /code and test/, /pull request/, /7 days/, /\b4 pull requests/, /\b5\b/, /answering turns/, /not counted/]) assert.match(hover[3]!, part);
});

test("6.6 The strip says a long time to merge in hours, without last week's figure or the recording's age", () => {
  const slow: CiTimesReading = { ...READING, toMerge: { ...READING.toMerge, median: 95, was: 150 }, readAt: "2026-11-10T09:00:00.000Z" };
  const expected = "To merge 1 h 35 ▅▆·▅▆▆█▃▂▁▂▂▂▂";
  for (const reading of [
    slow,
    { ...slow, readAt: "2026-11-07T12:00:00.000Z" },
    { ...slow, readAt: NOW.toISOString(), queue: { reds: 0, runs: 0 } },
  ]) {
    assert.deepEqual(lines(renderCiTimes(reading, NOW)), [expected]);
  }
});

test("6.6 The app records only from a project folder whose origin is on GitHub, into that repository's times", async (t) => {
  const { db, project } = await store(t);
  const asked: string[] = [];
  const actions: ActionsReader = {
    json: async (route) => { asked.push(route); return route.includes("/pulls") ? [] : { workflow_runs: [], jobs: [], artifacts: [] }; },
    graphql: async () => ({ data: { search: { pageInfo: { hasNextPage: false }, nodes: [] } } }),
    download: async () => {},
  };
  const folder = mkdtempSync(path.join(tmpdir(), "ci-times-folder-"));
  t.after(() => removeTemp(folder));
  execFileSync("git", ["-C", folder, "init", "-q"]);
  await recordFromFolder(db, project, folder, actions);
  assert.equal(asked.length, 0, "a folder with no GitHub origin asks GitHub nothing");
  assert.equal(await ciTimesReading(db, project, NOW), undefined, "and records nothing");

  execFileSync("git", ["-C", folder, "remote", "add", "origin", "git@github.com:acme/shop.git"]);
  await recordFromFolder(db, project, folder, actions);
  assert.ok(asked.every((route) => route.startsWith("repos/acme/shop/")) && asked.length > 0, "its origin's repository is asked");
  assert.equal((await ciTimesReading(db, project))?.repository, "acme/shop");
});

test("6.9 The app's own recording keeps each open pull request's scope too, by CI's own rule over the project's folder", async (t) => {
  const { db, project } = await store(t);
  const actions: ActionsReader = {
    json: async (route) => {
      if (route.startsWith("repos/acme/shop/pulls?state=open")) return route.endsWith("page=1") ? [{ number: 7, head: { sha: "f1" } }] : [];
      if (route.startsWith("repos/acme/shop/pulls/7/files")) return [{ filename: "packages/forest/src/a.ts" }];
      return { workflow_runs: [], jobs: [], artifacts: [] };
    },
    graphql: async () => ({ data: { search: { pageInfo: { hasNextPage: false }, nodes: [] } } }),
    download: async () => {},
  };
  const folder = mkdtempSync(path.join(tmpdir(), "ci-times-folder-"));
  t.after(() => removeTemp(folder));
  execFileSync("git", ["-C", folder, "init", "-q"]);
  execFileSync("git", ["-C", folder, "remote", "add", "origin", "git@github.com:acme/shop.git"]);
  writeFileSync(path.join(folder, "package.json"), JSON.stringify({ name: "acme" }));
  for (const [dir, name, deps] of [["packages/forest", "@acme/forest", {}], ["packages/map", "@acme/map", { "@acme/forest": "workspace:*" }], ["packages/cli", "@acme/cli", {}]] as const) {
    mkdirSync(path.join(folder, dir, "src"), { recursive: true });
    writeFileSync(path.join(folder, dir, "package.json"), JSON.stringify({ name, dependencies: deps }));
  }
  await recordFromFolder(db, project, folder, actions);
  const { rows } = await db.query<Record<string, unknown>>("SELECT pull, head_sha, every AS full, dirs FROM ci_pull_scopes WHERE project = $1", [project]);
  assert.deepEqual(rows, [{ pull: 7, head_sha: "f1", full: false, dirs: ["packages/forest", "packages/map"] }], "its changed package and the one depending on it");
});

async function store(t: { after(fn: () => Promise<void>): void }): Promise<{ server: Awaited<ReturnType<typeof connect>>; db: CiTimesDb; project: string }> {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const server = await connect({ url });
  const project = `t-${randomBytes(4).toString("hex")}`;
  await server.openProject(project);
  const db = await ciTimesPool(server);
  t.after(async () => {
    try {
      await db.query("DELETE FROM ci_readings WHERE project = $1", [project]);
      await server.dropProject(project);
    } finally {
      await server.close();
    }
  });
  return { server, db, project };
}

test("6.6 While the strip is on show the app records again once the last recording is ten minutes old, one recording at a time, and answers without waiting on it", async (t) => {
  const { server, db, project } = await store(t);
  let now = NOW;
  const started: string[] = [];
  let finish!: () => void;
  let recorded!: Promise<void>;
  const answers = ciTimesAnswers({ server: () => server, library: () => ({ projectFolder: async () => "/work/shop" }) }, {
    now: () => now,
    record: (into, name, folder) => {
      started.push(folder);
      recorded = new Promise<void>((resolve) => { finish = resolve; })
        .then(() => into.query("INSERT INTO ci_readings (project, repository, read_at) VALUES ($1, 'acme/shop', $2) ON CONFLICT (project) DO UPDATE SET read_at = EXCLUDED.read_at", [name, now]))
        .then(() => undefined);
      return recorded;
    },
  });
  const finished = async () => {
    finish();
    await recorded;
    await tick();
  };

  assert.equal(await answers.ciTimes(project), undefined, "nothing recorded yet, answered at once");
  await tick();
  assert.deepEqual(started, ["/work/shop"], "a recording starts");
  await answers.ciTimes(project);
  await tick();
  assert.equal(started.length, 1, "never two at once");
  await finished();

  now = new Date(NOW.getTime() + RECORD_AFTER_MS - 1000);
  assert.equal((await answers.ciTimes(project))?.repository, "acme/shop");
  await tick();
  assert.equal(started.length, 1, "a recording younger than ten minutes is not repeated");

  now = new Date(NOW.getTime() + RECORD_AFTER_MS);
  await answers.ciTimes(project);
  await tick();
  assert.equal(started.length, 2, "ten minutes on, it records again");
  await finished();
  await assert.rejects(answers.ciTimes("no-such-project"), /there is no project called/);
  assert.equal((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM ci_readings WHERE project = 'no-such-project'")).rows[0]!.n, 0);
});

test("6.6 A recording under way when the library closes writes nothing more to it, and says no error", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const server = await connect({ url });
  t.after(() => server.close().catch(() => {}));
  const project = `t-${randomBytes(4).toString("hex")}`;
  await server.openProject(project);
  t.after(async () => {
    const again = await connect({ url });
    try { await again.dropProject(project); } finally { await again.close(); }
  });
  const logged: unknown[] = [];
  t.mock.method(console, "error", (line: unknown) => logged.push(line));
  let finish!: () => void;
  let recorded!: Promise<void>;
  const answers = ciTimesAnswers({ server: () => server, library: () => ({ projectFolder: async () => "/work/shop" }) }, {
    now: () => NOW,
    record: (into, name) => {
      recorded = new Promise<void>((resolve) => { finish = resolve; })
        .then(() => into.query("INSERT INTO ci_readings (project, repository, read_at) VALUES ($1, 'acme/shop', $2)", [name, NOW]))
        .then(() => undefined);
      return recorded;
    },
  });
  await answers.ciTimes(project);
  await tick();
  await server.close();
  finish();
  await recorded.catch(() => {});
  await tick();
  assert.deepEqual(logged, [], "the closed library is not written to, and no error is said");
});
