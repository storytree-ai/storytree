import { existsSync, readFileSync } from "node:fs";
import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { waitUntil } from "@storytree/test-waits";

import { main } from "../launch.mjs";
import { runLane } from "../runner.mjs";
import { poolWork, quietCloud } from "./leaving-box.mjs";
import { leaseOpener, newKey } from "./leases.mjs";
import { ROOMY } from "./readings.mjs";

export const SCRIPT = fileURLToPath(import.meta.url);

async function dispatch() {
  const { home, lanesDir, cwd, env, commands } = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const here = (name) => join(home, name);
  let tail = Promise.resolve();
  const held = new Map([["increment_one", "increment"], ["capability_one", "capability"]]);

  const storytree = async (args) => {
    if (args[0] === "noticeboard") return [...held].map(([id, kind]) => `  - ${kind} ${id}  storytree session-leaving (live), since then: A title\n`).join("");
    if (args[0] === "workspace" && args[1] === "release") {
      await writeFile(here("releasing"), "");
      await waitUntil(() => existsSync(here("go")), 30_000, "the test to let the release go");
      held.delete(args[2]);
      await appendFile(here("released"), `${args[2]} from ${args[4]}\n`);
    }
    return "";
  };

  process.exit(await main(["pool"], {
    home, env: {}, lanesDir, leases: leaseOpener({ after: () => {} }), slotKey: newKey(), machine: "test-machine", codeRepo: cwd, repo: cwd, laneRepo: undefined, addDirs: [], briefPaths: undefined, machineOnly: false,
    projects: () => [{ name: "storytree" }], maxLanes: async () => 1, count: async () => 0, lanes: async () => [],
    lock: (fn) => { const run = tail.then(fn); tail = run.catch(() => {}); return run; }, prepare: async () => {}, policy: async () => {}, pace: async () => undefined, codeVersion: async () => undefined,
    cloud: quietCloud, testLine: async () => undefined, looked: async () => {}, reading: async () => ROOMY, laneContext: async () => undefined,
    survey: async () => poolWork(existsSync(here("signalled")) ? ["increment_one", "increment_two"] : ["increment_one"]),
    rules: async () => "Pool rules.\n",
    sleep: (ms, options) => wait(ms === 180_000 ? ms : 10, undefined, options),
    runLane: (given) => runLane({ ...given, home, env, commands, heads: async () => ({}), failed: async () => [], exited: async () => {}, storytree,
      recordRateLimit: async () => {}, pulls: async () => [], git: async () => "", handover: async () => {} }),
  }));
}

if (process.argv[1] === SCRIPT) await dispatch();
