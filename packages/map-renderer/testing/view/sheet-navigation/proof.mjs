import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { waitUntil } from '../../../../test-waits/src/index.ts';
import { buildCapture, buildFolder, captureSeed, fakeBridge, pageErrors, withCapture } from '../../../../../apps/desktop/src/capture/index.ts';
import { readCodeSurvey } from '@storytree/forest/code-survey';
import { plannedTops, sceneParts } from '@storytree/forest';
import { DETAIL_ZOOM } from '../../../src/map/zoom-detail.ts';
import { PLATE_CLEARANCE, SHEET_FOV, SHEET_RADIUS, SHEET_TILT } from '../../../../forest-world/src/planet/PlanetWorldCanvas.tsx';
import { recordBrowserCoverage } from '../../../../repo-checks/src/allocation/coverage-map.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(here, '../../..');
const checkout = path.resolve(pkgDir, '../..');
const dist = buildFolder(here, 'proof');
const PROOF = 'map-renderer 3.3 a click on a story name opens its panel; 3.11 a failing island past the window edge has a marker whose click pans it in, and Library hides them; 3.32 pointing at a territory names it with its description; 3.52 a drag or a sideways scroll pans the sheet keeping the place grabbed; 3.53 Home returns to the opening; 3.55 Library eases to the tabletop tilt and Stories moves nothing; 3.57 WASD and the arrows pan the way they point; 3.58 Q and E spin a quarter turn; 3.59 a right-drag or Ctrl+drag spins and tilts; 3.60 the compass returns to the opening; 3.61 R and F tilt a step; 3.64 a tilt keeps the heading and the middle; 3.106 the Whole map button returns to the opening; 3.112 an opened capability draws its parts with roads and gates';
const failing = { reported: { state: 'passing', at: '2026-11-08T00:00:00.000Z' }, verified: { state: 'failing', at: '2026-11-08T00:00:00.000Z' } };
const scratch = process.argv.includes('--scratch');
const started = performance.now();
const phase = message => console.error(`[sheet navigation +${Math.round(performance.now() - started)}ms] ${message}`);
const failures = [];
const check = (condition, message, detail) => {
  if (condition) return;
  failures.push(`${message}${detail === undefined ? '' : ` (${JSON.stringify(detail)})`}`);
  console.error(`FAILED ${failures.at(-1)}`);
};
const near = (actual, expected, tolerance, message) => check(Math.abs(actual - expected) <= tolerance, `${message}: expected ${expected} within ${tolerance}`, { actual });
const farBetween = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const turnBetween = (a, b) => Math.abs((((a - b) % 360) + 540) % 360 - 180);
const unnumbered = title => title.replace(/^\d+ · /, '');
const sameOrder = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function plan() {
  const { seed, survey, layouts } = captureSeed('code-rows');
  const library = seed.tree.stories.find(story => story.title === 'The library');
  const failingStories = seed.tree.stories.filter(story => story.id !== library.id).filter((_, position) => position % 3 === 0);
  for (const story of failingStories) {
    for (const capability of story.capabilities) {
      capability.status = 'unhealthy';
      for (const contract of capability.contracts) contract.health = failing;
    }
  }
  const failingIds = failingStories.map(story => story.id);
  const surveyed = { ...survey, [library.id]: (await readCodeSurvey(checkout, { ...seed.tree, stories: [library] }))[library.id] };
  const titles = new Map(library.capabilities.map(capability => [capability.id, capability.title]));
  const known = new Set(library.capabilities.map(capability => capability.id));
  const nests = new Set(library.capabilities.flatMap(capability => capability.parent !== undefined && known.has(capability.parent) ? [capability.parent, capability.id] : []));
  const tops = plannedTops(library.id, library.capabilities, surveyed[library.id]);
  for (const top of tops) titles.set(top.id, top.folder);
  const openings = [...sceneParts(surveyed).filter(parts => parts.story === library.id && !nests.has(parts.capability)), ...tops.map(top => ({ story: library.id, capability: top.id, shares: [...top.members.filter(member => member.id !== top.root), ...top.loose ?? []] }))].sort((a, b) => b.shares.length - a.shares.length || (a.capability < b.capability ? -1 : 1));
  if (openings.length === 0) throw new Error('The library survey opens no capability into parts; the proof needs one');
  return { seed, layouts, library, failingIds, surveyed, titles, openings };
}

