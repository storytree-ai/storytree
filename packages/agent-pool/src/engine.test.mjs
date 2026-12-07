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
  assert.equal((await pick("codex")).engine, "codex");
  assert.equal((await pick(" CODEX ")).engine, "codex");
  assert.equal((await pick("invalid")).engine, "claude");
  for (const marker of [String(now), String(now - 1), "bad"]) {
    await writeFile(join(lanesDir, "codex-exhausted-until"), marker);
    assert.equal((await pick()).engine, "codex");
  }
  assert.equal((await pick("claude")).engine, "claude");
});

test("1.35 · a lane's engine override is read from the pool file's engines.override, which a pick forces; a bare engine-override file in the lanes folder forces nothing", async (t) => {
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
  assert.equal((await settings({ override: "codex" })).override, "codex");
  const elsewhere = join(home, "elsewhere.json");
  await writeFile(elsewhere, JSON.stringify({ lanes: lanesDir, engines: { override: "claude" } }));
  assert.equal(laneSettings({ home, env: { AGENT_POOL_CONFIG: elsewhere } }).override, "claude", "AGENT_POOL_CONFIG names the file it is read from");

  await writeFile(join(lanesDir, "engine-override"), "claude");
  const bare = await settings({ switchAt: 95 });
  const picked = await pickEngine({ ...bare, reading: reading(77), now });
  assert.deepEqual([picked.engine, picked.basis], ["codex", "reading"], "a bare engine-override file forces nothing");
  const fresh = await pickFresh({ ...bare, sessionsDir, now });
  assert.deepEqual([fresh.engine, fresh.basis], ["codex", "none"]);

  const forced = await settings({ switchAt: 95, override: "claude" });
  const pick = await pickEngine({ ...forced, reading: reading(77), now });
  assert.deepEqual([pick.engine, pick.basis], ["claude", "override"], "the override from the pool file wins over a Codex reading");
  assert.equal(pick.reason, `forced by engines.override in ${file}`);
  assert.equal((await pickEngine({ lanesDir, reading: reading(77), now, override: "claude" })).reason, "forced by engines.override in the pool file");
  assert.equal((await settings({ override: "  Claude " })).override, "Claude");
  const freshForced = await pickFresh({ ...forced, sessionsDir, now });
  assert.deepEqual([freshForced.engine, freshForced.basis], ["claude", "override"]);
  await writeFile(join(lanesDir, "engine-override"), "codex");
  assert.equal((await pickEngine({ ...forced, reading: reading(77), now })).engine, "claude", "the pool file's override beats a bare file naming the other engine");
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
