import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import * as poolRecord from "@storytree/session-management/schedules/pool-record";
import { removeTemp, waitUntil } from "@storytree/test-waits";

import { poolConfig } from "./pool-config.mjs";

const PROGRAM = { entryPoints: [new URL("./lanes-folder.mjs", import.meta.url)] };
const COMMAND = fileURLToPath(PROGRAM.entryPoints[0]);
const PLUGIN = fileURLToPath(new URL("..", import.meta.url));
const linuxOnly = process.platform !== "linux" && "platform:linux: the dispatch scripts run under the Mint box's bash, with flock and setsid";

function folder(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "lanes-folder-")));
  t.after(() => removeTemp(root));
  return root;
}

function configure(file, config) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(config));
}

function environment(home, extra = {}) {
  const env = { ...process.env };
  delete env.LANES_DIR;
  delete env.AGENT_POOL_CONFIG;
  return { ...env, HOME: home, USERPROFILE: home, ...extra };
}

async function storytreeReads(home, extra) {
  const names = ["HOME", "USERPROFILE", "LANES_DIR", "AGENT_POOL_CONFIG"];
  const saved = names.map((name) => [name, process.env[name]]);
  for (const name of names) delete process.env[name];
  Object.assign(process.env, { HOME: home, USERPROFILE: home }, extra);
  try {
    assert.equal(typeof poolRecord.poolLanes, "function", "pool-record exports poolLanes, storytree's reader of the lanes folder");
    return await poolRecord.poolLanes(home);
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("27.7 · `node src/lanes-folder.mjs` prints the lanes folder the pool configuration names, ~/.storytree/agent-pool for a configuration naming no `lanes` or an AGENT_POOL_CONFIG file that does not exist and ~/storytree-lanes on a machine with no configuration, and the runner's poolConfig and storytree's poolLanes give that same folder", async (t) => {
  const cases = [
    { name: "no pool configuration", want: (home) => path.join(home, "storytree-lanes") },
    { name: "AGENT_POOL_CONFIG names a file that does not exist", machine: { lanes: "~/pool-elsewhere" }, missing: "gone.json", want: (home) => path.join(home, ".storytree", "agent-pool") },
    { name: "~/.storytree/agent-pool.json names no `lanes`", machine: { sessions: 2 }, want: (home) => path.join(home, ".storytree", "agent-pool") },
    { name: "AGENT_POOL_CONFIG names a file naming no `lanes`", machine: { lanes: "~/pool-elsewhere" }, named: { sessions: 2 }, want: (home) => path.join(home, ".storytree", "agent-pool") },
    { name: "~/.storytree/agent-pool.json names `lanes`", machine: { lanes: "~/pool-elsewhere" }, want: (home) => path.join(home, "pool-elsewhere") },
    { name: "AGENT_POOL_CONFIG names a file", machine: { lanes: "~/pool-elsewhere" }, named: { lanes: "~/pool-named" }, want: (home) => path.join(home, "pool-named") },
    { name: "LANES_DIR is set", machine: { lanes: "~/pool-elsewhere" }, lanesDir: "pool-forced", want: (home) => path.join(home, "pool-forced") },
  ];
  for (const one of cases) {
    const home = folder(t);
    const extra = {};
    if (one.machine) configure(path.join(home, ".storytree", "agent-pool.json"), one.machine);
    if (one.named) {
      extra.AGENT_POOL_CONFIG = path.join(home, "named.json");
      configure(extra.AGENT_POOL_CONFIG, one.named);
    }
    if (one.missing) extra.AGENT_POOL_CONFIG = path.join(home, one.missing);
    if (one.lanesDir) extra.LANES_DIR = path.join(home, one.lanesDir);
    const env = environment(home, extra);
    const printed = spawnSync(process.execPath, [COMMAND], { cwd: home, env, encoding: "utf8" });
    assert.equal(printed.status, 0, `${one.name}: ${printed.stderr}`);
    assert.equal(printed.stdout, `${one.want(home)}\n`, one.name);
    assert.equal(poolConfig({ home, env }).lanesDir, one.want(home), `poolConfig, ${one.name}`);
    assert.equal(await storytreeReads(home, extra), one.want(home), `poolLanes, ${one.name}`);
  }
});

function dispatchBox(t, configured) {
  const root = folder(t);
  const home = path.join(root, "home");
  const bin = path.join(root, "bin");
  const checkout = path.join(home, "code", "storytree03");
  const usual = path.join(home, "storytree-lanes");
  const lanes = configured ? path.join(home, "pool-elsewhere") : usual;
  for (const dir of [bin, lanes, usual, path.join(checkout, "factory", "plugins")]) mkdirSync(dir, { recursive: true });
  symlinkSync(PLUGIN, path.join(checkout, "factory", "plugins", "micks-agent-runner"));
  if (configured) configure(path.join(home, ".storytree", "agent-pool.json"), { lanes: "~/pool-elsewhere" });
  const stub = (name, body) => {
    writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(path.join(bin, name), 0o755);
  };
  stub("node", `case "$1" in */launch.mjs) echo "0 of 6"; exit 0 ;; esac\nexec '${process.execPath}' "$@"`);
  stub("git", "exit 0");
  stub("sleep", "exit 0");
  stub("pnpm", `case "$*" in *"library read"*) echo "status: closed" ;; esac`);
  const run = (script, args) => {
    const ran = spawnSync("bash", [path.join(PLUGIN, "box", script), ...args], { cwd: home, env: environment(home, { PATH: `${bin}:/usr/bin:/bin` }), encoding: "utf8", timeout: 60_000 });
    return `${ran.stdout}${ran.stderr}`;
  };
  const status = () => (existsSync(path.join(lanes, "pool-hand.status")) ? readFileSync(path.join(lanes, "pool-hand.status"), "utf8") : "");
  const leftBehind = () => assert.deepEqual(configured ? readdirSync(usual) : [], [], "nothing is written to ~/storytree-lanes");
  return { home, lanes, run, status, leftBehind };
}

test("27.7 · box/launch-pool-hand.sh writes its brief and status, and starts run-lane.sh with its log and error files, in the lanes folder the pool configuration names", { skip: linuxOnly }, async (t) => {
  const increment = "increment_0123456789ab";
  for (const configured of [true, false]) {
    const box = dispatchBox(t, configured);
    writeFileSync(path.join(box.lanes, "run-lane.sh"), `printf '%s\\n' "$@" > "$(dirname "$0")/lane-args"\n`);
    writeFileSync(path.join(box.lanes, "pool-common.md"), "the common rules\n");
    writeFileSync(path.join(box.lanes, `pool-notes-${increment}.md`), "notes for this increment\n");
    const said = box.run("launch-pool-hand.sh", [increment]);
    assert.match(box.status(), new RegExp(`start ${increment}\\n`), `pool-hand.status in ${box.lanes}: ${said}`);
    assert.match(box.status(), new RegExp(`dispatched: ${increment}\\n`), said);
    await waitUntil(() => box.status().includes(`end ${increment} exit 0`), 30_000, `the lane to end, by ${box.lanes}/pool-hand.status`);
    assert.deepEqual(readFileSync(path.join(box.lanes, "lane-args"), "utf8").trim().split("\n"), [
      path.join(box.lanes, `pool-${increment}-brief.md`),
      path.join(box.lanes, `pool-${increment}.log`),
      path.join(box.lanes, `pool-${increment}.err`),
      path.join(box.home, "code", "storytree03-wt"),
      box.lanes,
    ]);
    const brief = readFileSync(path.join(box.lanes, `pool-${increment}-brief.md`), "utf8");
    assert.ok(brief.endsWith("notes for this increment\nthe common rules\n"), brief);
    box.leftBehind();
  }
});

test("27.7 · box/launch-pool-after.sh writes its status in, and calls the launch-pool-hand.sh of, the lanes folder the pool configuration names", { skip: linuxOnly }, (t) => {
  for (const configured of [true, false]) {
    const box = dispatchBox(t, configured);
    writeFileSync(path.join(box.lanes, "launch-pool-hand.sh"), `echo "$1" >> "$(dirname "$0")/handed"\n`);
    const said = box.run("launch-pool-after.sh", ["increment_aaaaaaaaaaaa", "increment_bbbbbbbbbbbb"]);
    assert.match(box.status(), /after: increment_bbbbbbbbbbbb waits for increment_aaaaaaaaaaaa to close\n/, `pool-hand.status in ${box.lanes}: ${said}`);
    assert.match(box.status(), /after: increment_aaaaaaaaaaaa closed; dispatching increment_bbbbbbbbbbbb\n/, said);
    assert.equal(readFileSync(path.join(box.lanes, "handed"), "utf8"), "increment_bbbbbbbbbbbb\n", said);
    box.leftBehind();
  }
});
