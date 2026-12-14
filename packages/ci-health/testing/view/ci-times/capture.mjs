import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCapture, buildFolder, captureOutput, captureSeed, runCapture } from '../../../../../apps/desktop/src/capture/index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const evidence = path.join(here, '../../../src/ci-times/evidence');
const folder = captureOutput(evidence);
const { seed, survey } = captureSeed('code-rows');
const dist = buildFolder(here);
await buildCapture({ dist });

const reading = {
  repository: 'storytree-ai/storytree',
  readAt: new Date(Date.now() - 3 * 60_000).toISOString(),
  toMerge: { median: 42, was: 34.6, merged: 157, days: [36, 33, 35, 34, 38, 36, 37, 41, 44, 39, 51, 42, 48, 42] },
  run: { median: 16.2, bound: 'win32', runs: 237 },
  legs: { checks: 19, queue: 19, pulls: [] },
  queue: { reds: 43, runs: 152 },
  cycles: { runs: 2.3, failed: 0.6 },
  reviews: { mean: 3.4, pulls: 31, most: 9 },
  friction: { filed: 7, recurrences: 12 },
  now: { inCi: 2, inQueue: 1 },
  usage: [
    { engine: 'claude', window: 'week', percent: 42, resetsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), source: 'Claude Code status line', machine: 'mint', session: 'capture', seenAt: new Date(Date.now() - 5 * 60_000).toISOString() },
    { engine: 'kimi', window: 'month', percent: 7, resetsAt: new Date(Date.now() + 20 * 86_400_000).toISOString(), source: 'Kimi Code CLI usage route', machine: 'mint', seenAt: new Date(Date.now() - 3 * 3_600_000).toISOString() },
    { engine: 'kimi', window: 'five-hours', percent: 61, resetsAt: new Date(Date.now() + 2 * 3_600_000).toISOString(), source: 'Kimi Code CLI usage route', machine: 'mint', seenAt: new Date(Date.now() - 3 * 3_600_000).toISOString() },
  ],
};

const strip = page => page.evaluate(() => {
  const element = document.querySelector('.ci-times');
  const { left, top, right, bottom } = element.getBoundingClientRect();
  const items = [...element.querySelectorAll('.ci-times-item')];
  const rows = [...new Set(items.map(line => Math.round(line.getBoundingClientRect().top)))];
  return {
    hidden: element.hidden, box: { left, top, right, bottom, height: bottom - top }, window: { width: innerWidth, height: innerHeight },
    lines: items.map(line => line.textContent), rows: rows.length, clipped: items.map(line => line.scrollWidth > line.clientWidth),
    widths: items.map(line => ({ text: line.textContent, content: line.scrollWidth, shown: line.clientWidth })), stripWidth: element.clientWidth, hover: element.title,
  };
});
const inCorner = (found, { clippingFails = true } = {}) => {
  assert.equal(found.hidden, false);
  assert.deepEqual(found.lines.length, 7, 'time to merge, checks and queue, cycles, reviews, friction, Claude, Kimi');
  assert.equal(found.lines[1], 'Checks 19 min · Queue 19 min');
  assert.equal(found.lines[2], '2.3 runs to merge, 0.6 failed');
  assert.equal(found.lines[3], '3.4 reviews to merge');
  assert.equal(found.lines[4], 'Friction 7 this week');
  assert.match(found.lines[5], /^Claude\b/);
  assert.match(found.lines[6], /^Kimi\b/);
  assert.doesNotMatch(found.lines.slice(5).join(' '), /resets|week|month|hour/i);
  assert.equal(found.rows, 1, 'one line');
  const clipped = found.widths.filter((_, at) => found.clipped[at]);
  if (clipped.length > 0) console.error(`CLIPPED in a ${found.stripWidth} px strip: ${clipped.map(one => `"${one.text}" content ${one.content} px, shown ${one.shown} px`).join('; ')}`);
  if (clippingFails) assert.deepEqual(found.clipped, [false, false, false, false, false, false, false], 'every figure whole');
  const hover = found.hover.split('\n');
  assert.equal(hover.length, 9, 'hover: repository, time-to-merge meaning, checks and queue meaning, runs-to-merge meaning, reviews meaning, friction meaning, Claude week, Kimi month, Kimi five hours');
  assert.equal(hover[2], 'Checks and Queue: the median passing pull-request run and the median passing merge-queue run over the last 7 days; independent medians, so they do not add up to time to merge.');
  assert.equal(hover[4], "Reviews to merge: the mean of the reviews taken (the QA ledger's code and test slices both) per pull request merged in the last 7 days with a reviewed increment, over 31 pull requests, the most 9; the builder's and test writer's answering turns between reviews are not counted, as the ledger does not record them.");
  assert.equal(hover[5], 'Friction: the friction reports filed in the last 7 days, 7, and the recurrences added to any report in those 7 days, 12.');
  assert.match(hover[6], /^Claude week: 42% of its limit, resets \w{3} \d{1,2}:\d{2} · Claude Code status line on mint, \d+ min ago$/);
  assert.match(hover[7], /^Kimi month: 7% of its limit, resets \w{3} \d{1,2} · Kimi Code CLI usage route on mint, \d+ h ago$/);
  assert.match(hover[8], /^Kimi five hours: 61% of its limit, resets \w{3} \d{1,2}:\d{2} · Kimi Code CLI usage route on mint, \d+ h ago$/);
  assert.ok(found.box.bottom <= found.window.height && found.box.top >= found.window.height - 45, `in the band the map opens with clear below its south edge: ${JSON.stringify(found)}`);
};

await runCapture({
  folder: evidence, dist, seed, survey,
  answers: { ciTimes: async () => reading },
  prepare: async ({ page, settle }) => {
    await page.waitForFunction(() => document.body.dataset.state === 'ready', undefined, { timeout: 180_000 });
    for (const button of ['Close help', 'Close app menu']) { const b = page.getByRole('button', { name: button, exact: true }); if (await b.isVisible().catch(() => false)) await b.click(); }
    await page.waitForFunction(() => document.querySelector('.ci-times:not([hidden])') !== null, undefined, { timeout: 30_000 });
    await settle(page, 60);
  },
  views: [{
    name: 'map-with-ci-times',
    measure: async ({ page }) => strip(page),
    expect: found => {
      inCorner(found, { clippingFails: false });
      assert.ok(found.box.left > 100, `beside the rail, not under it: ${JSON.stringify(found)}`);
    },
  }, {
    name: 'ci-times-close',
    picture: false,
    measure: async ({ page }) => {
      await page.locator('.ci-times').screenshot({ path: path.join(folder, 'ci-times-close.png') });
      return strip(page);
    },
    measurement: 'ci-times-close',
  }, {
    name: 'map-with-ci-times-rail-collapsed',
    prepare: async ({ page, settle }) => {
      await page.evaluate(() => document.querySelector('main').style.setProperty('--rail-width', '0px'));
      await page.evaluate(() => { const rail = document.querySelector('.side-rail'); if (rail) rail.hidden = true; });
      await settle(page, 6);
    },
    measure: async ({ page }) => strip(page),
    expect: found => { inCorner(found); assert.ok(found.box.left <= 16, 'at the map\'s left edge'); },
  }],
});
