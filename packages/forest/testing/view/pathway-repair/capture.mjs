import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFolder, fakeBridge, withCapture } from '../../../../../apps/desktop/src/capture/index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const evidence = path.join(here, '../../../src/view/evidence', 'pathway-repair');
const label = process.argv[2] ?? 'after';
const dist = path.resolve(process.env.PATHWAY_CAPTURE_DIST ?? buildFolder(here, label));
const output = path.resolve(process.env.PATHWAY_CAPTURE_OUT ?? path.join(evidence, label));
const seed = JSON.parse(gunzipSync(readFileSync(path.join(here, '../code-rows/seed.json.gz'))).toString());
const survey = JSON.parse(readFileSync(path.join(here, '../code-rows/survey.json'), 'utf8'));
const selected = seed.tree.stories.find(story => story.title === 'The agent link').id;
const owners = Object.fromEntries(seed.tree.stories.flatMap(story => story.capabilities.map(cap => [cap.id, story.id])));
const links = seed.tree.stories.flatMap(story => story.capabilities.flatMap(cap => cap.dependsOn.map(to => ({ from: cap.id, to }))));
const relevant = links.filter(link => owners[link.from] !== owners[link.to] && [owners[link.from], owners[link.to]].includes(selected));


const openPage = async (browser, origin, settle) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1, colorScheme: 'dark', reducedMotion: 'no-preference' });
  const errors = [], warnings = [];
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => { if (message.type() === 'warning') warnings.push(message.text()); if (message.type() === 'error') errors.push(message.text()); });
  const bridge = fakeBridge({
    projectSelection: async () => ({ projects: seed.projects, current: seed.projects[0] }),
    listProjects: async () => seed.projects, projectTree: async () => seed.tree,
    changesSince: async (_, cursor) => cursor === 0 ? seed.changes : { changes: [], cursor: seed.changes.cursor },
    linesSince: async (_, cursor) => cursor === 0 ? seed.lines : { lines: [], cursor: seed.lines.cursor },
    frontCovers: async (_, id) => seed.covers[id] ?? [], codeSurvey: async () => survey,
  });
  await bridge.install(page);
  await page.addInitScript(data => {
    window.captureSeed = structuredClone(data);
    window.captureTreeReads = 0;
    window.capturePolls = [];
    window.storytreeAnswers = {
      projectTree: async () => { window.captureTreeReads++; return structuredClone(window.captureSeed.tree); },
      changesSince: async (_, cursor) => {
        window.capturePolls.push({ at: performance.now(), cursor });
        return { changes: structuredClone(window.captureSeed.changes.changes.filter(change => change.seq > cursor)), cursor: Math.max(cursor, window.captureSeed.changes.cursor) };
      },
    };
  }, seed);
  await page.goto(`${origin}/index.html`, { waitUntil: 'domcontentloaded', timeout: 180000 });
  await bridge.ready(page, 180000);
  await page.waitForFunction(ids => window.__globe && window.__nav && ids.every(id => window.__globe.scene.getObjectByName(`planet:${id}`)?.getObjectByName('island-ground')),
    seed.tree.stories.map(story => story.id), { timeout: 180000 });
  for (const name of ['Close help', 'Close app menu']) { const button = page.getByRole('button', { name, exact: true }); if (await button.isVisible().catch(() => false)) await button.click(); }
  await page.evaluate(() => { for (const menu of document.querySelectorAll('[popover]')) if (menu.matches(':popover-open')) menu.hidePopover(); });
  await settle(page, 6);
  console.log(`${label}: desktop ready`);
  return { page, bridge, errors, warnings };
};

