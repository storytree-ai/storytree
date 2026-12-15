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

import { ciTimesLines } from "./lines.js";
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
  legs: { pulls: [] },
  queue: { reds: 22, runs: 100 },
  now: { inCi: 2, inQueue: 1 },
};

const strip = (html: string) => html.split(/<[^<>]*>/).join("");
const bars = (html: string) => [...html.matchAll(/<details\b([^<>]*)>([\s\S]*?)<\/details>/g)].map(([, tag, inner]) => ({
  bar: /data-ci-bar="([^"]*)"/.exec(tag!)?.[1],
  open: /(^|\s)open(\s|=|$)/.test(tag!),
  name: strip(/<summary\b[^<>]*>([\s\S]*?)<\/summary>/.exec(inner!)?.[1] ?? ""),
  lines: inner!.replace(/<summary\b[\s\S]*?<\/summary>/, "").split(/<[a-z]+ class="ci-times-item"/).slice(1).map((one) => strip(one).replace(/^[^>]*>/, "").trim()),
}));
const openOf = (html: string) => Object.fromEntries(bars(html).map(({ bar, open }) => [bar, open]));

type Fired = { dataset: { ciBar: string }; open: boolean };
function host() {
  class Sheet { text = ""; replaceSync(text: string) { this.text = text; } }
  const listeners: { type: string; listener: (event: { target: Fired }) => void; capture: unknown }[] = [];
  let html = "";
  let assignments = 0;
  const shown: CiTimesHost & { listeners: typeof listeners; toggle(bar: string, open: boolean): void; readonly assignments: number } = {
    hidden: false, title: "", ownerDocument: { adoptedStyleSheets: [], defaultView: { CSSStyleSheet: Sheet } },
    addEventListener: (type: string, listener: (event: { target: Fired }) => void, capture?: unknown) => { listeners.push({ type, listener, capture }); },
    get innerHTML() { return html; },
    set innerHTML(next: string) { html = next; assignments += 1; },
    get assignments() { return assignments; },
    listeners,
    toggle(bar, open) { for (const one of listeners.filter(({ type }) => type === "toggle")) one.listener({ target: { dataset: { ciBar: bar }, open } }); },
  };
  return shown;
}

const MERGE = "36 min ▅▆·▅▆▆█▃▂▁▂▂▂▂";

test("6.6 · the rail's lower section shows the figures as a CI bar named 'CI' holding only the median time to merge and its sparkline, open at first, with only their hover, when the reading has no cycles, and nothing with nothing recorded", async (t) => {
  const shown = host();
  const block = mountCiTimes(shown, { read: async () => READING, now: () => NOW });
  await tick();
  assert.equal(shown.hidden, false);
  assert.deepEqual({ drawn: bars(shown.innerHTML), hover: shown.title }, {
    drawn: [{ bar: "ci", open: true, name: "CI", lines: [MERGE] }],
    hover: [
      "acme/shop, the last 7 days against the 7 before.",
      "To merge: ready for review to merged, the median of 40 pull requests this week; the bars, each day's median over two weeks, last week's dimmed.",
    ].join("\n"),
  });
  assert.match(shown.innerHTML, /<span class="ci-times-item" data-ci-times="to-merge">36 min /);
  for (const removed of [/57 min last week/, /Run 13 min|Run:/, /Windows slowest|slowest:/, /Queue reds 22%|Queue reds:/, /In CI 2|In CI and in queue:/, /in queue 1/]) {
    assert.doesNotMatch(shown.innerHTML, removed);
    assert.doesNotMatch(shown.title, removed);
  }
  const styles = (shown.ownerDocument.adoptedStyleSheets as unknown as { text: string }[]).map(({ text }) => text).join("");
  assert.doesNotMatch(/\.ci-times\s*\{[^}]*\}/.exec(styles)?.[0] ?? "", /position:\s*(absolute|fixed)/, "the figures sit in the rail's flow, never floating over the map");
  block.stop();
  assert.deepEqual(shown.ownerDocument.adoptedStyleSheets, [], "stopped, it takes its styles away");

  const empty = host();
  const none = mountCiTimes(empty, { read: async () => undefined, now: () => NOW });
  t.after(() => none.stop());
  await tick();
  assert.equal(empty.hidden, true, "nothing recorded shows nothing");
  assert.equal(empty.innerHTML, "");
});

const CYCLES = { runs: 2.26, failed: 0.66 };
const CYCLES_LINE = "2.3 CI cycles, 0.7 failed";

