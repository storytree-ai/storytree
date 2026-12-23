import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { setFactory, setPartOff } from "@storytree/project-and-caller";
import { removeTemp } from "@storytree/test-waits";

import { agentRunnerEntry } from "./interface.mjs";

function home(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agent-runner-interface-")));
  t.after(() => removeTemp(dir));
  return dir;
}

test("3.34 · a dependent reaches the lane runner, the ready pool and the watcher's reading of a red through the agent runner's declared interface: the base's own while the part is on, the stand-in's while it is off, and nothing with no stand-in", (t) => {
  const at = home(t);
  assert.equal(agentRunnerEntry("./runner", at), fileURLToPath(new URL("./runner.mjs", import.meta.url)));
  assert.equal(agentRunnerEntry("./launch", at), fileURLToPath(new URL("./launch.mjs", import.meta.url)));
  assert.equal(agentRunnerEntry("./watch", at), fileURLToPath(new URL("./watch.mjs", import.meta.url)));
  assert.throws(() => agentRunnerEntry("./feed", at), /declares no "\.\/feed" in its interface; it declares \.\/health, \.\/launch, \.\/runner, \.\/watch/);

  const factory = join(at, "factory");
  const plugin = join(factory, "plugins", "my-runner");
  mkdirSync(join(plugin, "src"), { recursive: true });
  writeFileSync(join(plugin, "package.json"), JSON.stringify({ name: "my-runner", exports: { "./runner": "./src/runner.mjs", "./launch": "./src/launch.mjs", "./watch": "./src/watch.mjs" }, storytree: { interface: 1, for: "agent-pool" } }));
  setFactory(factory, at);
  setPartOff("agent-pool", true, at, "my-runner");
  assert.equal(agentRunnerEntry("./runner", at), join(plugin, "src", "runner.mjs"));
  assert.equal(agentRunnerEntry("./launch", at), join(plugin, "src", "launch.mjs"));
  assert.equal(agentRunnerEntry("./watch", at), join(plugin, "src", "watch.mjs"));

  setPartOff("agent-pool", false, at);
  assert.equal(agentRunnerEntry("./runner", at), fileURLToPath(new URL("./runner.mjs", import.meta.url)), "switched back on, the base's again");
  setPartOff("agent-pool", true, at);
  assert.throws(() => agentRunnerEntry("./runner", at), /agent-pool is switched off on this computer and no factory plugin stands in for it/);
});

test("plugin-loader 5.30 · the agent runner's stand-in is found in the running checkout's own factory folder before this computer's", (t) => {
  const at = home(t);
  const checkout = join(at, "checkout");
  const inside = join(checkout, "packages", "agent-pool", "src");
  mkdirSync(inside, { recursive: true });
  writeFileSync(join(checkout, "package.json"), JSON.stringify({ name: "storytree" }));
  const holds = (factory) => {
    const plugin = join(factory, "plugins", "my-runner");
    mkdirSync(plugin, { recursive: true });
    writeFileSync(join(plugin, "package.json"), JSON.stringify({ name: "my-runner", exports: { "./runner": "./runner.mjs" }, storytree: { interface: 1, for: "agent-pool" } }));
    return join(plugin, "runner.mjs");
  };
  const computers = join(at, "factory");
  const theirs = holds(computers);
  const own = holds(join(checkout, "factory"));
  setFactory(computers, at);
  setPartOff("agent-pool", true, at, "my-runner");
  assert.equal(agentRunnerEntry("./runner", at, inside), own);

  rmSync(join(checkout, "factory", "plugins", "my-runner"), { recursive: true });
  assert.equal(agentRunnerEntry("./runner", at, inside), theirs, "a plugin the checkout no longer holds loads from this computer's");
});
