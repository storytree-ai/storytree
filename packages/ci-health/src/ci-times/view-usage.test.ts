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

const lines = (html: string) => html.split("</span><span class=\"ci-times-item\"").map((line) => line.split(/<[^<>]*>/).join("").replace(/^[^>]*>/, ""));
const text = (html: string) => html.split(/<[^<>]*>/).join("");
const attribute = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
const gauges = (html: string) =>
  (html.match(/<span\b[^<>]*\brole="meter"[^<>]*>[\s\S]*?<\/span>/g) ?? []).map((gauge) => {
    const tag = gauge.slice(0, gauge.indexOf(">") + 1);
    const fill = gauge.match(/<rect\b[^<>]*\bclass="ci-times-fill"[^<>]*>/)?.[0] ?? "";
    return { name: attribute(tag, "aria-label"), value: attribute(tag, "aria-valuenow"), min: attribute(tag, "aria-valuemin"), max: attribute(tag, "aria-valuemax"), fill: attribute(fill, "width") };
  });

function host(): CiTimesHost {
  class Sheet { text = ""; replaceSync(text: string) { this.text = text; } }
  return { hidden: false, innerHTML: "", title: "", ownerDocument: { adoptedStyleSheets: [], defaultView: { CSSStyleSheet: Sheet } } };
}

async function hoverOf(usage: PlanUsageReading[] | undefined): Promise<string[]> {
  const shown = host();
  const block = mountCiTimes(shown, { read: async () => ({ ...BASE, ...(usage === undefined ? {} : { usage }) }), now: () => NOW });
  await tick();
  block.stop();
  return shown.title.split("\n");
}

const MERGE = "To merge 36 min ▅▆·▅▆▆█▃▂▁▂▂▂▂";
const WORDS = /resets|week|month|hour|\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b|\b20\d\d\b/i;

test("6.12 · beside time to merge the strip shows one gauge per engine with a live reading, named by its engine, Claude before Kimi, filled to Claude's week percent and Kimi's month percent, with no window name or reset day on it", () => {
  const html = renderCiTimes({ ...BASE, usage: [KIMI_FIVE, KIMI_MONTH, CLAUDE] }, NOW);
  assert.deepEqual(gauges(html), [
    { name: "Claude", value: "42", min: "0", max: "100", fill: "42" },
    { name: "Kimi", value: "7", min: "0", max: "100", fill: "7" },
  ]);
  const strip = text(html);
  assert.ok(strip.startsWith(MERGE), strip);
  const rest = strip.slice(MERGE.length);
  assert.ok(rest.indexOf("Claude") >= 0 && rest.indexOf("Claude") < rest.indexOf("Kimi"), `the strip names Claude before Kimi: ${JSON.stringify(rest)}`);
  assert.doesNotMatch(rest, WORDS);
  assert.doesNotMatch(rest, /61/, "Kimi's five hours is not on the strip");
});

test("6.12 · an engine with no live reading shows nothing on the strip, gauge or name, and with none the strip is time to merge alone", () => {
  const kimi = renderCiTimes({ ...BASE, usage: [KIMI_FIVE, KIMI_MONTH] }, NOW);
  assert.deepEqual(gauges(kimi), [{ name: "Kimi", value: "7", min: "0", max: "100", fill: "7" }]);
  assert.doesNotMatch(text(kimi), /Claude/);
  const claude = renderCiTimes({ ...BASE, usage: [CLAUDE] }, NOW);
  assert.deepEqual(gauges(claude), [{ name: "Claude", value: "42", min: "0", max: "100", fill: "42" }]);
  assert.doesNotMatch(text(claude), /Kimi/);
  for (const none of [renderCiTimes({ ...BASE, usage: [] }, NOW), renderCiTimes(BASE, NOW)]) {
    assert.deepEqual(gauges(none), []);
    assert.deepEqual(lines(none), [MERGE]);
  }
});

test("6.12 · the strip's hover gives, after the time to merge lines, one line per live window of each engine shown, Claude then Kimi: its window, percent used, when it resets, source, machine and how long ago it was seen, Kimi's five hours only here", async () => {
  const hover = await hoverOf([KIMI_FIVE, CLAUDE, KIMI_MONTH]);
  assert.equal(hover.length, 5);
  const [claude, month, five] = hover.slice(2) as [string, string, string];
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
  assert.equal(claudeOnly.length, 3);
  assert.ok(claudeOnly[2]!.includes("Claude") && !claudeOnly.join("\n").includes("Kimi"));
  const kimiOnly = await hoverOf([KIMI_MONTH, KIMI_FIVE]);
  assert.equal(kimiOnly.length, 4);
  assert.ok(!kimiOnly.join("\n").includes("Claude"));
  assert.equal((await hoverOf([])).length, 2);
  assert.equal((await hoverOf(undefined)).length, 2);
});
