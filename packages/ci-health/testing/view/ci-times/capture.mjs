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
  queue: { reds: 43, runs: 152 },
  cycles: { runs: 2.3, failed: 0.6 },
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
    lines: items.map(line => line.textContent), rows: rows.length, clipped: items.map(line => line.scrollWidth > line.clientWidth), hover: element.title,
  };
});
const inCorner = found => {
  assert.equal(found.hidden, false);
  assert.deepEqual(found.lines.length, 4, 'time to merge, cycles, Claude, Kimi');
  assert.equal(found.lines[1], '2.3 runs to merge, 0.6 failed');
  assert.match(found.lines[2], /^Claude\b/);
  assert.match(found.lines[3], /^Kimi\b/);
  assert.doesNotMatch(found.lines.slice(2).join(' '), /resets|week|month|hour/i);
  assert.equal(found.rows, 1, 'one line');
  assert.deepEqual(found.clipped, [false, false, false, false], 'every figure whole');
  assert.equal(found.hover.split('\n').length, 6, 'hover: repository, meaning, runs-to-merge meaning, one line per live window');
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
      inCorner(found);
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
