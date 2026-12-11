import type { SceneParts } from "../render/scene-parts.js";
import type { IslandRoads } from "./island-roads.js";
import type { LinkDock } from "./link-layout.js";
import type { TerritoryMap } from "./territories.js";

export type DrawnIsland = { readonly map: TerritoryMap; readonly roads: IslandRoads; readonly docks: readonly LinkDock[]; readonly parts: readonly SceneParts[] };

const islands = new Map<string, DrawnIsland>();
const listeners = new Set<() => void>();
let version = 0;

export function publishIsland(story: string, island: DrawnIsland): void {
  islands.set(story, island);
  version++;
  for (const listener of listeners) listener();
}

export const publishedIsland = (story: string): DrawnIsland | undefined => islands.get(story);

export function subscribeIslands(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const islandsVersion = (): number => version;
