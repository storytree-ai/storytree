import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import pg from "pg";
import { connect } from "@storytree/library";
import { forgetTrunk } from "@storytree/project-and-caller";
import { claudeCode, idOf, withAgent } from "../testing/agent.js";
import { withTempDir, writeMarker } from "@storytree/project-and-caller/testing/folders";
import { approveCheckout, projectDatabase, testServerDataDir, testServerUrl } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";
import { planned, withProject } from "../testing/tool-world.js";

test("10.74 · park_increment through storytree's own isolated project refuses omitted and empty open predictions with a message naming capabilities, none_needed and --none-needed, while a listed prediction, explicit none and born-closed recording are accepted", async (t) => {
  await clearStorytreeFixture();
  t.after(clearStorytreeFixture);
  await withTempDir(async (dir) => {
    const folder = path.join(dir, "site");
    mkdirSync(folder);
    writeMarker(folder, `${JSON.stringify({ project: "storytree" })}\n`);
    await approveCheckout(folder, "storytree");
    let arc = "";
    let capability = "";
    const founding = await connect({ url: testServerUrl() });
    try {
      const library = await founding.openProject("storytree");
      arc = (await workRecords(library).createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors join" })).id;
      const story = await library.addStory({ title: "Sign up" });
      capability = (await library.addCapability({ story: story.id, title: "Email form" })).id;
    } finally {
      await founding.close();
    }
    await withAgent(folder, claudeCode("prediction-caller"), async (agent) => {
      const base = { arc, title: "Study", objective: "Study", body: "Read the records" };
      for (const capabilities of [undefined, []]) {
        const refused = await agent.call("park_increment", { ...base, ...(capabilities === undefined ? {} : { capabilities }) });
        assert.equal(refused.isError, true, refused.text);
        for (const named of ["capabilities", "none_needed", "--none-needed"]) assert.ok(refused.text.includes(named), refused.text);
      }
      const listed = await agent.call("park_increment", { ...base, title: "Listed", capabilities: [capability] });
      assert.equal(listed.isError, false, listed.text);
      const explicit = await agent.call("park_increment", { ...base, none_needed: "Library research only" });
      assert.equal(explicit.isError, false, explicit.text);
      const bornClosed = await agent.call("park_increment", { ...base, title: "Born closed", outcome: { note: "Recorded after the fact", disposition: "landed" } });
      assert.equal(bornClosed.isError, false, bornClosed.text);
    });
  });
});

test("10.75 · park_increment accepts none_needed and edit_plan accepts the same field, storing and replacing the increment's camel-case noneNeeded reason through the MCP front doors", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const parked = await agent.call("park_increment", { arc, title: "Library study", objective: "Study", body: "Read the records", none_needed: "Library research only" });
      assert.equal(parked.isError, false, parked.text);
      const id = idOf(parked);
      const reasonOf = async () => ((await library.get(id))?.fields as { noneNeeded?: string }).noneNeeded;
      assert.equal(await reasonOf(), "Library research only");

      const edited = await agent.call("edit_plan", { id, none_needed: "Only a decision record changes" });
      assert.equal(edited.isError, false, edited.text);
      assert.equal(await reasonOf(), "Only a decision record changes");
    });
  });
});

test("10.75 · edit_plan with none_needed \"none\" clears an increment's existing noneNeeded reason through the MCP front door", async () => {
  await withProject(async ({ folder, project, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const work = await workRecords(library).addIncrement({ arc, title: "Library study", objective: "Study", body: "Read the records" });
      const url = new URL(testServerUrl());
      url.pathname = `/${projectDatabase(project)}`;
      const client = new pg.Client({ connectionString: url.href });
      client.on("error", () => undefined);
      await client.connect();
      try {
        await client.query("UPDATE record SET fields = fields || $2::jsonb WHERE id = $1", [work.id, JSON.stringify({ noneNeeded: "Library research only" })]);
      } finally {
        await client.end();
      }
      const reasonOf = async () => ((await library.get(work.id))?.fields as { noneNeeded?: string }).noneNeeded;
      assert.equal(await reasonOf(), "Library research only");

      const cleared = await agent.call("edit_plan", { id: work.id, none_needed: "none" });

      assert.equal(cleared.isError, false, cleared.text);
      assert.equal(await reasonOf(), undefined);
    });
  });
});

async function clearStorytreeFixture(): Promise<void> {
  const storytree = await connect({ url: testServerUrl() });
  try {
    await forgetTrunk(storytree, { project: "storytree" }, path.dirname(path.resolve(testServerDataDir())));
    if ((await storytree.listProjects()).includes("storytree")) await storytree.dropProject("storytree");
  } finally {
    await storytree.close();
  }
}
