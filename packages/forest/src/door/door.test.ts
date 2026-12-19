import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import * as srcIndex from "../index.js";
import * as actions from "./actions.js";
import * as claimMark from "./claim-mark.js";
import * as codeSurvey from "./code-survey.js";
import * as evidenceSeed from "./evidence-seed.js";
import * as doorIndex from "./index.js";
import * as lagMeasures from "./lag-measures.js";
import * as page from "./page.js";
import * as pageReading from "./page-reading.js";
import * as panelFolds from "./panel-folds.js";
import * as snapshot from "./snapshot.js";
import * as surfaces from "./surfaces.js";
import * as territoryWorker from "./territory-worker.js";
import * as view from "./view.js";

const MODULES: Readonly<Record<string, Record<string, unknown>>> = {
  "./src/door/index.ts": doorIndex,
  "./src/door/surfaces.ts": surfaces,
  "./src/door/actions.ts": actions,
  "./src/door/view.ts": view,
  "./src/door/panel-folds.ts": panelFolds,
  "./src/door/code-survey.ts": codeSurvey,
  "./src/door/page.ts": page,
  "./src/door/page-reading.ts": pageReading,
  "./src/door/snapshot.ts": snapshot,
  "./src/door/evidence-seed.ts": evidenceSeed,
  "./src/door/claim-mark.ts": claimMark,
  "./src/door/territory-worker.ts": territoryWorker,
  "./src/door/lag-measures.ts": lagMeasures,
};

interface Manifest {
  exports: Record<string, string>;
  storytree: Record<string, { from: string; export: string }[]>;
}

const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as Manifest;
const codeExports = Object.entries(manifest.exports).filter(([, file]) => !file.endsWith(".css"));

const NAMES: Readonly<Record<string, readonly string[]>> = {
  ".": ["storyNodes", "forestScene", "forestDrawn", "grove", "drillDown", "forestReading", "sessionRoster", "turnToIsland", "linkedStores"],
  "./surfaces": ["forestSurfaces"],
  "./actions": ["CATALOGUE", "DEFAULT_BUDGET", "chooseIsland", "isSettled", "turnFrames", "sheetDrag"],
  "./view": ["openForestView", "mountLibraryPanel", "renderStoryPanel", "renderStorePanel", "mountSessionsList", "PlanetView", "sheetLayout", "LAUNCH_SWITCHES", "flipSwitch", "globeLayers"],
  "./view/panel-folds": ["panelFolds"],
  "./code-survey": ["forestPageAnswers", "offThreadSurveyReader"],
  "./page": ["FOREST_CHANNELS", "forestPageChannels"],
  "./page-reading": ["pageReading", "heldReading", "joinedReads", "liveReading", "pageKeptReading", "pageTimers", "ASK_EVERY_MS", "CLOCK_EVERY_MS"],
  "./snapshot": ["saveForestSnapshot"],
  "./evidence-seed": ["WITHHELD_ARCS", "MACHINES", "redact", "sanitiseSeed", "seedProblems", "captureProblems"],
  "./claim-mark": ["pennantOutline", "quietColour", "quietHsl", "sessionColour"],
  "./territory-worker": ["answerSearch", "answerAsk"],
  "./lag-measures": ["LAG_MEASURE_READERS"],
};

test("8.1 · every code export and every storytree manifest entry of the forest's package.json points into ./src/door/, and each door file exports the names the desktop and other packages use", () => {
  assert.deepEqual(codeExports.map(([name]) => name).sort(), Object.keys(NAMES).sort(), "the package hands out exactly these entries besides its two css files");
  const outside = codeExports.filter(([, file]) => !file.startsWith("./src/door/")).map(([name, file]) => `${name} -> ${file}`);
  assert.deepEqual(outside, [], "every code export lives in the door folder");

  const entries = Object.values(manifest.storytree).flat();
  assert.equal(entries.length, 4, "surfaces, pageChannels, pageAnswers and measures each name one entry");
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
