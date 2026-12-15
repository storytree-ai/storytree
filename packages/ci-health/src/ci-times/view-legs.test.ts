import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { test } from "node:test";

import { ciTimesLines } from "./lines.js";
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
const MERGE = "36 min ▅▆·▅▆▆█▃▂▁▂▂▂▂";
const LEGS_ITEM = '<span class="ci-times-item" data-ci-times="legs">Checks 13 min · Queue 14 min</span>';
const CYCLES_LINE = "2.3 CI cycles, 0.7 failed";
const USAGE = [{ engine: "claude" as const, window: "week" as const, percent: 42, resetsAt: "2026-11-12T12:00:00.000Z", source: "Claude Code status line", machine: "laptop", session: "s1", seenAt: "2026-11-10T11:50:00.000Z" }];

const strip = (html: string) => html.split(/<[^<>]*>/).join("");
const bars = (html: string) => [...html.matchAll(/<details\b([^<>]*)>([\s\S]*?)<\/details>/g)].map(([, tag, inner]) => ({
  bar: /data-ci-bar="([^"]*)"/.exec(tag!)?.[1],
  lines: inner!.replace(/<summary\b[\s\S]*?<\/summary>/, "").split(/<[a-z]+ class="ci-times-item"/).slice(1).map((one) => strip(one).replace(/^[^>]*>/, "").trim()),
}));
const ciLines = (reading: CiTimesReading) => bars(renderCiTimes(reading, NOW)).find(({ bar }) => bar === "ci")!.lines;

function host(): CiTimesHost {
  class Sheet { text = ""; replaceSync(text: string) { this.text = text; } }
  return { hidden: false, innerHTML: "", title: "", ownerDocument: { adoptedStyleSheets: [], defaultView: { CSSStyleSheet: Sheet } }, addEventListener() {} };
}

test("6.22 · the CI bar shows 'Checks <n> min · Queue <n> min' as its own item right after time to merge, in the CI bar's minutes wording", () => {
  const html = renderCiTimes(BASE, NOW);
  assert.ok(html.includes(`</span></span>${LEGS_ITEM}</span></div></details>`), html);
  assert.deepEqual(ciLines(BASE), [MERGE, "Checks 13 min · Queue 14 min"]);
  assert.deepEqual(ciLines({ ...BASE, legs: { checks: 90, queue: 29.4, pulls: [] } }), [MERGE, "Checks 1 h 30 · Queue 29 min"]);
  assert.equal(ciTimesLines(BASE, NOW).legs, "Checks 13 min · Queue 14 min");
});

test("6.22 · the legs item sits in the CI bar between time to merge and the CI cycles and review items, with friction and usage in their own bars", () => {
  const full: CiTimesReading = { ...BASE, cycles: { runs: 2.26, failed: 0.66 }, reviews: { code: { mean: 4 / 3, pulls: 4, most: 3 }, test: { mean: 5 / 3, pulls: 3, most: 2 } }, friction: { filed: 3, recurrences: 5 }, usage: USAGE };
  assert.deepEqual(bars(renderCiTimes(full, NOW)).map(({ bar, lines }) => [bar, lines]), [
    ["ci", [MERGE, "Checks 13 min · Queue 14 min", CYCLES_LINE, "1.3 code reviews", "1.7 test reviews"]],
    ["friction", ["Friction 3 this week"]],
    ["usage", ["Claude"]],
  ]);
});

test("6.22 · a leg with no passing run shows '—' and with neither leg there is no legs item and no legs line", () => {
  assert.deepEqual(ciLines({ ...BASE, legs: { checks: 12.5, pulls: [] } }), [MERGE, "Checks 13 min · Queue —"]);
  assert.deepEqual(ciLines({ ...BASE, legs: { queue: 14, pulls: [] } }), [MERGE, "Checks — · Queue 14 min"]);
  assert.equal(ciTimesLines({ ...BASE, legs: { queue: 14, pulls: [] } }, NOW).legs, "Checks — · Queue 14 min");
  const none: CiTimesReading = { ...BASE, legs: { pulls: [] } };
  assert.deepEqual(ciLines(none), [MERGE]);
  assert.doesNotMatch(renderCiTimes(none, NOW), /data-ci-times="legs"/);
  assert.equal("legs" in ciTimesLines(none, NOW), false);
});

test("6.22 · the hover says, directly after the to-merge line, that Checks and Queue are the median passing pull-request and merge-queue runs over the last 7 days, independent medians that do not add up to time to merge", async () => {
  const shown = host();
  const block = mountCiTimes(shown, { read: async () => ({ ...BASE, cycles: { runs: 2.26, failed: 0.66 } }), now: () => NOW });
  await tick();
  block.stop();
  const hover = shown.title.split("\n");
  assert.equal(hover.length, 4);
  assert.match(hover[1]!, /^To merge: /);
  assert.match(hover[3]!, /^CI cycles: /);
  for (const part of [/Checks/, /median passing pull.request run/i, /Queue/, /median passing merge.queue run/i, /last 7 days/, /independent medians/, /do not add up to time to merge/]) assert.match(hover[2]!, part);

  const bare = host();
  const bareBlock = mountCiTimes(bare, { read: async () => ({ ...BASE, legs: { pulls: [] } }), now: () => NOW });
  await tick();
  bareBlock.stop();
  assert.equal(bare.title.split("\n").length, 2, "with neither leg the hover has no legs line");
});