const installProbes = page => page.evaluate(() => {
  const state = window.__globe;
  window.__pathwayEvidence = { phase: 'setup', frames: [], events: [] };
  const distances = new Map();
  window.__readPathways = () => {
    const { scene } = window.__globe;
    const group = scene.getObjectByName('pathways:selection-lanes');
    const lanes = [], roads = [];
    scene.traverse(object => {
      if (!object.isMesh || !(object.name.startsWith('lane:') || object.name.startsWith('pathway:'))) return;
      const geometry = object.geometry, count = geometry.index?.count ?? geometry.attributes.position.count;
      const item = { name: object.name, count, drawn: Math.min(count, geometry.drawRange.count), visible: object.visible, geometry: geometry.uuid };
      if (object.name.startsWith('lane:')) {
        const [, dir, link] = object.name.split(':'), [from, to] = link.split('->');
        const info = group?.userData.lanes?.find(lane => lane.from === from && lane.to === to);
        item.dir = dir; item.seconds = info?.seconds; item.length = info?.length;
        item.reveal = geometry.userData.pathwayReveal ? { ...geometry.userData.pathwayReveal } : undefined;
        if (item.reveal) item.physicalFraction = item.reveal.drawnLength / item.reveal.totalLength;
        else {
          if (!distances.has(geometry.uuid)) {
            const position = geometry.attributes.position, along = [0];
            let previous;
            for (let i = 0; i < position.count; i += 2) {
              const point = [0, 1, 2].map(axis => (position.array[i * 3 + axis] + position.array[(i + 1) * 3 + axis]) / 2);
              if (previous) along.push(along.at(-1) + Math.hypot(...point.map((value, axis) => value - previous[axis])));
              previous = point;
            }
            distances.set(geometry.uuid, along);
          }
          const along = distances.get(geometry.uuid);
          item.physicalFraction = along[Math.min(along.length - 1, Math.floor(item.drawn / 6))] / along.at(-1);
        }
        lanes.push(item);
      } else roads.push(item);
    });
    return { lanes, roads };
  };
  const render = state.gl.render;
  state.gl.render = function (...args) {
    const probe = window.__pathwayEvidence;
    const at = performance.now();
    const reading = window.__readPathways();
    const value = render.apply(this, args);
    probe.frames.push({ phase: probe.phase, at, submittedMs: performance.now() - at, ...reading });
    return value;
  };
  document.addEventListener('pointerup', () => window.__pathwayEvidence.events.push({ type: 'pointerup', at: performance.now() }), true);
  window.__facePathwayStory = id => {
    const { camera, scene } = window.__globe, { rotation, onRotate } = window.__nav;
    scene.updateMatrixWorld(true);
    const V = camera.position.constructor, Q = camera.quaternion.constructor;
    const centre = scene.getObjectByName(`planet:${id}`).getWorldPosition(new V()).normalize();
    const eye = new V(-Math.sin(0.18), 0, Math.cos(0.18)).applyQuaternion(camera.quaternion);
    onRotate(new Q().setFromUnitVectors(centre, eye).multiply(rotation));
  };
  window.__pathwayTarget = id => {
    const { camera, scene } = window.__globe;
    scene.updateMatrixWorld(true); camera.updateMatrixWorld(true);
    const rect = document.querySelector('canvas').getBoundingClientRect();
    const position = scene.getObjectByName(`planet:${id}`).getWorldPosition(camera.position.clone()).project(camera);
    return { x: rect.left + (position.x + 1) / 2 * rect.width, y: rect.top + (1 - position.y) / 2 * rect.height };
  };
});

const phase = (page, name) => page.evaluate(name => { window.__pathwayEvidence.phase = name; window.__pathwayEvidence.events.push({ type: name, at: performance.now() }); }, name);
const select = async page => { const target = await page.evaluate(id => window.__pathwayTarget(id), selected); await page.mouse.click(target.x, target.y); await page.mouse.move(2, 2); };
const deselect = async page => { await page.keyboard.press('Escape'); await page.waitForTimeout(250); assert.equal((await page.evaluate(() => window.__readPathways())).lanes.length, 0); };

