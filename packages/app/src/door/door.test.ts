import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

type Loaded = Record<string, unknown>;

const DOOR_FILES: Readonly<Record<string, () => Promise<Loaded>>> = {
  "./src/door/index.ts": () => import("./index.js"),
  "./src/door/errors.ts": () => import("./errors.js"),
  "./src/door/errors-verbs.ts": () => import("./errors-verbs.js"),
  "./src/door/lifecycle-bridge.ts": () => import("./lifecycle-bridge.js"),
  "./src/door/lifecycle-open-where-set.ts": () => import("./lifecycle-open-where-set.js"),
  "./src/door/lifecycle-stopping.ts": () => import("./lifecycle-stopping.js"),
  "./src/door/lifecycle-verbs.ts": () => import("./lifecycle-verbs.js"),
  "./src/door/lag.ts": () => import("./lag.js"),
  "./src/door/lag-bridge.ts": () => import("./lag-bridge.js"),
  "./src/door/lag-runtime.ts": () => import("./lag-runtime.js"),
  "./src/door/lag-verbs.ts": () => import("./lag-verbs.js"),
  "./src/door/lag-view.ts": () => import("./lag-view.js"),
  "./src/door/page.ts": () => import("./page.js"),
  "./src/door/projects.ts": () => import("./projects.js"),
  "./src/door/projects-bridge.ts": () => import("./projects-bridge.js"),
  "./src/door/surfaces.ts": () => import("./surfaces.js"),
  "./src/door/surfaces-verbs.ts": () => import("./surfaces-verbs.js"),
  "./src/door/surfaces-named.ts": () => import("./surfaces-named.js"),
  "./src/door/updates-bridge.ts": () => import("./updates-bridge.js"),
  "./src/door/updates-follow-releases.ts": () => import("./updates-follow-releases.js"),
  "./src/door/updates-install-underway.ts": () => import("./updates-install-underway.js"),
  "./src/door/updates-release-carry.ts": () => import("./updates-release-carry.js"),
  "./src/door/updates-restart-allowed.ts": () => import("./updates-restart-allowed.js"),
  "./src/door/updates-restart-limit.ts": () => import("./updates-restart-limit.js"),
  "./src/door/updates-verbs.ts": () => import("./updates-verbs.js"),
  "./src/door/version.ts": () => import("./version.js"),
  "./src/door/view.ts": () => import("./view.js"),
};

interface Manifest {
  exports: Record<string, string>;
  storytree: Record<string, { from: string; export: string }[]>;
}

const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as Manifest;

const NAMES: Readonly<Record<string, readonly string[]>> = {
  ".": ["pageReads", "readSurfaces", "setSurface", "surfaceOn", "ReleaseUpdater", "installation", "releaseChannel", "releaseChannelChoice", "stableBuild", "TRAY_MENU", "buildLabel", "keepLaunchRecord", "openAppLibrary"],
  "./errors": ["MAIN_ERRORS_DATABASE", "openAppErrors"],
  "./errors/verbs": ["ERRORS_FAMILIES"],
  "./lifecycle/bridge": ["LIFECYCLE_CHANNELS"],
  "./lifecycle/open-where-set": ["openAppLibrary", "libraryProblem"],
  "./lifecycle/stopping": ["appShutdown"],
  "./lifecycle/verbs": ["APP_FAMILIES"],
  "./lag": ["readReadings", "lagReportText"],
  "./lag/bridge": ["LAG_CHANNELS", "lagPageChannels"],
  "./lag/runtime": ["createLagRuntime", "lagPageAnswers", "startReading", "recordsLag", "watchFreezes"],
  "./lag/verbs": ["LAG_FAMILIES"],
  "./lag/view": ["mountLagRecorder"],
  "./page": ["openProjectPage"],
  "./projects": ["followProjects"],
  "./projects/bridge": ["PROJECTS_CHANNELS"],
  "./surfaces": ["PAGE_READS_CHANNELS", "SURFACES_CHANNELS", "surfaceOn"],
  "./surfaces/verbs": ["SETTINGS_FAMILIES", "appGuidance"],
  "./surfaces/named": ["MENU_TABS", "appNamedSurfaces"],
  "./updates/bridge": ["UPDATES_CHANNELS"],
  "./updates/follow-releases": ["channelOffered", "installationFolder", "keepCheckingReleases", "refreshAgentTools"],
  "./updates/install-underway": ["answerStartWhileInstalling", "installUnderway"],
  "./updates/release-carry": ["releaseDelivery"],
  "./updates/restart-allowed": ["restartAllowed"],
  "./updates/restart-limit": ["restartLimit"],
  "./updates/verbs": ["RELEASE_FAMILIES"],
  "./version": ["appVersion", "sourceVersion"],
  "./view": ["mountAppMenu"],
};

test("11.1 · every export and every storytree manifest entry of the app's package.json points into ./src/door/, each door file exports the names the desktop, command line and other packages use, and src/index.ts forwards to the door", async () => {
  const exported = Object.entries(manifest.exports);
  assert.deepEqual(exported.map(([name]) => name).sort(), Object.keys(NAMES).sort(), "the package hands out exactly these entries");
  const outside = exported.filter(([, file]) => !file.startsWith("./src/door/")).map(([name, file]) => `${name} -> ${file}`);
  assert.deepEqual(outside, [], "every export lives in the door folder");

  const entries = Object.values(manifest.storytree).flat();
  assert.equal(entries.length, 9, "verbs (5), guidance, pageChannels, pageAnswers and namedSurfaces each name one entry");
  for (const { from, export: name } of entries) {
    const file = manifest.exports[from];
    assert.ok(file?.startsWith("./src/door/"), `${from} is exported from ./src/door/, not ${file}`);
    const load = DOOR_FILES[file ?? ""];
    assert.ok(load !== undefined, `${from} -> ${file} is a door file this test imports`);
    assert.ok((await load())[name] !== undefined, `${from} exports ${name}`);
  }

  for (const [entry, file] of exported) {
    assert.ok(existsSync(new URL(`../../${file}`, import.meta.url)), `${entry} -> ${file} exists`);
    const load = DOOR_FILES[file];
    assert.ok(load !== undefined, `${entry} -> ${file} is a door file this test imports`);
    const loaded = await load();
    for (const name of NAMES[entry] ?? []) assert.ok(loaded[name] !== undefined, `${entry} exports ${name}`);
  }

  const srcIndex = (await import("../index.js")) as Loaded;
  const doorIndex = await DOOR_FILES["./src/door/index.ts"]!();
  assert.equal(srcIndex.pageReads, doorIndex.pageReads, "src/index.ts re-exports the door's names");
  assert.equal(srcIndex.ReleaseUpdater, doorIndex.ReleaseUpdater);
  assert.match(readFileSync(new URL("../index.ts", import.meta.url), "utf8").trim(), /^export \* from "\.\/door\/index\.js";$/, "src/index.ts is the one forwarding line");
});
