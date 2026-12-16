import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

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
  "./snapshot": ["saveForestSnapshot"],
  "./evidence-seed": ["WITHHELD_ARCS", "MACHINES", "redact", "sanitiseSeed", "seedProblems", "captureProblems"],
  "./territory-worker": ["answerSearch", "answerAsk"],
  "./lag-measures": ["LAG_MEASURE_READERS"],
};

test("8.1 · every code export and every storytree manifest entry of the forest's package.json points into ./src/door/, and each door file exports the names the desktop and other packages use", async () => {
  assert.deepEqual(codeExports.map(([name]) => name).sort(), Object.keys(NAMES).sort(), "the package hands out exactly these entries besides its two css files");
  const outside = codeExports.filter(([, file]) => !file.startsWith("./src/door/")).map(([name, file]) => `${name} -> ${file}`);
  assert.deepEqual(outside, [], "every code export lives in the door folder");

  const entries = Object.values(manifest.storytree).flat();
  assert.equal(entries.length, 4, "surfaces, pageChannels, pageAnswers and measures each name one entry");
  for (const { from, export: name } of entries) {
    const file = manifest.exports[from];
    assert.ok(file?.startsWith("./src/door/"), `${from} is exported from ./src/door/, not ${file}`);
    const loaded = (await import(new URL(`../../${file}`, import.meta.url).href)) as Record<string, unknown>;
    assert.ok(loaded[name] !== undefined, `${from} exports ${name}`);
  }

  for (const [entry, file] of codeExports) {
    assert.ok(existsSync(new URL(`../../${file}`, import.meta.url)), `${entry} -> ${file} exists`);
    const loaded = (await import(new URL(`../../${file}`, import.meta.url).href)) as Record<string, unknown>;
    for (const name of NAMES[entry] ?? []) assert.ok(loaded[name] !== undefined, `${entry} exports ${name}`);
  }
});
