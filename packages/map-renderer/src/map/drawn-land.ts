import type { Group } from "three";
import type { onIslandSurface } from "@storytree/forest-world/planet";
import type { IslandRelief } from "@storytree/forest/territories";
import type { IslandRoads } from "@storytree/forest/territories";
import type { TerritoryMap } from "@storytree/forest/territories";

export const TERRITORY_LIFT = 0.05;
export const ROAD_LIFT = 0.08;
export const OPEN_WORK_LIFT = 0.1;

export type DrawnLand = { group: Group; map: TerritoryMap; roads: IslandRoads | undefined; relief: IslandRelief | undefined; onLand: ReturnType<typeof onIslandSurface> };
export type OpenedLand = DrawnLand & { roads: IslandRoads; relief: IslandRelief };

export function disposeMarks(group: Group): void {
  group.traverse((object) => {
    const mark = object as { geometry?: { dispose(): void }; material?: { dispose(): void } };
    mark.geometry?.dispose();
    mark.material?.dispose();
  });
}
