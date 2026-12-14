import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { test } from "node:test";

import type { PlanUsageReading } from "@storytree/plan-usage";

import type { CiTimesReading } from "./reading.js";
import { mountCiTimes, renderCiTimes, type CiTimesHost } from "./view.js";

const NOW = new Date("2026-11-10T12:00:00Z");
const BASE: CiTimesReading = {
  repository: "acme/shop",
  readAt: "2026-11-10T11:57:00.000Z",
  toMerge: { median: 36.4, was: 57, merged: 40, days: [50, 60, null, 55, 57, 58, 70, 40, 36, 30, 36, 38, 35, 33] },
  run: { median: 13.2, bound: "win32", runs: 120 },
  legs: { checks: 12.5, queue: 14, pulls: [] },
  queue: { reds: 22, runs: 100 },
  now: { inCi: 2, inQueue: 1 },
};
const CLAUDE: PlanUsageReading = {
  engine: "claude",
  window: "week",
  percent: 42,
  resetsAt: "2026-11-12T12:00:00.000Z",
  source: "Claude Code status line",
  machine: "laptop",
  session: "s1",
  seenAt: "2026-11-10T11:50:00.000Z",
};
const KIMI_MONTH: PlanUsageReading = {
  engine: "kimi",
  window: "month",
  percent: 7,
  resetsAt: "2026-12-02T12:00:00.000Z",
  source: "Kimi Code CLI usage route",
  machine: "mint",
  seenAt: "2026-11-10T09:00:00.000Z",
};
const KIMI_FIVE: PlanUsageReading = {
  engine: "kimi",
  window: "five-hours",
  percent: 61,
  resetsAt: "2026-11-10T12:47:00.000Z",
  source: "Kimi Code CLI usage route",
  machine: "mint",
  seenAt: "2026-11-10T09:00:00.000Z",
};

const strip = (html: string) => html.split(/<[^<>]*>/).join("");
const bars = (html: string) => [...html.matchAll(/<details\b([^<>]*)>([\s\S]*?)<\/details>/g)].map(([, tag, inner]) => ({
  bar: /data-ci-bar="([^"]*)"/.exec(tag!)?.[1],
  name: strip(/<summary\b[^<>]*>([\s\S]*?)<\/summary>/.exec(inner!)?.[1] ?? ""),
  lines: inner!.replace(/<summary\b[\s\S]*?<\/summary>/, "").split(/<[a-z]+ class="ci-times-item"/).slice(1).map((one) => strip(one).replace(/^[^>]*>/, "").trim()),
}));
const usageBar = (html: string) => bars(html).find(({ bar }) => bar === "usage");
const attribute = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
const gauges = (html: string) =>
  (html.match(/<span\b[^<>]*\brole="meter"[^<>]*>[\s\S]*?<\/span>/g) ?? []).map((gauge) => {
    const tag = gauge.slice(0, gauge.indexOf(">") + 1);
    const fill = gauge.match(/<rect\b[^<>]*\bclass="ci-times-fill"[^<>]*>/)?.[0] ?? "";
    return { name: attribute(tag, "aria-label"), value: attribute(tag, "aria-valuenow"), min: attribute(tag, "aria-valuemin"), max: attribute(tag, "aria-valuemax"), fill: attribute(fill, "width") };
  });

function host(): CiTimesHost {
  class Sheet { text = ""; replaceSync(text: string) { this.text = text; } }
  return { hidden: false, innerHTML: "", title: "", ownerDocument: { adoptedStyleSheets: [], defaultView: { CSSStyleSheet: Sheet } }, addEventListener() {} };
}

async function hoverOf(usage: PlanUsageReading[] | undefined): Promise<string[]> {
  const shown = host();
  const block = mountCiTimes(shown, { read: async () => ({ ...BASE, ...(usage === undefined ? {} : { usage }) }), now: () => NOW });
  await tick();
  block.stop();
  return shown.title.split("\n");
}

const MERGE = "36 min to merge ▅▆·▅▆▆█▃▂▁▂▂▂▂";
const LEGS = "Checks 13 min · Queue 14 min";
const LEGS_HOVER = "Checks and Queue: the median passing pull-request run and the median passing merge-queue run over the last 7 days; independent medians, so they do not add up to time to merge.";
const WORDS = /resets|week|month|hour|\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b|\b20\d\d\b/i;

