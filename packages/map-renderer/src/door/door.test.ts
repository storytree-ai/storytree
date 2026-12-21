import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import * as srcIndex from "../index.js";
import * as actions from "./actions.js";
import * as doorIndex from "./index.js";
import * as lagMeasures from "./lag-measures.js";
import * as panelFolds from "./panel-folds.js";
import * as projectMap from "./project-map.js";
import * as storyPanel from "./story-panel.js";
import * as surfaces from "./surfaces.js";
import * as view from "./view.js";

const MODULES: Readonly<Record<string, Record<string, unknown>>> = {
  "./src/door/index.ts": doorIndex,
  "./src/door/actions.ts": actions,
  "./src/door/lag-measures.ts": lagMeasures,
  "./src/door/story-panel.ts": storyPanel,
  "./src/door/panel-folds.ts": panelFolds,
  "./src/door/view.ts": view,
  "./src/door/surfaces.ts": surfaces,
  "./src/door/project-map.ts": projectMap,
};

interface Manifest {
  exports: Record<string, string>;
  storytree: Record<string, { from: string; export: string }[]>;
}

const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as Manifest;
const codeExports = Object.entries(manifest.exports).filter(([, file]) => !file.endsWith(".css"));

const CATALOGUE_NAMES = ["CATALOGUE", "DEFAULT_BUDGET", "chooseIsland", "isSettled", "turnFrames", "sheetDrag"];

const NAMES: Readonly<Record<string, readonly string[]>> = {
  ".": CATALOGUE_NAMES,
  "./actions": CATALOGUE_NAMES,
  "./lag-measures": ["LAG_MEASURE_READERS"],
  "./story-panel": ["renderStoryPanel", "renderStorePanel", "storyPanel"],
  "./panel-folds": ["panelFolds"],
  "./view": ["openForestView", "mountLibraryPanel", "PlanetView", "sheetLayout", "LAUNCH_SWITCHES", "flipSwitch", "globeLayers", "turnToIsland"],
  "./surfaces": ["forestSurfaces"],
  "./project-map": ["openProjectMap"],
};

test("1.2 · every code export and every storytree manifest entry of the renderer's package.json points into ./src/door/, and each door file exports its lag catalogue, lag measure readers, story panel renderers and panel state, and fold keeper, the globe and glass-sheet view, and its surfaces, with its stylesheet at ./styles.css", () => {
  assert.deepEqual(codeExports.map(([name]) => name).sort(), Object.keys(NAMES).sort(), "the package hands out exactly these entries");
  const outside = codeExports.filter(([, file]) => !file.startsWith("./src/door/")).map(([name, file]) => `${name} -> ${file}`);
  assert.deepEqual(outside, [], "every code export lives in the door folder");

  assert.equal(manifest.exports["./styles.css"], "./src/map/styles.css", "the stylesheet is handed out as ./styles.css");
  assert.deepEqual(manifest.storytree, { measures: [{ from: "./lag-measures", export: "LAG_MEASURE_READERS" }], surfaces: [{ from: "./surfaces", export: "forestSurfaces", order: 1 }] }, "the manifest names the lag measure readers and the forest's surfaces");
  for (const { from, export: name } of Object.values(manifest.storytree).flat()) {
    const file = manifest.exports[from];
    assert.ok(file?.startsWith("./src/door/"), `${from} is exported from ./src/door/, not ${file}`);
    const loaded = MODULES[file ?? ""];
    assert.ok(loaded !== undefined, `${from} -> ${file} is a door file this test imports`);
    assert.ok(loaded[name] !== undefined, `${from} exports ${name}`);
  }

  for (const name of CATALOGUE_NAMES) assert.equal((srcIndex as Record<string, unknown>)[name], (doorIndex as Record<string, unknown>)[name], `src/index.ts re-exports the door's ${name}`);
  for (const [entry, file] of codeExports) {
    assert.ok(existsSync(new URL(`../../${file}`, import.meta.url)), `${entry} -> ${file} exists`);
    const loaded = MODULES[file];
    assert.ok(loaded !== undefined, `${entry} -> ${file} is a door file this test imports`);
    for (const name of NAMES[entry] ?? []) assert.ok(loaded[name] !== undefined, `${entry} exports ${name}`);
  }
});