const recordNormal = async (page, out) => {
  const cdp = await page.context().newCDPSession(page);
  const framesDir = path.join(out, 'normal-frames'); mkdirSync(framesDir, { recursive: true });
  const screencast = [];
  cdp.on('Page.screencastFrame', event => {
    const name = `frame-${String(screencast.length).padStart(4, '0')}.jpg`;
    writeFileSync(path.join(framesDir, name), Buffer.from(event.data, 'base64'));
    screencast.push({ name, ...event.metadata });
    void cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: 1440, maxHeight: 960, everyNthFrame: 1 });
  await phase(page, 'normal-selection');
  await select(page);
  await page.waitForTimeout(3500);
  await cdp.send('Page.stopScreencast');
  const normal = await page.evaluate(() => window.__readPathways());
  assert.equal(normal.lanes.length, relevant.length, 'the selected story keeps every real cross-story link');
  await page.screenshot({ path: path.join(out, 'selected.png'), timeout: 180000 });
  console.log(`${label}: normal motion recorded (${screencast.length} compositor frames)`);
  return { normal, screencast, framesDir };
};

const updateStages = async page => {
  await phase(page, 'irrelevant-update');
  await page.setViewportSize({ width: 1441, height: 960 });
  await page.evaluate(() => window.__nav.onRotate(window.__nav.rotation.clone()));
  await page.waitForTimeout(1600);
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.waitForTimeout(300);
  const beforeUpdate = await page.evaluate(() => ({ reads: window.captureTreeReads, ...window.__readPathways() }));
  const involved = new Set(relevant.flatMap(link => [owners[link.from], owners[link.to]]));
  const unrelatedStory = seed.tree.stories.find(story => !involved.has(story.id) && survey[story.id]?.files.some(file => file.capability));
  const unrelatedCapability = unrelatedStory.capabilities.find(cap => survey[unrelatedStory.id].files.some(file => file.capability === cap.id));
  await phase(page, 'polled-description-update');
  const mutation = await page.evaluate(({ storyId, capabilityId }) => {
    const capability = window.captureSeed.tree.stories.find(story => story.id === storyId).capabilities.find(cap => cap.id === capabilityId);
    const previous = [...window.captureSeed.changes.changes].reverse().find(change => change.recordId === capabilityId)?.record;
    const links = () => window.captureSeed.tree.stories.flatMap(story => story.capabilities.flatMap(cap => cap.dependsOn.map(to => cap.id + '->' + to))).sort();
    const beforeLinks = links();
    capability.description += ' Capture fixture: unrelated description update only.';
    const at = new Date().toISOString(), seq = ++window.captureSeed.changes.cursor;
    const fields = { ...previous?.fields, story: storyId, title: capability.title, description: capability.description, dependsOn: capability.dependsOn, proposed: capability.proposed };
    const record = { id: capabilityId, type: 'capability', version: (previous?.version ?? 0) + 1, createdAt: previous?.createdAt ?? at, updatedAt: at, fields };
    window.captureSeed.changes.changes.push({ seq, recordId: capabilityId, type: 'capability', action: 'updated', record });
    return { at: performance.now(), story: storyId, capability: capabilityId, seq, linksPreserved: JSON.stringify(beforeLinks) === JSON.stringify(links()), totalLinks: beforeLinks.length };
  }, { storyId: unrelatedStory.id, capabilityId: unrelatedCapability.id });
  await page.waitForFunction(reads => window.captureTreeReads > reads, beforeUpdate.reads, { timeout: 15000 });
  await page.waitForTimeout(3500);
  const afterUpdate = await page.evaluate(() => ({ reads: window.captureTreeReads, ...window.__readPathways() }));
  return { beforeUpdate, mutation, afterUpdate };
};