test("6.19 · with the CI cycle count the CI bar shows it after time to merge as its own line, '<runs> CI cycles, <failed> failed', each mean to one decimal and shown when zero", () => {
  assert.deepEqual(bars(renderCiTimes({ ...READING, cycles: CYCLES }, NOW)).map(({ lines }) => lines), [[MERGE, CYCLES_LINE]]);
  assert.match(renderCiTimes({ ...READING, cycles: CYCLES }, NOW), /<span class="ci-times-item" data-ci-times="cycles">2\.3 CI cycles, 0\.7 failed<\/span>/);
  assert.deepEqual(bars(renderCiTimes({ ...READING, cycles: { runs: 3, failed: 0 } }, NOW))[0]!.lines, [MERGE, "3.0 CI cycles, 0.0 failed"]);
  assert.deepEqual(bars(renderCiTimes({ ...READING, cycles: { runs: 0, failed: 0 } }, NOW))[0]!.lines, [MERGE, "0.0 CI cycles, 0.0 failed"]);
  assert.deepEqual(bars(renderCiTimes(READING, NOW))[0]!.lines, [MERGE], "no cycles, no line");
});

const REVIEWS = { code: { mean: 4 / 3, pulls: 4, most: 3 }, test: { mean: 5 / 3, pulls: 3, most: 2 } };
const FRICTION = { filed: 3, recurrences: 5 };
const USAGE = [
  { engine: "kimi" as const, window: "month" as const, percent: 7, resetsAt: "2026-12-02T12:00:00.000Z", source: "Kimi Code CLI usage route", machine: "mint", seenAt: "2026-11-10T09:00:00.000Z" },
  { engine: "claude" as const, window: "week" as const, percent: 42, resetsAt: "2026-11-12T12:00:00.000Z", source: "Claude Code status line", machine: "laptop", session: "s1", seenAt: "2026-11-10T11:50:00.000Z" },
];
const FULL: CiTimesReading = { ...READING, cycles: CYCLES, reviews: REVIEWS, friction: FRICTION, usage: USAGE };

test("6.6 · the figures are three bars in order, CI (time to merge, CI cycles, '<mean> code reviews' and '<mean> test reviews' to one decimal), Friction and Usage (Claude then Kimi), each named on its header and holding its figures one to a line, all open at first", () => {
  assert.deepEqual(bars(renderCiTimes(FULL, NOW)), [
    { bar: "ci", open: true, name: "CI", lines: [MERGE, CYCLES_LINE, "1.3 code reviews", "1.7 test reviews"] },
    { bar: "friction", open: true, name: "Friction", lines: ["Friction 3 this week"] },
    { bar: "usage", open: true, name: "Usage", lines: ["Claude", "Kimi"] },
  ]);
  assert.match(renderCiTimes(FULL, NOW), /<span class="ci-times-item" data-ci-times="usage" data-engine="claude" role="meter" aria-label="Claude" aria-valuenow="42" aria-valuemin="0" aria-valuemax="100" aria-valuetext="42% used">/);
  assert.match(renderCiTimes(FULL, NOW), /<span class="ci-times-item" data-ci-times="code-reviews">1\.3 code reviews<\/span><span class="ci-times-item" data-ci-times="test-reviews">1\.7 test reviews<\/span>/);
  assert.deepEqual(bars(renderCiTimes({ ...READING, reviews: { code: { mean: 3, pulls: 1, most: 3 } } }, NOW))[0]!.lines, [MERGE, "3.0 code reviews"], "no test reading, no test line");
  assert.deepEqual(bars(renderCiTimes({ ...READING, reviews: { test: { mean: 2, pulls: 1, most: 2 } } }, NOW))[0]!.lines, [MERGE, "2.0 test reviews"], "no code reading, no code line");
  assert.deepEqual(bars(renderCiTimes({ ...READING, cycles: CYCLES }, NOW))[0]!.lines, [MERGE, CYCLES_LINE], "no reviews, no line");
  assert.equal(ciTimesLines(FULL, NOW).codeReviews, "1.3 code reviews");
  assert.equal(ciTimesLines(FULL, NOW).testReviews, "1.7 test reviews");
  assert.equal("codeReviews" in ciTimesLines({ ...READING, reviews: { test: REVIEWS.test } }, NOW), false);
  assert.equal("testReviews" in ciTimesLines({ ...READING, reviews: { code: REVIEWS.code } }, NOW), false);
});

