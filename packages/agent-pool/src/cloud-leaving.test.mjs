import assert from "node:assert/strict";
import { test } from "node:test";

import { cloudOverflow } from "./cloud.mjs";
import { runPool } from "./launch.mjs";

const T0 = Date.parse("2026-11-06T04:00:00Z");

const work = (ids) => ({
  increments: ids.map((id, at) => ({ id, arc: `arc_${id}`, arcState: "active", title: id, body: "", capabilities: [`capability_${id}`], status: "proposal", parked: `2026-10-0${at + 1}T00:00:00Z` })),
  holds: { waits: {}, heldOn: {}, waitsFor: {} }, claims: [],
});

const followed = { increment: "z", session: "session_z", at: new Date(T0).toISOString(), state: "live" };

function overflowOf({ lanes = [], during = {} } = {}) {
  const fires = [], lines = [], reached = new Set();
  const ledger = { text: JSON.stringify({ lanes, fireErrors: 0 }) };
  const arrive = (name, value) => async () => { reached.add(name); during[name]?.(); return value; };
  const cloud = cloudOverflow({
    config: { enabled: true, cap: 2, trigger: "trig_01abc", reviews: true },
    secrets: arrive("secrets", { token: "sk-ant-oat01-x" }), preps: arrive("preps", 0), plugins: arrive("plugins", []), beats: arrive("beats", undefined),
    file: "/lanes/pool-cloud.json", now: () => T0, say: (line) => { lines.push(line); during.say?.(line); },
    read: async () => ledger.text,
    write: async (_, text) => { ledger.text = text; },
    fire: async ({ text }) => {
      fires.push(text);
      during.fire?.();
      return { session: `session_${text}`, url: `https://sessions.example/session_${text}` };
    },
  });
  const kept = () => JSON.parse(ledger.text);
  return { cloud, fires, lines, reached, kept };
}

async function overflowed({ name, lanes } = {}, stop) {
  const leaving = new AbortController();
  const during = stop ? { [name]: () => leaving.abort() } : {};
  const run = overflowOf({ lanes, during });
  await run.cloud.overflow(work(["a", "b"]), { attempts: new Map(), running: [], leaving: leaving.signal });
  return run;
}

for (const [what, read] of [
  ["its live lanes' beats", { name: "beats", lanes: [followed] }],
  ["the live cloud preps", { name: "preps" }],
  ["its trigger and token", { name: "secrets" }],
  ["a pick's plugins", { name: "plugins" }],
]) {
  test(`3.70 · a stop that arrives while the cloud overflow reads ${what} fires nothing`, async () => {
    const going = await overflowed(read, false);
    assert.ok(going.reached.has(read.name) && going.fires.length > 0, "with no stop, the read is reached and a lane is fired");
    const stopped = await overflowed(read, true);
    assert.ok(stopped.reached.has(read.name));
    assert.deepEqual(stopped.fires, []);
    assert.deepEqual(stopped.kept().lanes.map((lane) => lane.increment), (read.lanes ?? []).map((lane) => lane.increment));
    assert.equal(stopped.kept().fireErrors, 0);
  });
}

async function twoFires(during) {
  const leaving = new AbortController();
  const run = overflowOf({ during: during(() => leaving.abort()) });
  await run.cloud.overflow(work(["a", "b"]), { attempts: new Map(), running: [], leaving: leaving.signal });
  return run;
}

for (const [when, during] of [
  ["while the first of two fires is being sent", (stop) => ({ fire: stop })],
  ["between two fires, once the first is recorded", (stop) => ({ say: (line) => { if (line.startsWith("cloud lane fired for a ")) stop(); } })],
]) {
  test(`3.70 · a stop that arrives ${when} sends no second, and the first stays in the ledger`, async () => {
    assert.deepEqual((await twoFires(() => ({}))).fires, ["a", "b"]);
    const { fires, kept, lines } = await twoFires(during);
    assert.deepEqual(fires, ["a"]);
    assert.deepEqual(kept().lanes.map((lane) => [lane.increment, lane.session, lane.state]), [["a", "session_a", "live"]]);
    assert.equal(kept().fireErrors, 0);
    assert.ok(lines.some((line) => line.startsWith("cloud lane fired for a ")), lines.join("\n"));
  });
}

test("3.70 · the dispatcher's spill hands the cloud overflow its own stop signal", async () => {
  const leaving = new AbortController();
  const handed = [];
  let stop = false;
  await runPool({
    survey: async () => work(["a"]), maxLanes: async () => 1, count: async () => 1, idleMs: 0, now: () => T0, say: () => {},
    stopFile: "/lanes/pool-stop", exists: async () => stop, leaving: leaving.signal, launch: async () => 0,
    cloud: { wants: async () => true, live: async () => [], watching: async () => [], overflow: async (_found, options) => { handed.push(options.leaving); stop = true; } },
    sleep: async () => { await new Promise((done) => setImmediate(done)); },
  });
  assert.equal(handed.length, 1);
  assert.equal(handed[0], leaving.signal);
});