async function openMap({ browser, origin }, { seed, layouts, surveyed }) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1, colorScheme: 'dark' });
  const errors = pageErrors(page);
  const copy = value => structuredClone(value);
  const bridge = fakeBridge({
    projectSelection: async () => ({ projects: seed.projects, current: 'storytree' }),
    chooseProject: async () => ({ projects: seed.projects, current: 'storytree' }),
    listProjects: async () => copy(seed.projects), projectTree: async () => copy(seed.tree),
    changesSince: async (_, cursor) => cursor === 0 ? copy(seed.changes) : { changes: [], cursor: seed.changes.cursor },
    linesSince: async (_, cursor) => cursor === 0 ? copy(seed.lines) : { lines: [], cursor: seed.lines.cursor },
    frontCovers: async (_, id) => copy(seed.covers[id] ?? []),
    codeSurvey: async () => copy(surveyed),
  }, { layouts });
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await bridge.install(page);
  phase('open the map');
  await page.goto(`${origin}/index.html`, { timeout: 180000, waitUntil: 'domcontentloaded' });
  await bridge.ready(page);
  await page.waitForFunction(ids => {
    const globe = window.__globe;
    if (document.body.dataset.state !== 'ready' || !globe || !globe.scene.getObjectByName('sheet:glass')) return false;
    return document.querySelector('[data-layout="laying-out"]') === null && ids.every(id => !!globe.scene.getObjectByName(`planet:${id}`)?.getObjectByName('island-ground'));
  }, seed.tree.stories.map(story => story.id), { timeout: 1_500_000, polling: 500 });
  for (const name of ['Close help', 'Close app menu']) { const button = page.getByRole('button', { name, exact: true }); if (await button.isVisible().catch(() => false)) await button.click(); }
  await page.evaluate(() => { for (const menu of document.querySelectorAll('[popover]')) if (menu.matches(':popover-open')) menu.hidePopover(); });
  return { page, errors };
}

const readSheet = (page, ids) => page.evaluate(({ radius, clearance, ids }) => {
  const { scene, camera } = window.__globe;
  scene.updateMatrixWorld(true); camera.updateMatrixWorld(true);
  const V = camera.position.constructor;
  const sheet = scene.getObjectByName('globe');
  const up = new V(0, 0, 1).applyQuaternion(camera.quaternion);
  const pivot = up.clone().multiplyScalar(radius + clearance);
  const normal = pivot.clone().sub(sheet.getWorldPosition(new V())).normalize();
  const middle = sheet.worldToLocal(pivot.clone());
  const tip = document.querySelector('.sheet-compass-north')?.getAttribute('points').split(' ')[0].split(',').map(Number);
  const canvas = document.querySelector('canvas').getBoundingClientRect();
  const inWindow = {};
  for (const id of ids) {
    const at = scene.getObjectByName(`planet:${id}`).getWorldPosition(new V()).project(camera);
    const left = (at.x + 1) * canvas.width / 2, top = (1 - at.y) * canvas.height / 2;
    inWindow[id] = left >= 0 && left <= canvas.width && top >= 0 && top <= canvas.height;
  }
  const tooltip = document.querySelector('[role=tooltip]');
  return {
    tilt: Math.acos(Math.min(1, normal.dot(up))) * 180 / Math.PI,
    north: ((Math.atan2(32 - tip[1], tip[0] - 32) * 180 / Math.PI) % 360 + 360) % 360,
    middle: [middle.x, middle.y, middle.z],
    eye: camera.position.length(),
    whole: document.querySelector('.whole-map') !== null,
    islands: window.storytreeGlobe.islands().filter(island => island.visible).map(({ story, title, x, y }) => ({ story, title, x, y })),
    inWindow,
    markers: [...document.querySelectorAll('.planet-edge-marker[data-failing-story]')].map(marker => marker.dataset.failingStory).sort(),
    pressed: Object.fromEntries([...document.querySelectorAll('[data-globe-switch]')].map(button => [button.dataset.globeSwitch, button.getAttribute('aria-pressed')])),
    panel: document.querySelector('aside.story-panel')?.hidden === false ? document.querySelector('aside.story-panel h2')?.textContent : null,
    tooltip: tooltip === null ? null : { title: tooltip.querySelector('strong')?.textContent ?? tooltip.textContent, detail: tooltip.querySelector('.knowledge-tooltip-detail')?.textContent },
    cursor: document.querySelector('canvas').style.cursor,
  };
}, { radius: SHEET_RADIUS, clearance: PLATE_CLEARANCE, ids });

