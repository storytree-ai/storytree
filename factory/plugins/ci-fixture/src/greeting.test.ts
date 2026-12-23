import assert from "node:assert/strict";
import { test } from "node:test";

import { greeting } from "./greeting.js";

test("1.1 · greeting(name) returns Hello, followed by the name", () => {
  assert.equal(greeting("storytree"), "Hello, storytree");
  assert.equal(greeting("the map"), "Hello, the map");
});
