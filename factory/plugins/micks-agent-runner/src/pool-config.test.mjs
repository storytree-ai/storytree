import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import { GiB } from "./fixtures/readings.mjs";
import { laneMemoryMax, MICKS_CONFIG, poolConfig, readCap } from "./pool-config.mjs";

const CHECKOUT = realpathSync(resolve(execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: import.meta.dirname, encoding: "utf8" }).trim()));

const pick = ({ machine, remoteCheckout }) => ({ machine, remoteCheckout });

async function configFile(t, fields) {
  const dir = await mkdtemp(join(tmpdir(), "pool-config-"));
  t.after(() => removeTemp(dir));
  const file = join(dir, "agent-pool.json");
  if (fields !== undefined) await writeFile(file, JSON.stringify(fields));
  return file;
}

test("3.15 · the pool reads its machine, checkout, lanes, briefs, session cap, lane memory, models, identity and watcher limits from this machine's own file, ~ as this machine's home", async (t) => {
  const fields = { machine: "box", checkout: "~/src/shop", lanes: "~/pool", briefs: "~/pool/briefs", addDirs: ["~/src/shop-wt", "/srv/shared"], sessions: 3, laneMemory: "12G",
    engines: { codex: { model: "codex-model" }, claude: { model: "claude-model" }, switchAt: 80 },
    identity: { name: "Lane Owner", email: "owner@example.com" },
    watcher: { fixesPerRed: 1, fixesPerPullRequest: 4, intervalSeconds: 30 }, cloud: { enabled: true, cap: 1, trigger: "trig_01abc", reviews: true } };
  const file = await configFile(t, fields);
  const expected = {
    file, machine: "box", checkout: join("/home/u", "src/shop"), remoteCheckout: "~/src/shop", lanesDir: join("/home/u", "pool"),
    briefsDir: join("/home/u", "pool/briefs"), addDirs: [join("/home/u", "src/shop-wt"), "/srv/shared", join("/home/u", "pool")], sessions: 3, laneMemory: "12G",
    models: { codex: "codex-model", claude: "claude-model" }, switchAt: 80, identity: { name: "Lane Owner", email: "owner@example.com" },
    watcher: { fixesPerRed: 1, fixesPerPullRequest: 4, intervalMs: 30_000 }, machineOnly: false, projects: [{ name: "storytree" }],
    cloud: { enabled: true, cap: 1, trigger: "trig_01abc", reviews: true }, inactive: ["kimi"], alwaysOn: undefined, fallback: [], reserve: { cores: 2, memoryBytes: 3 * GiB }, testLine: 8,
  };
  assert.deepEqual(poolConfig({ home: "/home/u", env: { AGENT_POOL_CONFIG: file } }), expected);

  const home = await mkdtemp(join(tmpdir(), "pool-config-home-"));
  t.after(() => removeTemp(home));
  await mkdir(join(home, ".storytree"));
  await writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify(fields));
  assert.deepEqual(poolConfig({ home, env: {} }), { ...expected, file: join(home, ".storytree", "agent-pool.json"), checkout: join(home, "src/shop"), lanesDir: join(home, "pool"), briefsDir: join(home, "pool/briefs"),
    addDirs: [join(home, "src/shop-wt"), "/srv/shared", join(home, "pool")] });

  await writeFile(file, JSON.stringify({ identity: { name: "Lane Owner" } }));
  assert.equal(poolConfig({ home: "/home/u", env: { AGENT_POOL_CONFIG: file } }).identity, undefined);
  await writeFile(file, JSON.stringify({ identity: { email: "owner@example.com" } }));
  assert.equal(poolConfig({ home: "/home/u", env: { AGENT_POOL_CONFIG: file } }).identity, undefined);

  await writeFile(file, JSON.stringify({ machine: "box", checkout: "C:/src/shop", machineCheckout: "~/code/shop" }));
  assert.equal(poolConfig({ home: "/home/u", env: { AGENT_POOL_CONFIG: file } }).remoteCheckout, "~/code/shop");

  const env = { AGENT_POOL_CONFIG: file, LANES_DIR: "/tmp/lanes", CODEX_STOP_AT: "70", WATCH_BOX_HOST: "other", WATCH_FIX_LIMIT: "3", WATCH_FIX_CAP: "9", WATCH_INTERVAL_S: "5" };
  const over = poolConfig({ home: "/home/u", env });
  assert.equal(over.lanesDir, "/tmp/lanes"); assert.equal(over.addDirs.at(-1), "/tmp/lanes");
  assert.equal(over.switchAt, 70); assert.equal(over.machine, "other");
  assert.deepEqual(over.watcher, { fixesPerRed: 3, fixesPerPullRequest: 9, intervalMs: 5000 });

  await writeFile(file, "{ not json");
  assert.throws(() => poolConfig({ home: "/home/u", env: { AGENT_POOL_CONFIG: file } }), /could not read the agent pool's configuration/);
});