test("6.12 · the Usage bar shows one gauge per engine with a live reading, named by its engine, Claude before Kimi, filled to Claude's week percent and Kimi's month percent, with no window name or reset day on it", () => {
  const html = renderCiTimes({ ...BASE, usage: [KIMI_FIVE, KIMI_MONTH, CLAUDE] }, NOW);
  assert.deepEqual(gauges(html), [
    { name: "Claude", value: "42", min: "0", max: "100", fill: "42" },
    { name: "Kimi", value: "7", min: "0", max: "100", fill: "7" },
  ]);
  const usage = usageBar(html)!;
  assert.equal(usage.name, "Usage");
  assert.deepEqual(usage.lines, ["Claude", "Kimi"]);
  assert.doesNotMatch(usage.lines.join(" "), WORDS);
  assert.doesNotMatch(html, /61/, "Kimi's five hours is nowhere in the drawn markup");
  assert.doesNotMatch(strip(html), WORDS, "no window name or reset day anywhere in what is drawn");
  assert.deepEqual(bars(html).map(({ bar }) => bar), ["ci", "usage"], "after the CI bar");
  assert.deepEqual(bars(html)[0]!.lines, [MERGE, LEGS], "no gauge in the CI bar");
});

test("6.12 · an engine with no live reading shows nothing in the Usage bar, gauge or name, and with none there is no Usage bar", () => {
  const kimi = renderCiTimes({ ...BASE, usage: [KIMI_FIVE, KIMI_MONTH] }, NOW);
  assert.deepEqual(gauges(kimi), [{ name: "Kimi", value: "7", min: "0", max: "100", fill: "7" }]);
  assert.deepEqual(usageBar(kimi)!.lines, ["Kimi"]);
  const claude = renderCiTimes({ ...BASE, usage: [CLAUDE] }, NOW);
  assert.deepEqual(gauges(claude), [{ name: "Claude", value: "42", min: "0", max: "100", fill: "42" }]);
  assert.deepEqual(usageBar(claude)!.lines, ["Claude"]);
  for (const none of [renderCiTimes({ ...BASE, usage: [] }, NOW), renderCiTimes({ ...BASE, usage: [KIMI_FIVE] }, NOW), renderCiTimes(BASE, NOW)]) {
    assert.deepEqual(gauges(none), []);
    assert.deepEqual(bars(none).map(({ bar, lines }) => [bar, lines]), [["ci", [MERGE, LEGS]]]);
  }
});

test("6.12 · the hover gives, after the time to merge lines, one line per live window of each engine shown, Claude then Kimi: its window, percent used, when it resets, source, machine and how long ago it was seen, Kimi's five hours only here", async () => {
  const hover = await hoverOf([KIMI_FIVE, CLAUDE, KIMI_MONTH]);
  assert.equal(hover.length, 6);
  assert.equal(hover[2], LEGS_HOVER);
  const [claude, month, five] = hover.slice(3) as [string, string, string];
  for (const [line, parts] of [
    [claude, ["Claude", "week", "Thu", "Claude Code status line", "laptop", "10 min ago"]],
    [month, ["Kimi", "month", "Kimi Code CLI usage route", "mint", "3 h ago"]],
    [five, ["Kimi", "five hours", "Tue", "Kimi Code CLI usage route", "mint", "3 h ago"]],
  ] as const) {
    for (const part of parts) assert.ok(line.includes(part), `${JSON.stringify(line)} names ${part}`);
  }
  assert.match(claude, /(^|[^\d.])42%/);
  assert.match(month, /(^|[^\d.])7%/);
  assert.match(five, /(^|[^\d.])61%/);
  assert.match(month, /\bDec(ember)? 2\b|\b2 Dec|2026-12-02/, "the month resets on a date");
  assert.doesNotMatch(month, /\d:\d\d/, "a date, not a time");
  assert.match(claude, /\d{1,2}:\d\d/, "the week resets on a day and time");
  assert.match(five, /\d{1,2}:\d\d/, "five hours resets on a day and time");
  assert.doesNotMatch(claude, /month|five hours/);
  assert.doesNotMatch(month, /week|five hours/);
  assert.doesNotMatch(five, /week|month/);
});

test("6.12 · an engine with no live reading has no hover line, and with none the hover is the time to merge lines alone", async () => {
  const claudeOnly = await hoverOf([CLAUDE]);
  assert.equal(claudeOnly.length, 4);
  assert.ok(claudeOnly[3]!.includes("Claude") && !claudeOnly.join("\n").includes("Kimi"));
  const kimiOnly = await hoverOf([KIMI_MONTH, KIMI_FIVE]);
  assert.equal(kimiOnly.length, 5);
  assert.ok(!kimiOnly.join("\n").includes("Claude"));
  assert.equal((await hoverOf([])).length, 3);
  assert.equal((await hoverOf(undefined)).length, 3);
});
