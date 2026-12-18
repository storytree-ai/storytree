import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCapture, buildFolder, captureSeed, runCapture } from '../../../../apps/desktop/src/capture/index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const pictures = path.join(here, '../../src/view/evidence', 'tour');
const { seed } = captureSeed('forest');
const dist = buildFolder(here);
await buildCapture({ dist });

const until = (page, predicate, arg) => page.waitForFunction(predicate, arg, { timeout: 180_000, polling: 200 });
const measure = page => page.evaluate(() => {
  const card = document.querySelector('.teaching-card');
  if (card === null) return { cards: 0 };
  const { left, top, right, bottom } = card.getBoundingClientRect();
  const story = document.body.dataset.teachingStory;
  const drawn = window.storytreeGlobe.islands().filter(one => one.visible && one.box !== undefined);
  const island = drawn.find(one => one.story === story);
  const switches = [...document.querySelectorAll('.app-factory, .app-gear, .forest-views')].map(one => one.getBoundingClientRect()).filter(one => one.width > 0)
    .map(({ left, top, right, bottom }) => ({ left, top, right, bottom }));
  const readBoxes = [...document.querySelectorAll('.side-rail, .story-panel:not([hidden]), .planet-nameplate, .app-factory, .app-gear, .forest-views')]
    .filter(one => !one.classList.contains('planet-nameplate') || one.dataset.storyId === story).map(one => one.getBoundingClientRect()).filter(one => one.width > 0)
    .map(({ left, top, right, bottom }) => ({ left, top, right, bottom }));
  const at = island === undefined ? [] : [{ left: island.x - 16, top: island.y - 16, right: island.x + 16, bottom: island.y + 16 }];
  const width = right - left, height = bottom - top, avoided = [...readBoxes, ...at, ...(island?.box === undefined ? [] : [island.box])];
  const overlaps = (a, b) => !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
  const fit = (x, y) => { const left = Math.max(12, Math.min(x, innerWidth - width - 12)), top = Math.max(12, Math.min(y, innerHeight - height - 12)); return { left, top, right: left + width, bottom: top + height }; };
  const around = island?.box;
  const places = [fit(innerWidth - width - 16, innerHeight - height - 16), fit(16, innerHeight - height - 16), fit(innerWidth - width - 16, 16), fit(16, 16),
    ...(around === undefined ? [] : [around.left - 12 - width, around.right + 12].flatMap(x => [around.top, (around.top + around.bottom - height) / 2, around.bottom - height].map(y => fit(x, y)))
      .concat([around.top - 12 - height, around.bottom + 12].flatMap(y => [around.left, (around.left + around.right - width) / 2, around.right - width].map(x => fit(x, y)))))];
  const clearPlaces = places.filter(place => ![...avoided, ...drawn.map(one => one.box)].some(box => overlaps(place, box))).length;
  const ties = card.querySelectorAll('.teaching-card-ring, .teaching-card-tie').length;
  const shown = card.querySelector('.teaching-card-actions')?.getBoundingClientRect();
  const actions = shown === undefined ? undefined : { left: shown.left, top: shown.top, right: shown.right, bottom: shown.bottom };
  return { cards: document.querySelectorAll('.teaching-card').length, kind: card.dataset.kind, card: { left, top, right, bottom }, island: island?.box, islands: drawn.map(one => one.box), others: drawn.filter(one => one !== island).map(one => one.box), read: readBoxes, clearPlaces, switches, ties, actions };
});
const apart = (a, b) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;

