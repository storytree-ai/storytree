import { islandArea, mappedArea, MIN_ISLAND_AREA, unsurveyedArea, type ForestScene, type Island } from "@storytree/forest";
import { PLACE_WIDTH } from "@storytree/forest-world/scene";

const FLAT_SPREAD = Math.sqrt(MIN_ISLAND_AREA / 318);

export type DrawnIsland = Island & { x: number; z: number; area: number };
export type DrawnScene = Omit<ForestScene, "islands"> & { islands: DrawnIsland[] };

const scenes = new WeakMap<ForestScene, DrawnScene>();
const islands = new WeakMap<Island, DrawnIsland>();

export function drawnScene(scene: ForestScene): DrawnScene {
  let drawn = scenes.get(scene);
  if (drawn === undefined) scenes.set(scene, drawn = { ...scene, islands: scene.islands.map(drawnIsland) });
  return drawn;
}

function drawnIsland(island: Island): DrawnIsland {
  let drawn = islands.get(island);
  if (drawn === undefined) {
    const { row, slot, slots } = island.place;
    const x = (slot - (slots - 1) / 2) * PLACE_WIDTH * FLAT_SPREAD;
    const z = -row * PLACE_WIDTH * FLAT_SPREAD;
    islands.set(island, drawn = { ...island, x, z, area: areaOf(island) });
  }
  return drawn;
}

function areaOf({ imported, land, lines, capabilities }: Island): number {
  if (imported) return mappedArea(land!.territories.reduce((sum, territory) => sum + territory.lines, 0));
  return lines === undefined ? unsurveyedArea(capabilities) : islandArea(lines);
}
