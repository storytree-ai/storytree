import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import * as doorIndex from "./index.js";
import * as geometry from "./geometry.js";
import * as measures from "./measures.js";
import * as planet from "./planet.js";
import * as scene from "./scene.js";

const MODULES: Readonly<Record<string, Record<string, unknown>>> = {
  "./src/door/index.ts": doorIndex,
  "./src/door/geometry.ts": geometry,
  "./src/door/scene.ts": scene,
  "./src/door/planet.ts": planet,
  "./src/door/measures.ts": measures,
};

interface Manifest {
  exports: Record<string, string>;
  storytree: Record<string, { from: string; export: string }[]>;
}

const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as Manifest;
const codeExports = Object.entries(manifest.exports).filter(([, file]) => !file.endsWith(".css"));

const NAMES: Readonly<Record<string, readonly string[]>> = {
  ".": ["forestDescriptors", "GROUND_PER_PLACE", "GROUND_PER_WORLD_UNIT", "islandReach", "parcelSpots", "statusOf"],
  "./geometry": ["parcelCellsFrom", "clipToCoast", "rimLoops", "SHIPPED_COAST", "plateTransform", "PLATE_CLEARANCE", "islandSurface", "buildPlanetPathways", "islandCoast", "islandCoastReach", "planetPathwayDrawing", "routeTrails", "trailFillWidth", "laneDrawSeconds", "laneProgress", "laneRoutes", "laneShown", "SEA_LANE", "SEA_LANE_FILL", "RIBBON_GROUND_SCALE", "crossingLength", "growthMoment", "growthNow", "growthPlan", "growthProgress", "linkKey", "plateGrowth"],
  "./scene": ["PLACE_WIDTH", "islandOwn"],
  "./planet": ["SHEET_RADIUS", "SHEET_TILT", "SHEET_FOV", "SHEET_LAND_LIFT", "SHIPPED_ELEVATION_DEG", "applySheetEye", "plateTransform", "PLATE_CLEARANCE", "sheetEyeZoom", "sheetSpot", "sheetPoint", "onIslandSurface", "islandNormal", "Overlay"],
  "./road-worker": [],
  "./measures": ["LAYOUT_MEASURE_READERS"],
};

test("7.1 · every code export and every storytree manifest entry of the drawing engine's package.json points into ./src/door/, and each door file exports the names the map, the desktop and the website import from it", () => {
  assert.deepEqual(codeExports.map(([name]) => name).sort(), Object.keys(NAMES).sort(), "the package hands out exactly these entries");
  const outside = codeExports.filter(([, file]) => !file.startsWith("./src/door/")).map(([name, file]) => `${name} -> ${file}`);
  assert.deepEqual(outside, [], "every code export lives in the door folder");

  const entries = Object.values(manifest.storytree).flat();
  assert.equal(entries.length, 1, "measures names one entry");
  for (const { from, export: name } of entries) {
    const file = manifest.exports[from];
    assert.ok(file?.startsWith("./src/door/"), `${from} is exported from ./src/door/, not ${file}`);
    const loaded = MODULES[file ?? ""];
    assert.ok(loaded !== undefined, `${from} -> ${file} is a door file this test imports`);
    assert.ok(loaded[name] !== undefined, `${from} exports ${name}`);
  }

  for (const [entry, file] of codeExports) {
    assert.ok(existsSync(new URL(`../../${file}`, import.meta.url)), `${entry} -> ${file} exists`);
    if (entry === "./road-worker") continue;
    const loaded = MODULES[file];
    assert.ok(loaded !== undefined, `${entry} -> ${file} is a door file this test imports`);
    for (const name of NAMES[entry] ?? []) assert.ok(loaded[name] !== undefined, `${entry} exports ${name}`);
  }
});
