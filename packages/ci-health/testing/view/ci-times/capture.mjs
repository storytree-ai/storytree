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
  reviews: { code: { mean: 1.3, pulls: 28, most: 3 }, test: { mean: 1.7, pulls: 31, most: 4 } },
  friction: { filed: 7, recurrences: 12 },
  now: { inCi: 2, inQueue: 1 },
  usage: [
    { engine: 'claude', window: 'week', percent: 42, resetsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), source: 'Claude Code status line', machine: 'mint', session: 'capture', seenAt: new Date(Date.now() - 5 * 60_000).toISOString() },
    { engine: 'kimi', window: 'month', percent: 7, resetsAt: new Date(Date.now() + 20 * 86_400_000).toISOString(), source: 'Kimi Code CLI usage route', machine: 'mint', seenAt: new Date(Date.now() - 3 * 3_600_000).toISOString() },
    { engine: 'kimi', window: 'five-hours', percent: 61, resetsAt: new Date(Date.now() + 2 * 3_600_000).toISOString(), source: 'Kimi Code CLI usage route', machine: 'mint', seenAt: new Date(Date.now() - 3 * 3_600_000).toISOString() },
  ],
};

const lower = page => page.evaluate(() => {
  const rail = document.querySelector('.side-rail');
  const section = document.querySelector('.side-rail-lower');
  const element = document.querySelector('.ci-times');
  const box = node => { const { left, top, right, bottom, width, height } = node.getBoundingClientRect(); return { left, top, right, bottom, width, height }; };
  const panels = [...rail.querySelectorAll('[role=tabpanel]')].filter(panel => !panel.hidden);
  const items = [...element.querySelectorAll('.ci-times-item')];
  return {
    hidden: element.hidden, inLower: element.parentElement === section, aboveMap: [...document.querySelectorAll('main > .ci-times')].length,
    position: getComputedStyle(element).position, window: { width: innerWidth, height: innerHeight },
    rail: box(rail), lower: box(section), ci: box(element), panelsBottom: Math.max(0, ...panels.map(panel => box(panel).bottom)),
    bars: [...element.querySelectorAll('details.ci-times-bar')].map(bar => ({
      bar: bar.dataset.ciBar, name: bar.querySelector('summary').textContent, open: bar.open, box: box(bar), summary: box(bar.querySelector('summary')),
      labels: [...bar.querySelectorAll('.ci-times-label')].map(label => label.textContent), text: bar.textContent,
      lines: [...bar.querySelectorAll('.ci-times-item')].map(line => ({ text: line.textContent, box: box(line), clipped: line.scrollWidth > line.clientWidth })),
    })),
    rows: [...new Set(items.filter(line => line.offsetParent !== null).map(line => Math.round(line.getBoundingClientRect().top)))].length, hover: element.title,
  };
});
const inRail = (found, open) => {
  assert.equal(found.hidden, false);
  assert.equal(found.inLower, true, 'inside the rail\'s lower section');
  assert.equal(found.aboveMap, 0, 'none over the map');
  assert.notEqual(found.position, 'absolute');
  assert.notEqual(found.position, 'fixed');
  assert.deepEqual(found.bars.map(bar => [bar.bar, bar.name]), [['ci', 'CI'], ['friction', 'Friction'], ['usage', 'Usage']], 'three bars in order');
  assert.deepEqual(found.bars.map(bar => bar.open), open);
  assert.ok(found.ci.left >= found.rail.left && found.ci.right <= found.rail.right + 0.5, `the bars fit the rail's width: ${JSON.stringify([found.ci, found.rail])}`);
  assert.ok(found.ci.top >= found.panelsBottom - 0.5, 'below the tab panel, not over it');
  assert.ok(found.lower.bottom <= found.window.height + 0.5, 'inside the window');
  for (const bar of found.bars) {
    assert.ok(bar.summary.right <= found.rail.right + 0.5, `the ${bar.name} header spans the rail`);
    for (const line of bar.lines) {
      assert.equal(line.clipped, false, `whole: ${line.text}`);
      assert.ok(line.box.right <= found.rail.right + 0.5, `${line.text} within the rail's width`);
    }
  }
  assert.deepEqual(found.bars.map(bar => bar.lines.length), [5, 1, 2]);
  assert.deepEqual(found.bars.map(bar => bar.labels), [['To merge'], [], []], 'the CI bar says To merge once, as a label; the label is not a figure');
  assert.equal((found.bars[0].text.match(/to merge/gi) ?? []).length, 1, 'no figure repeats to merge');
  assert.equal(found.bars[0].lines[0].text.startsWith('42 min'), true);
  assert.doesNotMatch(found.bars[0].lines[0].text, /to merge/i);
  assert.equal(found.bars[0].lines[1].text, 'Checks 19 min · Queue 19 min');
  assert.equal(found.bars[0].lines[2].text, '2.3 CI cycles, 0.6 failed');
  assert.equal(found.bars[0].lines[3].text, '1.3 code reviews');
  assert.equal(found.bars[0].lines[4].text, '1.7 test reviews');
  assert.equal(found.bars[1].lines[0].text, 'Friction 7 this week');
  assert.match(found.bars[2].lines[0].text, /^Claude\b/);
  assert.match(found.bars[2].lines[1].text, /^Kimi\b/);
  assert.doesNotMatch(found.bars[2].lines.map(line => line.text).join(' '), /resets|week|month|hour/i);
  const shown = found.bars.filter(bar => bar.open).flatMap(bar => bar.lines);
  assert.equal(found.rows, shown.length, 'one figure to a line');
  const hover = found.hover.split('\n');
  assert.equal(hover.length, 10, 'hover: repository, time-to-merge meaning, Checks and Queue meaning, CI-cycles meaning, code reviews meaning, test reviews meaning, friction meaning, Claude week, Kimi month, Kimi five hours');
  assert.equal(hover[2], 'Checks and Queue: the median passing pull-request run and the median passing merge-queue run over the last 7 days; independent medians, so they do not add up to time to merge.');
  assert.match(hover[3], /^CI cycles: /);
  assert.equal(hover[4], "Code reviews: the mean of the code slice's reviews taken (the QA ledger's) per pull request merged in the last 7 days with a code-reviewed increment, over 28 pull requests, the most 3; the builder's answering turns between reviews are not counted, as the ledger does not record them.");
  assert.equal(hover[5], "Test reviews: the mean of the test slice's reviews taken (the QA ledger's) per pull request merged in the last 7 days with a test-reviewed increment, over 31 pull requests, the most 4; the test writer's answering turns between reviews are not counted, as the ledger does not record them.");
  assert.equal(hover[6], 'Friction: the friction reports filed in the last 7 days, 7, and the recurrences added to any report in those 7 days, 12.');
  assert.match(hover[7], /^Claude week: 42% of its limit, resets \w{3} \d{1,2}:\d{2} · Claude Code status line on mint, \d+ min ago$/);
  assert.match(hover[8], /^Kimi month: 7% of its limit, resets \w{3} \d{1,2} · Kimi Code CLI usage route on mint, \d+ h ago$/);
  assert.match(hover[9], /^Kimi five hours: 61% of its limit, resets \w{3} \d{1,2}:\d{2} · Kimi Code CLI usage route on mint, \d+ h ago$/);
};
const gone = page => page.evaluate(() => {
  const element = document.querySelector('.ci-times');
  const { width, height } = element.getBoundingClientRect();
  return { railHidden: document.querySelector('.side-rail').hidden, ciWidth: width, ciHeight: height };
});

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
    name: 'rail-with-ci-bars',
    measure: async ({ page }) => lower(page),
    expect: found => inRail(found, [true, true, true]),
  }, {
    name: 'ci-times-close',
    picture: false,
    measure: async ({ page }) => {
      await page.locator('.side-rail-lower').screenshot({ path: path.join(folder, 'ci-times-close.png') });
      return lower(page);
    },
    measurement: 'ci-times-close',
  }, {
    name: 'rail-with-friction-bar-collapsed',
    prepare: async ({ page, settle }) => {
      await page.locator('.ci-times-bar[data-ci-bar="friction"] > summary').click();
      await settle(page, 6);
    },
    measure: async ({ page }) => lower(page),
    expect: found => {
      assert.deepEqual(found.bars.map(bar => bar.open), [true, false, true], 'the clicked bar collapsed, the others open');
      assert.ok(found.bars[1].box.height < found.bars[0].box.height / 2, 'a collapsed bar is its header alone');
      assert.deepEqual(found.bars.map(bar => bar.lines.length), [5, 1, 2], 'its figures are still carried');
    },
  }, {
    name: 'map-with-rail-collapsed',
    prepare: async ({ page, settle }) => {
      await page.locator('.side-rail-toggle').click();
      await settle(page, 6);
    },
    measure: async ({ page }) => gone(page),
    expect: found => {
      assert.equal(found.railHidden, true);
      assert.equal(found.ciWidth + found.ciHeight, 0, 'the figures go with the rail, none left over the map');
    },
  }],
});
