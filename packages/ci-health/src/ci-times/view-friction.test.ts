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
const MERGE = "To merge 36 min ▅▆·▅▆▆█▃▂▁▂▂▂▂";
const CYCLES_LINE = "2.3 runs to merge, 0.7 failed";
const USAGE = [{ engine: "claude" as const, window: "week" as const, percent: 42, resetsAt: "2026-11-12T12:00:00.000Z", source: "Claude Code status line", machine: "laptop", session: "s1", seenAt: "2026-11-10T11:50:00.000Z" }];

const lines = (html: string) => html.split("</span><span class=\"ci-times-item\"").map((line) => line.split(/<[^<>]*>/).join("").replace(/^[^>]*>/, ""));

function host(): CiTimesHost {
  class Sheet { text = ""; replaceSync(text: string) { this.text = text; } }
  return { hidden: false, innerHTML: "", title: "", ownerDocument: { adoptedStyleSheets: [], defaultView: { CSSStyleSheet: Sheet } } };
}

test("6.21 · the strip shows the friction reading as its own item 'Friction <filed> this week', also at 0, and no item without a reading", () => {
  const html = renderCiTimes({ ...BASE, friction: FRICTION }, NOW);
  assert.deepEqual(lines(html), [MERGE, "Friction 3 this week"]);
  assert.match(html, /<span class="ci-times-item" data-ci-times="friction">Friction 3 this week<\/span>/);
  assert.deepEqual(lines(renderCiTimes({ ...BASE, friction: { filed: 0, recurrences: 0 } }, NOW)), [MERGE, "Friction 0 this week"]);
  assert.deepEqual(lines(renderCiTimes(BASE, NOW)), [MERGE]);
  assert.equal(ciTimesLines({ ...BASE, friction: FRICTION }, NOW).friction, "Friction 3 this week");
  assert.equal("friction" in ciTimesLines(BASE, NOW), false);
});

test("6.21 · the friction item sits after the CI and review cycle counts and before the plan usage items", () => {
  const html = renderCiTimes({ ...BASE, cycles: { runs: 2.26, failed: 0.66 }, reviews: { mean: 2.5, pulls: 4, most: 5 }, friction: FRICTION, usage: USAGE }, NOW);
  assert.deepEqual(lines(renderCiTimes({ ...BASE, cycles: { runs: 2.26, failed: 0.66 }, reviews: { mean: 2.5, pulls: 4, most: 5 }, friction: FRICTION, usage: USAGE }, NOW)), [MERGE, CYCLES_LINE, "2.5 reviews to merge", "Friction 3 this week", "Claude"]);
  assert.match(html, /<span class="ci-times-item" data-ci-times="usage" data-engine="claude" role="meter" aria-label="Claude" aria-valuenow="42" aria-valuemin="0" aria-valuemax="100" aria-valuetext="42% used">/);
  const withoutCycles = renderCiTimes({ ...BASE, friction: FRICTION, usage: USAGE }, NOW);
  assert.deepEqual(lines(renderCiTimes({ ...BASE, friction: FRICTION, usage: USAGE }, NOW)), [MERGE, "Friction 3 this week", "Claude"]);
  assert.match(withoutCycles, /<span class="ci-times-item" data-ci-times="usage" data-engine="claude" role="meter" aria-label="Claude" aria-valuenow="42" aria-valuemin="0" aria-valuemax="100" aria-valuetext="42% used">/);
});

test("6.21 · the hover adds a friction line after the review line and before the usage lines, saying it counts the friction reports filed in the last 7 days and the recurrences added in them, with both figures", async () => {
  const shown = host();
  const block = mountCiTimes(shown, { read: async () => ({ ...BASE, cycles: { runs: 2.26, failed: 0.66 }, reviews: { mean: 2.5, pulls: 4, most: 5 }, friction: FRICTION, usage: USAGE }), now: () => NOW });
  await tick();
  block.stop();
  const hover = shown.title.split("\n");
  assert.equal(hover.length, 6);
  assert.match(hover[3]!, /^Reviews to merge: /);
  assert.match(hover[5]!, /^Claude week: /);
  for (const part of [/friction reports/, /filed/, /last 7 days/, /recurrences/, /\b3\b/, /\b5\b/]) assert.match(hover[4]!, part);

  const zero = host();
  const empty = mountCiTimes(zero, { read: async () => ({ ...BASE, friction: { filed: 0, recurrences: 0 } }), now: () => NOW });
  await tick();
  empty.stop();
  assert.equal(zero.title.split("\n").length, 3, "shown at 0, so the hover says what it counts");
  assert.match(zero.title.split("\n")[2]!, /recurrences/);

  const none = host();
  const absent = mountCiTimes(none, { read: async () => BASE, now: () => NOW });
  await tick();
  absent.stop();
  assert.equal(none.title.split("\n").length, 2, "with no friction reading the hover is the time to merge lines alone");
});