test("3.16 · a machine of Mick's that names no configuration of its own runs on his, this plugin's: the Mint box, his engines' models and switch point, his watcher limits, the cloud overflow off", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "pool-config-home-"));
  t.after(() => removeTemp(home));
  const micks = JSON.parse(readFileSync(MICKS_CONFIG, "utf8"));
  assert.deepEqual({ machine: micks.machine, engines: micks.engines, watcher: micks.watcher }, {
    machine: "mint", engines: { codex: { model: "gpt-6-astra" }, claude: { model: "claude-opus-5-6" }, switchAt: 95 },
    watcher: { fixesPerRed: 2, fixesPerPullRequest: 6, intervalSeconds: 60 } });
  assert.deepEqual(poolConfig({ home, env: {} }), {
    file: MICKS_CONFIG, machine: "mint", checkout: CHECKOUT, remoteCheckout: "~/code/storytree03", lanesDir: join(home, "storytree-lanes"), briefsDir: undefined,
    addDirs: [join(home, "code/storytree03-wt"), join(home, "storytree-lanes")], sessions: undefined, models: { codex: "gpt-6-astra", claude: "claude-opus-5-6" }, switchAt: 95,
    identity: undefined, watcher: { fixesPerRed: 2, fixesPerPullRequest: 6, intervalMs: 60_000 }, machineOnly: false, projects: [{ name: "storytree" }],
    cloud: { enabled: false, cap: 2 }, inactive: ["kimi"], alwaysOn: undefined, fallback: [], reserve: { cores: 2, memoryBytes: 3 * GiB }, testLine: 8,
  });
  await mkdir(join(home, ".storytree"));
  await writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify({ lanes: "~/laptop-lanes", machineOnly: true }));
  assert.deepEqual(poolConfig({ home, env: {} }), {
    file: join(home, ".storytree", "agent-pool.json"), machine: "mint", checkout: CHECKOUT, remoteCheckout: "~/code/storytree03", lanesDir: join(home, "laptop-lanes"),
    briefsDir: undefined, addDirs: [join(home, "laptop-lanes")], sessions: undefined, models: { codex: undefined, claude: undefined }, switchAt: 100,
    identity: undefined, watcher: { fixesPerRed: 2, fixesPerPullRequest: 6, intervalMs: 60_000 }, machineOnly: true, projects: [{ name: "storytree" }],
    cloud: { enabled: false, cap: 2 }, inactive: [], alwaysOn: undefined, fallback: [], reserve: { cores: 2, memoryBytes: 3 * GiB }, testLine: 8,
  });
  await writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify({ machine: "other-box", machineCheckout: "~/src/st" }));
  assert.deepEqual(pick(poolConfig({ home, env: {} })), { machine: "other-box", remoteCheckout: "~/src/st" });
  await writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify({ machine: "other-box" }));
  assert.deepEqual(pick(poolConfig({ home, env: {} })), { machine: "other-box", remoteCheckout: CHECKOUT });
  await writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify({ machineCheckout: "~/src/st" }));
  assert.deepEqual(pick(poolConfig({ home, env: {} })), { machine: "mint", remoteCheckout: "~/src/st" });
});

test("3.16 · with an empty configuration the pool runs on general defaults: the storytree checkout the plugin stands in, no other machine, no pinned session cap, the engines' own models, Codex until it is spent, the cloud overflow off", async (t) => {
  const file = await configFile(t);
  assert.deepEqual(poolConfig({ home: "/home/u", env: { AGENT_POOL_CONFIG: file } }), {
    file, machine: undefined, checkout: CHECKOUT, remoteCheckout: CHECKOUT, lanesDir: join("/home/u", ".storytree/agent-pool"), briefsDir: undefined,
    addDirs: [join("/home/u", ".storytree/agent-pool")], sessions: undefined, models: { codex: undefined, claude: undefined }, switchAt: 100, identity: undefined,
    watcher: { fixesPerRed: 2, fixesPerPullRequest: 6, intervalMs: 60_000 }, machineOnly: false, projects: [{ name: "storytree" }],
    cloud: { enabled: false, cap: 2 }, inactive: [], alwaysOn: undefined, fallback: [], reserve: { cores: 2, memoryBytes: 3 * GiB }, testLine: 8,
  });
  await writeFile(file, JSON.stringify({ cloud: { enabled: "yes", trigger: "trig_01abc" } }));
  assert.deepEqual(poolConfig({ home: "/home/u", env: { AGENT_POOL_CONFIG: file } }).cloud, { enabled: false, cap: 2, trigger: "trig_01abc" });
});