const readGeometry = page => page.evaluate(owners => {
  const { scene } = window.__globe;
  scene.updateMatrixWorld(true);
  const V = scene.position.constructor;
  const centres = object => {
    const position = object.geometry.attributes.position, points = [];
    for (let i = 0; i < position.count; i += 2) points.push(new V().fromBufferAttribute(position, i).add(new V().fromBufferAttribute(position, i + 1)).multiplyScalar(0.5).applyMatrix4(object.matrixWorld));
    return points;
  };
  const lanes = [], roads = [];
  scene.traverse(object => {
    if (object.name.startsWith('lane:')) {
      const [, dir, link] = object.name.split(':'), [from, to] = link.split('->');
      lanes.push({ name: object.name, dir, link, from, to, points: centres(object) });
    }
    if (object.name.startsWith('pathway:')) roads.push({ name: object.name, links: object.userData.links, points: centres(object) });
  });
  const closest = (points, target) => {
    let found, distance = Infinity;
    for (let i = 1; i < points.length; i++) {
      const delta = points[i].clone().sub(points[i - 1]);
      const t = Math.max(0, Math.min(1, target.clone().sub(points[i - 1]).dot(delta) / (delta.lengthSq() || 1)));
      const candidate = points[i - 1].clone().addScaledVector(delta, t), gap = candidate.distanceToSquared(target);
      if (gap < distance) { found = candidate; distance = gap; }
    }
    return found;
  };
  const shared = roads.flatMap(road => {
    const up = lanes.filter(lane => lane.dir === 'up' && road.links.includes(lane.link));
    const down = lanes.filter(lane => lane.dir === 'down' && road.links.includes(lane.link));
    if (!up.length || !down.length) return [];
    const target = road.points[Math.floor(road.points.length / 2)];
    const separations = up.flatMap(a => down.map(b => closest(a.points, target).distanceTo(closest(b.points, target))));
    return [{ road: road.name, up: up.map(lane => lane.link), down: down.map(lane => lane.link), minimumColourSeparation: Math.min(...separations) }];
  });
  const directions = lanes.map(lane => {
    const dependency = scene.getObjectByName('planet:' + owners[lane.to]).getWorldPosition(new V());
    const dependent = scene.getObjectByName('planet:' + owners[lane.from]).getWorldPosition(new V());
    return { link: lane.link, startsAtDependency: lane.points[0].distanceTo(dependency) < lane.points[0].distanceTo(dependent),
      endsAtDependent: lane.points.at(-1).distanceTo(dependent) < lane.points.at(-1).distanceTo(dependency) };
  });
  return { shared, directions };
}, owners);

const finishStages = async (page, out) => {
  await phase(page, 'deselect');
  await deselect(page);
  await page.screenshot({ path: path.join(out, 'deselected.png'), timeout: 180000 });

  await page.evaluate(() => { const { camera, invalidate } = window.__globe; camera.zoom *= 2.1; camera.updateProjectionMatrix(); invalidate(); });
  await settle(page, 4);
  await page.screenshot({ path: path.join(out, 'unselected-detail.png'), timeout: 180000 });
  await phase(page, 'detail-selection'); await select(page); await page.waitForTimeout(3500);
  await page.screenshot({ path: path.join(out, 'selected-detail.png'), timeout: 180000 });
  await deselect(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await phase(page, 'reduced-selection'); await select(page); await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(out, 'reduced-motion.png'), timeout: 180000 });
};

const observe = page => page.evaluate(() => {
  const { gl } = window.__globe, context = gl.getContext(), debug = context.getExtension('WEBGL_debug_renderer_info');
  return { ...window.__pathwayEvidence, polls: window.capturePolls, renderer: debug ? context.getParameter(debug.UNMASKED_RENDERER_WEBGL) : context.getParameter(context.RENDERER),
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches, frameloop: window.__globe.frameloop };
});