function driver(page, settle, ids) {
  const read = () => readSheet(page, ids);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const steady = async () => {
    await page.waitForFunction(() => window.storytreeGlobe.still(), undefined, { timeout: 120000 });
    let last = await read();
    await waitUntil(async () => {
      await settle(page, 4);
      const now = await read();
      const rest = same(last, now);
      last = now;
      return rest ? now : undefined;
    }, 30000, 'the sheet to come to rest');
    return last;
  };
  const until = async (ready, what) => {
    let state = await steady();
    try {
      await waitUntil(async () => { if (ready(state)) return true; state = await steady(); return ready(state); }, 30000, what);
    } catch {}
    return state;
  };
  const zoomTo = async zoom => {
    await page.evaluate(({ zoom, radius, clearance, fov }) => {
      const { camera, size, invalidate } = window.__globe;
      camera.position.setLength(radius + clearance + Math.max(size.height, 1) / 2 / Math.tan(fov * Math.PI / 360) / zoom);
      camera.updateMatrixWorld();
      invalidate();
    }, { zoom, radius: SHEET_RADIUS, clearance: PLATE_CLEARANCE, fov: SHEET_FOV });
    await settle(page, 12);
  };
  const press = async key => { await page.keyboard.press(key); return steady(); };
  const hold = async (key, before) => {
    await page.keyboard.down(key);
    try {
      await waitUntil(async () => { const by = moved(before, await read()); return by.count >= 2 && Math.hypot(by.dx, by.dy) > 20; }, 30000, `${key} to pan the sheet`);
    } finally { await page.keyboard.up(key); }
    return steady();
  };
  const drag = async (from, by, { button = 'left', control = false } = {}) => {
    if (control) await page.keyboard.down('Control');
    await page.mouse.move(from.x, from.y);
    await page.mouse.down({ button });
    for (let step = 1; step <= 8; step++) { await page.mouse.move(from.x + by.x * step / 8, from.y + by.y * step / 8); await settle(page, 2); }
    await page.mouse.up({ button });
    if (control) await page.keyboard.up('Control');
    return steady();
  };
  const click = (selector, ...arg) => page.evaluate(({ selector, arg }) => document.querySelector(selector.replaceAll('$', arg[0] ?? '')).click(), { selector, arg });
  return { page, settle, read, steady, until, zoomTo, press, hold, drag, click };
}

function moved(before, after) {
  const was = new Map(before.islands.map(island => [island.story, island]));
  const pairs = after.islands.filter(island => was.has(island.story)).map(island => ({ dx: island.x - was.get(island.story).x, dy: island.y - was.get(island.story).y }));
  const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  return { count: pairs.length, dx: median(pairs.map(pair => pair.dx)), dy: median(pairs.map(pair => pair.dy)), pairs };
}

function backAtOpening(state, start, message) {
  near(state.tilt, 0, 0.3, `${message}: tilted back to straight down`);
  check(turnBetween(state.north, 90) < 0.3, `${message}: the compass is back to the starting north`, { north: state.north });
  check(farBetween(state.middle, start.middle) < 0.01, `${message}: the middle of the view is the opening's`, { middle: state.middle });
  check(state.whole === false, `${message}: the Whole map button goes`);
  const places = moved(start, state);
  check(places.count === start.islands.length && places.pairs.every(pair => Math.hypot(pair.dx, pair.dy) < 2), `${message}: every island is where it opened`, places.pairs);
}

async function opensStraightDown({ settle, page, steady }) {
  phase('the opening view');
  await settle(page);
  const start = await steady();
  near(start.tilt, 0, 0.3, '3.52 the eye opens looking straight down');
  check(turnBetween(start.north, 90) < 0.2, '3.60 the compass points north up the window', { north: start.north });
  check(start.whole === false, '3.106 no Whole map button at the opening');
  check(start.pressed.stories === 'true' && start.pressed.library === 'false', '3.55 a launch opens on Stories', start.pressed);
  check(start.islands.length >= 10, 'the opening shows the islands', { count: start.islands.length });
  return start;
}

