import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import * as srcIndex from "../index.js";
import * as claimMark from "./claim-mark.js";
import * as codeSurvey from "./code-survey.js";
import * as doorIndex from "./index.js";
import * as page from "./page.js";
import * as pageReading from "./page-reading.js";
import * as snapshot from "./snapshot.js";
import * as territories from "./territories.js";
import * as territoryWorker from "./territory-worker.js";

const MODULES: Readonly<Record<string, Record<string, unknown>>> = {
  "./src/door/index.ts": doorIndex,
  "./src/door/territories.ts": territories,
  "./src/door/code-survey.ts": codeSurvey,
  "./src/door/page.ts": page,
  "./src/door/page-reading.ts": pageReading,
  "./src/door/snapshot.ts": snapshot,
  "./src/door/claim-mark.ts": claimMark,
  "./src/door/territory-worker.ts": territoryWorker,
};

interface Manifest {
  exports: Record<string, string>;
  storytree: Record<string, { from: string; export: string }[]>;
}

const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as Manifest;
const codeExports = Object.entries(manifest.exports).filter(([, file]) => !file.endsWith(".css"));

const NAMES: Readonly<Record<string, readonly string[]>> = {
  ".": ["storyNodes", "forestScene", "forestDrawn", "grove", "drillDown", "forestReading", "treeAfter", "linkedStores", "sceneParts", "isTopPart", "topCapability", "topId", "KEPT_DRAWING_KEY", "KEPT_TREE_KEY", "microscope"],
  "./territories": ["islandRelief", "LIGHT", "RELIEF", "GATE_POSTS_APART", "MOUTH_ROOM", "inTunnelMouth", "islandRoads", "islandRoadsWhenRouted", "islandsRouting", "knownIslandRoads", "pageIslandRouter", "roadsVersion", "routingVersion", "shelveRoadsOn", "subscribeRoads", "subscribeRouting", "activeIslandSearch", "awaitingLayout", "islandsSearching", "keepArrangement", "keptArrangement", "keptVersion", "pageTerritorySearcher", "searchFirst", "searchIsland", "searchingVersion", "shelveOn", "structureKey", "subscribeKept", "subscribeSearching", "LIBRARY_LAND", "islandLayout", "islandLayoutSteps", "linkLayout", "PART_SHARE", "innerRoadsAsk", "keepPartSeeds", "keptPartSeeds", "knownNestedLayout", "nestedLayout", "nestedLayoutSteps", "partCrossings", "regionOf", "capabilityPlates", "globeName", "inConvex", "segmentInConvex", "toSegment", "finished", "insideOf", "islandTerritories", "landArea", "onLand", "territories", "territoryAt"],
  "./code-survey": ["forestPageAnswers", "offThreadSurveyReader"],
  "./page": ["FOREST_CHANNELS", "forestPageChannels"],
  "./page-reading": ["pageReading", "heldReading", "joinedReads", "liveReading", "pageKeptReading", "pageTimers", "ASK_EVERY_MS", "CLOCK_EVERY_MS"],
  "./snapshot": ["saveForestSnapshot"],
  "./claim-mark": ["pennantOutline", "quietColour", "quietHsl", "sessionColour"],
  "./territory-worker": ["answerSearch", "answerAsk"],
};

test("8.1 · every code export and every storytree manifest entry of the forest's package.json points into ./src/door/, and each door file exports the names the desktop, the map renderer and other packages use: the page's answers and channels, its territory worker, its layout API at ./territories", () => {
  assert.deepEqual(codeExports.map(([name]) => name).sort(), Object.keys(NAMES).sort(), "the package hands out exactly these entries");
  const outside = codeExports.filter(([, file]) => !file.startsWith("./src/door/")).map(([name, file]) => `${name} -> ${file}`);
  assert.deepEqual(outside, [], "every code export lives in the door folder");

  const entries = Object.values(manifest.storytree).flat();
  assert.equal(entries.length, 2, "pageChannels and pageAnswers each name one entry");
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
