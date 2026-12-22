import type { SceneParts } from "@storytree/forest";
import type { IslandRoads } from "@storytree/forest/territories";
import type { LinkDock } from "@storytree/forest/territories";
import type { TerritoryMap } from "@storytree/forest/territories";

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
