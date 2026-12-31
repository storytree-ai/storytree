import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { mount, pluginExport, pluginServices, standIn } from "@storytree/plugin-loader";
import { setFactory, setPartOff } from "@storytree/project-and-caller";
import { removeTemp } from "@storytree/test-waits";

import { poolPolicyKinds as BASE_POOL_KINDS } from "@storytree/agent-pool/kinds";
import { POOL_FAMILIES as BASE_POOL_FAMILIES, poolGuidance as BASE_POOL_GUIDANCE } from "@storytree/agent-pool/verbs";

import { agentRunnerEntry } from "./interface.mjs";
import { POOL_FAMILIES, poolGuidance, poolPolicyKinds } from "./policy-verbs.mjs";
import { FACTORY } from "./pool-config.mjs";

const PLUGIN = "micks-agent-runner";
const own = (file) => fileURLToPath(new URL(file, import.meta.url));

test("23.1 · storytree loads Mick's agent runner in agent-pool's place: the base's two services under their names beside its own project-ci, and its ./launch and ./runner as the interface's entries (ADR-1216 D4)", (t) => {
  const manifest = JSON.parse(readFileSync(own("../package.json"), "utf8")).storytree;
  assert.equal(manifest.for, "agent-pool");

  const services = pluginServices(FACTORY, PLUGIN);
  assert.deepEqual(services.map(({ name, run }) => ({ name, run })), [{ name: "dispatcher", run: "always" }, { name: "watcher", run: "always" }, { name: "project-ci", run: { every: "5m" } }]);
  assert.ok(services.every((service) => typeof service.start === "function"));

  assert.deepEqual(manifest.declares, ["./launch", "./runner"]);
  assert.equal(pluginExport(FACTORY, PLUGIN, "./launch"), own("./launch.mjs"));
  assert.equal(pluginExport(FACTORY, PLUGIN, "./runner"), own("./runner.mjs"));
  const home = realpathSync(mkdtempSync(join(tmpdir(), "micks-agent-runner-")));
  t.after(() => removeTemp(home));
  setFactory(FACTORY, home);
  setPartOff("agent-pool", true, home, PLUGIN);
  assert.equal(agentRunnerEntry("./runner", home), own("./runner.mjs"));
  assert.equal(agentRunnerEntry("./launch", home), own("./launch.mjs"));
});

test("28.3 · with agent-pool switched off, the stand-in mounts the base pool show, set, seed and compile verbs and the pool guidance through its own policy-verbs export", () => {
  const callableStructure = (value) => {
    if (typeof value === "function") return "function";
    if (Array.isArray(value)) return value.map(callableStructure);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, callableStructure(item)]));
    return value;
  };
  assert.equal(POOL_FAMILIES, BASE_POOL_FAMILIES);
  assert.equal(poolGuidance, BASE_POOL_GUIDANCE);
  assert.equal(poolPolicyKinds, BASE_POOL_KINDS);
  const settings = { folder: FACTORY, plugins: { "agent-pool": PLUGIN } };
  const builtIn = { parts: [], owners: [], graph: { "agent-pool": [] } };
  const verbs = mount(standIn(builtIn, "verbs", settings), ["agent-pool"]);
  assert.equal(verbs.off[0]?.failed, undefined, JSON.stringify(verbs.off));
  assert.deepEqual(callableStructure(verbs.mounted), callableStructure(BASE_POOL_FAMILIES));
  assert.deepEqual(verbs.mounted.flatMap((family) => family.verbs.map((verb) => verb.command.name)), ["show", "set", "seed", "compile"]);

  const guidance = mount(standIn(builtIn, "guidance", settings), ["agent-pool"]);
  assert.equal(guidance.off[0]?.failed, undefined, JSON.stringify(guidance.off));
  assert.deepEqual(guidance.mounted, BASE_POOL_GUIDANCE);
  assert.match(guidance.mounted.join("\n"), /show_pool_policy.*set_pool_policy/);
});