test("6.6 · a bar drawn with the closed set is collapsed to its name and the others stay open; with none closed every bar is open", () => {
  assert.deepEqual(openOf(renderCiTimes(FULL, NOW, new Set(["friction"]))), { ci: true, friction: false, usage: true });
  assert.deepEqual(openOf(renderCiTimes(FULL, NOW, new Set(["ci", "usage"]))), { ci: false, friction: true, usage: false });
  assert.deepEqual(openOf(renderCiTimes(FULL, NOW, new Set())), { ci: true, friction: true, usage: true });
  assert.deepEqual(openOf(renderCiTimes(FULL, NOW)), { ci: true, friction: true, usage: true });
  assert.deepEqual(bars(renderCiTimes(FULL, NOW, new Set(["ci"]))).map(({ name, lines }) => [name, lines.length]), [["CI", 4], ["Friction", 1], ["Usage", 2]], "a collapsed bar still carries its figures");
});

test("6.6 · a bar the user collapses or expands stays so through the minute's redraw, the others untouched", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const shown = host();
  const block = mountCiTimes(shown, { read: async () => FULL, everyMs: 1000, now: () => NOW });
  t.after(() => block.stop());
  await tick();
  const toggles = shown.listeners.filter(({ type }) => type === "toggle");
  assert.equal(toggles.length, 1, "the host hears bars toggle");
  assert.ok(toggles[0]!.capture === true || (toggles[0]!.capture as { capture?: boolean } | undefined)?.capture === true, "in the capture phase, as toggle does not bubble");
  assert.deepEqual(openOf(shown.innerHTML), { ci: true, friction: true, usage: true });

  shown.toggle("friction", false);
  shown.toggle("usage", false);
  t.mock.timers.tick(1000);
  await tick();
  assert.deepEqual(openOf(shown.innerHTML), { ci: true, friction: false, usage: false });

  shown.toggle("usage", true);
  t.mock.timers.tick(1000);
  await tick();
  assert.deepEqual(openOf(shown.innerHTML), { ci: true, friction: false, usage: true });
});

test("6.6 · the minute's redraw leaves the drawn bars alone while nothing they show changed, so a focused header keeps its focus, and draws again when the reading or a bar's open state changes", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const shown = host();
  let reading: CiTimesReading = FULL;
  const block = mountCiTimes(shown, { read: async () => structuredClone(reading), everyMs: 1000, now: () => NOW });
  t.after(() => block.stop());
  await tick();
  assert.equal(shown.assignments, 1, "drawn once");
  for (let minute = 0; minute < 3; minute += 1) {
    t.mock.timers.tick(1000);
    await tick();
  }
  assert.equal(shown.assignments, 1, "three unchanged minutes draw nothing again");
  assert.deepEqual(bars(shown.innerHTML).map(({ lines }) => lines), [[MERGE, CYCLES_LINE, "1.3 code reviews", "1.7 test reviews"], ["Friction 3 this week"], ["Claude", "Kimi"]]);

  reading = { ...FULL, friction: { filed: 4, recurrences: 5 } };
  t.mock.timers.tick(1000);
  await tick();
  assert.equal(shown.assignments, 2, "a changed reading draws again");
  assert.deepEqual(bars(shown.innerHTML)[1]!.lines, ["Friction 4 this week"]);

  shown.toggle("usage", false);
  t.mock.timers.tick(1000);
  await tick();
  assert.equal(shown.assignments, 3, "a toggled bar draws again");
  assert.deepEqual(openOf(shown.innerHTML), { ci: true, friction: true, usage: false });
  t.mock.timers.tick(1000);
  await tick();
  assert.equal(shown.assignments, 3, "and then stays");
});

test("6.6 · the hover says, after the to-merge line, that the CI cycles are the mean per pull request merged in the last 7 days of the cycles it took, one per push to the pull request and one per merge-queue entry, all its workflows together, re-runs counted, and how many failed", async () => {
  const shown = host();
  const block = mountCiTimes(shown, { read: async () => ({ ...READING, cycles: CYCLES }), now: () => NOW });
  await tick();
  block.stop();
  const hover = shown.title.split("\n");
  assert.equal(hover.length, 3);
  assert.equal(hover[0], "acme/shop, the last 7 days against the 7 before.");
  assert.match(hover[1]!, /^To merge: /);
  assert.match(hover[2]!, /^CI cycles: /);
  for (const part of [/mean/, /pull request/, /7 days/, /one per push to the pull request/, /one per merge.queue entry/, /all its workflows together/, /re-runs counted/, /failed/]) assert.match(hover[2]!, part);
  assert.doesNotMatch(hover[2]!, /median/);
  assert.doesNotMatch(hover[2]!, /every CI run/);
});

