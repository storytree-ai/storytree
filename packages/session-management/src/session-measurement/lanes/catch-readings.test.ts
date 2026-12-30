import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { connect, type Library } from "@storytree/library";
import { removeTemp } from "@storytree/test-waits";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";

import { openActivityLog, type ActivityLog } from "../../activity/index.js";
import { MEASURES_FAMILIES } from "./verbs.js";

interface World {
  log: ActivityLog;
  library: Library;
  project: string;
  signUp: string;
  built: string;
}

async function withWorld(body: (world: World) => Promise<void>): Promise<void> {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    const library = await storytree.openProject(project);
    const signUp = (await library.addStory({ title: "Sign up" })).id;
    const emailForm = (await library.addCapability({ title: "Email form", story: signUp })).id;
    const arc = await workRecords(library).createArc({ title: "Sign-up", intent: "Ship sign-up", endState: "Visitors sign up" });
    const built = (await workRecords(library).addIncrement({ arc: arc.id, title: "Built", objective: "Built", body: "Built", capabilities: [emailForm] })).id;
    await workRecords(library).closeIncrement(built, { pr: "#5", disposition: "landed", date: "2026-11-10" });
    await body({ log, library, project, signUp, built });
  } finally {
    try {
      await log.close();
      await storytree.close();
    } finally {
      await dropTestProjects([project]);
    }
  }
}

test("20.6 · `storytree measures` and its --json show only the lane measures, with no catch-rate section, catch property or learning-loop wording", async (t) => {
  await withWorld(async (world) => {
    const family = MEASURES_FAMILIES.find((one) => one.name === "measures")!;
    const folder = mkdtempSync(path.join(tmpdir(), "measures-lanes-"));
    try {
      const context = { log: world.log, library: world.library, project: world.project, session: "me", folder, server: {} as never, placeFiles: async () => [] };
      const run = async (input: Record<string, unknown>) => (await family.bare!.act(input as never, context as never, {} as never)).text;
      const window = { from: "2026-11-01", to: new Date().toISOString().slice(0, 10) };

      await t.test("20.6 · plain text keeps the lane measures and omits the catch section and learning loop", async () => {
        const text = await run({ ...window, json: false });
        assert.match(text, /Per story[^]*Sign up \[[^\]]+\]: 1 lane/, "the lane measures are still printed");
        assert.doesNotMatch(text, /catch rate|learning loop/i, text);
      });

      await t.test("20.6 · --json keeps the lane report and has no catch property or learning-loop wording", async () => {
        const report = JSON.parse(await run({ ...window, json: true })) as { window: unknown; rows: { increment: string }[] };
        assert.deepEqual(Object.keys(report).sort(), ["backOffs", "capabilities", "prediction", "rows", "stories", "window"]);
        assert.deepEqual(report.window, window);
        assert.deepEqual(report.rows.map((row) => row.increment), [world.built]);
        assert.equal(Object.hasOwn(report, "catch"), false, "no catch property");
        assert.doesNotMatch(JSON.stringify(report), /learning loop/i);
      });
    } finally {
      await removeTemp(folder);
    }
  });
});
