import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { installation, installedAppDir, type RunningApp } from "./installation.js";

function machine(t: TestContext): string {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-installation-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("4.21 an app is installed by the installer's marker; a portable, unpackaged or unmarked copy is not", (t) => {
  const dir = machine(t);
  const resourcesPath = path.join(dir, "Programs", "storytree-0.3", "resources");
  mkdirSync(resourcesPath, { recursive: true });
  const app: RunningApp = { packaged: true, resourcesPath };
  const none = { installed: false, markerFile: undefined };

  assert.deepEqual(installation(app), none, "no marker");
  writeFileSync(path.join(resourcesPath, "storytree-installed"), "nsis-stable");
  assert.deepEqual(installation(app), { installed: true, markerFile: path.join(resourcesPath, "storytree-installed") });
  assert.deepEqual(installation({ ...app, packaged: false }), none, "a development run is never installed");
  assert.deepEqual(installation({ ...app, portable: path.join(dir, "storytree.exe") }), none, "nor is a portable copy");
});

test("4.21 any copy of the app finds the installed one on this machine, in the Windows install folder", (t) => {
  const localAppData = machine(t);
  assert.equal(installedAppDir(localAppData), undefined, "nothing installed");
  const installed = path.join(localAppData, "Programs", "storytree-0.3");
  mkdirSync(path.join(installed, "resources"), { recursive: true });
  assert.equal(installedAppDir(localAppData), undefined, "a folder without the installer's marker is not the installed app");
  writeFileSync(path.join(installed, "resources", "storytree-installed"), "alpha");
  assert.equal(installedAppDir(localAppData), installed);
  assert.equal(installedAppDir(""), undefined, "with no local app data folder there is none");
});
