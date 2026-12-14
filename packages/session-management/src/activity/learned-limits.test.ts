import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { mock, test } from "node:test";

import { withTempDir } from "@storytree/project-and-caller/testing/folders";
import { LEARNED_FILE, limitOf, withinLimit, type Step } from "./learned-limits.js";

const STEP: Step = { name: "edit-gate", floorMs: 3_000, ceilingMs: 8_000 };

test("2.25 a guarded step that runs out of its limit answers late and is learned at that limit; one that answers in time is learned at its own time; a limit a test gives learns nothing", async () => {
  await withTempDir(async (dir) => {
    const home = path.join(dir, "home");
    const learned = () => (JSON.parse(readFileSync(path.join(home, LEARNED_FILE), "utf8")) as Record<string, number[]>)[STEP.name] ?? [];
    const limit = limitOf(home, STEP);
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const pending = withinLimit(STEP, limit, home, () => new Promise<string>(() => undefined));
      mock.timers.tick(limit);
      assert.deepEqual(await pending, { late: true });
    } finally {
      mock.timers.reset();
    }
    assert.deepEqual(learned(), [limit]);

    assert.deepEqual(await withinLimit(STEP, limit, home, async () => "refused"), { late: false, answer: "refused" });
    assert.equal(learned().length, 2);
    assert.ok(learned()[1]! < limit, "a quick answer is learned at its own time");
    await withinLimit(STEP, 60_000, undefined, async () => "refused");
    assert.equal(learned().length, 2, "a given limit learns nothing");
  });
});
