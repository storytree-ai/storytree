import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { assessAllowance, detectLimitHit, laneSettings, pickEngine, pickFresh, readLatestAllowance } from "./engine.mjs";

const now = Date.parse("2026-10-06T00:00:00Z") / 1000;
const reading = (used, extra = {}) => ({
  at: new Date(now * 1000).toISOString(),
  secondary: { used_percent: used, window_minutes: 10080, resets_at: now + 7200 },
  ...extra,
});
async function folder(t) {
  const path = await mkdtemp(join(tmpdir(), "lane-engine-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test("1.1 · reads the newest allowance event from the eight newest rollout files, skipping invalid and unrelated lines", async (t) => {
  const sessions = await folder(t);
  const day = join(sessions, "2026", "10", "06");
  await mkdir(day, { recursive: true });
  const event = (timestamp, used) => JSON.stringify({ timestamp, payload: { type: "token_count", rate_limits: { secondary: { used_percent: used } } } });
  for (let i = 0; i < 9; i++) {
    const path = join(day, `rollout-${i}.jsonl`);
    await writeFile(path, event(i === 0 ? "2026-10-07T00:00:00Z" : `2026-10-06T00:00:0${i}Z`, i));
    await utimes(path, now + i, now + i);
  }
  const winner = join(day, "rollout-7.jsonl");
  await writeFile(winner, [
    event("2026-10-06T00:01:00Z", 94), "broken JSON", "null", "[]",
    JSON.stringify({ timestamp: "2026-10-08T00:00:00Z", payload: { type: "token_count" } }),
    event("2026-10-06T00:00:59Z", 12),
  ].join("\n"));
  await utimes(winner, now + 7, now + 7);
  await writeFile(join(day, "unrelated.jsonl"), event("2026-10-09T00:00:00Z", 100));
  assert.deepEqual(await readLatestAllowance(sessions), { at: "2026-10-06T00:01:00Z", secondary: { used_percent: 94 } });
  assert.equal(await readLatestAllowance(join(sessions, "missing")), null);
});

test("1.36 · an allowance event holding U+2028 and U+2029 in a Codex rollout file is read whole, beside a \\r\\n line ending", async (t) => {
  const sessions = await folder(t);
  const day = join(sessions, "2026", "10", "06");
  await mkdir(day, { recursive: true });
  const event = (timestamp, used, note) => JSON.stringify({ timestamp, payload: { type: "token_count", note, rate_limits: { secondary: { used_percent: used } } } });
  await writeFile(join(day, "rollout-0.jsonl"), `${event("2026-10-06T00:00:30Z", 12, "older")}\n${event("2026-10-06T00:01:00Z", 94, "before\u2028between\u2029after")}\r\n`);
  assert.deepEqual(await readLatestAllowance(sessions), { at: "2026-10-06T00:01:00Z", secondary: { used_percent: 94 } });
});

test("1.2 · expired and undated windows cannot spend the allowance; missing resets lapse after window_minutes", () => {
  assert.deepEqual(assessAllowance(reading(99), now), { used: 99, resets: now + 7200, reached: false });
  for (const window of [
    { used_percent: 100, resets_at: now },
    { used_percent: 100, resets_at: now - 1 },
    { used_percent: 100 },
  ]) {
    assert.deepEqual(assessAllowance(reading(0, { secondary: window, rate_limit_reached_type: "weekly" }), now), { used: null, resets: null, reached: false });
  }
  const fallback = reading(0, { primary: { used_percent: 96, window_minutes: 5 }, secondary: null });
  assert.equal(assessAllowance(fallback, now + 299).used, 96);
  assert.equal(assessAllowance(fallback, now + 300).used, null);
  assert.equal(assessAllowance({ ...fallback, at: "not a date" }, now).used, null);
  const both = reading(77, { primary: { used_percent: 98, resets_at: now + 3600 } });
  assert.deepEqual(assessAllowance(both, now), { used: 98, resets: now + 3600, reached: false });
  assert.equal(assessAllowance(both, now + 3600).used, 77);
});

test("1.3 · Codex is the default below 95 percent; a live reached flag and CODEX_STOP_AT can switch to Claude", async (t) => {
  const lanesDir = await folder(t);
  for (const [allowance, stopAt, engine] of [
    [null, 95, "codex"], [reading(94.99), 95, "codex"], [reading(95), 95, "claude"],
    [reading(100), 95, "claude"], [reading(77, { rate_limit_reached_type: "weekly" }), 95, "claude"],
    [reading(77), 75, "claude"], [reading(77), 80, "codex"],
    [reading(100, { secondary: { used_percent: 100, resets_at: now }, rate_limit_reached_type: "weekly" }), 95, "codex"],
  ]) assert.equal((await pickEngine({ lanesDir, reading: allowance, stopAt, now })).engine, engine);
  await mkdir(join(lanesDir, ".storytree"), { recursive: true });
  await writeFile(join(lanesDir, ".storytree", "agent-pool.json"), JSON.stringify({ lanes: "~/lanes", engines: { switchAt: 95 } }));
  assert.equal(laneSettings({ home: lanesDir, env: {} }).stopAt, 95);
  assert.equal(laneSettings({ home: lanesDir, env: { CODEX_STOP_AT: "80" } }).stopAt, 80);
  assert.equal(laneSettings({ home: lanesDir, env: {} }).lanesDir, join(lanesDir, "lanes"));
  assert.equal(laneSettings({ env: { LANES_DIR: lanesDir } }).lanesDir, lanesDir);
});

test("1.4 · an override wins over an exhausted marker; invalid overrides and expired markers are ignored", async (t) => {
  const lanesDir = await folder(t);
  const pick = (override) => pickEngine({ lanesDir, reading: reading(77), now, override });
  await writeFile(join(lanesDir, "codex-exhausted-until"), `${now + 100}\n`);
  assert.equal((await pick()).engine, "claude");
  assert.equal((await pick(" CODEX ")).engine, "codex");
  assert.equal((await pick("invalid")).engine, "claude");
  for (const marker of [String(now), String(now - 1), "bad"]) {
    await writeFile(join(lanesDir, "codex-exhausted-until"), marker);
    assert.equal((await pick()).engine, "codex");
  }
  assert.equal((await pick("claude")).engine, "claude");
});

test("22.8 · a lane's engine override is read from the pool file's engines.override, which a pick forces, in any case, for every engine; a bare engine-override file in the lanes folder forces nothing", async (t) => {
  const home = await folder(t);
  const lanesDir = join(home, "lanes"), sessionsDir = join(home, "sessions");
  await mkdir(lanesDir); await mkdir(join(home, ".storytree"));
  const file = join(home, ".storytree", "agent-pool.json");
  const settings = async (engines) => {
    await writeFile(file, JSON.stringify({ lanes: lanesDir, engines }));
    return laneSettings({ home, env: {} });
  };

  assert.equal((await settings({ switchAt: 95 })).override, undefined, "no override in the pool file");
  assert.equal((await settings({ switchAt: 95, override: "claude" })).override, "claude");
  assert.equal((await settings({ override: "kimi-first" })).override, "kimi-first");
  assert.equal((await settings({ override: "  Claude " })).override, "Claude");
  const elsewhere = join(home, "elsewhere.json");
  await writeFile(elsewhere, JSON.stringify({ lanes: lanesDir, engines: { override: "claude" } }));
  const named = laneSettings({ home, env: { AGENT_POOL_CONFIG: elsewhere } });
  assert.equal(named.override, "claude", "AGENT_POOL_CONFIG names the file it is read from");
  assert.equal(named.poolFile, elsewhere);

  await writeFile(join(lanesDir, "engine-override"), "claude");
  const bare = await settings({ switchAt: 95 });
  const unforced = await pickEngine({ ...bare, reading: reading(77), now });
  assert.deepEqual([unforced.engine, unforced.basis], ["codex", "reading"], "a bare engine-override file forces nothing");
  const unforcedFresh = await pickFresh({ ...bare, sessionsDir, now });
  assert.deepEqual([unforcedFresh.engine, unforcedFresh.basis], ["codex", "none"]);

  for (const override of ["claude", " Codex ", "KIMI"]) {
    const forced = await settings({ switchAt: 95, override });
    const engine = override.trim().toLowerCase();
    const pick = await pickEngine({ ...forced, reading: reading(77, engine === "codex" ? { rate_limit_reached_type: "weekly" } : {}), now });
    assert.deepEqual([pick.engine, pick.basis], [engine, "override"], override);
    assert.equal(pick.reason, `forced by engines.override in ${file}`);
    const fresh = await pickFresh({ ...forced, sessionsDir, now });
    assert.deepEqual([fresh.engine, fresh.basis, fresh.reason], [engine, "override", `forced by engines.override in ${file}`]);
  }
  assert.equal((await pickEngine({ lanesDir, reading: reading(77), now, override: "claude" })).reason, "forced by engines.override in the pool file");

  await writeFile(join(lanesDir, "engine-override"), "codex");
  const beaten = await settings({ switchAt: 95, override: "claude" });
  assert.equal((await pickEngine({ ...beaten, reading: reading(77), now })).engine, "claude", "the pool file's override beats a bare file naming the other engine");
});

test("1.5 · only Codex's own usage-limit stop writes a marker, using the reset or a one-hour fallback", async (t) => {
  const lanesDir = await folder(t);
  const log = join(lanesDir, "lane.log"), err = join(lanesDir, "lane.err"), marker = join(lanesDir, "codex-exhausted-until");
  const run = async (events, stderr, allowance) => {
    await rm(marker, { force: true });
    await writeFile(log, ["not JSON", "null", ...events.map((event) => JSON.stringify(event))].join("\n"));
    await writeFile(err, stderr);
    const hit = await detectLimitHit({ log, err, lanesDir, reading: allowance, now, stopAt: 95 });
    if (!hit) await assert.rejects(readFile(marker), { code: "ENOENT" });
    return hit;
  };
  for (const message of ["You've hit your usage limit", "usage limit", "usage_limit", "hit your usage", "hit your limit"]) {
    assert.equal(await run([{ type: "error", message }], "", reading(77)), true);
    assert.equal(Number(await readFile(marker, "utf8")), now + 3600);
  }
  assert.equal(await run([{ type: "turn.failed", error: { message: "You've hit your usage limit" } }], "", reading(95)), true);
  assert.equal(Number(await readFile(marker, "utf8")), now + 7200);
  assert.equal(await run([{ type: "turn.failed", error: "other failure" }], "", reading(95)), true);
  assert.equal(await run([], "USAGE LIMIT", null), true);
  for (const [events, stderr, allowance] of [
    [[{ type: "error", message: "usage limit" }, { type: "turn.completed" }], "usage limit", reading(100)],
    [[{ type: "item.completed", item: { type: "error", message: "usage limit / hook trust" } }], "", reading(100)],
    [[{ type: "item.completed", item: { type: "command_execution", aggregated_output: "usage_limit" } }], "", reading(100)],
    [[{ type: "turn.started" }], "", reading(100)],
    [[{ type: "error", message: "Rate limit reached (429)" }], "Rate limit reached", reading(77)],
  ]) assert.equal(await run(events, stderr, allowance), false);
});

test("1.10 · a Claude pick resting on a reading over an hour old takes a fresh reading first; a reached limit is never probed", async (t) => {
  const home = await folder(t);
  const lanesDir = join(home, "lanes"), sessionsDir = join(home, "sessions"), day = join(sessionsDir, "2026", "10", "06");
  await mkdir(lanesDir); await mkdir(day, { recursive: true });
  const write = (name, at, used, extra = {}) => writeFile(join(day, `rollout-${name}.jsonl`), JSON.stringify({ timestamp: new Date(at * 1000).toISOString(),
    payload: { rate_limits: { secondary: { used_percent: used, window_minutes: 10080, resets_at: now + 86400 }, ...extra } } }));
  let probes = 0;
  const pick = (refresh) => pickFresh({ lanesDir, sessionsDir, now, stopAt: 95, refresh: async () => { probes++; await refresh?.(); } });

  await write("old", now - 2 * 3600, 96);
  const fresh = await pick(() => write("fresh", now, 0));
  assert.equal(fresh.engine, "codex", "an early reset is seen");
  assert.match(fresh.reason, /Codex weekly allowance 0% used.*\(refreshed a reading 2h old\)/);
  assert.equal(probes, 1);

  await rm(join(day, "rollout-fresh.jsonl"));
  const silent = await pick();
  assert.equal(silent.engine, "claude");
  assert.match(silent.reason, /no fresh reading came back/);
  assert.equal((await pickFresh({ lanesDir, sessionsDir, now, stopAt: 95, refresh: async () => { throw new Error("codex missing"); } })).engine, "claude");

  probes = 0;
  for (const [at, used, extra] of [[now - 600, 96, {}], [now - 2 * 3600, 50, {}], [now - 2 * 3600, 100, { rate_limit_reached_type: "weekly" }]]) {
    await write("old", at, used, extra);
    await pick(() => assert.fail("no probe"));
  }
  await write("old", now - 2 * 3600, 96);
  await writeFile(join(lanesDir, "codex-exhausted-until"), String(now + 600));
  assert.equal((await pick()).engine, "claude", "the exhausted marker holds Claude without a probe");
  assert.equal(probes, 0);
});

test("22.1 · an engine-override of kimi, in any case, picks kimi by override over a spent reading and an exhausted marker, and takes no fresh Codex reading", async (t) => {
  const home = await folder(t);
  const lanesDir = join(home, "lanes"), sessionsDir = join(home, "sessions"), day = join(sessionsDir, "2026", "10", "06");
  await mkdir(lanesDir); await mkdir(day, { recursive: true });
  await writeFile(join(day, "rollout-old.jsonl"), JSON.stringify({ timestamp: new Date((now - 2 * 3600) * 1000).toISOString(),
    payload: { rate_limits: { secondary: { used_percent: 96, window_minutes: 10080, resets_at: now + 86400 } } } }));
  let refreshed = 0;
  const fresh = await pickFresh({ lanesDir, sessionsDir, now, stopAt: 95, override: " Kimi\n", refresh: async () => { refreshed++; } });
  assert.equal(fresh.engine, "kimi");
  assert.equal(fresh.basis, "override");
  assert.equal(refreshed, 0, "a kimi pick takes no fresh Codex reading");
  await writeFile(join(lanesDir, "codex-exhausted-until"), `${now + 100}\n`);
  const picked = await pickEngine({ lanesDir, reading: reading(100, { rate_limit_reached_type: "weekly" }), now, stopAt: 95, override: " Kimi\n" });
  assert.equal(picked.engine, "kimi");
  assert.equal(picked.basis, "override");
});

test("22.7 · an engine-override of kimi-first, in any case, picks kimi by override with no back-off, and claude by override naming the back-off's end while it stands, and takes no Codex reading either way", async (t) => {
  const home = await folder(t);
  const lanesDir = join(home, "lanes"), sessionsDir = join(home, "sessions"), day = join(sessionsDir, "2026", "10", "06");
  await mkdir(lanesDir); await mkdir(day, { recursive: true });
  await writeFile(join(day, "rollout-old.jsonl"), JSON.stringify({ timestamp: new Date((now - 2 * 3600) * 1000).toISOString(),
    payload: { rate_limits: { secondary: { used_percent: 96, window_minutes: 10080, resets_at: now + 86400 } } } }));
  const override = " Kimi-First\n", poolFile = join(home, "agent-pool.json");
  let refreshed = 0;
  const refresh = async () => { refreshed++; };
  const pickedBoth = async () => [await pickFresh({ lanesDir, sessionsDir, now, stopAt: 95, override, poolFile, refresh }), await pickEngine({ lanesDir, reading: reading(100, { rate_limit_reached_type: "weekly" }), now, stopAt: 95, override, poolFile })];
  for (const picked of await pickedBoth()) {
    assert.deepEqual([picked.engine, picked.basis], ["kimi", "override"]);
    assert.ok(picked.reason.includes(`kimi-first by engines.override in ${poolFile}`), picked.reason);
  }
  await writeFile(join(lanesDir, "kimi-backoff-until"), String(now + 3600));
  for (const picked of await pickedBoth()) {
    assert.deepEqual([picked.engine, picked.basis], ["claude", "override"]);
    assert.match(picked.reason, /2026-10-06T01:00/);
    assert.ok(picked.reason.includes(`engines.override in ${poolFile}`), picked.reason);
  }
  await writeFile(join(lanesDir, "kimi-backoff-until"), String(now));
  for (const picked of await pickedBoth()) assert.deepEqual([picked.engine, picked.basis], ["kimi", "override"], "a back-off that has passed holds nothing");
  assert.equal(refreshed, 0, "neither pick takes a fresh Codex reading");
});

test("22.12 · an override naming an inactive engine forces nothing: the pick goes on by the reading, the marker or the kimi-first back-off as if none were set", async (t) => {
  const home = await folder(t);
  const lanesDir = join(home, "lanes"), sessionsDir = join(home, "sessions");
  await mkdir(lanesDir); await mkdir(sessionsDir);
  const forcedOff = async (override, inactive) => pickEngine({ lanesDir, reading: reading(77), now, stopAt: 95, override, inactive });
  for (const [override, inactive] of [["kimi", ["kimi"]], ["Claude", ["claude"]], [" codex ", ["codex"]], ["kimi-first", ["kimi"]], ["kimi", ["codex", "kimi"]]]) {
    const pick = await forcedOff(override, inactive);
    assert.notEqual(pick.basis, "override", override);
    assert.ok(!(pick.engine === "kimi"), override);
  }
  assert.deepEqual(pickShape(await forcedOff("kimi", ["kimi"])), ["codex", "reading"], "kimi inactive: the allowance decides, 77% used");
  assert.deepEqual(pickShape(await forcedOff("claude", ["claude"])), ["codex", "reading"]);
  assert.deepEqual(pickShape(await forcedOff("kimi-first", ["kimi"])), ["codex", "reading"], "kimi-first has no kimi to try first");
  assert.deepEqual(pickShape(await forcedOff("codex", ["codex"])), ["claude", "inactive"], "codex inactive: claude, whatever the override said");
  await writeFile(join(lanesDir, "kimi-backoff-until"), String(now + 3600));
  assert.deepEqual(pickShape(await forcedOff("kimi-first", ["kimi"])), ["codex", "reading"], "a standing Kimi back-off holds nothing for an engine that is off");

  assert.deepEqual(pickShape(await forcedOff("claude", ["kimi"])), ["claude", "override"], "an override naming an active engine still forces it");
  assert.deepEqual(pickShape(await forcedOff("kimi", ["codex"])), ["kimi", "override"]);
  assert.deepEqual(pickShape(await forcedOff("kimi", [])), ["kimi", "override"], "no engine off");
  assert.deepEqual(pickShape(await pickEngine({ lanesDir, reading: reading(77), now, stopAt: 95, override: "kimi" })), ["kimi", "override"], "inactive left out altogether");

  let refreshed = 0;
  const fresh = await pickFresh({ lanesDir, sessionsDir, now, stopAt: 95, override: "kimi", inactive: ["kimi"], refresh: async () => { refreshed++; } });
  assert.deepEqual(pickShape(fresh), ["codex", "none"], "no reading yet");
  assert.equal(refreshed, 0);
});

const pickShape = (pick) => [pick.engine, pick.basis];

test("22.12 · with codex inactive the allowance's pick is claude, naming codex inactive, with no Codex reading consulted and no fresh reading probed, however spent or stale the reading", async (t) => {
  const home = await folder(t);
  const lanesDir = join(home, "lanes"), sessionsDir = join(home, "sessions"), day = join(sessionsDir, "2026", "10", "06");
  await mkdir(lanesDir); await mkdir(day, { recursive: true });
  const inactive = ["codex"];
  for (const given of [null, reading(0), reading(99), reading(100, { rate_limit_reached_type: "weekly" })]) {
    const pick = await pickEngine({ lanesDir, reading: given, now, stopAt: 95, inactive });
    assert.deepEqual(pickShape(pick), ["claude", "inactive"], JSON.stringify(given));
    assert.match(pick.reason, /codex/i);
    assert.match(pick.reason, /inactive/i);
  }
  await writeFile(join(lanesDir, "codex-exhausted-until"), String(now + 600));
  assert.deepEqual(pickShape(await pickEngine({ lanesDir, reading: reading(0), now, stopAt: 95, inactive })), ["claude", "inactive"], "an exhausted marker changes nothing");
  await rm(join(lanesDir, "codex-exhausted-until"));

  await writeFile(join(day, "rollout-old.jsonl"), JSON.stringify({ timestamp: new Date((now - 2 * 3600) * 1000).toISOString(),
    payload: { rate_limits: { secondary: { used_percent: 96, window_minutes: 10080, resets_at: now + 86400 } } } }));
  let probes = 0;
  const refresh = async () => { probes++; };
  const fresh = await pickFresh({ lanesDir, sessionsDir, now, stopAt: 95, inactive, refresh });
  assert.deepEqual(pickShape(fresh), ["claude", "inactive"]);
  assert.match(fresh.reason, /codex.*inactive|inactive.*codex/i);
  assert.equal(probes, 0, "a stale 96% reading is not refreshed for an engine that is off");
  assert.deepEqual(pickShape(await pickFresh({ lanesDir, sessionsDir, now, stopAt: 95, inactive: ["kimi"], refresh })), ["claude", "reading"], "another engine off changes nothing");
  assert.equal(probes, 1, "codex active: its stale reading is refreshed first, as before");
  assert.deepEqual(pickShape(await pickFresh({ lanesDir, sessionsDir, now, stopAt: 95, inactive, override: "kimi", refresh })), ["kimi", "override"], "an active override still wins");
  assert.equal(probes, 1);
});

test("22.9 · lane settings carry the pool file's inactive engines, always-on engine and fallback order", async (t) => {
  const home = await folder(t);
  await mkdir(join(home, ".storytree"));
  const settings = async (engines) => {
    await writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify({ engines }));
    return laneSettings({ home, env: {} });
  };
  const set = await settings({ codex: { model: "c", active: false }, claude: { model: "x" }, kimi: { model: "k" }, alwaysOn: { engine: "kimi", lanes: 1 }, fallback: ["kimi", "claude"] });
  assert.deepEqual([set.inactive, set.alwaysOn, set.fallback], [["codex"], { engine: "kimi", lanes: 1 }, ["kimi", "claude"]]);
  const none = await settings({ switchAt: 95 });
  assert.deepEqual([none.inactive, none.alwaysOn, none.fallback], [[], undefined, []]);
});
