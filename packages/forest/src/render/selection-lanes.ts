import type { ForestScene, Island } from "./forest-scene.js";

export type SelectionLane = { from: string; to: string; dir: "up" | "down" };

export function selectionLanes(scene: ForestScene, selected: string | undefined): SelectionLane[] {
  if (selected === undefined) return [];
  const island = scene.islands.find(({ story }) => story === selected);
  const own = new Set(island === undefined ? [] : islandOwn(island));
  return (scene.links ?? []).flatMap(({ from, to }): SelectionLane[] =>
    own.has(from) === own.has(to) ? [] : [{ from, to, dir: own.has(from) ? "up" : "down" }]);
}

function islandOwn(island: Island): string[] {
  return [
    island.story,
    ...island.trees.flatMap(({ capability }) => capability === undefined ? [] : [capability]),
    ...(island.land?.territories ?? []).flatMap(({ capability }) => capability === undefined ? [] : [capability]),
  ];
}
