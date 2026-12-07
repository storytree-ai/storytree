import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCapture, buildFolder, captureSeed, runCapture } from '../../../../apps/desktop/src/capture/index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const folder = path.join(here, 'evidence');
const dist = buildFolder(here);
await buildCapture({ dist });
const { seed } = captureSeed('forest');
const refusal = 'record increment_x (increment) was written on schema version 4, which is newer than version 3.';
let calls = 0;
const out = await runCapture({
  folder, dist, seed,
  answers: { boardArcs: async () => { calls++; throw new Error(refusal); } },
  prepare: async ({ page }) => {
    await page.waitForFunction(() => document.body.dataset.start === 'settled', undefined, { timeout: 180_000, polling: 200 });
  },
  views: [{
    name: 'arcs-refusal',
    prepare: async ({ page }) => {
      await page.locator('[data-rail-tab="arcs"]').click();
      await page.waitForFunction(() => document.querySelector('.arc-rail')?.dataset.arcState === 'error', undefined, { timeout: 30_000, polling: 200 }).catch(() => undefined);
    },
    measure: async ({ page, out: pictures }) => {
      await page.locator('.arc-rail').screenshot({ path: path.join(pictures, 'arcs-refusal-rail.png') });
      return page.evaluate(() => ({
        start: document.body.dataset.start,
        arcState: document.querySelector('.arc-rail')?.dataset.arcState,
        status: document.querySelector('.arc-status')?.textContent,
        role: document.querySelector('.arc-status')?.getAttribute('role'),
      }));
    },
    expect: found => assert.deepEqual({ ...found, read: calls >= 1 }, {
      start: 'settled', arcState: 'error', role: 'alert', read: true,
      status: `Arcs could not be read: ${refusal} Retrying…`,
    }),
  }],
});
console.log(JSON.stringify({ out, calls }));