test("6.6 · the hover says, after the CI cycles line, one line per present review slice: the mean of that slice's reviews taken per pull request merged in the last 7 days, the pull requests it covers, the most one took, and that the answering turns are not counted", async () => {
  const codeLine = "Code reviews: the mean of the code slice's reviews taken (the QA ledger's) per pull request merged in the last 7 days with a code-reviewed increment, over 4 pull requests, the most 3; the builder's answering turns between reviews are not counted, as the ledger does not record them.";
  const testLine = "Test reviews: the mean of the test slice's reviews taken (the QA ledger's) per pull request merged in the last 7 days with a test-reviewed increment, over 3 pull requests, the most 2; the test writer's answering turns between reviews are not counted, as the ledger does not record them.";
  const hoverOf = async (reviews: CiTimesReading["reviews"]) => {
    const shown = host();
    const block = mountCiTimes(shown, { read: async () => ({ ...READING, cycles: CYCLES, ...(reviews === undefined ? {} : { reviews }) }), now: () => NOW });
    await tick();
    block.stop();
    return shown.title.split("\n").slice(3);
  };
  assert.deepEqual(await hoverOf(REVIEWS), [codeLine, testLine]);
  assert.deepEqual(await hoverOf({ code: REVIEWS.code }), [codeLine]);
  assert.deepEqual(await hoverOf({ test: REVIEWS.test }), [testLine]);
  assert.deepEqual(await hoverOf(undefined), []);
});

test("6.6 · the CI bar says 'To merge' once, as the label of one row, followed by its values in order: the time and sparkline, Checks and Queue, CI cycles, code reviews, test reviews, none of them repeating 'to merge'", () => {
  const reading: CiTimesReading = { ...FULL, legs: { checks: 19, queue: 19, pulls: [] } };
  const html = renderCiTimes(reading, NOW);
  const ci = /<details\b[^<>]*data-ci-bar="ci"[^<>]*>([\s\S]*?)<\/details>/.exec(html)![1]!.replace(/<summary\b[\s\S]*?<\/summary>/, "");
  assert.ok(ci.startsWith('<div class="ci-times-row" data-ci-times="merge-row"><span class="ci-times-label">To merge</span><span class="ci-times-values"><span class="ci-times-item" data-ci-times="to-merge">36 min '), ci);
  assert.ok(ci.endsWith("</span></div>"), "the row closes after the last value");
  assert.deepEqual([...ci.matchAll(/data-ci-times="([^"]*)"/g)].map(([, kind]) => kind), ["merge-row", "to-merge", "legs", "cycles", "code-reviews", "test-reviews"]);
  assert.equal((strip(ci).match(/to merge/gi) ?? []).length, 1, "'to merge' appears once in the CI bar's text");
  assert.equal((ci.match(/class="ci-times-label"/g) ?? []).length, 1);
  assert.deepEqual(bars(html)[0]!.lines, [MERGE, "Checks 19 min · Queue 19 min", CYCLES_LINE, "1.3 code reviews", "1.7 test reviews"]);
  assert.equal(ciTimesLines(reading, NOW).toMerge, "36 min");
  assert.equal(ciTimesLines({ ...READING, toMerge: { ...READING.toMerge, median: 95 } }, NOW).toMerge, "1 h 35");
  const alone = /<details\b[^<>]*data-ci-bar="ci"[^<>]*>[\s\S]*?<\/summary>([\s\S]*?)<\/details>/.exec(renderCiTimes(READING, NOW))![1]!;
  assert.match(alone, /^<div class="ci-times-row" data-ci-times="merge-row"><span class="ci-times-label">To merge<\/span><span class="ci-times-values"><span class="ci-times-item" data-ci-times="to-merge">36 min [\s\S]*<\/span><\/span><\/div>$/, "with no other figure the row holds the time alone");
  assert.deepEqual([...alone.matchAll(/data-ci-times="([^"]*)"/g)].map(([, kind]) => kind), ["merge-row", "to-merge"]);
});

test("6.6 · a long time to merge is said in hours, without last week's figure or the recording's age", () => {
  const slow: CiTimesReading = { ...READING, toMerge: { ...READING.toMerge, median: 95, was: 150 }, readAt: "2026-11-10T09:00:00.000Z" };
  const expected = "1 h 35 ▅▆·▅▆▆█▃▂▁▂▂▂▂";
  for (const reading of [
    slow,
    { ...slow, readAt: "2026-11-07T12:00:00.000Z" },
    { ...slow, readAt: NOW.toISOString(), queue: { reds: 0, runs: 0 } },
  ]) {
    assert.deepEqual(bars(renderCiTimes(reading, NOW))[0]!.lines, [expected]);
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

test("6.6 While the figures are on show the app records again once the last recording is ten minutes old, one recording at a time, and answers without waiting on it", async (t) => {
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
