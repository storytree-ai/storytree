import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { fromFolder } from "./from-folder.mjs";

function repo(t) {
  const root = mkdtempSync(path.join(tmpdir(), "from-folder-"));
  t.after(() => removeTemp(root));
  const pkg = path.join(root, "packages", "alpha");
  mkdirSync(path.join(pkg, "src", "deep"), { recursive: true });
  writeFileSync(path.join(pkg, "src", "a.test.ts"), "");
  writeFileSync(path.join(pkg, "src", "deep", "b.test.ts"), "");
  writeFileSync(path.join(pkg, "--scope"), "");
  return { root, pkg };
}

test("13.9 · typed in a package folder, an argument naming a file there becomes its path from the root", (t) => {
  const { root, pkg } = repo(t);
  assert.deepEqual(fromFolder(["src/a.test.ts"], { root, cwd: pkg }), ["packages/alpha/src/a.test.ts"]);
});

test("13.9 · typed in a package folder, an argument naming a folder there becomes its path from the root", (t) => {
  const { root, pkg } = repo(t);
  assert.deepEqual(fromFolder(["src"], { root, cwd: pkg }), ["packages/alpha/src"]);
});

test("13.9 · typed in a folder below the package's, an argument is resolved against that folder", (t) => {
  const { root, pkg } = repo(t);
  assert.deepEqual(fromFolder(["b.test.ts"], { root, cwd: path.join(pkg, "src", "deep") }), ["packages/alpha/src/deep/b.test.ts"]);
});

test("13.9 · each argument is judged on its own: files are rewritten, flags and unknown words keep their place", (t) => {
  const { root, pkg } = repo(t);
  assert.deepEqual(
    fromFolder(["src/a.test.ts", "--scope", "--only=forest", "nothing-here", "src/deep/b.test.ts"], { root, cwd: pkg }),
    ["packages/alpha/src/a.test.ts", "--scope", "--only=forest", "nothing-here", "packages/alpha/src/deep/b.test.ts"],
  );
});

test("13.9 · an argument that is a flag passes unchanged even when a file of that name exists in the folder", (t) => {
  const { root, pkg } = repo(t);
  assert.deepEqual(fromFolder(["--scope"], { root, cwd: pkg }), ["--scope"]);
});

test("13.9 · an argument naming nothing in the folder passes unchanged, even when it names a file from the root", (t) => {
  const { root, pkg } = repo(t);
  const fromRoot = "packages/alpha/src/a.test.ts";
  assert.deepEqual(fromFolder([fromRoot], { root, cwd: pkg }), [fromRoot]);
});

test("13.9 · typed at the root, every argument passes unchanged", (t) => {
  const { root } = repo(t);
  assert.deepEqual(fromFolder(["packages", "packages/alpha/src/a.test.ts", "--scope"], { root, cwd: root }), ["packages", "packages/alpha/src/a.test.ts", "--scope"]);
});

test("13.9 · typed outside the repository, every argument passes unchanged", (t) => {
  const { root, pkg } = repo(t);
  const outside = mkdtempSync(path.join(tmpdir(), "from-folder-outside-"));
  t.after(() => removeTemp(outside));
  writeFileSync(path.join(outside, "x.test.ts"), "");
  assert.deepEqual(fromFolder(["x.test.ts"], { root: pkg, cwd: outside }), ["x.test.ts"]);
  assert.deepEqual(fromFolder(["x.test.ts"], { root, cwd: outside }), ["x.test.ts"]);
});

test("13.9 · it returns a new array and leaves the one it was given as it was", (t) => {
  const { root, pkg } = repo(t);
  const argv = ["src/a.test.ts"];
  const out = fromFolder(argv, { root, cwd: pkg });
  assert.notEqual(out, argv);
  assert.deepEqual(argv, ["src/a.test.ts"]);
});
