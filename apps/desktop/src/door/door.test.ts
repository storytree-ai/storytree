import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { mainBuild, preloadBuild } from "../main/bundles.js";
import { pageBuild } from "../renderer/page-build.js";

const desktop = path.resolve(import.meta.dirname, "../..");
const programs = {
  main: fileURLToPath(new URL("./main.ts", import.meta.url)),
  preload: fileURLToPath(new URL("./preload.ts", import.meta.url)),
  page: fileURLToPath(new URL("./page.ts", import.meta.url)),
};

test("11.1 · the desktop's main, preload and page programs sit in src/door/ and are the entry points the main, preload and page bundles are built from", () => {
  const dist = path.join(desktop, "dist");
  assert.deepEqual(mainBuild(dist, desktop, null).entryPoints, [programs.main]);
  assert.deepEqual(preloadBuild(dist, desktop).entryPoints, [programs.preload]);
  const page = pageBuild(dist, desktop);
  assert.deepEqual(page.entryPoints, [programs.page]);
  assert.equal(page.outfile, path.join(dist, "renderer.js"), "the page bundle keeps its output file name");
  for (const [name, file] of Object.entries(programs)) assert.ok(existsSync(file), `${name} program is in src/door/`);
  for (const old of ["main/main.ts", "preload/preload.ts", "renderer/renderer.ts"]) assert.ok(!existsSync(path.join(desktop, "src", old)), `${old} has moved into src/door/`);
});