async function tiltsAndSpins({ press }, start) {
  phase('R and F tilt a step');
  let state = await press('f');
  near(state.tilt, 15, 0.4, '3.61 F tilts the sheet a step of 15 degrees');
  check(turnBetween(state.north, 90) < 0.2 && state.whole === true && farBetween(state.middle, start.middle) < 0.01, '3.64 a tilt changes neither the heading nor the middle of the view, and the view is away', { north: state.north, whole: state.whole });
  state = await press('f');
  near(state.tilt, 30, 0.4, '3.61 a second F tilts it another step');
  const tilted = await press('r');
  near(tilted.tilt, 15, 0.4, '3.61 R tilts it a step back');
  phase('Q and E spin a quarter turn');
  state = await press('e');
  check(turnBetween(state.north, 0) < 0.2, '3.58 E spins the sheet a quarter turn, north to the right', { north: state.north });
  near(state.tilt, tilted.tilt, 0.3, '3.58 a spin leaves the tilt');
  near(state.eye, tilted.eye, 1e-6, '3.58 a spin leaves the zoom');
  check(farBetween(state.middle, tilted.middle) < 0.01, '3.58 a spin leaves the place in the middle of the view', { middle: state.middle });
  state = await press('q');
  check(turnBetween(state.north, 90) < 0.2, '3.58 Q spins it a quarter turn back', { north: state.north });
  state = await press('q');
  check(turnBetween(state.north, 180) < 0.2, '3.58 a second Q spins it on', { north: state.north });
  state = await press('e');
  check(turnBetween(state.north, 90) < 0.2, '3.58 E again', { north: state.north });
  await press('e');
  return tilted;
}

async function keysPan({ read, hold }, tilted) {
  phase('WASD and the arrows pan the way they point on the window');
  for (const [key, axis, sign, way] of [['d', 'x', -1, 'left'], ['w', 'y', 1, 'down'], ['ArrowLeft', 'x', 1, 'right'], ['ArrowDown', 'y', -1, 'up']]) {
    const before = await read();
    const after = await hold(key, before);
    const by = moved(before, after);
    const along = axis === 'x' ? by.dx : by.dy, across = axis === 'x' ? by.dy : by.dx;
    check(by.count >= 2 && along * sign > 15 && Math.abs(across) < Math.abs(along) * 0.3, `3.57 ${key} pans the sheet ${way} on the window, turned and tilted`, by);
    near(after.tilt, tilted.tilt, 0.3, `3.57 ${key} leaves the tilt`);
  }
}

async function rotatingDrags({ drag, press }, start) {
  phase('Home returns to the opening');
  backAtOpening(await press('Home'), start, '3.53 Home');
  phase('a right-drag and a Ctrl+drag spin and tilt');
  const grip = { x: 760, y: 520 };
  let state = await drag(grip, { x: 72, y: -60 }, { button: 'right' });
  check(turnBetween(state.north, 90 + 21.6) < 0.3, '3.59 a right-drag spins the sheet with its sideways part, 0.3 degrees a pixel', { north: state.north });
  near(state.tilt, 18, 0.4, '3.59 a right-drag tilts it with its up-and-down part, 0.3 degrees a pixel');
  check(farBetween(state.middle, start.middle) < 0.01, '3.59 a rotating drag leaves the place in the middle of the view', { middle: state.middle });
  state = await drag(grip, { x: -40, y: 30 }, { control: true });
  check(turnBetween(state.north, 90 + 9.6) < 0.3, '3.59 a Ctrl+drag spins it the same', { north: state.north });
  near(state.tilt, 9, 0.4, '3.59 a Ctrl+drag tilts it the same');
  await press('Home');
}

async function pans({ page, steady, drag }) {
  phase('a drag and a sideways scroll pan');
  const before = await steady();
  let state = await drag({ x: 700, y: 560 }, { x: -80, y: -40 });
  let by = moved(before, state);
  check(by.count >= 5 && Math.abs(by.dx + 80) < 10 && Math.abs(by.dy + 40) < 10, '3.52 a drag pans the sheet by the pointer\'s move, the place grabbed staying under it', by);
  near(state.tilt, 0, 0.3, '3.52 a drag leaves the tilt');
  const away = farBetween(state.middle, before.middle);
  check(state.whole === true && away > 1, '3.106 the Whole map button shows once the view is moved', { whole: state.whole, away });
  const dragged = state;
  await page.mouse.move(700, 560);
  await page.mouse.wheel(60, 0);
  state = await steady();
  by = moved(dragged, state);
  check(by.count >= 5 && Math.abs(by.dx + 60) < 10 && Math.abs(by.dy) < 8, '3.52 a sideways scroll pans the sheet the way it was scrolled', by);
  near(state.tilt, 0, 0.3, '3.52 a sideways scroll leaves the tilt');
}

