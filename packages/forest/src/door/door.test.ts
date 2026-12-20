import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import * as srcIndex from "../index.js";
import * as claimMark from "./claim-mark.js";
import * as codeSurvey from "./code-survey.js";
import * as doorIndex from "./index.js";
import * as lagCatalogueInputs from "./lag-catalogue-inputs.js";
import * as page from "./page.js";
import * as pageReading from "./page-reading.js";
import * as panelParts from "./panel-parts.js";
import * as snapshot from "./snapshot.js";
import * as surfaces from "./surfaces.js";
import * as territoryWorker from "./territory-worker.js";
import * as view from "./view.js";

const MODULES: Readonly<Record<string, Record<string, unknown>>> = {
  "./src/door/index.ts": doorIndex,
  "./src/door/surfaces.ts": surfaces,
  "./src/door/view.ts": view,
  "./src/door/panel-parts.ts": panelParts,
  "./src/door/code-survey.ts": codeSurvey,
  "./src/door/page.ts": page,
  "./src/door/page-reading.ts": pageReading,
  "./src/door/snapshot.ts": snapshot,
  "./src/door/claim-mark.ts": claimMark,
  "./src/door/territory-worker.ts": territoryWorker,
  "./src/door/lag-catalogue-inputs.ts": lagCatalogueInputs,
};

interface Manifest {
  exports: Record<string, string>;
  storytree: Record<string, { from: string; export: string }[]>;
}

const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as Manifest;
const codeExports = Object.entries(manifest.exports).filter(([, file]) => !file.endsWith(".css"));

const NAMES: Readonly<Record<string, readonly string[]>> = {
  ".": ["storyNodes", "forestScene", "forestDrawn", "grove", "drillDown", "forestReading", "treeAfter", "turnToIsland", "linkedStores"],
  "./surfaces": ["forestSurfaces"],
  "./view": ["openForestView", "mountLibraryPanel", "PlanetView", "sheetLayout", "LAUNCH_SWITCHES", "flipSwitch", "globeLayers"],
  "./panel-parts": ["microscope", "publishIsland", "publishedIsland", "subscribeIslands", "islandRoads", "islandRoadsWhenRouted", "knownIslandRoads", "pageIslandRouter", "subscribeRoads", "shelveRoadsOn", "roadsVersion", "linkLayout", "LIBRARY_LAND", "innerRoadsAsk", "keptPartSeeds", "knownNestedLayout", "nestedLayout", "nestedLayoutSteps", "partCrossings", "regionOf", "finished", "landArea", "sceneParts", "topCapability", "topId", "capabilityPlates", "globeName", "clipToConvex", "landTriangles", "PARKED_FILL", "WORD_FILL", "PanelSelection", "panelPicks", "pickGlobe"],
  "./code-survey": ["forestPageAnswers", "offThreadSurveyReader"],
  "./page": ["FOREST_CHANNELS", "forestPageChannels"],
  "./page-reading": ["pageReading", "heldReading", "joinedReads", "liveReading", "pageKeptReading", "pageTimers", "ASK_EVERY_MS", "CLOCK_EVERY_MS"],
  "./snapshot": ["saveForestSnapshot"],
  "./claim-mark": ["pennantOutline", "quietColour", "quietHsl", "sessionColour"],
  "./territory-worker": ["answerSearch", "answerAsk"],
  "./lag-catalogue-inputs": ["sheetDrag", "KEPT_DRAWING_KEY", "KEPT_TREE_KEY"],
};

test("8.1 · every code export and every storytree manifest entry of the forest's package.json points into ./src/door/, and each door file exports the names the desktop and other packages use and, until the drawing moves, what the renderer's lag catalogue and story panel need", () => {
  assert.deepEqual(codeExports.map(([name]) => name).sort(), Object.keys(NAMES).sort(), "the package hands out exactly these entries besides its css file");
  const outside = codeExports.filter(([, file]) => !file.startsWith("./src/door/")).map(([name, file]) => `${name} -> ${file}`);
  assert.deepEqual(outside, [], "every code export lives in the door folder");

  const entries = Object.values(manifest.storytree).flat();
  assert.equal(entries.length, 3, "surfaces, pageChannels and pageAnswers each name one entry");
  for (const { from, export: name } of entries) {
    const file = manifest.exports[from];
    assert.ok(file?.startsWith("./src/door/"), `${from} is exported from ./src/door/, not ${file}`);
    const loaded = MODULES[file ?? ""];
    assert.ok(loaded !== undefined, `${from} -> ${file} is a door file this test imports`);
    assert.ok(loaded[name] !== undefined, `${from} exports ${name}`);
  }

  assert.equal(srcIndex.storyNodes, doorIndex.storyNodes, "src/index.ts re-exports the door's names");
  for (const [entry, file] of codeExports) {
    assert.ok(existsSync(new URL(`../../${file}`, import.meta.url)), `${entry} -> ${file} exists`);
    const loaded = MODULES[file];
    assert.ok(loaded !== undefined, `${entry} -> ${file} is a door file this test imports`);
    for (const name of NAMES[entry] ?? []) assert.ok(loaded[name] !== undefined, `${entry} exports ${name}`);
  }
});
