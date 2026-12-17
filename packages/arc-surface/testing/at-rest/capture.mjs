import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCapture, buildFolder, captureOutput, captureSeed, runCapture } from '../../../../apps/desktop/src/capture/index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const pictures = path.join(here, '../../src/view/evidence', 'arcs-at-rest');
const dist = buildFolder(here);
await buildCapture({ dist });

const seeded = process.argv.includes('--seed');
const READY = 'arc_seedready0001', at = new Date().toISOString();
const stamp = (id, type, fields, created = at) => ({ id, type, fields, version: 1, createdAt: created, updatedAt: created });
const ready = {
  arc: stamp(READY, 'arc', { title: 'A seeded ranked arc with one increment ready to take', intent: 'Seeded for the capture', endState: 'Its increment lands', priority: 2 }),
  state: 'active', questions: [],
  increments: [stamp('increment_seedready001', 'increment', { arc: READY, title: 'A seeded increment ready to take', objective: 'Seeded', status: 'proposal', parked: at })],
};
const seededArcs = tree => { const claimed = new Set(); return tree.stories.flatMap((story, index) => {
  const work = new Map();
  for (const capability of story.capabilities) for (const open of capability.openWork ?? []) if (!claimed.has(open.increment)) work.set(open.increment, { open, capabilities: [...(work.get(open.increment)?.capabilities ?? []), capability.id] });
  if (work.size === 0) return [];
  for (const key of work.keys()) claimed.add(key);
  const id = `arc_seed${story.id.slice(-12)}`, created = new Date(Date.parse(at) - (index + 1) * 60_000).toISOString();
  return [{
    arc: stamp(id, 'arc', { title: `${story.title}: open work`, intent: 'Seeded for the capture', endState: 'Its open work lands' }, created),
    state: 'active', questions: [],
    increments: [...work.values()].map(({ open, capabilities }) => stamp(open.increment, 'increment', { arc: id, title: open.title, objective: 'Seeded', status: open.active === true ? 'active' : 'proposal', capabilities }, created)),
  }];
}); };
const ranked = arcs => {
  const shown = arcs.filter(({ state }) => state === 'active').sort((a, b) => a.arc.createdAt.localeCompare(b.arc.createdAt));
  const ranks = new Map([[shown.at(-1)?.arc.id, 1], [shown[0]?.arc.id, 2], [shown[1]?.arc.id, 2]]);
  return [...arcs.map(view => ranks.has(view.arc.id) ? { ...view, arc: { ...view.arc, fields: { ...view.arc.fields, priority: ranks.get(view.arc.id) } } } : view), ready];
};
let live, storytree, source;
if (seeded) {
  const { seed, survey } = captureSeed('code-rows');
  const arcs = seededArcs(seed.tree);
  source = { seed, survey, answers: { boardArcs: async () => ranked(arcs) } };
} else {
  const { connect } = await import('@storytree/library');
  const { route } = await import('../../../project-and-caller/src/routing/index.ts');
  const { liveAnswers } = await import('../../../../apps/desktop/src/capture/live.ts');
  const routed = route(path.join(here, '../../../..'));
  if (routed.status !== 'routed') throw new Error(`no library to read: ${routed.message ?? routed.status}`);
  storytree = await connect(routed.library);
  live = await liveAnswers({ storytree, project: routed.project });
  source = { live, answers: { ...live.answers, boardArcs: async (project, closed) => ranked(await live.answers.boardArcs(project, closed)) } };
}

const atRest = page => page.evaluate(() => {
  const text = el => el?.textContent.replace(/\s+/g, ' ').trim();
  return {
    tab: document.querySelector('[data-rail-tab][aria-selected="true"]')?.dataset.railTab,
    scopes: [...document.querySelectorAll('.arc-scopes [data-arc-scope]')].map(b => ({ scope: text(b), pressed: b.getAttribute('aria-pressed') === 'true' })),
    selected: [...document.querySelectorAll('[data-arc-select][aria-pressed="true"]')].map(b => b.dataset.arcSelect),
    expanded: document.querySelectorAll('.arc-caret[aria-expanded="true"], .arc-under, .arc-queued-under').length,
    openFolds: document.querySelectorAll('.arc-lanes details[open]').length,
    lanes: [...document.querySelectorAll('.arc-lanes .arc-row')].map(row => ({
      arc: row.dataset.arcId,
      chip: text(row.querySelector('.arc-lane-head .arc-chip:not(.arc-priority)')),
      priority: text(row.querySelector('.arc-lane-head .arc-priority')) ?? null,
      title: text(row.querySelector('.arc-lane-head .arc-title')),
      marks: [...row.querySelectorAll('.arc-lane-head .arc-mark')].map(m => ({ kind: [...m.classList].find(c => c.startsWith('arc-mark-'))?.slice(9), count: text(m.querySelector('.arc-mark-count')), hover: m.getAttribute('title') })),
      ovals: row.querySelectorAll('.arc-bars .arc-bar').length,
      ovalsLabel: row.querySelector('.arc-bars')?.getAttribute('aria-label'),
      queued: [...row.querySelectorAll('.arc-queue .arc-queue-chip')].map(c => text(c)),
    })),
  };
});
const results = {};
try {
  await runCapture({
    folder: pictures, dist, ...source,
    prepare: async ({ page, settle }) => {
      await page.waitForFunction(() => document.body.dataset.state === 'ready', undefined, { timeout: 180_000, polling: 200 });
      for (const button of ['Close help', 'Close app menu']) { const b = page.getByRole('button', { name: button, exact: true }); if (await b.isVisible().catch(() => false)) await b.click(); }
      await settle(page);
    },
    views: [{
      name: 'arcs-at-rest',
      prepare: async ({ page, settle }) => {
        await page.locator('[data-rail-tab="arcs"]').click();
        await page.locator('.arc-lanes .arc-row').first().waitFor({ timeout: 120_000 });
        await page.mouse.move(0, 0);
        await settle(page, 12);
      },
      measure: async ({ page, out }) => {
        await page.locator('.arc-scopes').locator('xpath=ancestor::*[.//*[contains(@class,"arc-lanes")]][1]').screenshot({ path: path.join(out, 'arcs-at-rest-rail.png') });
        return (results.atRest = await atRest(page));
      },
      expect: found => assert.deepEqual({ tab: found.tab, pressed: found.scopes.filter(s => s.pressed).map(s => s.scope), selected: found.selected, expanded: found.expanded, openFolds: found.openFolds },
        { tab: 'arcs', pressed: ['Active'], selected: [], expanded: 0, openFolds: 0 }),
    }],
  });
} finally {
  await live?.close();
  await storytree?.close();
}
writeFileSync(path.join(captureOutput(pictures), 'measurements.json'), JSON.stringify(results, null, 1) + '\n');
console.log(JSON.stringify(results));
