import assert from "node:assert/strict";
import { test } from "node:test";

import { withTempDir } from "@storytree/project-and-caller/testing/folders";

import { claudeCode, withAgent } from "../testing/agent.js";

test("3.16 the tools an agent session lists include the declared switch_factory, with a folder input", async () => {
  await withTempDir(async (folder) => {
    await withAgent(folder, claudeCode("switch-factory-reader", { setup: { storytreeHome: folder } }), async (agent) => {
      const served = await agent.tools();
      assert.ok(served.includes("switch_factory"), `switch_factory is served; got ${served.join(", ")}`);
      const schema = (await agent.inputSchema("switch_factory")) as { properties?: Record<string, unknown> };
      assert.ok(schema.properties !== undefined && "folder" in schema.properties, "it takes the folder to switch to");
    });
  });
});