test("3.35 · the pool serves each project its machine names, each from its checkout there, ~ as this machine's home; with none named it serves storytree alone, from the pool's own checkout", async (t) => {
  const file = await configFile(t, { projects: [{ name: "storytree" }, { name: "storytree-website", checkout: "~/code/storytree-website" }] });
  const read = () => poolConfig({ home: "/home/u", env: { AGENT_POOL_CONFIG: file } }).projects;
  assert.deepEqual(read(), [{ name: "storytree" }, { name: "storytree-website", checkout: join("/home/u", "code/storytree-website") }]);
  await writeFile(file, JSON.stringify({ projects: [] }));
  assert.deepEqual(read(), [{ name: "storytree" }], "an empty list names none");
  await writeFile(file, JSON.stringify({ projects: [{ name: "storytree-website" }] }));
  assert.throws(read, /project storytree-website names no checkout/);
});

test("3.36 · another project's entry keeps the checks and review its lanes are briefed with; one naming neither keeps none", async (t) => {
  const file = await configFile(t, { projects: [{ name: "storytree-website", checkout: "/srv/site", checks: ["pnpm test", "pnpm build"], review: "CI reviews it." },
    { name: "shop", checkout: "/srv/shop", checks: [] }] });
  assert.deepEqual(poolConfig({ home: "/home/u", env: { AGENT_POOL_CONFIG: file } }).projects, [
    { name: "storytree-website", checkout: "/srv/site", checks: ["pnpm test", "pnpm build"], review: "CI reviews it." },
    { name: "shop", checkout: "/srv/shop" },
  ]);
});

test("3.24 · a pool configured machineOnly is read as machine-only; any other value, or none, is not (ADR-1179 D2)", async (t) => {
  const file = await configFile(t, { machine: "laptop", machineOnly: true });
  assert.equal(poolConfig({ home: "/home/u", env: { AGENT_POOL_CONFIG: file } }).machineOnly, true);
  await writeFile(file, JSON.stringify({ machineOnly: "yes" }));
  assert.equal(poolConfig({ home: "/home/u", env: { AGENT_POOL_CONFIG: file } }).machineOnly, false);
});

test("30.1 · the cap is a hand pin alone, night-max-lanes over the configured sessions; with neither no count bounds the engines, whatever the box's size", async () => {
  const unpinned = { lanesDir: "/lanes", readText: async () => { throw new Error("ENOENT"); } };
  for (const box of [{ cores: 12, memoryBytes: 32 * GiB }, { cores: 32, memoryBytes: 16 * GiB }, { cores: 1, memoryBytes: 2 * GiB }]) {
    assert.equal(await readCap({ ...unpinned, box }), undefined, `${box.cores} cores and ${box.memoryBytes / GiB} GB, no pin: no cap`);
  }
  assert.equal(await readCap({ ...unpinned, sessions: 4, box: { cores: 12, memoryBytes: 32 * GiB } }), 4, "a configured sessions count pins it");
  assert.equal(await readCap({ lanesDir: "/lanes", sessions: 4, box: { cores: 12, memoryBytes: 32 * GiB },
    readText: async (path) => { assert.equal(path, join("/lanes", "night-max-lanes")); return "7\n"; } }), 7, "night-max-lanes pins it over both");
});

test("30.2 · the reserve is the configuration's reserve, its memory in bytes or as a size, and defaults to one engine's share, 2 cores and 3 GB", async (t) => {
  const file = await configFile(t, { reserve: { cores: 4, memory: "6G" } });
  const read = () => poolConfig({ home: "/home/u", env: { AGENT_POOL_CONFIG: file } }).reserve;
  assert.deepEqual(read(), { cores: 4, memoryBytes: 6 * GiB }, "a size such as 6G is 6 GiB");
  await writeFile(file, JSON.stringify({ reserve: { cores: 1, memory: 2 * GiB } }));
  assert.deepEqual(read(), { cores: 1, memoryBytes: 2 * GiB }, "bytes are kept");
  await writeFile(file, JSON.stringify({ reserve: { cores: 3 } }));
  assert.deepEqual(read(), { cores: 3, memoryBytes: 3 * GiB }, "a reserve that names no memory keeps the default's");
  await writeFile(file, JSON.stringify({ reserve: { memory: "8G" } }));
  assert.deepEqual(read(), { cores: 2, memoryBytes: 8 * GiB }, "a reserve that names no cores keeps the default's");
  await writeFile(file, JSON.stringify({}));
  assert.deepEqual(read(), { cores: 2, memoryBytes: 3 * GiB }, "none named: one engine's share");
});

