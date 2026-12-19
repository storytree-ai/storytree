import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import * as srcIndex from "../index.js";
import * as doorIndex from "./index.js";
import * as surfaces from "./surfaces.js";
import * as view from "./view.js";

const MODULES: Readonly<Record<string, Record<string, unknown>>> = {
  "./src/door/index.ts": doorIndex,
  "./src/door/view.ts": view,
  "./src/door/surfaces.ts": surfaces,
};

interface Manifest {
  exports: Record<string, string>;
  storytree: Record<string, { from: string; export: string; order?: number }[]>;
}

const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as Manifest;
const codeExports = Object.entries(manifest.exports).filter(([, file]) => !file.endsWith(".css"));

const NAMES: Readonly<Record<string, readonly string[]>> = {
  ".": ["sessionRoster", "sessionRows"],
  "./view": ["mountSessionsList"],
  "./surfaces": ["sessionsSurfaces"],
};

test("1.1 · every code export and every storytree manifest entry of the sessions list's package.json points into ./src/door/, and each door file exports the names the desktop uses", () => {
  assert.deepEqual(Object.keys(manifest.exports).sort(), [".", "./surfaces", "./view", "./view/sessions-list.css"], "the package hands out exactly these entries");
  assert.deepEqual(codeExports.map(([name]) => name).sort(), Object.keys(NAMES).sort(), "its code entries besides its css file");
  const outside = codeExports.filter(([, file]) => !file.startsWith("./src/door/")).map(([name, file]) => `${name} -> ${file}`);
  assert.deepEqual(outside, [], "every code export lives in the door folder");

  assert.deepEqual(manifest.storytree, { surfaces: [{ from: "./surfaces", export: "sessionsSurfaces", order: 1.5 }] }, "the manifest names only the sessions surface, between the forest's and the arc surface's");
  for (const { from, export: name } of Object.values(manifest.storytree).flat()) {
    const file = manifest.exports[from];
    assert.ok(file?.startsWith("./src/door/"), `${from} is exported from ./src/door/, not ${file}`);
    const loaded = MODULES[file ?? ""];
    assert.ok(loaded !== undefined, `${from} -> ${file} is a door file this test imports`);
    assert.ok(loaded[name] !== undefined, `${from} exports ${name}`);
  }

  for (const name of NAMES["."] ?? []) assert.equal((srcIndex as Record<string, unknown>)[name], (doorIndex as Record<string, unknown>)[name], `src/index.ts re-exports the door's ${name}`);
  for (const [entry, file] of codeExports) {
    assert.ok(existsSync(new URL(`../../${file}`, import.meta.url)), `${entry} -> ${file} exists`);
    const loaded = MODULES[file];
    assert.ok(loaded !== undefined, `${entry} -> ${file} is a door file this test imports`);
    for (const name of NAMES[entry] ?? []) assert.ok(loaded[name] !== undefined, `${entry} exports ${name}`);
  }
});
