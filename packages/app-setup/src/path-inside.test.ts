import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import { isInside } from "./path-inside.js";

test("6.2/12.3/18.1/2.5 a path is inside a folder when it is the folder itself or lies beneath it, and a sibling whose name starts with the folder's, or a path that climbs out of it, is not", () => {
  assert.equal(isInside("/home/a", "/home/a", "linux"), true);
  assert.equal(isInside("/home/a/", "/home/a", "linux"), true);
  assert.equal(isInside("/home/a/b/c", "/home/a", "linux"), true);
  assert.equal(isInside("/home/a/b/../c", "/home/a", "linux"), true);
  assert.equal(isInside("/home/ab", "/home/a", "linux"), false);
  assert.equal(isInside("/home", "/home/a", "linux"), false);
  assert.equal(isInside("/home/a/../b", "/home/a", "linux"), false);
  assert.equal(isInside("/elsewhere", "/home/a", "linux"), false);
});

test("6.2/12.3/18.1/2.5 paths are resolved before they are compared: a relative path is taken from the working folder", () => {
  assert.equal(isInside(path.join("sub", "x"), "."), true);
  assert.equal(isInside(path.join(process.cwd(), "sub", "x"), "sub"), true);
  assert.equal(isInside(path.join("sub", "..", "..", "x"), "."), false);
});

test("6.2/12.3/18.1/2.5 case is folded on Windows only: C:\\Users\\Me\\bin is inside c:\\users\\me on win32, and /Home/A/x is not inside /home/a on Linux or macOS", () => {
  assert.equal(isInside("C:\\Users\\Me\\bin", "c:\\users\\me", "win32"), true);
  assert.equal(isInside("c:/users/me/BIN/x", "C:\\Users\\Me", "win32"), true);
  assert.equal(isInside("C:\\USERS\\ME", "c:\\users\\me\\", "win32"), true);
  assert.equal(isInside("/Home/A/x", "/home/a", "linux"), false);
  assert.equal(isInside("/Home/A/x", "/home/a", "darwin"), false);
  assert.equal(isInside("/home/a/X", "/home/a", "linux"), true);
});

test("6.2/12.3/18.1/2.5 on Windows a path on another drive, a sibling sharing the folder's prefix and a path climbing out of the folder are not inside it", () => {
  assert.equal(isInside("D:\\Users\\Me\\bin", "C:\\Users\\Me", "win32"), false);
  assert.equal(isInside("C:\\Users\\Mebin", "C:\\Users\\Me", "win32"), false);
  assert.equal(isInside("C:\\Users\\Me\\..\\Other", "C:\\Users\\Me", "win32"), false);
});
