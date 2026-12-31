import assert from 'node:assert/strict';
import test from 'node:test';
import { workStates } from '@storytree/arc-surface';
import type { AnnotatedCapability, AnnotatedStory } from '../story-nodes/plan-health.js';
import type { ForestScene, Island } from '../index.js';
import { forestScene, selectionLanes } from '../index.js';

const island = (story: string, capabilities: string[]): Island => ({
  story, title: story, place: { row: 0, slot: 0, slots: 1 }, capabilities: capabilities.length, key: story,
  trees: capabilities.map(capability => ({ capability, form: 'green', contracts: 0 })),
});
const scene: ForestScene = {
  islands: [island('a', ['a1', 'a2']), island('b', ['b1']), island('c', ['c1'])],
  links: [{ from: 'a2', to: 'a1' }, { from: 'b1', to: 'a1' }, { from: 'c1', to: 'b1' }, { from: 'c1', to: 'a2' }],
};

test('10.2 selecting a story lights its links to other stories, up where it builds on them and down where they build on it', () => {
  assert.deepEqual(selectionLanes(scene, 'b'), [
    { from: 'b1', to: 'a1', dir: 'up' },
    { from: 'c1', to: 'b1', dir: 'down' },
  ]);
  assert.deepEqual(selectionLanes(scene, 'a'), [
    { from: 'b1', to: 'a1', dir: 'down' },
    { from: 'c1', to: 'a2', dir: 'down' },
  ], 'its own internal link, a2 on a1, stays unlit');
  assert.deepEqual(selectionLanes(scene, undefined), []);
  assert.deepEqual(selectionLanes(scene, 'nowhere'), []);
});

test('10.2 a link the code derives lights like a recorded one, and a story edge with no capability end lights no lane', () => {
  const NO_HEALTH = { reported: { state: 'not-checked' as const }, verified: { state: 'not-checked' as const } };
  const capability = (id: string, dependsOn: string[] = []): AnnotatedCapability => ({ id, title: id, dependsOn, proposed: true, status: 'proposed' as const, contracts: [], health: NO_HEALTH });
  const story = (id: string, ...capabilities: AnnotatedCapability[]): AnnotatedStory => ({ id, title: id, capabilities, health: NO_HEALTH });
  const tree = { arcs: [], stories: [story('world', capability('w1')), story('forest', capability('f1')), story('website', capability('s1', ['f1']))] };
  const code = { website: { files: [], imports: [], edges: [
    { story: 'world', from: 's1', to: 'w1', typeOnly: true, files: [] },
    { story: 'forest', from: 's1', typeOnly: false, files: [] },
  ] } };
  const scene = forestScene(tree, [], workStates([]), code);
  assert.deepEqual(selectionLanes(scene, 'website'), [
    { from: 's1', to: 'f1', dir: 'up' },
    { from: 's1', to: 'w1', dir: 'up' },
  ]);
  assert.deepEqual(selectionLanes(scene, 'world'), [{ from: 's1', to: 'w1', dir: 'down' }]);
});

test('10.2 selecting a story lights its links to a capability drawn inside a group, from either island', () => {
  const NO_HEALTH = { reported: { state: 'not-checked' as const }, verified: { state: 'not-checked' as const } };
  const capability = (id: string, more: { parent?: string; dependsOn?: string[] } = {}): AnnotatedCapability => ({ id, title: id, dependsOn: more.dependsOn ?? [], proposed: true, status: 'proposed' as const, contracts: [], health: NO_HEALTH, ...(more.parent === undefined ? {} : { parent: more.parent }) });
  const story = (id: string, ...capabilities: AnnotatedCapability[]): AnnotatedStory => ({ id, title: id, capabilities, health: NO_HEALTH });
  const tree = { arcs: [], stories: [story('lib', capability('G'), capability('G1', { parent: 'G' })), story('app', capability('p1', { dependsOn: ['G1'] }))] };
  const drawn = forestScene(tree, [], workStates([]));
  assert.deepEqual(drawn.links, [{ from: 'p1', to: 'top:lib:G' }]);
  assert.deepEqual(selectionLanes(drawn, 'app'), [{ from: 'p1', to: 'top:lib:G', dir: 'up' }]);
  assert.deepEqual(selectionLanes(drawn, 'lib'), [{ from: 'p1', to: 'top:lib:G', dir: 'down' }]);
});
