import assert from "node:assert/strict";
import { test } from "node:test";

import { sessionColour } from "./readings.js";

test("4.67 no session wears red, the alarm colour where red means failing: every hue stays clear of 320° to 30°", () => {
  for (let n = 0; n < 2000; n++) {
    const hue = Number(/^hsl\((\d+),/u.exec(sessionColour(`session-${n}`))![1]);
    assert.ok(hue >= 170 && hue < 320, `session-${n} wears hue ${hue}`);
  }
});
