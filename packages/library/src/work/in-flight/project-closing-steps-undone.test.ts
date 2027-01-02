import assert from "node:assert/strict";
import { test } from "node:test";

import { useStoryKinds, type ClosingStep } from "../../index.js";
import { handedClosingSteps } from "./closing-steps.js";

test("1.46 · useStoryKinds returns an undo that takes back exactly the closing steps that call handed, while steps handed earlier stay registered", () => {
  const before = handedClosingSteps();
  const first: ClosingStep = { step: "increment closed", remedies: "principle" };
  const second: ClosingStep = { step: "increment closed", remedies: "story" };
  const undoFirst = useStoryKinds([first]);
  try {
    const undoSecond = useStoryKinds([second]);
    try {
      assert.deepEqual(handedClosingSteps(), [...before, first, second]);
    } finally {
      undoSecond();
    }
    assert.deepEqual(handedClosingSteps(), [...before, first], "the second call's step is gone and the earlier one remains");
  } finally {
    undoFirst();
  }
  assert.deepEqual(handedClosingSteps(), before, "the first call's step is gone too, with the steps before both restored");
});
