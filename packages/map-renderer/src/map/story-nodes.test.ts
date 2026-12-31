import assert from "node:assert/strict";
import { test } from "node:test";

import type { Change } from "@storytree/library";

import { storyNodes, type StoryNode } from "@storytree/forest";

type AnnotatedStory = Parameters<typeof storyNodes>[0]["stories"][number];
type HealthState = AnnotatedStory["health"]["reported"]["state"];

class Project {
  readonly #stories: AnnotatedStory[] = [];
  readonly #history: Change[] = [];

  add(title: string, reported: HealthState = "not-checked", verified: HealthState = "not-checked"): string {
    const id = `story_${this.#history.length + 1}`;
    this.#stories.push({ id, title, capabilities: [], health: { reported: { state: reported }, verified: { state: verified } } });
    this.#change(id, "story", "created", { title });
    this.#change(`${id}_part`, "capability", "created", { title: "1 · A part", story: id });
    return id;
  }

  retire(id: string): void {
    const [story] = this.#stories.splice(this.#stories.findIndex((candidate) => candidate.id === id), 1);
    this.#change(id, "story", "retired", { title: story?.title });
  }

  nodes(): StoryNode[] {
    return storyNodes({ stories: [...this.#stories], arcs: [] }, [...this.#history]);
  }

  #change(recordId: string, type: string, action: Change["action"], fields: Record<string, unknown>): void {
    const seq = this.#history.length + 1;
    const at = new Date(Date.UTC(2026, 8, 26, 12, 0, seq)).toISOString();
    this.#history.push({ seq, recordId, type, action, record: { id: recordId, type, version: 1, fields, createdAt: at, updatedAt: at } });
  }
}

test("3.128 adding a story to the library adds a node, and retiring a story removes its node", () => {
  const project = new Project();
  const signUp = project.add("Visitor can sign up");
  project.add("Visitor can log in");
  assert.deepEqual(titles(project.nodes()), ["Visitor can sign up", "Visitor can log in"]);

  project.add("Admin sees sign-ups");
  assert.deepEqual(titles(project.nodes()), ["Visitor can sign up", "Visitor can log in", "Admin sees sign-ups"]);

  project.retire(signUp);
  assert.deepEqual(titles(project.nodes()), ["Visitor can log in", "Admin sees sign-ups"]);
});

function titles(nodes: readonly StoryNode[]): string[] {
  return nodes.map(({ title }) => title);
}
