import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { mainBuild, preloadBuild } from "../main/bundles.js";
import { pageBuild } from "../renderer/page-build.js";

const desktop = path.resolve(import.meta.dirname, "../..");
const door = path.join(desktop, "src", "door");

test("11.1 · the desktop's main, preload and page programs sit in src/door/ and are the entry points the main, preload and page bundles are built from", () => {
  const dist = path.join(desktop, "dist");
  assert.deepEqual(mainBuild(dist, desktop, null).entryPoints, [path.join(door, "main.ts")]);
  assert.deepEqual(preloadBuild(dist, desktop).entryPoints, [path.join(door, "preload.ts")]);
  const page = pageBuild(dist, desktop);
  assert.deepEqual(page.entryPoints, [path.join(door, "page.ts")]);
  assert.equal(page.outfile, path.join(dist, "renderer.js"), "the page bundle keeps its output file name");
  for (const program of ["main.ts", "preload.ts", "page.ts"]) assert.ok(existsSync(path.join(door, program)), `${program} is in src/door/`);
  for (const old of ["main/main.ts", "preload/preload.ts", "renderer/renderer.ts"]) assert.ok(!existsSync(path.join(desktop, "src", old)), `${old} has moved into src/door/`);
});