await runCapture({
  folder: pictures, dist, seed, teaching: 'shown',
  prepare: async ({ page, settle }) => {
    await until(page, () => document.body.dataset.state === 'ready' && window.storytreeGlobe?.still());
    for (const button of ['Close help', 'Close app menu']) { const b = page.getByRole('button', { name: button, exact: true }); if (await b.isVisible().catch(() => false)) await b.click(); }
    await until(page, () => document.querySelector('.teaching-card') !== null);
    await settle(page);
  },
  views: [
    { name: 'the-ask', measure: ({ page }) => measure(page), expect: found => assert.deepEqual([found.cards, found.kind], [1, 'tour'], 'only the ask shows') },
    {
      name: 'the-plan-card-after-show-me',
      prepare: async ({ page, settle }) => {
        await page.getByRole('button', { name: 'Show me', exact: true }).click();
        await until(page, () => document.querySelector('.teaching-card')?.dataset.kind === 'arc');
        await settle(page);
      },
      measure: ({ page }) => measure(page),
      expect: found => {
        assert.deepEqual([found.cards, found.kind], [1, 'arc']);
        assert.equal(found.switches.length, 3, 'the project switcher, the gear and the Stories/Library switch are all on show');
        assert.ok(found.switches.every(one => apart(found.card, one)), 'the plan card covers none of them');
      },
    },
    {
      name: 'a-story-card-beside-its-island',
      prepare: async ({ page, settle }) => {
        await page.evaluate(story => { document.body.dataset.teachingStory = story; }, seed.tree.stories[0].id);
        await page.getByRole('button', { name: 'Next', exact: true }).click();
        await until(page, () => document.querySelector('.teaching-card')?.dataset.kind === 'story');
        await settle(page);
      },
      measure: ({ page }) => measure(page),
      expect: found => {
        assert.deepEqual([found.cards, found.kind], [1, 'story']);
        assert.ok(found.island !== undefined, 'its island is drawn');
        assert.ok(apart(found.card, found.island), 'the story card stays off its island');
        assert.ok(found.others.every(box => apart(found.card, box)) || found.clearPlaces === 0, 'and off every other island drawn, unless no place beside its island or in a corner is clear of them all, the rail and the switches');
        assert.ok(found.read.every(box => apart(found.card, box)), 'and off the rail and everything else it reads');
        assert.ok(found.switches.every(one => apart(found.card, one)), 'and off the switches and the gear');
        assert.equal(found.ties, 2, 'tied to its island by a ring and a line');
      },
    },
    {
      name: 'the-story-card-with-more-open',
      prepare: async ({ page, settle }) => {
        await page.getByRole('button', { name: 'More', exact: true }).click();
        await settle(page);
      },
      measure: ({ page }) => measure(page),
      expect: found => {
        assert.deepEqual([found.cards, found.kind], [1, 'story']);
        assert.equal(found.switches.length, 3);
        assert.ok(found.switches.every(one => apart(found.card, one)), 'grown taller, the card still covers no switch and not the gear');
        assert.ok(apart(found.card, found.island), 'taller, the story card still stays off its island');
        assert.ok(found.others.every(box => apart(found.card, box)) || found.clearPlaces === 0, 'and off every other island drawn, unless no place beside its island or in a corner is clear of them all, the rail and the switches');
        assert.ok(found.read.every(box => apart(found.card, box)), 'and off the rail and everything else it reads');
        assert.equal(found.ties, 2, 'and is still tied to it');
        assert.ok(found.actions.top >= found.card.top && found.actions.bottom <= found.card.bottom, 'its buttons on show, its text scrolling above them');
      },
    },
    {
      name: 'the-story-card-scrolled-to-its-end',
      prepare: async ({ page, settle }) => {
        await page.locator('.teaching-card .teaching-card-text').evaluate(element => { element.scrollTop = element.scrollHeight; });
        await until(page, () => !document.querySelector('.teaching-card .teaching-card-text').hasAttribute('data-more-below'));
        await settle(page);
      },
      measure: ({ page }) => measure(page),
      expect: found => {
        assert.equal(found.ties, 2, 'still tied to its island');
        assert.ok(found.actions.top >= found.card.top && found.actions.bottom <= found.card.bottom, 'the text read to its end, its buttons still on show');
      },
    },
    {
      name: 'the-map-clear-after-end-tour',
      prepare: async ({ page, settle }) => {
        await page.getByRole('button', { name: 'End tour', exact: true }).click();
        await settle(page);
      },
      measure: ({ page }) => measure(page),
      expect: found => assert.equal(found.cards, 0, 'no card left on the map'),
    },
  ],
});