test("30.2 · a reserve memory size may space its unit, write it in either case with B or iB, or be a fraction, and text that is no size keeps the default", async (t) => {
  const file = await configFile(t, {});
  const read = async (memory) => {
    await writeFile(file, JSON.stringify({ reserve: { memory } }));
    return poolConfig({ home: "/home/u", env: { AGENT_POOL_CONFIG: file } }).reserve.memoryBytes;
  };
  for (const [size, bytes] of [[" 6 GiB ", 6 * GiB], ["1.5g", 1.5 * GiB], ["512 MB", 512 * 1024 ** 2], ["64kib", 64 * 1024], ["1T", 1024 * GiB], ["4096", 4096], ["6 B", 6]]) {
    assert.equal(await read(size), bytes, JSON.stringify(size));
  }
  for (const none of ["6G B", "6GG", "G", "6.G", "-6G", "6G free"]) assert.equal(await read(none), 3 * GiB, JSON.stringify(none));
});

test("30.15 · the set length of the test line is the configuration's testLine, a whole number of 1 or more; left out, or anything else, it is 8", async (t) => {
  const file = await configFile(t, {});
  const read = async (fields) => {
    await writeFile(file, JSON.stringify(fields));
    return poolConfig({ home: "/home/u", env: { AGENT_POOL_CONFIG: file } }).testLine;
  };
  for (const length of [1, 5, 8, 40]) assert.equal(await read({ testLine: length }), length);
  assert.equal(await read({}), 8, "left out");
  for (const none of [0, -3, 2.5, 0.5, "long", "", null, {}]) assert.equal(await read({ testLine: none }), 8, JSON.stringify(none));
});

test("30.7 · each lane's memory limit is the configured laneMemory, else the box's memory less the reserve, never less than one lane's share, whatever the engines running", async () => {
  const box = { cores: 12, memoryBytes: 32 * GiB };
  const unpinned = { lanesDir: "/none", readText: async () => "" };
  assert.equal(await laneMemoryMax({ ...unpinned, laneMemory: "12G", box }), "12G");
  assert.equal(await laneMemoryMax({ ...unpinned, box }), String(29 * GiB), "32 GB less the default reserve's 3 GB");
  assert.equal(await laneMemoryMax({ ...unpinned, box, reserve: { cores: 2, memoryBytes: 8 * GiB } }), String(24 * GiB), "a larger reserve is taken off");
  assert.equal(await laneMemoryMax({ ...unpinned, box: { cores: 12, memoryBytes: 5 * GiB } }), String(3 * GiB), "a box smaller than the reserve and a share still gives a lane its share");
  assert.equal(await laneMemoryMax({ box, sessions: 10, lanesDir: "/none", readText: async () => "7\n" }), String(29 * GiB), "no count of engines or pin changes it");
});

test("20.3 · the pool's configuration names no github setting, whatever its github field or STORYTREE_GITHUB_AS says", async (t) => {
  const file = await configFile(t, {});
  const fields = [{ github: "app" }, { github: "owner" }, {}, { github: "automation" }];
  for (const env of [{}, { STORYTREE_GITHUB_AS: "app" }, { STORYTREE_GITHUB_AS: "owner" }]) {
    for (const one of fields) {
      await writeFile(file, JSON.stringify(one));
      const config = poolConfig({ home: "/home/u", env: { ...env, AGENT_POOL_CONFIG: file } });
      assert.equal(Object.hasOwn(config, "github"), false, `${JSON.stringify(one)} with ${JSON.stringify(env)}`);
    }
  }
});

test("21.2 · the pool reads its box credentials' end dates from its configuration's credentialEnds record", async (t) => {
  const file = await configFile(t, { credentialEnds: { laneToken: "2027-09-30", cloudflareAccess: "2027-10-20" } });
  assert.deepEqual(poolConfig({ home: "/home/u", env: { AGENT_POOL_CONFIG: file } }).credentialEnds, { laneToken: "2027-09-30", cloudflareAccess: "2027-10-20" });
});

