import assert from "node:assert/strict";
import { test } from "node:test";

import type { Change, Line, NewLine } from "@storytree/library";
import { workStates } from "@storytree/arc-surface";

import { changedIslands, forestDrawn, forestScene } from "@storytree/forest";

type AnnotatedTree = Parameters<typeof forestScene>[0];
type AnnotatedStory = AnnotatedTree["stories"][number];
type AnnotatedCapability = AnnotatedStory["capabilities"][number];

const NO_HEALTH = { reported: { state: "not-checked" as const }, verified: { state: "not-checked" as const } };

function project(): { tree: AnnotatedTree; history: Change[] } {
  const capability = (id: string): AnnotatedCapability => ({ id, title: `The ${id}`, dependsOn: [], proposed: true, status: "proposed" as const, contracts: [], health: NO_HEALTH });
  const story = (id: string, title: string, ...capabilities: AnnotatedCapability[]): AnnotatedStory => ({ id, title, capabilities, health: NO_HEALTH });
  const stories = [
    story("story_1", "Visitor can sign up", capability("cap_1a"), capability("cap_1b")),
    story("story_2", "Visitor can log in", capability("cap_2a")),
    story("story_3", "Admin sees sign-ups"),
  ];
  const history = stories.map(({ id, title }, index): Change => {
    const at = new Date(Date.UTC(2026, 8, 27, 12, 0, index)).toISOString();
    return { seq: index + 1, recordId: id, type: "story", action: "created", record: { id, type: "story", version: 1, fields: { title }, createdAt: at, updatedAt: at } };
  });
  return { tree: { stories, arcs: [] }, history };
}

function log(...written: NewLine[]): Line[] {
  return written.map((line, index) => ({ ...line, seq: index + 1, project: "shop", at: new Date(0).toISOString() }));
}

const claimed = (capability: string): NewLine => ({ kind: "claimed", session: "s1", source: "tool", capability, reason: "building it" });
const landed = (capability: string): NewLine => ({ kind: "landed", session: "s1", source: "tool", capability });

test("3.2 a capability landing redraws just its story node", () => {
  const { tree, history } = project();
  const before = forestScene(tree, history, workStates(log(claimed("cap_2a"))));
  const after = forestScene(tree, history, workStates(log(claimed("cap_2a"), landed("cap_2a"))));
  assert.deepEqual(changedIslands(before, after), ["story_2"]);
  assert.deepEqual(changedIslands(after, forestScene(tree, history, workStates(log(claimed("cap_2a"), landed("cap_2a"))))), [], "nothing changed, nothing redrawn");
});

test("3.4 each story node shows its story's name", () => {
  const { tree, history } = project();
  assert.deepEqual(forestDrawn(forestScene(tree, history, workStates([]))).labels, ["Visitor can sign up", "Visitor can log in", "Admin sees sign-ups"]);
});

test("3.92 the scene carries each story's edges that hold contracts, by their contracts' ids, and none that hold none", () => {
  const { tree, history } = project();
  const contract = { id: "contract_e1", title: "1a asks 1b by id", health: NO_HEALTH };
  const [signUp, ...rest] = tree.stories;
  const edged: AnnotatedTree = { ...tree, stories: [{ ...signUp!, edges: [{ id: "edge_1", from: "cap_1a", to: "cap_1b", contracts: [contract] }, { id: "edge_2", from: "cap_1b", to: "cap_1a", contracts: [] }] }, ...rest] };
  assert.deepEqual(forestScene(edged, history, workStates([])).edges, [{ from: "cap_1a", to: "cap_1b", contracts: ["contract_e1"] }]);
  assert.equal("edges" in forestScene(tree, history, workStates([])), false, "a plan with no edge holding a contract carries none");
});

test("3.99 the scene carries each capability's own contracts' ids, and none for a capability that has none", () => {
  const { tree, history } = project();
  const contract = (id: string) => ({ id, title: `Contract ${id}`, health: NO_HEALTH });
  const [signUp, ...rest] = tree.stories;
  const [first, ...others] = signUp!.capabilities;
  const planned: AnnotatedTree = { ...tree, stories: [{ ...signUp!, capabilities: [{ ...first!, contracts: [contract("contract_a"), contract("contract_b")] }, ...others] }, ...rest] };
  assert.deepEqual(forestScene(planned, history, workStates([])).contracts, [{ capability: first!.id, contracts: ["contract_a", "contract_b"] }]);
  assert.equal("contracts" in forestScene(tree, history, workStates([])), false, "a plan whose capabilities hold no contract carries none");
});