async function returnsToOpening({ page, steady, press }, start) {
  phase('the Whole map button');
  await page.getByRole('button', { name: 'Whole map', exact: true }).click();
  backAtOpening(await steady(), start, '3.106 the Whole map button');
  phase('the compass');
  await press('e');
  await press('f');
  await page.locator('.sheet-compass').click();
  backAtOpening(await steady(), start, '3.60 a click on the compass');
}

const HOVER_ROOM = 6;

const roomiestSpot = (page, territories) => page.evaluate(territories => {
  const { scene, camera } = window.__globe;
  scene.updateMatrixWorld(true); camera.updateMatrixWorld(true);
  const canvas = document.querySelector('canvas'), box = canvas.getBoundingClientRect();
  const around = [-1, 0, 1].flatMap(dx => [-1, 0, 1].map(dy => [dx, dy]));
  const side = (from, to, x, y) => (to[0] - from[0]) * (y - from[1]) - (to[1] - from[1]) * (x - from[0]);
  let best = null;
  for (const { story, capability } of territories) {
    const mesh = scene.getObjectByName(`planet:${story}`)?.getObjectByName(`territory:${capability}`);
    if (mesh === undefined) continue;
    const position = mesh.geometry.getAttribute('position');
    const corners = Array.from({ length: position.count }, (_, at) => {
      const seen = new camera.position.constructor().fromBufferAttribute(position, at).applyMatrix4(mesh.matrixWorld).project(camera);
      return [box.left + (seen.x + 1) / 2 * box.width, box.top + (1 - seen.y) / 2 * box.height];
    });
    let core = new Set();
    for (let at = 0; at + 2 < corners.length; at += 3) {
      const [a, b, c] = corners.slice(at, at + 3);
      for (let x = Math.ceil(Math.min(a[0], b[0], c[0])); x <= Math.max(a[0], b[0], c[0]); x++) {
        for (let y = Math.ceil(Math.min(a[1], b[1], c[1])); y <= Math.max(a[1], b[1], c[1]); y++) {
          const sides = [side(a, b, x, y), side(b, c, x, y), side(c, a, x, y)];
          if ((sides.every(value => value >= 0) || sides.every(value => value <= 0)) && document.elementFromPoint(x, y) === canvas) core.add(`${x},${y}`);
        }
      }
    }
    if (core.size === 0) continue;
    for (let room = 0; ; room++) {
      const inner = [...core].filter(key => { const [x, y] = key.split(',').map(Number); return around.every(([dx, dy]) => core.has(`${x + dx},${y + dy}`)); });
      if (inner.length === 0) {
        const [x, y] = [...core][Math.floor(core.size / 2)].split(',').map(Number);
        if (best === null || room > best.room) best = { story, capability, x, y, room };
        break;
      }
      core = new Set(inner);
    }
  }
  return best;
}, territories);

async function hovers({ page, read }, { seed, library }) {
  phase('hover a territory');
  const described = seed.tree.stories.filter(story => story.id !== library.id).flatMap(story => story.capabilities.filter(capability => capability.description?.length > 40).map(capability => ({ story: story.id, capability: capability.id, title: capability.title, description: capability.description })));
  const spot = await roomiestSpot(page, described);
  const roomy = spot !== null && spot.room >= HOVER_ROOM;
  check(roomy, `3.32 the opening view has a described capability's territory with ${HOVER_ROOM} px of room on every side of a point to hover`, spot);
  if (!roomy) return;
  const aimed = described.find(candidate => candidate.capability === spot.capability);
  await page.mouse.move(spot.x, spot.y);
  await page.waitForSelector('[role=tooltip]', { timeout: 60000 });
  const state = await read();
  const { title, detail = '' } = state.tooltip ?? {};
  const whole = aimed.description.trim();
  const first = title === unnumbered(aimed.title) && detail.length > 40 && !/\n\s*\n/.test(detail) && whole.startsWith(detail) && /^(?:$|[^\S\r\n]*\r?\n\s*\r?\n)/.test(whole.slice(detail.length));
  check(first, '3.32 pointing at a territory shows its capability\'s name without its number and its description, whole to its first paragraph', { shown: state.tooltip, at: spot, capability: aimed.title, description: aimed.description });
  check(state.cursor === 'pointer', 'hovering a territory shows a pointer cursor', { cursor: state.cursor });
  await page.mouse.move(2, 2);
  await page.waitForFunction(() => document.querySelector('[role=tooltip]') === null && document.querySelector('canvas').style.cursor === '', undefined, { timeout: 60000 });
}

