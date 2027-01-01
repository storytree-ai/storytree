import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import * as root from "./index.js";
import * as view from "./view/index.js";

const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { exports: Record<string, string> };

const ROOT_NAMES = [
  "PROJECT_FILE", "ProjectFolderError", "ROOT_MARKER_FILE", "TRUNKS_DATABASE", "approveTrunk", "approvedHere",
  "decisionRights", "decisionRightsGuidance", "factoryFolder", "findProject", "forgetTrunk", "idleAfterMs", "importsOf",
  "inMainCheckout", "leaveAfterMs", "locateApp", "locateLibrary", "locateStorytree", "machineOf", "makeFactoryFolder",
  "markerIn", "openNamedProject", "ownFactory", "partsSaid", "projectCheckout", "projectOnShow", "readExperiment", "readLibrary",
  "readPartsOff", "readProjectChoice", "readServicesOn", "readSettings", "readSetupApproval", "readStandIns",
  "readSurfaceChoices", "readSystemSwitches", "recordImport", "recordProjectChoice", "registerTrunk",
  "rememberApproval", "requireApproval", "route", "servicesSaid", "setFactory", "setLibrary", "setPartOff",
  "setServiceOn", "setSetting", "setSetupApproval", "setSurfaceChoice", "standingDelegations", "storytreeHome",
  "switchPart", "switchService", "switchSystem", "switchedSaid", "systemSaid", "trunkedProjects", "trunksOn",
  "trunksPool", "withConnectTimeout",
];

const ENTRIES: readonly { entry: string; file: string; door: Record<string, unknown>; names: readonly string[] }[] = [
  { entry: ".", file: "./src/door/index.ts", door: root, names: ROOT_NAMES },
  { entry: "./view", file: "./src/door/view/index.ts", door: view, names: ["SETTINGS_CHANNELS", "mountDecisionRights", "mountSettings"] },
];

test("7.1 · Context's package.json points its `.` and `./view` entries at the front door, and each door file exports the names other packages import from that entry", () => {
  for (const { entry, file, door, names } of ENTRIES) {
    assert.equal(manifest.exports[entry], file, `${entry} goes through the front door`);
    assert.deepEqual(names.filter((name) => door[name] === undefined), [], `${entry} exports every name imported from it`);
  }
});
