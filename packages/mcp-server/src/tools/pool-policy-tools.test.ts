// Capability 6 · Tool server (the MCP server)
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { connect, useStoryKinds } from "@storytree/library";
import { forgetTrunk } from "@storytree/project-and-caller";
import { approveCheckout, testServerDataDir, testServerUrl } from "@storytree/project-and-caller/testing/pg";
import { withTempDir, writeMarker } from "@storytree/project-and-caller/testing/folders";
import { removeTemp } from "@storytree/test-waits";

import { claudeCode, withAgent } from "../testing/agent.js";

interface PolicyFields {
  machine: string;
  cloud: { cap: number; trigger: string };
  change: { by: string; fields: string[]; said: string; at: string };
}

async function clearOwnProject(): Promise<void> {
  const storytree = await connect({ url: testServerUrl() });
  try {
    await forgetTrunk(storytree, { project: "storytree" }, path.dirname(path.resolve(testServerDataDir())));
    if ((await storytree.listProjects()).includes("storytree")) await storytree.dropProject("storytree");
  } finally {
    await storytree.close();
  }
}

test("agent-runner 3.52 · set_pool_policy saves the change {by, fields, said, at} with the calling session as who set it, refuses a field outside the policy, and show_pool_policy prints it back with his words", async (t) => {
  const { default: storyKinds } = await import("#parts/storyKinds");
  t.after(useStoryKinds(storyKinds.parts));
  const machines = mkdtempSync(path.join(tmpdir(), "pool-tools-"));
  t.after(() => removeTemp(machines));
  const file = path.join(machines, "agent-pool.json");
  const machine = `mint-${randomBytes(4).toString("hex")}`;
  writeFileSync(file, `${JSON.stringify({ machine, checkout: "/box/checkout", cloud: { enabled: true, cap: 2, trigger: "night" } }, null, 2)}\n`);
  const before = process.env.AGENT_POOL_CONFIG;
  process.env.AGENT_POOL_CONFIG = file;
  t.after(() => {
    if (before === undefined) delete process.env.AGENT_POOL_CONFIG;
    else process.env.AGENT_POOL_CONFIG = before;
  });
  await clearOwnProject();
  t.after(clearOwnProject);
  await withTempDir(async (dir) => {
    const folder = path.join(dir, "site");
    mkdirSync(folder);
    writeMarker(folder, `${JSON.stringify({ project: "storytree" })}\n`);
    await approveCheckout(folder, "storytree");
    const founding = await connect({ url: testServerUrl() });
    try {
      await founding.openProject("storytree");
    } finally {
      await founding.close();
    }
    await withAgent(folder, claudeCode("pool-caller"), async (agent) => {
      const served = await agent.tools();
      assert.ok(served.includes("show_pool_policy") && served.includes("set_pool_policy"), "both pool tools are served");
      assert.ok(!served.includes("seed_pool_policy") && !served.includes("compile_pool_policy"), "seed and compile stay at the command line");

      const storytree = await connect({ url: testServerUrl() });
      try {
        const library = await storytree.openProject("storytree");
        await library.createStoryRecord("pool-policy" as never, { machine, cloud: { enabled: true, cap: 2, trigger: "night" }, change: { by: "owner:mick", fields: ["cloud"], said: "first record", at: "2026-12-01T00:00:00.000Z" } } as never);
      const kept = async () => ((await library.list("pool-policy" as never)) as unknown as { fields: PolicyFields }[]).find((record) => record.fields.machine === machine)!.fields;

        const set = await agent.call("set_pool_policy", { "<fields>": { "cloud.cap": "4" }, said: "more cloud lanes" });
        assert.equal(set.isError, false, set.text);
        assert.match(set.text, new RegExp(`^Changed cloud\\.cap in the pool policy for ${machine}\\.`));
        const fields = await kept();
        assert.equal(fields.cloud.cap, 4);
        assert.equal(fields.cloud.trigger, "night");
        assert.deepEqual([fields.change.by, fields.change.fields, fields.change.said], ["session:pool-caller", ["cloud.cap"], "more cloud lanes"]);
        assert.ok(new Date(fields.change.at).getTime() > Date.parse("2026-12-01T00:00:00.000Z"), "the change is stamped when it was made");

        const outside = await agent.call("set_pool_policy", { "<fields>": { checkout: "/elsewhere" }, said: "not mine to set" });
        assert.equal(outside.isError, true, "a field outside the policy is refused");
        assert.match(outside.text, /checkout is outside the pool policy/);
        assert.equal((await kept()).cloud.cap, 4, "the refused set left the record as it was");

        const shown = await agent.call("show_pool_policy", {});
        assert.equal(shown.isError, false, shown.text);
        assert.match(shown.text, new RegExp(`pool policy for ${machine}`));
        assert.match(shown.text, /"cap": 4/);
        assert.match(shown.text, /owner:mick: first record \(cloud\)/);
        assert.match(shown.text, /session:pool-caller: more cloud lanes \(cloud\.cap\)/);
        assert.ok(shown.text.indexOf("first record") < shown.text.indexOf("more cloud lanes"), "oldest first");
      } finally {
        await storytree.close();
      }
    });
  });
});