test("22.12 · an engine is inactive when the pool file's engines entry for it says active: false, or when engines names an engine set that leaves it out; no engine entry keeps every engine active", async (t) => {
  const file = await configFile(t, {});
  const inactive = async (engines) => {
    await writeFile(file, JSON.stringify(engines === undefined ? {} : { engines }));
    return poolConfig({ home: "/home/u", env: { AGENT_POOL_CONFIG: file } }).inactive;
  };
  assert.deepEqual(await inactive(undefined), [], "no engines at all");
  assert.deepEqual(await inactive({}), [], "an empty engines");
  assert.deepEqual(await inactive({ switchAt: 95, override: "claude", alwaysOn: { engine: "kimi", lanes: 1 }, fallback: ["kimi", "claude"] }), [], "switch point, override, alwaysOn and fallback name no engine set");
  assert.deepEqual(await inactive({ codex: { model: "c" }, claude: { model: "x" }, kimi: { model: "k" } }), [], "all three named, none marked off");
  assert.deepEqual(await inactive({ codex: { model: "c", active: false }, claude: { model: "x" }, kimi: { model: "k" } }), ["codex"]);
  assert.deepEqual(await inactive({ codex: { model: "c" }, claude: { model: "x", active: false }, kimi: { model: "k" } }), ["claude"]);
  assert.deepEqual(await inactive({ codex: { model: "c" }, claude: { model: "x" }, kimi: { model: "k", active: false } }), ["kimi"]);
  assert.deepEqual(await inactive({ codex: { active: false }, claude: { active: false }, kimi: { active: false } }), ["codex", "claude", "kimi"]);
  assert.deepEqual(await inactive({ codex: { active: true }, claude: { active: true } }), ["kimi"], "active: true names it; the one left out is off");
  assert.deepEqual(await inactive({ claude: { model: "x" } }), ["codex", "kimi"], "an engine set leaves out what it does not name");
  assert.deepEqual(await inactive({ kimi: { model: "k" }, switchAt: 95 }), ["codex", "claude"]);
  assert.deepEqual(await inactive({ codex: { model: "c", active: false }, kimi: { model: "k" } }), ["codex", "claude"], "off by its flag and left out, in engine order");
});

test("22.9 · the pool configuration reads engines.alwaysOn as the engine and its lane count, and engines.fallback as the order; with neither, no always-on engine and no fallback", async (t) => {
  const file = await configFile(t, {});
  const read = async (engines) => {
    await writeFile(file, JSON.stringify({ engines }));
    const config = poolConfig({ home: "/home/u", env: { AGENT_POOL_CONFIG: file } });
    return [config.alwaysOn, config.fallback];
  };
  assert.deepEqual(await read({ kimi: { model: "k" }, alwaysOn: { engine: "kimi", lanes: 2 }, fallback: ["kimi", "claude"] }), [{ engine: "kimi", lanes: 2 }, ["kimi", "claude"]]);
  assert.deepEqual(await read({ alwaysOn: { engine: "claude", lanes: 1 }, fallback: ["claude", "kimi"] }), [{ engine: "claude", lanes: 1 }, ["claude", "kimi"]]);
  assert.deepEqual(await read({ switchAt: 95 }), [undefined, []]);
  assert.deepEqual(await read(undefined), [undefined, []]);
});

test("14.19 · with no checkout configured, the pool's checkout is the storytree repository the plugin stands in, two folders above its factory folder, as the pool's own checkout and the box's", async (t) => {
  const file = await configFile(t);
  const config = poolConfig({ home: "/home/u", env: { AGENT_POOL_CONFIG: file } });
  assert.deepEqual([config.checkout, config.remoteCheckout], [CHECKOUT, CHECKOUT]);
});

test("14.19 · in a factory clone with no checkout configured, the pool's checkout is the one the clone's storytree link names", async (t) => {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "pool-config-clone-")));
  t.after(() => removeTemp(dir));
  const clone = join(dir, "your-factory"), plugin = join(clone, "plugins", "micks-agent-runner"), linked = join(dir, "checkout");
  await mkdir(join(plugin, "src"), { recursive: true });
  await mkdir(join(plugin, "box"));
  await mkdir(linked);
  for (const name of [join("src", "pool-config.mjs"), join("box", "agent-pool.json")]) {
    await copyFile(fileURLToPath(new URL(`../${name.replaceAll("\\", "/")}`, import.meta.url)), join(plugin, name));
  }
  await symlink(linked, join(clone, "storytree"), "junction");
  const cloned = await import(pathToFileURL(join(plugin, "src", "pool-config.mjs")).href);
  const file = await configFile(t);
  const config = cloned.poolConfig({ home: "/home/u", env: { AGENT_POOL_CONFIG: file } });
  assert.deepEqual([config.checkout, config.remoteCheckout], [linked, linked]);
});