const summarise = ({ observation, normal, beforeUpdate, afterUpdate, mutation, geometryReading }) => {
  const trace = observation.frames.filter(frame => frame.phase === 'normal-selection' && frame.lanes.length > 0);
  const reduced = observation.frames.filter(frame => frame.phase === 'reduced-selection' && frame.lanes.length > 0);
  const updates = observation.frames.filter(frame => frame.phase === 'irrelevant-update' && frame.lanes.length > 0);
  const polled = observation.frames.filter(frame => frame.phase === 'polled-description-update' && frame.lanes.length > 0);
  const complete = frame => frame.lanes.every(lane => lane.physicalFraction >= 1 - 1e-8);
  const intervals = trace.slice(1).map((frame, i) => frame.at - trace[i].at).sort((a, b) => a - b);
  const summary = {
    normalFrames: trace.length, normalFirstFractions: trace[0]?.lanes.map(lane => lane.drawn / lane.count),
    normalFirstPhysicalFractions: trace[0]?.lanes.map(lane => lane.physicalFraction),
    initialFullFrame: trace.length > 0 && complete(trace[0]),
    normalPartialFrames: trace.filter(frame => frame.lanes.some(lane => lane.physicalFraction > 0 && lane.physicalFraction < 1)).length,
    normalCompletedWithoutCaptureInvalidation: trace.length > 0 && complete(trace.at(-1)),
    minFrameMs: intervals[0], medianFrameMs: intervals[Math.floor(intervals.length / 2)], maxFrameMs: intervals.at(-1),
    irrelevantUpdateReset: updates.some(frame => !complete(frame)), reducedFirstFrameComplete: reduced.length > 0 && complete(reduced[0]),
    polledUpdateReset: polled.some(frame => !complete(frame)), treeReadsBefore: beforeUpdate.reads, treeReadsAfter: afterUpdate.reads,
    minimumPhysicalFractionAfterPoll: Math.min(...polled.flatMap(frame => frame.lanes.map(lane => lane.physicalFraction))),
    allLinksPreservedByPoll: mutation.linksPreserved, allLaneDirectionsCorrect: geometryReading.directions.every(lane => lane.startsAtDependency && lane.endsAtDependent),
    sharedCrossRoads: geometryReading.shared.length, minimumSharedColourSeparation: Math.min(...geometryReading.shared.map(road => road.minimumColourSeparation)),
    colouredLaneCount: normal.lanes.length, beigeRoadsInitiallyWhole: observation.frames[0]?.roads.every(road => road.drawn === road.count),
  };
  return summary;
};

const report = async ({ browser, out, bridge, errors, warnings, summary, mutation, beforeUpdate, afterUpdate, geometryReading, screencast, framesDir, observation }) => {
  writeFileSync(path.join(out, 'measurements.json'), JSON.stringify({ label, dist, browser: await browser.version(), selected, expectedLinks: relevant, errors,
    warnings: [...new Set(warnings)], bridgeDefaulted: bridge.defaulted, summary, mutation, beforeUpdate, afterUpdate, geometryReading, screencast, ...observation }, null, 2) + '\n');
  const concat = screencast.flatMap((frame, i) => [`file '${frame.name}'`, `duration ${Math.max(0.001, (screencast[i + 1]?.timestamp ?? frame.timestamp + 0.4) - frame.timestamp).toFixed(6)}`]);
  if (screencast.length) concat.push(`file '${screencast.at(-1).name}'`);
  writeFileSync(path.join(framesDir, 'frames.ffconcat'), `ffconcat version 1.0\n${concat.join('\n')}\n`);
};

await withCapture({ folder: output, dist }, async ({ browser, origin, out, settle }) => {
  const { page, bridge, errors, warnings } = await openPage(browser, origin, settle);
  await installProbes(page);
  await page.evaluate(id => window.__facePathwayStory(id), selected);
  await settle(page, 6);
  await page.mouse.move(2, 2);
  await page.screenshot({ path: path.join(out, 'unselected.png'), timeout: 180000 });
  const { normal, screencast, framesDir } = await recordNormal(page, out);
  const { beforeUpdate, mutation, afterUpdate } = await updateStages(page);
  const geometryReading = await readGeometry(page);
  await finishStages(page, out);
  const observation = await observe(page);
  const summary = summarise({ observation, normal, beforeUpdate, afterUpdate, mutation, geometryReading });
  await report({ browser, out, bridge, errors, warnings, summary, mutation, beforeUpdate, afterUpdate, geometryReading, screencast, framesDir, observation });
  console.log(JSON.stringify(summary));
  assert.deepEqual(errors, []);
  await page.close();
});
