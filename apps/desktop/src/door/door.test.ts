import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { mainBuild, preloadBuild } from "../main/bundles.js";
import { pageBuild } from "../renderer/page-build.js";

const desktop = path.resolve(import.meta.dirname, "../..");
const door = path.join(desktop, "src", "door");

test("11.1 · the desktop's main, preload and page programs sit in src/door/ and are the entry points the main, preload and page bundles are built from", () => {
  const dist = path.join(desktop, "dist");
  const main = mainBuild(dist, desktop, null);
  assert.deepEqual(main, { ...main, entryPoints: [fileURLToPath(new URL("./main.ts", import.meta.url))] });
  const preload = preloadBuild(dist, desktop);
  assert.deepEqual(preload, { ...preload, entryPoints: [fileURLToPath(new URL("./preload.ts", import.meta.url))] });
  const page = pageBuild(dist, desktop);
  assert.deepEqual(page, { ...page, entryPoints: [fileURLToPath(new URL("./page.ts", import.meta.url))] });
  assert.equal(page.outfile, path.join(dist, "renderer.js"), "the page bundle keeps its output file name");
  for (const program of ["main.ts", "preload.ts", "page.ts"]) assert.ok(existsSync(path.join(door, program)), `${program} is in src/door/`);
  for (const old of ["main/main.ts", "preload/preload.ts", "renderer/renderer.ts"]) assert.ok(!existsSync(path.join(desktop, "src", old)), `${old} has moved into src/door/`);
});
