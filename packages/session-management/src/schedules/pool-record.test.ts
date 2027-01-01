import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { liveCloudLanes } from "./pool-record.js";

async function put(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value));
}

const ledger = (folder: string, states: readonly string[]) => put(path.join(folder, "pool-cloud.json"), { lanes: states.map((state) => ({ state })) });

test("18.8 · liveCloudLanes counts the live lanes of pool-cloud.json in the lanes folder the pool configuration names (`lanes`), in ~/.storytree/agent-pool.json or the file AGENT_POOL_CONFIG names, in ~/.storytree/agent-pool when that configuration names none, and in ~/storytree-lanes with no configuration file", async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), "pool-record-lanes-"));
  t.after(() => removeTemp(home));
  const names = ["AGENT_POOL_CONFIG", "LANES_DIR"] as const;
  const saved = names.map((name) => [name, process.env[name]] as const);
  t.after(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  for (const name of names) delete process.env[name];

  await ledger(path.join(home, "storytree-lanes"), ["live", "done"]);
  await ledger(path.join(home, "pool-named"), ["live", "live", "done"]);
  await ledger(path.join(home, "pool-elsewhere"), ["live", "done", "live", "live"]);
  await ledger(path.join(home, ".storytree", "agent-pool"), ["live", "live", "done", "live", "live"]);
  assert.equal(await liveCloudLanes(home), 1, "no pool configuration");

  const machine = path.join(home, ".storytree", "agent-pool.json");
  await put(machine, { machine: "box" });
  assert.equal(await liveCloudLanes(home), 4, "a configuration naming no `lanes`");

  await put(machine, { lanes: "~/pool-elsewhere" });
  assert.equal(await liveCloudLanes(home), 3, "~/.storytree/agent-pool.json names `lanes`");

  process.env.AGENT_POOL_CONFIG = path.join(home, "named.json");
  await put(process.env.AGENT_POOL_CONFIG, { lanes: path.join(home, "pool-named") });
  assert.equal(await liveCloudLanes(home), 2, "AGENT_POOL_CONFIG names the file");

  await put(process.env.AGENT_POOL_CONFIG, { machine: "box" });
  assert.equal(await liveCloudLanes(home), 4, "AGENT_POOL_CONFIG names a file naming no `lanes`");
});