async function selectsAStory({ page, steady }, { library }) {
  phase('click a story name');
  const name = await page.evaluate(id => { const box = document.querySelector(`.planet-nameplate[data-story-id="${id}"]`).getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; }, library.id);
  await page.mouse.click(name.x, name.y);
  await page.waitForFunction(() => document.querySelector('aside.story-panel')?.hidden === false, undefined, { timeout: 60000 });
  const state = await steady();
  check(state.panel === library.title, '3.3 a click on a story\'s name selects it and opens its story panel', { panel: state.panel });
}

async function marksFailingIslands({ page, steady, until, zoomTo, press, click }, { library, failingIds }) {
  phase('edge markers of failing islands, and Library');
  await page.evaluate(story => window.storytreeGlobe.face({ kind: 'story', story }), library.id);
  await steady();
  await zoomTo(DETAIL_ZOOM.near * 4);
  const pastWindow = state => failingIds.filter(id => !state.inWindow[id]).sort();
  let state = await until(now => sameOrder(now.markers, pastWindow(now)), 'the failing islands\' markers to show');
  const hidden = failingIds.filter(id => !state.inWindow[id]).sort();
  check(hidden.length >= 2, '3.11 the zoomed view has failing islands past the window', { hidden });
  check(sameOrder(state.markers, hidden), '3.11 each failing island past the window edge has a marker, no other island has one', { markers: state.markers, hidden });
  const stories = state;
  await click('[data-globe-switch=library]');
  state = await until(now => now.pressed.library === 'true' && now.markers.length === 0, 'Library to hide the markers');
  near(state.tilt, SHEET_TILT * 180 / Math.PI, 0.4, '3.55 Library eases the sheet from straight down to the tabletop tilt');
  check(turnBetween(state.north, stories.north) < 0.2 && farBetween(state.middle, stories.middle) < 0.01 && Math.abs(state.eye - stories.eye) < 1e-6, '3.55 Library keeps heading, pan and zoom', { north: state.north });
  check(state.pressed.library === 'true' && state.pressed.stories === 'false' && state.markers.length === 0, '3.11 Library is the viewer\'s choice to hide failure markers; one look is pressed', { pressed: state.pressed, markers: state.markers });
  const library3 = state;
  await click('[data-globe-switch=stories]');
  state = await until(now => now.pressed.stories === 'true' && sameOrder(now.markers, pastWindow(now)), 'Stories to bring the markers back');
  near(state.tilt, library3.tilt, 0.3, '3.55 Stories moves no camera');
  check(state.pressed.stories === 'true' && state.pressed.library === 'false', '3.55 the pressed button follows the press alone', state.pressed);
  check(sameOrder(state.markers, failingIds.filter(id => !state.inWindow[id]).sort()) && state.markers.length >= 2, '3.11 returning from Library restores the failing islands\' markers', { markers: state.markers });
  const target = state.markers[0];
  await click('.planet-edge-marker[data-failing-story="$"]', target);
  state = await until(now => now.inWindow[target] === true && !now.markers.includes(target), 'the marker\'s island to come into view');
  check(state.inWindow[target] === true && !state.markers.includes(target), '3.11 a click on a failing island\'s marker pans it into view and the marker goes', { inWindow: state.inWindow[target], markers: state.markers });
  await press('Home');
}

