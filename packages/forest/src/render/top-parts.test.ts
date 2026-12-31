import assert from "node:assert/strict";
import { test } from "node:test";

import { workStates } from "@storytree/arc-surface";
import type { StorySurvey } from "@storytree/library";
import type { AnnotatedTree } from "../story-nodes/plan-health.js";
import { forestScene } from "./forest-scene.js";
import type { CapabilityWord } from "./scene.js";

const health = { reported: { state: "not-checked" as const }, verified: { state: "not-checked" as const } };
const explored = (id: string, status: CapabilityWord, covers: string[], more: { dependsOn?: string[]; parkedOn?: { arc: string; title: string }[] } = {}) =>
  ({ id, title: covers[0]!, dependsOn: more.dependsOn ?? [], proposed: false, status, contracts: [], health, covers, ...(more.parkedOn === undefined ? {} : { parkedOn: more.parkedOn }) });
const tree: AnnotatedTree = { arcs: [], stories: [
  { id: "app", title: "app", health, mapped: { from: "/code/app", package: ".", folders: ["."] }, capabilities: [
    explored("button", "healthy", ["src/ui/button"], { dependsOn: ["form"] }),
    explored("form", "unhealthy", ["src/ui/form"], { dependsOn: ["store"] }),
    explored("store", "proposed", ["src/data/store"], { parkedOn: [{ arc: "arc-1", title: "Later" }] }),
    explored("cache", "proposed", ["src/data/cache"], { parkedOn: [{ arc: "arc-1", title: "Later" }], dependsOn: ["store"] }),
    explored("main", "untested", ["src/main.ts"], { dependsOn: ["button", "form"] }),
  ] },
  { id: "web", title: "web", health, capabilities: [{ id: "page", title: "1 · Page", dependsOn: ["button"], proposed: false, status: "healthy" as const, contracts: [], health }] },
] };
const files = [
  { path: "src/ui/button/index.ts", lines: 100, capability: "button" }, { path: "src/ui/form/index.ts", lines: 300, capability: "form" },
  { path: "src/data/store/index.ts", lines: 50, capability: "store" }, { path: "src/data/cache/index.ts", lines: 70, capability: "cache" },
  { path: "src/main.ts", lines: 40, capability: "main" }, { path: "scripts/build.ts", lines: 500 },
];
const survey: Record<string, StorySurvey> = { app: { files, imports: [], mapped: { folder: "/code/app" } } };
const scene = forestScene(tree, [], workStates([]), survey);

test("10.6 · roads between an imported island's top parts roll up the links between the capabilities inside them, one per pair and way; a road from outside reaches the top part", () => {
  assert.deepEqual(new Set(scene.links!.map(({ from, to }) => `${from}->${to}`)), new Set(["top:app:ui->top:app:data", "main->top:app:ui", "page->top:app:ui"]),
    "form->store becomes ui->data; main's two links into ui are one road; button->form and cache->store run inside a top part, so no road at this level; page reaches ui");
});
