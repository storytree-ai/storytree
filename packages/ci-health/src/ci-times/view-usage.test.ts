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
  percent: 42,
  resetsAt: "2026-11-12T12:00:00.000Z",
  source: "Claude Code status line",
  machine: "laptop",
  session: "s1",
  seenAt: "2026-11-10T11:50:00.000Z",
};
const KIMI: PlanUsageReading = {
  engine: "kimi",
  percent: 7,
  resetsAt: "2026-11-15T12:00:00.000Z",
  source: "Kimi usage page",
  machine: "mint",
  seenAt: "2026-11-10T09:00:00.000Z",
};

const lines = (html: string) => html.split("</span><span class=\"ci-times-item\"").map((line) => line.split(/<[^<>]*>/).join("").replace(/^[^>]*>/, ""));

function host(): CiTimesHost {
  class Sheet { text = ""; replaceSync(text: string) { this.text = text; } }
  return { hidden: false, innerHTML: "", title: "", ownerDocument: { adoptedStyleSheets: [], defaultView: { CSSStyleSheet: Sheet } } };
}

const MERGE = "To merge 36 min ▅▆·▅▆▆█▃▂▁▂▂▂▂";

test("6.12 · beside time to merge the strip shows each engine's live reading as its percent and reset weekday, Claude before Kimi", () => {
  assert.deepEqual(lines(renderCiTimes({ ...BASE, usage: [KIMI, CLAUDE] }, NOW)), [MERGE, "Claude 42% · resets Thu", "Kimi 7% · resets Sun"]);
});

test("6.12 · an engine with no live reading shows nothing, and with none the strip is time to merge alone", () => {
  assert.deepEqual(lines(renderCiTimes({ ...BASE, usage: [KIMI] }, NOW)), [MERGE, "Kimi 7% · resets Sun"]);
  assert.deepEqual(lines(renderCiTimes({ ...BASE, usage: [CLAUDE] }, NOW)), [MERGE, "Claude 42% · resets Thu"]);
  assert.deepEqual(lines(renderCiTimes({ ...BASE, usage: [] }, NOW)), [MERGE]);
  assert.deepEqual(lines(renderCiTimes(BASE, NOW)), [MERGE]);
});

test("6.12 · the strip's hover says for each shown reading its source, machine and how long ago it was seen, after the time to merge lines", async () => {
  const shown = host();
  const block = mountCiTimes(shown, { read: async () => ({ ...BASE, usage: [CLAUDE, KIMI] }), now: () => NOW });
  await tick();
  block.stop();
  const hover = shown.title.split("\n");
  assert.equal(hover.length, 4);
  for (const [line, parts] of [[hover[2]!, ["Claude Code status line", "laptop", "10 min ago"]], [hover[3]!, ["Kimi usage page", "mint", "3 h ago"]]] as const) {
    for (const part of parts) assert.ok(line.includes(part), `${JSON.stringify(line)} names ${part}`);
  }
});

test("6.12 · with no live reading the hover is the time to merge lines alone", async () => {
  const shown = host();
  const block = mountCiTimes(shown, { read: async () => ({ ...BASE, usage: [] }), now: () => NOW });
  await tick();
  block.stop();
  assert.equal(shown.title.split("\n").length, 2);
});
