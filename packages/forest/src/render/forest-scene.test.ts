import assert from "node:assert/strict";
import { test } from "node:test";

import type { AnnotatedCapability, AnnotatedStory, AnnotatedTree, Change, Line, NewLine } from "@storytree/library";
import { workStates } from "@storytree/arc-surface";

import { forestDrawn, forestScene } from "./forest-scene.js";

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

test("10.1 every story is drawn as a story node with its capability tree, and what the page drew names them all", () => {
  const { tree, history } = project();
  const scene = forestScene(tree, history, workStates([]));
  assert.deepEqual(scene.islands.map(({ story, trees }) => [story, trees.map(({ capability }) => capability)]), [
    ["story_1", ["cap_1a", "cap_1b"]],
    ["story_2", ["cap_2a"]],
    ["story_3", [undefined]],
  ]);
  const drawn = forestDrawn(scene);
  assert.equal(drawn.surface, "forest");
  assert.deepEqual(drawn.stories, ["story_1", "story_2", "story_3"]);
  assert.deepEqual(drawn.capabilities, ["cap_1a", "cap_1b", "cap_2a"]);
});

test("10.5 each plumbing call the survey marks between two stories is one island-to-island entry per kind, with its files, and is a link like any other", () => {
  const { tree, history } = project();
  const file = (from: string, extra: object = {}) => ({ from, typeOnly: false, ...extra });
  const survey = {
    story_1: { files: [], imports: [], edges: [
      { story: "story_2", typeOnly: false, files: [file("src/build.ts", { plumbing: "build step" }), file("src/run.ts", { plumbing: "build step" }), file("src/sell.ts")] },
      { story: "story_2", from: "cap_1a", to: "cap_2a", typeOnly: false, files: [file("src/old.ts", { forwarder: true })] },
      { story: "story_2", from: "cap_1b", to: "cap_2a", typeOnly: false, files: [file("src/old.ts", { forwarder: true }), file("src/cart.ts")] },
      { story: "story_3", typeOnly: false, files: [file("src/remove.ts", { plumbing: "cleanup" })] },
    ] },
  };
  const scene = forestScene(tree, history, workStates([]), survey);
  assert.deepEqual(scene.plumbing, [
    { from: "story_1", to: "story_2", kind: "build step", files: ["src/build.ts", "src/run.ts"] },
    { from: "story_1", to: "story_2", kind: "forwarder", files: ["src/old.ts"] },
    { from: "story_1", to: "story_3", kind: "cleanup", files: ["src/remove.ts"] },
  ]);
  assert.deepEqual(scene.links, [
    { from: "story_1", to: "story_2" },
    { from: "cap_1a", to: "cap_2a" },
    { from: "cap_1b", to: "cap_2a" },
    { from: "story_1", to: "story_3" },
  ]);
});