async function opensParts({ page, settle, steady, zoomTo, drag, click }, { titles, openings }) {
  phase('open a capability into its parts');
  await click('aside.story-panel .panel-close');
  await page.waitForFunction(() => document.querySelector('aside.story-panel')?.hidden !== false, undefined, { timeout: 60000 });
  await steady();
  const drawn = await page.evaluate(names => names.filter(name => window.__globe.scene.getObjectByName(`territory:${name}`) !== undefined), openings.map(parts => parts.capability));
  const opening = openings.find(parts => drawn.includes(parts.capability));
  if (opening === undefined) throw new Error('No library capability that opens into parts is drawn as a territory of its own');
  if (!await page.evaluate(capability => window.storytreeGlobe.face({ kind: 'capability', capability }), opening.capability)) throw new Error(`no camera stop for ${opening.capability}`);
  await steady();
  await zoomTo(DETAIL_ZOOM.parts * 1.6);
  const where = await page.evaluate(word => {
    const canvas = document.querySelector('canvas').getBoundingClientRect();
    const label = [...document.querySelectorAll('.planet-nameplate')].find(plate => plate.textContent === word && plate.checkVisibility());
    const box = label.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2, centre: { x: canvas.left + canvas.width / 2, y: canvas.top + canvas.height / 2 } };
  }, unnumbered(titles.get(opening.capability)));
  await drag({ x: where.x, y: where.y + 30 }, { x: where.centre.x - where.x, y: where.centre.y - where.y });
  await page.waitForFunction(capability => window.__globe.scene.getObjectByName(`opened-capability:${capability}`)?.userData.routed === true, opening.capability, { timeout: 300000, polling: 200 });
  await settle(page, 12);
  const parts = await page.evaluate(capability => {
    const marks = window.__globe.scene.getObjectByName(`opened-capability:${capability}`);
    const count = name => marks.getObjectByName(name)?.geometry.getAttribute('position').count ?? 0;
    const opened = [];
    window.__globe.scene.traverseVisible(object => { if (object.name.startsWith('opened-capability:')) opened.push(object.userData.capability); });
    return { opened, parts: marks.userData.parts, borderPoints: count('part-borders'), roadVertices: count('part-roads'), gatePosts: count('part-gates') / 36,
      names: [...document.querySelectorAll('.planet-nameplate.part:not(.reach)')].filter(label => label.checkVisibility()).map(label => label.textContent) };
  }, opening.capability);
  const expected = opening.shares.map(share => share.title);
  check(parts.opened.length === 1 && parts.opened[0] === opening.capability, '3.112 the opened capability is drawn', parts.opened);
  check(parts.parts === expected.length, '3.112 it draws every one of its code\'s parts', { drawn: parts.parts, expected: expected.length });
  check(sameOrder([...parts.names].sort(), [...expected].sort()), '3.112 each part is named on its territory', { names: parts.names, expected });
  check(parts.borderPoints > 0 && parts.roadVertices > 0 && parts.gatePosts > 0, '3.112 the parts have borders, roads and gates', parts);
}

async function drive(context, world) {
  const { page, errors } = await openMap(context, world);
  const t = driver(page, context.settle, world.seed.tree.stories.map(story => story.id));
  const start = await opensStraightDown(t);
  const tilted = await tiltsAndSpins(t, start);
  await keysPan(t, tilted);
  await rotatingDrags(t, start);
  await pans(t);
  await returnsToOpening(t, start);
  await hovers(t, world);
  await selectsAStory(t, world);
  await marksFailingIslands(t, world);
  await opensParts(t, world);
  check(errors.length === 0, 'the page logs no script error', errors);
  const bundle = (await page.coverage.stopJSCoverage()).find(entry => entry.url.endsWith('/renderer.js'));
  if (bundle === undefined) throw new Error('the capture bundle was not covered');
  await page.close();
  return { bundlePath: path.relative(pkgDir, path.join(dist, 'renderer.js')), source: bundle.source, functions: bundle.functions, sourceMap: JSON.parse(readFileSync(path.join(dist, 'renderer.js.map'), 'utf8')) };
}

try {
  const world = await plan();
  await buildCapture({ dist });
  const measured = await withCapture({ folder: here, dist }, context => drive(context, world));
  if (failures.length > 0) throw new Error(`the sheet navigation proof failed:\n${failures.join('\n')}`);
  const covered = scratch ? {} : recordBrowserCoverage({ pkgDir, proof: PROOF, passed: true, scripts: [measured] });
  console.log(JSON.stringify({ proof: PROOF, passed: true, files: Object.keys(covered) }, null, 1));
} catch (error) {
  if (!scratch) try { recordBrowserCoverage({ pkgDir, proof: PROOF, passed: false, scripts: [] }); } catch {}
  throw error;
} finally {
  rmSync(dist, { recursive: true, force: true });
}
