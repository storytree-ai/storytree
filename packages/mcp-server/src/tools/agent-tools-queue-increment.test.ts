import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeCode, idOf, withAgent } from "../testing/agent.js";
import { planned, withProject } from "../testing/tool-world.js";

test("10.77 · queue_increment writes an increment that reads back with its title and answers Queued", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const queued = await agent.call("queue_increment", { arc, title: "Welcome email", objective: "Send one", body: "After sign-up" });
      assert.equal(queued.isError, false, queued.text);
      assert.match(queued.text, /^Queued /);
      const stored = await library.get(idOf(queued));
      assert.equal(stored?.type, "increment");
      assert.equal((stored?.fields as { title?: string }).title, "Welcome email");
    });
  });
});

test("10.77 · park_increment, the old name, still writes an increment that reads back with its title, and its answer names queue_increment", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const parked = await agent.call("park_increment", { arc, title: "Welcome email", objective: "Send one", body: "After sign-up" });
      assert.equal(parked.isError, false, parked.text);
      assert.ok(parked.text.includes("queue_increment"), parked.text);
      const stored = await library.get(idOf(parked));
      assert.equal(stored?.type, "increment");
      assert.equal((stored?.fields as { title?: string }).title, "Welcome email");
    });
  });
});
