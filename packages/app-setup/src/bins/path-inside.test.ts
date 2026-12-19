import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import { isInside } from "./path-inside.js";

test("6.2/6.22/18.1/2.5 a path is inside a folder when it is the folder itself or lies beneath it, and a sibling whose name starts with the folder's, or a path that climbs out of it, is not", () => {
  assert.equal(isInside("/work/a", "/work/a", "linux"), true);
  assert.equal(isInside("/work/a/", "/work/a", "linux"), true);
  assert.equal(isInside("/work/a/b/c", "/work/a", "linux"), true);
  assert.equal(isInside("/work/a/b/../c", "/work/a", "linux"), true);
  assert.equal(isInside("/work/ab", "/work/a", "linux"), false);
  assert.equal(isInside("/work", "/work/a", "linux"), false);
  assert.equal(isInside("/work/a/../b", "/work/a", "linux"), false);
  assert.equal(isInside("/elsewhere", "/work/a", "linux"), false);
});

test("6.2/6.22/18.1/2.5 paths are resolved before they are compared: a relative path is taken from the working folder", () => {
  assert.equal(isInside(path.join("sub", "x"), "."), true);
  assert.equal(isInside(path.join(process.cwd(), "sub", "x"), "sub"), true);
  assert.equal(isInside(path.join("sub", "..", "..", "x"), "."), false);
});

test("6.2/6.22/18.1/2.5 case is folded on Windows only: C:\\Data\\Me\\bin is inside c:\\data\\me on win32, and /Work/A/x is not inside /work/a on Linux or macOS", () => {
  assert.equal(isInside("C:\\Data\\Me\\bin", "c:\\data\\me", "win32"), true);
  assert.equal(isInside("c:/data/me/BIN/x", "C:\\Data\\Me", "win32"), true);
  assert.equal(isInside("C:\\DATA\\ME", "c:\\data\\me\\", "win32"), true);
  assert.equal(isInside("/Work/A/x", "/work/a", "linux"), false);
  assert.equal(isInside("/Work/A/x", "/work/a", "darwin"), false);
  assert.equal(isInside("/work/a/X", "/work/a", "linux"), true);
});

test("6.2/6.22/18.1/2.5 on Windows a path on another drive, a sibling sharing the folder's prefix and a path climbing out of the folder are not inside it", () => {
  assert.equal(isInside("D:\\Data\\Me\\bin", "C:\\Data\\Me", "win32"), false);
  assert.equal(isInside("C:\\Data\\Mebin", "C:\\Data\\Me", "win32"), false);
  assert.equal(isInside("C:\\Data\\Me\\..\\Other", "C:\\Data\\Me", "win32"), false);
});
