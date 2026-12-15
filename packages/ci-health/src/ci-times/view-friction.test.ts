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
const FRICTION = { filed: 3, recurrences: 5 };
const MERGE = "36 min to merge ▅▆·▅▆▆█▃▂▁▂▂▂▂";
const LEGS = "Checks 13 min · Queue 14 min";
const LEGS_HOVER = "Checks and Queue: the median passing pull-request run and the median passing merge-queue run over the last 7 days; independent medians, so they do not add up to time to merge.";
const CYCLES_LINE = "2.3 CI cycles, 0.7 failed";
const USAGE = [{ engine: "claude" as const, window: "week" as const, percent: 42, resetsAt: "2026-11-12T12:00:00.000Z", source: "Claude Code status line", machine: "laptop", session: "s1", seenAt: "2026-11-10T11:50:00.000Z" }];

const strip = (html: string) => html.split(/<[^<>]*>/).join("");
const bars = (html: string) => [...html.matchAll(/<details\b([^<>]*)>([\s\S]*?)<\/details>/g)].map(([, tag, inner]) => ({
  bar: /data-ci-bar="([^"]*)"/.exec(tag!)?.[1],
  name: strip(/<summary\b[^<>]*>([\s\S]*?)<\/summary>/.exec(inner!)?.[1] ?? ""),
  lines: inner!.replace(/<summary\b[\s\S]*?<\/summary>/, "").split(/<[a-z]+ class="ci-times-item"/).slice(1).map((one) => strip(one).replace(/^[^>]*>/, "").trim()),
}));

function host(): CiTimesHost {
  class Sheet { text = ""; replaceSync(text: string) { this.text = text; } }
  return { hidden: false, innerHTML: "", title: "", ownerDocument: { adoptedStyleSheets: [], defaultView: { CSSStyleSheet: Sheet } }, addEventListener() {} };
}

test("6.21 · the Friction bar, named 'Friction', shows the friction reading as 'Friction <filed> this week', also at 0, and with no reading there is no Friction bar", () => {
  const html = renderCiTimes({ ...BASE, friction: FRICTION }, NOW);
  assert.deepEqual(bars(html).filter(({ bar }) => bar === "friction"), [{ bar: "friction", name: "Friction", lines: ["Friction 3 this week"] }]);
  assert.match(html, /<span class="ci-times-item" data-ci-times="friction">Friction 3 this week<\/span>/);
  assert.deepEqual(bars(renderCiTimes({ ...BASE, friction: { filed: 0, recurrences: 0 } }, NOW)).filter(({ bar }) => bar === "friction")[0]!.lines, ["Friction 0 this week"]);
  assert.deepEqual(bars(renderCiTimes(BASE, NOW)).map(({ bar }) => bar), ["ci"]);
  assert.equal(ciTimesLines({ ...BASE, friction: FRICTION }, NOW).friction, "Friction 3 this week");
  assert.equal("friction" in ciTimesLines(BASE, NOW), false);
});

test("6.21 · the Friction bar sits after the CI bar, whose lines stay the CI figures, and before the Usage bar", () => {
  const full = { ...BASE, cycles: { runs: 2.26, failed: 0.66 }, reviews: { code: { mean: 4 / 3, pulls: 4, most: 3 }, test: { mean: 5 / 3, pulls: 3, most: 2 } }, friction: FRICTION, usage: USAGE };
  assert.deepEqual(bars(renderCiTimes(full, NOW)).map(({ bar, lines }) => [bar, lines]), [
    ["ci", [MERGE, LEGS, CYCLES_LINE, "1.3 code reviews", "1.7 test reviews"]],
    ["friction", ["Friction 3 this week"]],
    ["usage", ["Claude"]],
  ]);
  assert.deepEqual(bars(renderCiTimes({ ...BASE, friction: FRICTION, usage: USAGE }, NOW)).map(({ bar, lines }) => [bar, lines]), [["ci", [MERGE, LEGS]], ["friction", ["Friction 3 this week"]], ["usage", ["Claude"]]]);
});

test("6.21 · the hover adds a friction line after the review lines and before the usage lines, saying it counts the friction reports filed in the last 7 days and the recurrences added in them, with both figures", async () => {
  const shown = host();
  const block = mountCiTimes(shown, { read: async () => ({ ...BASE, cycles: { runs: 2.26, failed: 0.66 }, reviews: { code: { mean: 4 / 3, pulls: 4, most: 3 }, test: { mean: 5 / 3, pulls: 3, most: 2 } }, friction: FRICTION, usage: USAGE }), now: () => NOW });
  await tick();
  block.stop();
  const hover = shown.title.split("\n");
  assert.equal(hover.length, 8);
  assert.equal(hover[2], LEGS_HOVER);
  assert.match(hover[4]!, /^Code reviews: /);
  assert.match(hover[5]!, /^Test reviews: /);
  assert.match(hover[7]!, /^Claude week: /);
  for (const part of [/friction reports/, /filed/, /last 7 days/, /recurrences/, /\b3\b/, /\b5\b/]) assert.match(hover[6]!, part);

  const zero = host();
  const empty = mountCiTimes(zero, { read: async () => ({ ...BASE, friction: { filed: 0, recurrences: 0 } }), now: () => NOW });
  await tick();
  empty.stop();
  assert.equal(zero.title.split("\n").length, 4, "shown at 0, so the hover says what it counts");
  assert.match(zero.title.split("\n")[3]!, /recurrences/);

  const none = host();
  const absent = mountCiTimes(none, { read: async () => BASE, now: () => NOW });
  await tick();
  absent.stop();
  assert.equal(none.title.split("\n").length, 3, "with no friction reading the hover is the time to merge lines alone");
});
