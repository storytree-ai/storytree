import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import * as cloudModule from "./cloud.mjs";
import { CLAIM_GRACE_MS, cloudOverflow, cloudSecrets, FIRE_BACKOFF_MS, fireCloud, judgeLanes, whyNotCloud } from "./cloud.mjs";
import { main, runPool } from "./launch.mjs";
import { ROOMY } from "./fixtures/readings.mjs";

const T0 = Date.parse("2026-11-06T04:00:00Z");
const HELD = { hold: "pause", windows: ["kimi"], reason: "kimi refused: no kimi lane starts until 2026-11-06T05:00:00Z" };

const LISTED = ["capability_listed"];

function work(ids, extra = {}) {
  return {
    increments: ids.map((id, at) => ({ id, arc: `arc_${id}`, arcState: "active", title: id, body: extra.bodies?.[id] ?? "", capabilities: extra.capabilities?.[id] ?? [`capability_${id}`], status: extra.status?.[id] ?? "proposal",
      parked: `2026-10-0${at + 1}T00:00:00Z`, ...(extra.machine?.[id] ? { machine: extra.machine[id] } : {}), ...(extra.disposition?.[id] ? { disposition: extra.disposition[id] } : {}) })),
    holds: { waits: {}, heldOn: {}, waitsFor: extra.waitsFor ?? {} }, claims: extra.claims ?? [],
  };
}

function overflowOf({ config = { enabled: true, cap: 2, trigger: "trig_01abc", reviews: true }, token = "sk-ant-oat01-x", answer, clock = () => T0, lines = [], ledger = {}, body, plugins, history, preps, beats } = {}) {
  const fires = [];
  const cloud = cloudOverflow({
    config, secrets: async () => ({ token }), file: "/lanes/pool-cloud.json", now: clock, say: (line) => lines.push(line), ...(body ? { body } : {}), ...(plugins ? { plugins } : {}), ...(history ? { history } : {}), ...(preps ? { preps } : {}), ...(beats ? { beats } : {}),
    read: async () => { if (!ledger.text) throw Object.assign(new Error("none"), { code: "ENOENT" }); return ledger.text; },
    write: async (_, text) => { ledger.text = text; },
    fire: async (request) => { fires.push(request); return answer ? answer(request) : { session: `session_${request.text}`, url: `https://sessions.example/session_${request.text}` }; },
  });
  return { cloud, fires, lines, ledger };
}

async function poolRun({ found, cloud, looks = 3, paces, engines = 0, cap = 2, clock = () => T0 }) {
  const started = [], lines = [];
  let looked = 0, stop = false;
  await runPool({
    survey: async () => (typeof found === "function" ? found() : found), maxLanes: async () => cap, count: async () => engines, cloud, idleMs: 0,
    pace: async () => (paces ? paces.shift() : HELD), stopFile: "/lanes/pool-stop", exists: async () => stop, now: clock, say: (line) => lines.push(line),
    launch: async (one, { engineUp }) => { started.push(one.id); engineUp(); return 0; },
    sleep: async () => { looked += 1; await new Promise((go) => setImmediate(go)); if (looked >= looks) stop = true; },
  });
  return { started, lines };
}

test("30.4 · while dispatch is held back and the overflow is switched on, the dispatcher fires the cloud task for ready increments up to the cloud cap, naming each by id, and claims nothing; switched off, or with dispatch not held, it fires nothing", async () => {
  const on = overflowOf();
  const { started } = await poolRun({ found: work(["a", "b", "c"]), cloud: on.cloud });
  assert.deepEqual(on.fires.map((fire) => fire.text), ["a", "b"], "two fired, the cap: the third waits");
  assert.deepEqual(on.fires.map((fire) => fire.trigger), ["trig_01abc", "trig_01abc"]);
  assert.deepEqual(started, [], "held: the box itself starts nothing");
  assert.ok(on.lines.some((line) => /cloud lane fired for a \(box saturated\): session session_a/.test(line)), on.lines.join("\n"));
  assert.deepEqual(JSON.parse(on.ledger.text).lanes.map((lane) => [lane.increment, lane.state]), [["a", "live"], ["b", "live"]], "each fire is kept, live");

  const off = overflowOf({ config: { enabled: false, cap: 2, trigger: "trig_01abc" } });
  await poolRun({ found: work(["a"]), cloud: off.cloud });
  assert.deepEqual(off.fires, [], "switched off: no fire");

  const clear = overflowOf();
  const box = await poolRun({ found: work(["a"]), cloud: clear.cloud, paces: [undefined, undefined, undefined], looks: 2 });
  assert.deepEqual(clear.fires, [], "dispatch not held: the box starts its own lanes and fires nothing");
  assert.deepEqual(box.started, ["a"]);

  const ledger = { text: JSON.stringify({ lanes: [{ increment: "z", session: "session_z", at: new Date(T0).toISOString(), state: "live" }], fireErrors: 0 }) };
  const topped = overflowOf({ ledger });
  await poolRun({ found: work(["a", "b", "z"]), cloud: topped.cloud });
  assert.deepEqual(topped.fires.map((fire) => fire.text), ["a"], "the cap counts the lane already live");

  const laptop = overflowOf();
  let looked = 0;
  await runPool({
    survey: async () => work(["a"]), maxLanes: async () => 1, count: async () => 0, cloud: laptop.cloud, idleMs: 0, machineOnly: true,
    pace: async () => HELD, stopFile: "/lanes/pool-stop", exists: async () => looked >= 3, now: () => T0, say: () => {},
    launch: async () => 0, sleep: async () => { looked += 1; await new Promise((go) => setImmediate(go)); },
  });
  assert.deepEqual(laptop.fires, [], "machine-only: no fire");

  const tokenless = overflowOf({ token: "" });
  await poolRun({ found: work(["a"]), cloud: tokenless.cloud });
  assert.deepEqual(tokenless.fires, [], "no token: no fire");
  assert.equal(tokenless.lines.filter((line) => /no trigger or token/.test(line)).length, 1, "said once");
});

async function fullSlotsRun({ cloud, engines, cap, looks, stepMs, idleMs = 120_000, found = work(["a", "b"]), pace = async () => undefined }) {
  const started = [];
  let at = T0, looked = 0, stop = false;
  await runPool({
    survey: async () => found, maxLanes: async () => cap, count: async () => engines, cloud, idleMs, pace,
    stopFile: "/lanes/pool-stop", exists: async () => stop, now: () => at, say: () => {},
    launch: async (one, { engineUp }) => { started.push(one.id); engineUp(); return 0; },
    sleep: async () => { looked += 1; at += stepMs; await new Promise((go) => setImmediate(go)); if (looked >= looks) stop = true; },
  });
  return { started };
}

function stubCloud({ wants = true } = {}) {
  const calls = [];
  return {
    calls,
    wants: async () => wants,
    live: async () => [],
    watching: async () => [],
    overflow: async (found) => { calls.push(found.increments.map((one) => one.id)); },
  };
}

test("30.4 · with no room for another engine, the dispatcher fires the cloud task for ready increments up to the cloud cap, and starts nothing on the box", async () => {
  const on = overflowOf();
  const { started } = await fullSlotsRun({ cloud: on.cloud, engines: 3, cap: 3, looks: 3, stepMs: 0, idleMs: 0, found: work(["a", "b", "c"]) });
  assert.deepEqual(on.fires.map((fire) => fire.text), ["a", "b"], "two fired, the cap: the third waits");
  assert.deepEqual(started, [], "no room: the box itself starts nothing");
  assert.deepEqual(JSON.parse(on.ledger.text).lanes.map((lane) => [lane.increment, lane.state]), [["a", "live"], ["b", "live"]]);

  const over = stubCloud();
  await fullSlotsRun({ cloud: over, engines: 5, cap: 3, looks: 1, stepMs: 0 });
  assert.deepEqual(over.calls, [["a", "b"]], "more engines than the capacity counts as no room, and the overflow gets the survey's ready work");
});

test("30.4 · with no room for another engine, a cloud switched off or at its cap fires nothing", async () => {
  const off = overflowOf({ config: { enabled: false, cap: 2, trigger: "trig_01abc" } });
  await fullSlotsRun({ cloud: off.cloud, engines: 3, cap: 3, looks: 3, stepMs: 0, idleMs: 0 });
  assert.deepEqual(off.fires, [], "switched off: no fire");

  const ledger = { text: JSON.stringify({ lanes: ["x", "y"].map((increment) => ({ increment, session: `session_${increment}`, at: new Date(T0).toISOString(), state: "live" })), fireErrors: 0 }) };
  const capped = overflowOf({ ledger });
  await fullSlotsRun({ cloud: capped.cloud, engines: 3, cap: 3, looks: 3, stepMs: 0, idleMs: 0, found: work(["a", "b", "x", "y"]) });
  assert.deepEqual(capped.fires, [], "two lanes already live under a cap of two: no fire");

  const wanting = stubCloud({ wants: false });
  await fullSlotsRun({ cloud: wanting, engines: 3, cap: 3, looks: 3, stepMs: 0, idleMs: 0 });
  assert.deepEqual(wanting.calls, [], "a cloud that does not want work is never asked to overflow");
});

test("30.4 · with room for another engine, the dispatcher starts the work itself and the cloud overflow is not asked", async () => {
  const cloud = stubCloud();
  const { started } = await fullSlotsRun({ cloud, engines: 2, cap: 3, looks: 2, stepMs: 0, idleMs: 0, found: work(["a"]) });
  assert.deepEqual(started, ["a"]);
  assert.deepEqual(cloud.calls, [], "room for another engine: nothing overflows");
});

test("30.4 · with no room for another engine, looks within one idle interval ask the cloud overflow once, and the next look after the interval asks it again", async () => {
  const cloud = stubCloud();
  await fullSlotsRun({ cloud, engines: 3, cap: 3, looks: 4, stepMs: 20_000, idleMs: 120_000 });
  assert.equal(cloud.calls.length, 1, "four looks spanning 60s of a 120s interval: one overflow look");

  const later = stubCloud();
  await fullSlotsRun({ cloud: later, engines: 3, cap: 3, looks: 7, stepMs: 20_000, idleMs: 120_000 });
  assert.equal(later.calls.length, 2, "a look at 120s after the first asks again: two in all");
});
test("3.40 · a fire is one POST to the cloud task's trigger, its token as the bearer and the increment as the text; it answers the new session and its link", async () => {
  const sent = [];
  const fetch = async (url, init) => { sent.push({ url, init }); return { ok: true, json: async () => ({ type: "routine_fire", claude_code_session_id: "session_01X", claude_code_session_url: "https://sessions.example/session_01X" }) }; };
  assert.deepEqual(await fireCloud({ trigger: "trig_01abc", token: "sk-ant-oat01-x", text: "increment_123", fetch }), { session: "session_01X", url: "https://sessions.example/session_01X" });
  assert.equal(sent[0].url, "https://api.anthropic.com/v1/claude_code/routines/trig_01abc/fire");
  assert.equal(sent[0].init.method, "POST");
  assert.equal(sent[0].init.headers.authorization, "Bearer sk-ant-oat01-x");
  assert.equal(sent[0].init.headers["anthropic-version"], "2023-06-01", "a version the endpoint accepts (it takes every one from 2023-06-01 on)");
  assert.deepEqual(JSON.parse(sent[0].init.body), { text: "increment_123" });

  const refused = async () => ({ ok: false, status: 429, headers: new Map([["retry-after", "120"]]) });
  await assert.rejects(fireCloud({ trigger: "trig_01abc", token: "t", text: "a", fetch: refused }), (error) => error.status === 429 && error.retryAfter === 120);
});

test("3.46 · with a survey that carries no body, each pick's body is read by id before it is judged for the cloud, one unread is skipped, and the lanes not yet landed or failed are named for the survey to follow", async () => {
  const bodies = { box: "Restart the systemd unit on the Mint box.", fine: "Make the CLI's arc list sort by priority.", other: "Sort the questions list." };
  const found = work(["box", "unread", "fine", "other"]);
  for (const one of found.increments) delete one.body;
  const read = [];
  const { cloud, fires, lines, ledger } = overflowOf({ config: { enabled: true, cap: 2, trigger: "trig_01abc", reviews: true }, body: async (one) => {
    read.push(one.id);
    if (one.id === "unread") throw new Error("connection reset");
    return bodies[one.id];
  } });
  await poolRun({ found, cloud });
  assert.deepEqual(fires.map((fire) => fire.text), ["fine", "other"], "the box-only one is judged by its body, read by id");
  assert.deepEqual(read.slice(0, 4), ["box", "unread", "fine", "other"], "each candidate's body, until the cap is met");
  assert.ok(lines.some((line) => /cloud overflow skipped unread: its body is unread \(connection reset\)/.test(line)), lines.join("\n"));
  assert.deepEqual(await cloud.watching(), ["fine", "other"], "the live lanes' increments, for the survey to follow by id");
  ledger.text = JSON.stringify({ lanes: [{ increment: "fine", state: "landed" }, { increment: "other", state: "failed" }, { increment: "gone", state: "handed" }], fireErrors: 0 });
  const { cloud: reread } = overflowOf({ ledger });
  assert.deepEqual(await reread.watching(), ["gone"], "a landed or failed lane is followed no more");
});

test("3.41 · an ineligible increment is never fired: a machine named, read-only or blind work, another project's, or wording naming a box-only need or agent roles", async () => {
  const bodies = {
    gpu: "Measure the lag run on the GPU.", box: "Restart the systemd unit on the Mint box.", roles: "Edit the agent roles in the library, then pnpm build:guidance.",
    looks: "needs: read-only. Count the tests.", fine: "Make the CLI's arc list sort by priority.",
  };
  const found = work(["laptop", "gpu", "box", "roles", "looks", "fine"], { bodies, machine: { laptop: "laptop" } });
  const { cloud, fires } = overflowOf({ config: { enabled: true, cap: 6, trigger: "trig_01abc", reviews: true } });
  await poolRun({ found, cloud });
  assert.deepEqual(fires.map((fire) => fire.text), ["fine"], "only the plain build went to the cloud");

  assert.match(whyNotCloud({ id: "x", capabilities: LISTED, body: "", machine: "laptop" }), /needs laptop/);
  assert.match(whyNotCloud({ id: "x", capabilities: LISTED, body: "Watch the watcher's red." }), /box-only/);
  assert.match(whyNotCloud({ id: "x", capabilities: LISTED, body: "Change .claude/agents/explorer.md" }), /agent roles/);
  assert.match(whyNotCloud({ id: "x", capabilities: LISTED, body: "", project: "storytree-website" }), /storytree-website/);
  assert.match(whyNotCloud({ id: "x", capabilities: LISTED, body: "", plan: true }), /planning/);
  assert.match(whyNotCloud({ id: "x", capabilities: LISTED, title: "Restart the watcher", body: bodies.fine }), /box-only/, "the title is read as well as the body");
  assert.equal(whyNotCloud({ id: "x", capabilities: LISTED, title: "Sort arcs", body: bodies.fine }), undefined);
});

test("3.42 · an increment fired to the cloud is not started on the box while its cloud lane is live, its claim not yet made or made; once its lane fails the box takes it, and it is never fired again", async () => {
  let clock = T0;
  const { cloud, fires } = overflowOf({ clock: () => clock });
  await poolRun({ found: work(["a"]), cloud, clock: () => clock });
  assert.deepEqual(fires.map((fire) => fire.text), ["a"]);

  const early = await poolRun({ found: work(["a", "b"]), cloud, paces: [undefined, undefined, undefined], clock: () => clock });
  assert.deepEqual(early.started, ["b"], "a is running in the cloud: only b starts on the box");

  clock = T0 + 5 * 60_000;
  const claimed = work(["a"], { claims: [{ increment: "a", session: "session_a", holder: "live", since: new Date(clock).toISOString() }] });
  assert.deepEqual(await cloud.live(claimed), ["a"], "claimed and live");
  clock = T0 + 10 * 60_000;
  assert.deepEqual(await cloud.live(work(["a"])), [], "released with no hand-over: no longer live");
  const after = await poolRun({ found: work(["a"]), cloud, paces: [HELD, undefined, undefined], looks: 3, clock: () => clock });
  assert.deepEqual(fires.map((fire) => fire.text), ["a"], "never fired a second time");
  assert.deepEqual(after.started, ["a"], "the box takes it once clear");

  const quiet = overflowOf({ clock: () => clock });
  await quiet.cloud.overflow(work(["c"]), {});
  clock += CLAIM_GRACE_MS + 1;
  assert.deepEqual(await quiet.cloud.live(work(["c"])), ["c"], "no claim within the grace: waiting, still counted as running");
  assert.equal(JSON.parse(quiet.ledger.text).lanes[0].state, "waiting");
  assert.deepEqual(await quiet.cloud.watching(), ["c"], "a waiting lane is watched");
  const waiting = await poolRun({ found: work(["c"]), cloud: quiet.cloud, paces: [undefined, undefined, undefined], looks: 3, clock: () => clock });
  assert.deepEqual(waiting.started, [], "the box never starts the increment while its lane waits");
  assert.deepEqual(quiet.fires.map((fire) => fire.text), ["c"], "and it is not fired again");
});

test("3.43 · a fire error leaves the increment ready, is said once in pool status, and holds every fire until its Retry-After or the back-off passes", async () => {
  let clock = T0;
  let refuse = true;
  const { cloud, fires, lines, ledger } = overflowOf({ clock: () => clock,
    answer: (request) => { if (refuse) throw Object.assign(new Error("HTTP 429"), { status: 429, retryAfter: 600 }); return { session: `session_${request.text}` }; } });
  for (let look = 0; look < 5; look += 1) { await cloud.overflow(work(["a", "b"]), {}); clock += 60_000; }
  assert.equal(fires.length, 1, "one refused fire, then none while its Retry-After runs: no retry storm");
  assert.equal(lines.filter((line) => /cloud fire failed \(HTTP 429\): a stays ready/.test(line)).length, 1, lines.join("\n"));
  assert.deepEqual(await cloud.live(work(["a", "b"])), [], "nothing counted as running: a stays ready for the box");
  assert.equal(JSON.parse(ledger.text).fireErrors, 1);

  clock = T0 + 601_000; refuse = true;
  await cloud.overflow(work(["a"]), {});
  assert.equal(lines.filter((line) => /cloud fire failed/.test(line)).length, 1, "the same failure again is not said again");
  clock += FIRE_BACKOFF_MS + 1; refuse = false;
  await cloud.overflow(work(["a"]), {});
  assert.equal(fires.at(-1).text, "a", "past the hold it fires again");
  assert.deepEqual(await cloud.live(work(["a"])), ["a"]);

  const counted = overflowOf({ ledger: { text: JSON.stringify({ lanes: [], fireErrors: 2 }) }, answer: () => { throw new Error("HTTP 503"); } });
  await counted.cloud.overflow(work(["a"]), {});
  assert.equal(JSON.parse(counted.ledger.text).fireErrors, 3);

  const throwing = { live: async () => [], wants: async () => true, overflow: async () => { throw new Error("library unread"); } };
  const { lines: said } = await poolRun({ found: work(["a"]), cloud: throwing });
  assert.ok(said.some((line) => /cloud overflow skipped \(library unread\)/.test(line)), said.join("\n"));

  const unread = { live: async () => { throw new Error("ledger unreadable"); }, wants: async () => false, overflow: async () => {} };
  const box = await poolRun({ found: work(["a"]), cloud: unread, paces: [undefined, undefined, undefined], looks: 2 });
  assert.deepEqual(box.started, ["a"]);
  assert.ok(box.lines.some((line) => /cloud lanes unread \(ledger unreadable\)/.test(line)), box.lines.join("\n"));
});

test("3.44 · the trial's lanes are counted fired, landed, failed, live and with the watcher, said in pool status as they change, and `launch.mjs cloud` reads them back", async (t) => {
  const lanes = ["a", "b", "c", "d", "e"].map((increment) => ({ increment, session: `session_${increment}`, at: new Date(T0).toISOString(), state: "live" }));
  const found = work(["a", "b", "c", "d", "e"], {
    status: { a: "closed", b: "closed" }, disposition: { a: "landed", b: "withdrawn" },
    waitsFor: { c: [{ releaser: "event", holds: true, note: "PR #9 is open and green and handed to the pool's watcher through the library by session session_c, and closes this on its merge" }] },
    claims: [{ increment: "d", session: "session_d", holder: "idle", since: new Date(T0 + 1000).toISOString() }, { increment: "e", session: "session_e", holder: "live", since: new Date(T0 + 1000).toISOString() }],
  });
  assert.deepEqual(judgeLanes(lanes, found, T0 + 60_000).map((lane) => lane.state), ["landed", "failed", "handed", "failed", "live"]);
  const [gone] = judgeLanes([{ ...lanes[0], increment: "f" }], found, T0 + 60_000);
  assert.deepEqual([gone.state, gone.why], ["failed", "its increment is no longer in the survey"]);

  const ledger = { text: JSON.stringify({ lanes, fireErrors: 1 }) };
  const { cloud, lines } = overflowOf({ ledger, clock: () => T0 + 60_000 });
  assert.deepEqual(await cloud.live(found), ["e"]);
  assert.ok(lines.includes("cloud lanes: 5 fired, 1 landed, 2 failed, 1 live, 0 waiting, 1 with the watcher, 0 finished but still beating; 1 fire error"), lines.join("\n"));
  assert.ok(lines.some((line) => /cloud lane for d failed: its holder session_d reads idle/.test(line)));
  const before = lines.length;
  await cloud.live(found);
  assert.equal(lines.length, before, "nothing changed: nothing said");

  const lanesDir = await mkdtemp(join(tmpdir(), "cloud-readout-"));
  t.after(() => removeTemp(lanesDir));
  await writeFile(join(lanesDir, "pool-cloud.json"), ledger.text);
  const out = [];
  assert.equal(await main(["cloud"], { lanesDir, cloudConfig: { enabled: true, cap: 2, reviews: true }, out: (line) => out.push(line) }), 0);
  assert.equal(out[0], "cloud overflow on, cap 2");
  assert.equal(out[1], "cloud lanes: 5 fired, 1 landed, 2 failed, 1 live, 0 waiting, 1 with the watcher, 0 finished but still beating; 1 fire error");
  assert.ok(out.some((line) => /^ {2}a {2}landed/.test(line)));
  assert.equal(JSON.parse(await readFile(join(lanesDir, "pool-cloud.json"), "utf8")).lanes.length, 5, "reading back changes nothing");

  await writeFile(join(lanesDir, "secrets.json"), JSON.stringify({ CLOUD_TRIGGER_TOKEN: "sk-ant-oat01-y", CLOUD_TRIGGER_ID: "trig_02" }));
  assert.deepEqual(await cloudSecrets(join(lanesDir, "secrets.json")), { token: "sk-ant-oat01-y", trigger: "trig_02" });
  assert.deepEqual(await cloudSecrets(join(lanesDir, "missing.json")), {});
});

test("3.47 · switched on while a cloud lane cannot run the change-reviewer (the switch's reviews is not true), the overflow fires nothing, says why once in pool status, and `launch.mjs cloud` reads it as refused", async (t) => {
  const blind = overflowOf({ config: { enabled: true, cap: 2, trigger: "trig_01abc" } });
  await poolRun({ found: work(["a", "b"]), cloud: blind.cloud });
  assert.deepEqual(blind.fires, [], "no review in the cloud: no fire");
  assert.equal(await blind.cloud.wants(), false, "a held-back dispatcher does not survey for a fire that cannot happen");
  await blind.cloud.overflow(work(["a"]));
  await blind.cloud.overflow(work(["a"]));
  assert.equal(blind.lines.filter((line) => /cannot run the change-reviewer/.test(line)).length, 1, `said once: ${blind.lines.join("\n")}`);

  const reviewing = overflowOf();
  await poolRun({ found: work(["a"]), cloud: reviewing.cloud });
  assert.deepEqual(reviewing.fires.map((fire) => fire.text), ["a"], "reviews: true fires as before");

  const lanesDir = await mkdtemp(join(tmpdir(), "cloud-refused-"));
  t.after(() => removeTemp(lanesDir));
  const out = [];
  assert.equal(await main(["cloud"], { lanesDir, cloudConfig: { enabled: true, cap: 2 }, out: (line) => out.push(line) }), 0);
  assert.match(out[0], /^cloud overflow on, cap 2, refused: a cloud lane cannot run the change-reviewer/);
});

test("3.49 · an increment naming a factory plugin, or a plugin's source path in its text, is not eligible for the cloud, and one with no plugins and plain text stays eligible", async () => {
  assert.match(whyNotCloud({ id: "x", capabilities: LISTED, title: "quality take's mechanical checks read the brief's --diff range", body: "Make quality take read the range.", plugins: ["voice"] }), /factory.*voice|voice.*factory/);
  assert.match(whyNotCloud({ id: "x", capabilities: LISTED, title: "Sort", body: "x", plugins: ["other-plugin"] }), /other-plugin/);
  const path = whyNotCloud({ id: "x", capabilities: LISTED, title: "Fix take", body: "Change plugins/voice/src/commit.ts", plugins: [] });
  assert.match(path, /factory/);
  assert.match(path, /voice/);
  assert.match(whyNotCloud({ id: "x", capabilities: LISTED, title: "Edit plugins/other-plugin/src/a.ts", body: "" }), /other-plugin/);
  assert.equal(whyNotCloud({ id: "x", capabilities: LISTED, title: "Sort arcs", body: "Make the CLI's arc list sort by priority.", plugins: [] }), undefined);
});

test("3.49 · an increment's plugins are the sorted, unique plugins of the stories of its capabilities and its contract links' capabilities", async () => {
  const records = {
    inc: { id: "inc", type: "increment", fields: { capabilities: ["cap1", "gone"], links: ["con1", "note1", "con2", "con3"] } },
    cap1: { id: "cap1", type: "capability", fields: { story: "s1" } },
    cap2: { id: "cap2", type: "capability", fields: { story: "s2" } },
    cap3: { id: "cap3", type: "capability", fields: { story: "s3" } },
    con1: { id: "con1", type: "contract", fields: { capability: "cap2" } },
    con2: { id: "con2", type: "contract", fields: { capability: "cap3" } },
    con3: { id: "con3", type: "contract", fields: { capability: "cap5" } },
    cap5: { id: "cap5", type: "capability", fields: { story: "s6" } },
    s6: { id: "s6", type: "story", fields: { plugin: "micks-dev-loop" } },
    note1: { id: "note1", type: "note", fields: { capability: "cap1", story: "s4" } },
    s1: { id: "s1", type: "story", fields: { plugin: "gamma-plugin" } },
    s2: { id: "s2", type: "story", fields: { plugin: "alpha-plugin" } },
    s3: { id: "s3", type: "story", fields: { plugin: "micks-dev-loop" } },
    s4: { id: "s4", type: "story", fields: { plugin: "never-linked" } },
    bare: { id: "bare", type: "increment", fields: { capabilities: ["cap3b"], links: [] } },
    cap3b: { id: "cap3b", type: "capability", fields: { story: "s5" } },
    s5: { id: "s5", type: "story", fields: {} },
  };
  const library = { get: async (id) => records[id] };
  assert.deepEqual(await cloudModule.readPlugins(library, "inc"), ["alpha-plugin", "gamma-plugin", "micks-dev-loop"], "sorted, unique, from capabilities and contract links only");
  assert.deepEqual(await cloudModule.readPlugins(library, "bare"), [], "a story with no plugin gives none");
});

test("3.49 · the overflow fires only picks whose plugins read empty, and a pick whose plugins are unread is skipped and said once in pool status", async () => {
  const found = work(["plug", "throws", "fine", "other"]);
  const asked = [];
  const { cloud, fires, lines } = overflowOf({ config: { enabled: true, cap: 2, trigger: "trig_01abc", reviews: true }, plugins: async (one) => {
    asked.push(one.id);
    if (one.id === "throws") throw new Error("library down");
    return one.id === "plug" ? ["voice"] : [];
  } });
  await poolRun({ found, cloud });
  assert.deepEqual(fires.map((fire) => fire.text), ["fine", "other"], "the plugin-bound and the unread are not fired");
  assert.deepEqual(asked.slice(0, 4), ["plug", "throws", "fine", "other"], "each pick's plugins are read");
  assert.equal(lines.filter((line) => /cloud overflow skipped throws: its plugins are unread/.test(line)).length, 1, lines.join("\n"));
});

const arcLibrary = (records) => ({
  get: async (id) => {
    if (id === undefined) throw new Error("get needs an id");
    return records[id];
  },
  naming: async (id) => Object.values(records).filter((one) => one.fields.arc === id),
});

test("3.51 · an increment whose capabilities list is empty is refused for the cloud with a reason saying so, whatever its plugins read or its arc says, and the overflow fires nothing for it; one that lists capabilities stays eligible (increment_97c4475f2d00 as fired at 2026-12-02T19:26Z)", async () => {
  const library = arcLibrary({
    increment_97c4475f2d00: { id: "increment_97c4475f2d00", type: "increment", fields: { arc: "arc_9a08a57a0a4c", title: "The weakened-test report raises no hit for an assertion moved unchanged into a helper", body: "Reproduce on increment_21030d2a1979, commit 93aba896 (hits 5641-5647: importing.test.ts:276, making.test.ts:283, assertions moved into assertHandDrawnRedraw, starterPackProbes().pack, FACTORY_NOTES). Count an assertion as kept when its text reappears in the same test file's diff. Remedies friction_29354f6fde44." } },
    arc_9a08a57a0a4c: { id: "arc_9a08a57a0a4c", type: "arc", fields: {} },
    increment_6f623f592f88: { id: "increment_6f623f592f88", type: "increment", fields: { arc: "arc_9a08a57a0a4c", title: "The mutation report plants no break in a line the change moved unchanged" } },
  });
  assert.equal(await cloudModule.readPlugins(library, "increment_97c4475f2d00"), null, "nothing on the arc says where the code lives");
  assert.equal(await cloudModule.readPlugins(arcLibrary({ lone: { id: "lone", type: "increment", fields: {} } }), "lone"), null, "no arc: nothing says where the code lives");
  const plain = { id: "x", title: "Sort arcs", body: "Make the CLI's arc list sort by priority." };
  for (const plugins of [null, [], ["voice"], undefined]) {
    assert.match(whyNotCloud({ ...plain, capabilities: [], plugins }) ?? "", /capabilities list is empty/, `plugins ${JSON.stringify(plugins)} do not make an empty list eligible`);
  }
  assert.equal(whyNotCloud({ ...plain, capabilities: LISTED, plugins: [] }), undefined, "a listed capability keeps it eligible");

  const { cloud, fires } = overflowOf({ plugins: async () => [] });
  await poolRun({ found: work(["unlisted", "fine"], { capabilities: { unlisted: [] } }), cloud });
  assert.deepEqual(fires.map((fire) => fire.text), ["fine"], "the pick with an empty capabilities list is not fired, though its plugins read empty");
});

test("3.51 · an increment with no capabilities and no contract links reads its plugins from the capabilities its arc's other increments list and the stories its arc names, and is refused as factory work naming the plugin", async () => {
  const records = {
    inc: { id: "inc", type: "increment", fields: { arc: "arc1" } },
    arc1: { id: "arc1", type: "arc", fields: { stories: ["storyB"] } },
    sib: { id: "sib", type: "increment", fields: { arc: "arc1", capabilities: ["cap1"] } },
    bare: { id: "bare", type: "increment", fields: { arc: "arc1" } },
    capnote: { id: "capnote", type: "note", fields: { arc: "arc1", capabilities: ["capX"] } },
    elsewhere: { id: "elsewhere", type: "increment", fields: { arc: "arc2", capabilities: ["capX"] } },
    cap1: { id: "cap1", type: "capability", fields: { story: "storyA" } },
    capX: { id: "capX", type: "capability", fields: { story: "storyX" } },
    storyA: { id: "storyA", type: "story", fields: { plugin: "micks-dev-loop" } },
    storyB: { id: "storyB", type: "story", fields: { plugin: "alpha-plugin" } },
    storyX: { id: "storyX", type: "story", fields: { plugin: "never-linked" } },
  };
  const library = arcLibrary(records);
  assert.deepEqual(await cloudModule.readPlugins(library, "inc"), ["alpha-plugin", "micks-dev-loop"], "sorted, unique, from the siblings' capabilities and the arc's stories, not from a note or another arc's increment");
  records.arc1.fields.stories = [];
  assert.deepEqual(await cloudModule.readPlugins(library, "inc"), ["micks-dev-loop"], "a sibling's capability alone");
  records.sib.fields.capabilities = [];
  records.arc1.fields.stories = ["storyA"];
  assert.deepEqual(await cloudModule.readPlugins(library, "inc"), ["micks-dev-loop"], "an arc story alone");
  assert.match(whyNotCloud({ id: "inc", capabilities: LISTED, title: "Sort", body: "x", plugins: ["voice"] }), /factory.*voice|voice.*factory/);
});

test("3.51 · an increment that lists capabilities or links a contract reads its plugins from them alone, not from its arc's other work", async () => {
  const library = arcLibrary({
    own: { id: "own", type: "increment", fields: { arc: "arc1", capabilities: ["capO"] } },
    linked: { id: "linked", type: "increment", fields: { arc: "arc1", links: ["conO"] } },
    sib: { id: "sib", type: "increment", fields: { arc: "arc1", capabilities: ["cap1"] } },
    arc1: { id: "arc1", type: "arc", fields: { stories: ["storyB"] } },
    conO: { id: "conO", type: "contract", fields: { capability: "capO" } },
    capO: { id: "capO", type: "capability", fields: { story: "storyO" } },
    cap1: { id: "cap1", type: "capability", fields: { story: "storyA" } },
    storyO: { id: "storyO", type: "story", fields: { plugin: "own-plugin" } },
    storyA: { id: "storyA", type: "story", fields: { plugin: "micks-dev-loop" } },
    storyB: { id: "storyB", type: "story", fields: { plugin: "alpha-plugin" } },
  });
  assert.deepEqual(await cloudModule.readPlugins(library, "own"), ["own-plugin"]);
  assert.deepEqual(await cloudModule.readPlugins(library, "linked"), ["own-plugin"]);
});

test("3.51 · an increment with no capabilities and no contract links on an arc whose work is all storytree's reads no plugins and stays eligible, and the overflow fires it", async () => {
  const library = arcLibrary({
    inc: { id: "inc", type: "increment", fields: { arc: "arc1" } },
    arc1: { id: "arc1", type: "arc", fields: { stories: ["storyS"] } },
    sib: { id: "sib", type: "increment", fields: { arc: "arc1", capabilities: ["cap1"] } },
    cap1: { id: "cap1", type: "capability", fields: { story: "storyS" } },
    storyS: { id: "storyS", type: "story", fields: {} },
  });
  assert.deepEqual(await cloudModule.readPlugins(library, "inc"), []);
  assert.equal(whyNotCloud({ id: "inc", capabilities: LISTED, title: "Sort arcs", body: "Make the CLI's arc list sort by priority.", plugins: [] }), undefined);
  const { cloud, fires } = overflowOf({ plugins: () => cloudModule.readPlugins(library, "inc") });
  await poolRun({ found: work(["inc"]), cloud });
  assert.deepEqual(fires.map((fire) => fire.text), ["inc"]);
});

const INCIDENTAL_RECORDS = [
  { id: "increment_0b4e745220dd", title: "Factory health, part 1b: name the story that owns the measure door and the factory-health defaults", body: "Plan change (story-author's work, library only, no code): decide which story owns the factory-health measure door and the cross-cutting factory-health measures, and author it if none fits.\n\nHis words, Mick by voice, answering question_17338f3fe79e: \"So I had factory measurements. Um, maybe should be its own story now.\"", word: "factory" },
  { id: "increment_12cc7de98e57", title: "The setup check reads a whoami that does not answer in time as 'could not tell', as connecting Codex does", body: "increment_6855f33dc039 made runsElevated (packages/app-setup/src/connect/codex.ts) read a whoami that does not answer in time as \"could not tell\". The setup check still reads it as a normal terminal, so on a loaded Windows machine the check's \"elevated\" line stays silent when whoami is late.", word: "Windows" },
  { id: "increment_2ad6aec6b07e", title: "CI health's run recorder ties pull-request runs to their pull request and keeps re-run attempts", body: "CI health's run recorder (packages/ci-health/src/ci-times/record.ts) keeps every CI try a change takes, tied to its pull request. A schema change migrates the existing CI times database in place (storytree-ci-times on the Mint box), losing no row.", word: "Mint box" },
  { id: "increment_96c37c8f16b0", title: "The map's bottom strip shows how much friction the factory logged this week", body: "Add a friction count to the map's bottom strip, beside time to merge and plan usage, experimentally: how much friction the factory logged over the strip's week, e.g. \"Friction 9 this week\".", word: "factory" },
];

test("3.56 · an increment whose plugins read empty is eligible for the cloud though its text names the factory, the Mint box or Windows, as the four records of 2026-12-04 do", async () => {
  for (const record of INCIDENTAL_RECORDS) {
    assert.match(`${record.title}\n${record.body}`, new RegExp(record.word, "i"), `${record.id} holds its incidental word`);
    assert.equal(whyNotCloud({ ...record, capabilities: LISTED, plugins: [] }), undefined, `${record.id} stays eligible`);
    assert.match(whyNotCloud({ ...record, capabilities: LISTED, plugins: undefined }), /box-only/, `${record.id} with unread plugins keeps the broad list`);
  }
  for (const word of ["factory", "Mint box", "the box", "watcher", "dispatcher", "laptop", "Windows", "macOS"]) {
    assert.equal(whyNotCloud({ id: "x", capabilities: LISTED, title: "Sort arcs", body: `Make the CLI's arc list sort by priority, as the ${word} reads it.`, plugins: [] }), undefined, `${word} alone is not a box need`);
  }
});

const NAMES_THE_APP = { id: "increment_454257015685", title: "The desktop app loads after a long library outage", body: "Replace the spreads in packages/forest/src/page-reading/page-reading.ts with a reduce." };

test("3.56 · the overflow fires an increment whose plugins read empty and whose text names the factory, the Mint box or the desktop app, and skips one that names a real box need, apps/desktop among them, or names the desktop app while its plugins are unread", async () => {
  const [factory, recorder] = [INCIDENTAL_RECORDS[0], INCIDENTAL_RECORDS[2]];
  const found = work([factory.id, recorder.id, "increment_box", NAMES_THE_APP.id, "increment_shell", "increment_unplaced"]);
  found.increments[0].title = factory.title;
  found.increments[1].title = recorder.title;
  found.increments[3].title = NAMES_THE_APP.title;
  found.increments[5].title = NAMES_THE_APP.title;
  const bodies = { [factory.id]: factory.body, [recorder.id]: recorder.body, increment_box: "Run the dispatcher under systemd on the Mint box.",
    [NAMES_THE_APP.id]: NAMES_THE_APP.body, increment_shell: "Edit apps/desktop/main.ts.", increment_unplaced: NAMES_THE_APP.body };
  const { cloud, fires } = overflowOf({ config: { enabled: true, cap: 6, trigger: "trig_01abc", reviews: true }, body: async (one) => bodies[one.id],
    plugins: async (one) => (one.id === "increment_unplaced" ? null : []) });
  await poolRun({ found, cloud });
  assert.deepEqual(fires.map((fire) => fire.text).sort(), [factory.id, recorder.id, NAMES_THE_APP.id].sort(), "the incidental words fire; systemd, apps/desktop and the unplaced one stay home");
});

test("3.56 · an increment whose plugins read empty stays home as box-only when its text names infra/, systemd, ssh mint, lag runs, a GPU or apps/desktop, and one naming the desktop app does so only while its plugins are unread", async () => {
  const needs = [
    ["infra/", "Change infra/pool.service to restart on failure."],
    ["systemd", "Run the pool service under systemd."],
    ["ssh mint", "Check the log with ssh mint."],
    ["lag runs", "Repeat the lag runs."],
    ["gpu", "Draw the globe on the GPU."],
    ["apps/desktop", "Edit apps/desktop/main.ts."],
  ];
  for (const [marker, body] of needs) {
    assert.match(whyNotCloud({ id: "x", capabilities: LISTED, title: "Sort arcs", body, plugins: [] }), new RegExp(`box-only: it names ${marker}`, "i"), `${marker} keeps it home`);
  }
  assert.equal(whyNotCloud({ ...NAMES_THE_APP, capabilities: LISTED, plugins: [] }), undefined, "the desktop app alone is not a box need");
  for (const plugins of [null, undefined]) {
    assert.match(whyNotCloud({ ...NAMES_THE_APP, capabilities: LISTED, plugins }) ?? "", /^box-only: it names desktop app$/i, `plugins ${plugins} keep the broad list`);
  }
});

test("3.56 · an increment whose plugins read empty keeps its other reasons: a machine, an agent role, read-only work and a factory plugin", async () => {
  assert.match(whyNotCloud({ id: "x", capabilities: LISTED, title: "Sort", body: "The factory logged it.", machine: "laptop", plugins: [] }), /needs laptop/);
  assert.match(whyNotCloud({ id: "x", capabilities: LISTED, title: "Sort", body: "Change .claude/agents/explorer.md for the factory.", plugins: [] }), /agent roles/);
  assert.match(whyNotCloud({ id: "x", capabilities: LISTED, title: "Sort", body: "needs: read-only. The factory.", plugins: [] }), /read-only or blind/);
  assert.match(whyNotCloud({ id: "x", capabilities: LISTED, title: "Sort", body: "The factory.", plugins: ["voice"] }), /factory.*voice/);
});

const LOOK_WORK = [
  ["picture", "Done: take a picture of the map on freshly merged main."],
  ["screenshot", "Done: compare the screenshot with main's."],
  ["look check", "Done: its look check passes."],
  ["pictures", "Done: it takes pictures of the panel."],
];

const INCIDENTAL_PICTURES = [
  "Rename the picture helper in the CLI.",
  "Store the screenshot path field in the record.",
  "Capture the error in the log.",
  "The media table holds pictures.",
];

test("3.41 · an increment whose body says it takes or compares a picture or screenshot, or names a look check, is refused for the cloud as look work, whether its plugins read empty or are unread", async () => {
  for (const plugins of [[], undefined]) {
    for (const [marker, body] of LOOK_WORK) {
      const why = whyNotCloud({ id: "x", capabilities: LISTED, title: "Sort arcs", body, plugins });
      assert.match(why ?? "", /^look work: it names .*\S/i, `${marker} with plugins ${JSON.stringify(plugins)}: ${why}`);
      assert.match(why, new RegExp(marker.replace(/s$/, ""), "i"), `the reason names the matched wording for ${marker}: ${why}`);
    }
  }
  const titled = whyNotCloud({ id: "x", capabilities: LISTED, title: "Compare the screenshot with main's", body: "Sort the arc list by priority.", plugins: [] });
  assert.match(titled ?? "", /^look work: it names .*screenshot/i, "the title is read as well as the body");
});

test("3.41 · the overflow skips an increment whose body takes a picture and fires the plain build beside it", async () => {
  const found = work(["look", "plain"]);
  const bodies = { look: "Done: take a picture of the map on freshly merged main.", plain: "Make the CLI's arc list sort by priority." };
  const { cloud, fires } = overflowOf({ config: { enabled: true, cap: 6, trigger: "trig_01abc", reviews: true }, body: async (one) => bodies[one.id], plugins: async () => [] });
  await poolRun({ found, cloud });
  assert.deepEqual(fires.map((fire) => fire.text), ["plain"], "the picture Done stays home");
});

test("3.56 · an increment whose plugins read empty or are unread stays eligible when its text only mentions a picture, a screenshot or a capture in passing", async () => {
  for (const plugins of [[], undefined]) {
    for (const body of INCIDENTAL_PICTURES) {
      assert.equal(whyNotCloud({ id: "x", capabilities: LISTED, title: "Sort arcs", body, plugins }), undefined, `${body} with plugins ${JSON.stringify(plugins)} stays eligible`);
    }
  }
});

test("3.56 · an increment whose plugins read empty stays home as look work when its text takes or compares a picture or screenshot or names a look check, and keeps its other reasons first", async () => {
  for (const [marker, body] of LOOK_WORK) {
    assert.match(whyNotCloud({ id: "x", capabilities: LISTED, title: "Sort arcs", body, plugins: [] }) ?? "", new RegExp(`^look work: it names .*${marker.replace(/s$/, "")}`, "i"), `${marker} keeps it home`);
  }
  assert.match(whyNotCloud({ id: "x", capabilities: LISTED, title: "Sort", body: "Done: take a picture of the map.", machine: "mint", plugins: [] }), /needs mint/);
});

test("3.56 · the overflow fires an increment whose text mentions a picture in passing and skips one whose Done takes a picture", async () => {
  const found = work(["look", "incidental"]);
  const bodies = { look: "Done: compare the screenshot with main's.", incidental: "Rename the picture helper in the CLI." };
  const { cloud, fires } = overflowOf({ config: { enabled: true, cap: 6, trigger: "trig_01abc", reviews: true }, body: async (one) => bodies[one.id], plugins: async () => [] });
  await poolRun({ found, cloud });
  assert.deepEqual(fires.map((fire) => fire.text), ["incidental"], "the incidental mention fires, the look work stays home");
});

const REPORT = "Fault text.\n\nCloud lane report (2026-11-30). Built, not landed: the change is green but unreviewed.\nMore detail line.";
const REPORT_WHY = "ended without a hand-over: Cloud lane report (2026-11-30). Built, not landed: the change is green but unreviewed.";

function liveLane(extra = {}) {
  return { increment: "a", session: "session_a", at: new Date(T0).toISOString(), state: "live", ...extra };
}

test("3.50 · a cloud lane whose increment was claimed after its fire and released between two surveys fails with its own report's first line, or with the release when there is no report, whatever the grace", async () => {
  const claimedAt = new Date(T0 + 60_000).toISOString();
  for (const late of [10 * 60_000, CLAIM_GRACE_MS + 60 * 60_000]) {
    const asked = [], read = [];
    const { cloud, lines, ledger } = overflowOf({
      ledger: { text: JSON.stringify({ lanes: [liveLane()], fireErrors: 0 }) }, clock: () => T0 + late,
      history: async (lane) => { asked.push([lane.increment, lane.at]); return [{ session: "session_cloud", at: claimedAt }]; },
      body: async (one) => { read.push(one); return REPORT; },
    });
    assert.deepEqual(await cloud.live(work(["a"])), [], "no longer live");
    const [lane] = JSON.parse(ledger.text).lanes;
    assert.deepEqual([lane.state, lane.claimed, lane.why], ["failed", "session_cloud", REPORT_WHY], `after ${late} ms`);
    assert.deepEqual(asked, [["a", new Date(T0).toISOString()]], "the history is asked of the increment since the fire");
    assert.deepEqual(read, [{ id: "a" }], "the body is read by id");
    assert.ok(lines.includes(`cloud lane for a failed: ${REPORT_WHY}`), lines.join("\n"));
  }

  const bare = overflowOf({ ledger: { text: JSON.stringify({ lanes: [liveLane()], fireErrors: 0 }) }, clock: () => T0 + CLAIM_GRACE_MS + 1,
    history: async () => [{ session: "session_cloud", at: claimedAt }], body: async () => "Fault text.\n\nNo report here." });
  await bare.cloud.live(work(["a"]));
  const [none] = JSON.parse(bare.ledger.text).lanes;
  assert.deepEqual([none.state, none.claimed, none.why], ["failed", "session_cloud", "its claim was released with no hand-over"]);
});

test("3.50 · the report read is the last paragraph that starts with Cloud lane report, its first line only; a mention inside another paragraph is not a report", async () => {
  const body = "Cloud lane report (2026-11-29). Earlier try.\nearlier detail\n\nSee the Cloud lane report above.\n\nCloud lane report (2026-11-30). Second try: red.\nlater detail\n\nNote: closing Cloud lane report text mentioned inline.";
  const { cloud, ledger } = overflowOf({ ledger: { text: JSON.stringify({ lanes: [liveLane()], fireErrors: 0 }) }, clock: () => T0 + 60 * 60_000,
    history: async () => [{ session: "session_cloud", at: new Date(T0 + 60_000).toISOString() }], body: async () => body });
  await cloud.live(work(["a"]));
  assert.equal(JSON.parse(ledger.text).lanes[0].why, "ended without a hand-over: Cloud lane report (2026-11-30). Second try: red.");
});

test("3.50 · a lane seen claimed whose claim is gone reads its report as well, one with no standing claim and no history keeps the grace and then waits, and a standing live claim is still live", async () => {
  const seen = overflowOf({ ledger: { text: JSON.stringify({ lanes: [liveLane({ claimed: "session_cloud" })], fireErrors: 0 }) }, clock: () => T0 + 20 * 60_000, body: async () => REPORT });
  assert.deepEqual(await seen.cloud.live(work(["a"])), []);
  const [lane] = JSON.parse(seen.ledger.text).lanes;
  assert.deepEqual([lane.state, lane.claimed, lane.why], ["failed", "session_cloud", REPORT_WHY]);

  const quiet = overflowOf({ ledger: { text: JSON.stringify({ lanes: [liveLane()], fireErrors: 0 }) }, clock: () => T0 + 10 * 60_000, history: async () => [], body: async () => REPORT });
  assert.deepEqual(await quiet.cloud.live(work(["a"])), ["a"], "no claim yet, within the grace: still live");
  assert.equal(JSON.parse(quiet.ledger.text).lanes[0].claimed, undefined);
  const clock = { now: T0 + CLAIM_GRACE_MS + 1 };
  const late = overflowOf({ ledger: { text: JSON.stringify({ lanes: [liveLane()], fireErrors: 0 }) }, clock: () => clock.now, history: async () => [], body: async () => REPORT });
  assert.deepEqual(await late.cloud.live(work(["a"])), ["a"]);
  assert.deepEqual([JSON.parse(late.ledger.text).lanes[0].state, JSON.parse(late.ledger.text).lanes[0].why], ["waiting", undefined]);

  const standing = work(["a"], { claims: [{ increment: "a", session: "session_cloud", holder: "live", since: new Date(T0 + 60_000).toISOString() }] });
  const held = overflowOf({ ledger: { text: JSON.stringify({ lanes: [liveLane()], fireErrors: 0 }) }, clock: () => T0 + 2 * CLAIM_GRACE_MS,
    history: async () => [{ session: "session_cloud", at: new Date(T0 + 60_000).toISOString() }], body: async () => REPORT });
  assert.deepEqual(await held.cloud.live(standing), ["a"], "claimed and held now: live, whatever the history says");
  assert.equal(JSON.parse(held.ledger.text).lanes[0].claimed, "session_cloud");
});

test("3.50 · claimHistory asks the log for the claimed lines of the increment since the fire, in the project, and answers each claim's session and time", async () => {
  const asked = [];
  const log = { lines: async (project, query) => {
    asked.push([project, query]);
    return [{ kind: "claimed", session: "s1", at: "2026-11-30T22:01:00.000Z", increment: "a" }, { kind: "claimed", session: "s2", at: "2026-11-30T22:30:00.000Z", increment: "a", extra: 1 }];
  } };
  const since = "2026-11-30T21:59:00.000Z";
  assert.deepEqual(await cloudModule.claimHistory(log, "storytree", "a", since), [{ session: "s1", at: "2026-11-30T22:01:00.000Z" }, { session: "s2", at: "2026-11-30T22:30:00.000Z" }]);
  assert.deepEqual(asked, [["storytree", { kinds: ["claimed"], where: { increment: "a" }, since }]]);
  assert.deepEqual(await cloudModule.claimHistory({ lines: async () => [] }, "storytree", "a", since), []);
});

test("3.50 · another increment's standing claim does not stand for this lane: its history is read and it is judged by its report, while a claim of its own is not looked back past", async () => {
  const claimedAt = new Date(T0 + 60_000).toISOString();
  const asked = [];
  const found = work(["a", "b"], { claims: [{ increment: "b", session: "session_other", holder: "live", since: claimedAt }] });
  const other = overflowOf({ ledger: { text: JSON.stringify({ lanes: [liveLane()], fireErrors: 0 }) }, clock: () => T0 + CLAIM_GRACE_MS + 60_000,
    history: async (lane) => { asked.push(lane.increment); return [{ session: "session_cloud", at: claimedAt }]; }, body: async () => REPORT });
  assert.deepEqual(await other.cloud.live(found), []);
  const [lane] = JSON.parse(other.ledger.text).lanes;
  assert.deepEqual([lane.state, lane.claimed, lane.why], ["failed", "session_cloud", REPORT_WHY]);
  assert.deepEqual(asked, ["a"]);

  const own = work(["a"], { claims: [{ increment: "a", session: "session_cloud", holder: "live", since: claimedAt }] });
  const mine = overflowOf({ ledger: { text: JSON.stringify({ lanes: [liveLane()], fireErrors: 0 }) }, clock: () => T0 + CLAIM_GRACE_MS + 60_000,
    history: async (lane) => { asked.push(lane.increment); return []; }, body: async () => REPORT });
  assert.deepEqual(await mine.cloud.live(own), ["a"]);
  assert.deepEqual(asked, ["a"], "a lane with its own standing claim is not looked back on");
});

test("3.40 · a lane with no claim 30 minutes after its fire frees no room: under a cap of one the overflow fires nothing and wants nothing, while the lane waits", async () => {
  const lane = { increment: "a", session: "session_a", at: new Date(T0).toISOString(), state: "live" };
  const one = overflowOf({ config: { enabled: true, cap: 1, trigger: "trig_01abc", reviews: true }, ledger: { text: JSON.stringify({ lanes: [lane], fireErrors: 0 }) }, clock: () => T0 + CLAIM_GRACE_MS + 1, history: async () => [] });
  await one.cloud.overflow(work(["a", "b"]), {});
  assert.deepEqual(one.fires, [], "the waiting lane may hold the account's session: nothing fires");
  assert.equal(JSON.parse(one.ledger.text).lanes[0].state, "waiting");
  assert.equal(await one.cloud.wants(), false, "and the cap is taken");
});

test("3.40 · live and waiting lanes take the cap and a failed lane still beating takes none: under a cap of three they leave room for exactly one fire, wants() and overflow() agreeing, and that fire fills it", async () => {
  const MIN = 60_000;
  const iso = (ms) => new Date(ms).toISOString();
  const lane = (increment, state, extra = {}) => ({ increment, session: `session_${increment}`, at: iso(T0), state, ...extra });
  const lanes = [lane("a", "live"), lane("b", "waiting"), lane("c", "failed", { why: "its claim was released with no hand-over", claimed: "session_c", beating: true })];
  const found = work(["a", "b", "c", "d", "e"], { claims: [{ increment: "a", session: "session_a", holder: "live", since: iso(T0 + MIN) }] });
  const one = overflowOf({ config: { enabled: true, cap: 3, trigger: "trig_01abc", reviews: true }, ledger: { text: JSON.stringify({ lanes, fireErrors: 0 }) }, clock: () => T0 + 40 * MIN, history: async () => [],
    beats: async (asking) => (asking.increment === "c" ? { session: "session_c", at: iso(T0 + 39 * MIN) } : undefined) });
  const wanted = await one.cloud.wants();
  await one.cloud.overflow(found, {});
  assert.deepEqual({ wanted, fired: one.fires.map((fire) => fire.text) }, { wanted: true, fired: ["d"] }, "1 live + 1 waiting leave one place of 3: the failed lane's beating session takes none");
  assert.equal(await one.cloud.wants(), false, "1 live + 1 waiting + the new fire fill the cap");
  assert.deepEqual(JSON.parse(one.ledger.text).lanes.map((each) => [each.increment, each.state, each.beating]), [["a", "live", undefined], ["b", "waiting", undefined], ["c", "failed", true], ["d", "live", undefined]]);
});

test("3.40 · landed and with-the-watcher lanes still beating take no place under the cap, from the look that judges them so: beside one live lane under a cap of three the overflow wants to fire, fires two and then wants nothing", async () => {
  const MIN = 60_000;
  const iso = (ms) => new Date(ms).toISOString();
  const lane = (increment, state, extra = {}) => ({ increment, session: `session_${increment}`, at: iso(T0), state, ...extra });
  const lanes = [lane("a", "live"), lane("b", "landed", { beating: true }), lane("c", "handed", { beating: true }), lane("f", "live")];
  const found = work(["a", "b", "c", "f", "d", "e", "g"], {
    claims: [{ increment: "a", session: "session_a", holder: "live", since: iso(T0 + MIN) }],
    waitsFor: { c: [{ releaser: "event", holds: true, note: "PR #9 is open and green and handed to the pool's watcher through the library by session session_c, and closes this on its merge" }] },
    status: { b: "closed", f: "closed" }, disposition: { b: "landed", f: "landed" },
  });
  const one = overflowOf({ config: { enabled: true, cap: 3, trigger: "trig_01abc", reviews: true }, ledger: { text: JSON.stringify({ lanes, fireErrors: 0 }) }, clock: () => T0 + 40 * MIN, history: async () => [],
    beats: async (asking) => (asking.increment === "a" ? undefined : { session: `session_${asking.increment}`, at: iso(T0 + 39 * MIN) }) });
  const wanted = await one.cloud.wants();
  await one.cloud.overflow(found, {});
  assert.deepEqual({ wanted, fired: one.fires.map((fire) => fire.text) }, { wanted: true, fired: ["d", "e"] }, "only the live lanes hold places: f frees its own at the look that judges it landed");
  assert.equal(await one.cloud.wants(), false, "1 live + the two new fires fill the cap");
  assert.deepEqual(JSON.parse(one.ledger.text).lanes.map((each) => [each.increment, each.state, each.beating]), [["a", "live", undefined], ["b", "landed", true], ["c", "handed", true], ["f", "landed", true], ["d", "live", undefined], ["e", "live", undefined]]);
});

test("3.58 · the live cloud prep attempts count against the cloud cap beside the live lanes: with them the overflow fires no more than the room left, and with the cap taken it wants nothing and fires nothing", async () => {
  const none = overflowOf({ preps: async () => 0 });
  await poolRun({ found: work(["a", "b", "c"]), cloud: none.cloud });
  assert.deepEqual(none.fires.map((fire) => fire.text), ["a", "b"], "no prep live: the whole cap of two");

  const one = overflowOf({ preps: async () => 1 });
  assert.equal(await one.cloud.wants(), true, "one prep live under a cap of two: room left, it wants to fire");
  await poolRun({ found: work(["a", "b", "c"]), cloud: one.cloud });
  assert.deepEqual(one.fires.map((fire) => fire.text), ["a"], "one prep live under a cap of two leaves room for one fire");
  assert.equal(await one.cloud.wants(), false, "that fire and the prep now fill the cap");

  const full = overflowOf({ preps: async () => 2 });
  assert.equal(await full.cloud.wants(), false, "the cap taken by preps: it does not want to fire");
  await full.cloud.overflow(work(["a", "b", "c"]), {});
  assert.deepEqual(full.fires, [], "two preps live under a cap of two: nothing fires");

  const ledger = { text: JSON.stringify({ lanes: [{ increment: "z", session: "session_z", at: new Date(T0).toISOString(), state: "live" }], fireErrors: 0 }) };
  const both = overflowOf({ ledger, preps: async () => 1 });
  await poolRun({ found: work(["a", "b", "z"]), cloud: both.cloud });
  assert.deepEqual(both.fires, [], "one live lane and one live prep fill a cap of two");
  assert.equal(await both.cloud.wants(), false);
});

test("3.58 · the pool run with no preps injected counts the live cloud prep attempts in its lanes folder's question-prep journals against the cloud cap: a cloud-routed journal with no outcome takes the room, and with none live the overflow goes on to want a trigger", async (t) => {
  const NO_TRIGGER = "cloud overflow is switched on but has no trigger or token";
  const spillWith = async (journals) => {
    const lanesDir = await mkdtemp(join(tmpdir(), "lane-cloud-preps-"));
    t.after(() => removeTemp(lanesDir));
    await mkdir(join(lanesDir, "question-prep"));
    for (const [name, journal] of Object.entries(journals)) await writeFile(join(lanesDir, "question-prep", `${name}.questions.json`), typeof journal === "string" ? journal : JSON.stringify(journal));
    const lines = [];
    let sleeps = 0;
    assert.equal(await main(["pool"], {
      lanesDir, home: lanesDir, env: { AGENT_POOL_CONFIG: join(lanesDir, "agent-pool.json") }, pid: 4242, now: () => T0, say: (line) => lines.push(line), argsOf: async () => "",
      machineOnly: false, cloudConfig: { enabled: true, cap: 1, reviews: true }, secretsFile: join(lanesDir, "no-secrets.json"),
      maxLanes: async () => 1, count: async () => 1, lanes: async () => [], reading: async () => ROOMY, reserve: async () => undefined,
      pace: async () => undefined, testLine: async () => undefined, policy: async () => {}, looked: async () => {}, codeVersion: async () => undefined,
      projects: () => [{ name: "storytree" }], survey: async () => work(["a"]),
      sleep: async () => { sleeps += 1; if (sleeps === 2) await writeFile(join(lanesDir, "pool-stop"), ""); },
    }), 0);
    return lines;
  };
  const attempt = { questions: ["question_000000000001"], startedAt: "2026-11-06T03:30:00.000Z", unit: "question-prep-1-0a1b2c3d", route: "cloud", cloud: { session: "session_prep" } };
  const idle = await spillWith({});
  assert.ok(idle.some((line) => line.includes(NO_TRIGGER)), `with no prep live the one cloud place is free, so the overflow asks for a trigger:\n${idle.join("\n")}`);
  const finished = await spillWith({ "prep-1": { ...attempt, outcome: { state: "succeeded", at: "2026-11-06T03:40:00.000Z" } }, "prep-2": { ...attempt, route: "box" }, "prep-3": "{" });
  assert.ok(finished.some((line) => line.includes(NO_TRIGGER)), `a finished cloud attempt, a box attempt and an unreadable journal take no cloud place:\n${finished.join("\n")}`);
  const live = await spillWith({ "prep-1": attempt });
  assert.equal(live.some((line) => line.includes(NO_TRIGGER)), false, `one live cloud prep under a cap of one takes the room, so the overflow wants nothing:\n${live.join("\n")}`);
});

const claimOf = (increment) => ({ increment, session: `session_${increment}`, holder: "live", since: new Date(T0).toISOString() });
const cappedLedger = () => ({ text: JSON.stringify({ lanes: ["y", "z"].map((increment) => liveLane({ increment, session: `session_${increment}` })), fireErrors: 0 }) });
const laneStates = (ledger) => JSON.parse(ledger.text).lanes.map((lane) => [lane.increment, lane.state]);
const NO_FREE_SLOT = [["every engine slot taken", 2], ["a slot free but dispatch held back", 0]];

for (const [how, engines] of NO_FREE_SLOT) {
  test(`30.4 · with ${how} and the cloud at its cap, a lane whose increment has finished frees its place and the next ready increment is fired, nothing started on the box`, async () => {
    const ledger = cappedLedger();
    const { cloud, fires } = overflowOf({ ledger });
    const found = work(["y", "z", "a", "b"], { status: { z: "closed" }, disposition: { z: "landed" }, claims: [claimOf("y")] });
    const { started } = await poolRun({ found, cloud, engines });
    assert.deepEqual(fires.map((fire) => fire.text), ["a"], "one place freed under a cap of two: a is fired, b waits");
    assert.deepEqual(laneStates(ledger), [["y", "live"], ["z", "landed"], ["a", "live"]]);
    assert.deepEqual(started, []);
  });
}

test("30.4 · with every engine slot taken or dispatch held back, a cloud at its cap whose lanes are still live fires nothing", async () => {
  for (const [how, engines] of NO_FREE_SLOT) {
    const ledger = cappedLedger();
    const { cloud, fires } = overflowOf({ ledger });
    const { started } = await poolRun({ found: work(["y", "z", "a"], { claims: ["y", "z"].map(claimOf) }), cloud, engines });
    assert.deepEqual(fires, [], how);
    assert.deepEqual(started, [], how);
    assert.deepEqual(laneStates(ledger), [["y", "live"], ["z", "live"]], how);
  }
});

const WIDE = { enabled: true, cap: 6, trigger: "trig_01abc", reviews: true };
const ledgerOf = (...lanes) => ({ text: JSON.stringify({ lanes, fireErrors: 0 }) });
const spentLane = (increment) => liveLane({ increment, session: `session_${increment}`, state: "failed" });
const placesLines = (lines) => lines.filter((line) => /cloud places free/.test(line));

const LEFT_OUT = ["first", "second"];
const SHARED = { first: ["capability_x", "capability_y"], second: ["capability_x"], open: ["capability_x"], also: ["capability_y"], late: ["capability_x"] };
const failingFor = (ids, answer) => async (one) => {
  if (ids.includes(one.id)) throw new Error("connection reset");
  return answer(one);
};

for (const [kind, options, extra] of [
  ["work the cloud refuses", () => ({}), { machine: { first: "mint", second: "mint" } }],
  ["work whose body is unread", () => ({ body: failingFor(LEFT_OUT, (one) => one.body) }), {}],
  ["work whose plugins are unread", () => ({ plugins: failingFor(LEFT_OUT, () => []) }), {}],
  ["work already fired once", () => ({ ledger: ledgerOf(...LEFT_OUT.map(spentLane)) }), {}],
]) {
  test(`3.67 · ${kind} takes no capability from ready work a cloud lane can build, and of two eligible increments sharing a capability only the first is fired in a round`, async () => {
    const found = { ...work(["first", "second", "open", "also", "late"], { capabilities: SHARED, ...extra }), here: "mint" };
    const { cloud, fires } = overflowOf({ config: WIDE, ...options() });
    await cloud.overflow(found, {});
    assert.deepEqual(fires.map((fire) => fire.text), ["open", "also"]);
  });
}

test("3.67 · work the cloud refuses gives up its capability, while a fired increment still live in the cloud, or held by a live session, keeps its own", async () => {
  const found = {
    ...work(["refused", "open", "flying", "beside", "taken", "behind"], {
      capabilities: { refused: ["capability_x"], open: ["capability_x"], flying: ["capability_live"], beside: ["capability_live"], taken: ["capability_held"], behind: ["capability_held"] },
      machine: { refused: "mint" },
      claims: [{ increment: "taken", session: "session_box", holder: "live", since: new Date(T0).toISOString() }],
    }),
    here: "mint",
  };
  const { cloud, fires } = overflowOf({ config: WIDE, ledger: ledgerOf(liveLane({ increment: "flying", session: "session_flying" }), spentLane("taken")) });
  await cloud.overflow(found, {});
  assert.deepEqual(fires.map((fire) => fire.text), ["open"]);
});

test("3.68 · with places free and every ready increment left out, one line gives the places free and counts them by reason, most numerous first and then alphabetically, counting work that shares a capability with a running lane and no running or waiting work", async () => {
  const found = {
    ...work(["pluginless", "bodiless", "spent", "mint_a", "mint_b", "flying", "beside", "waiting"], {
      capabilities: { mint_a: ["capability_mint"], mint_b: ["capability_mint"], flying: ["capability_live"], beside: ["capability_live"] },
      machine: { mint_a: "mint", mint_b: "mint" },
      waitsFor: { waiting: [{ holds: true, releaser: "event", note: "the release" }] },
    }),
    here: "mint",
  };
  const { cloud, fires, lines } = overflowOf({
    config: { ...WIDE, cap: 5 }, preps: async () => 1,
    ledger: ledgerOf(spentLane("spent"), liveLane({ increment: "flying", session: "session_flying" })),
    body: failingFor(["bodiless"], (one) => one.body), plugins: failingFor(["pluginless"], () => []),
  });
  await cloud.overflow(found, {});
  assert.deepEqual(fires, []);
  assert.deepEqual(placesLines(lines), ["cloud places free: 3, no ready increment can be fired: 2 it needs mint; 1 already fired once; 1 it shares a capability with a running lane; 1 its body is unread; 1 its plugins are unread"], lines.join("\n"));
});

test("3.68 · the line is not said again while the set of reasons is the same, whatever the counts or their order, is said when the set changes, a set seen before included, and says no increment is ready when none is", async () => {
  const look = (ids) => ({
    ...work(ids, {
      machine: { mint_a: "mint", mint_b: "mint" },
      bodies: { unit_a: "Run it under systemd.", unit_b: "Run it under systemd." },
      waitsFor: { waiting: [{ holds: true, releaser: "event", note: "the release" }] },
    }),
    here: "mint",
  });
  const { cloud, lines } = overflowOf();
  for (const ids of [["mint_a", "mint_b", "unit_a"], ["mint_a", "unit_a", "unit_b"], ["unit_a", "mint_a"], ["mint_a"], ["mint_a", "mint_b", "unit_a"], ["waiting"], []]) {
    await cloud.overflow(look(ids), {});
  }
  assert.deepEqual(placesLines(lines), [
    "cloud places free: 2, no ready increment can be fired: 2 it needs mint; 1 box-only: it names systemd",
    "cloud places free: 2, no ready increment can be fired: 1 it needs mint",
    "cloud places free: 2, no ready increment can be fired: 2 it needs mint; 1 box-only: it names systemd",
    "cloud places free: 2, no increment is ready",
  ], lines.join("\n"));
});

test("3.68 · a ready increment sharing a capability with a running lane that has no claim yet is counted by one fixed reason, alone and beside a refused one, so another lane or capability does not say it again", async () => {
  const sharing = (ids, extra = {}) => ({
    ...work(ids, { capabilities: { run_a: ["capability_x"], beside_a: ["capability_x"], run_b: ["capability_y"], beside_b: ["capability_y"], beside_c: ["capability_y"] }, ...extra }),
    here: "mint",
  });
  const { cloud, fires, lines } = overflowOf({ config: { ...WIDE, cap: 3 } });
  await cloud.overflow(sharing(["run_a", "beside_a"]), { running: ["run_a"] });
  await cloud.overflow(sharing(["run_b", "beside_b", "beside_c"]), { running: ["run_b"] });
  await cloud.overflow(sharing(["run_a", "beside_a", "mint_a"], { machine: { mint_a: "mint" } }), { running: ["run_a"] });
  assert.deepEqual(fires, []);
  assert.deepEqual(placesLines(lines), [
    "cloud places free: 3, no ready increment can be fired: 1 it shares a capability with a running lane",
    "cloud places free: 3, no ready increment can be fired: 1 it needs mint; 1 it shares a capability with a running lane",
  ], lines.join("\n"));
});

test("3.68 · a look that fires something, whose fire fails, or that finds the cap full says no places line, and a later look with a place free and nothing eligible says it", async () => {
  const mint = { machine: { mint_a: "mint" } };
  const mixed = { ...work(["mint_a", "open"], mint), here: "mint" };
  const only = { ...work(["mint_a"], mint), here: "mint" };
  const said = (free) => [`cloud places free: ${free}, no ready increment can be fired: 1 it needs mint`];

  const firing = overflowOf({ config: WIDE });
  await firing.cloud.overflow(mixed, {});
  assert.deepEqual(firing.fires.map((fire) => fire.text), ["open"]);
  assert.deepEqual(placesLines(firing.lines), [], "something fired, places still free");
  await firing.cloud.overflow(mixed, {});
  assert.deepEqual(placesLines(firing.lines), said(5), firing.lines.join("\n"));

  let clock = T0;
  const failing = overflowOf({ config: WIDE, clock: () => clock, answer: () => { throw new Error("HTTP 500"); } });
  await failing.cloud.overflow(mixed, {});
  assert.deepEqual(placesLines(failing.lines), [], "an eligible increment whose fire failed");
  clock += FIRE_BACKOFF_MS;
  await failing.cloud.overflow(only, {});
  assert.deepEqual(placesLines(failing.lines), said(6), failing.lines.join("\n"));

  let preps = WIDE.cap;
  const full = overflowOf({ config: WIDE, preps: async () => preps });
  await full.cloud.overflow(only, {});
  assert.deepEqual(placesLines(full.lines), [], "the cap full");
  preps = WIDE.cap - 2;
  await full.cloud.overflow(only, {});
  assert.deepEqual(placesLines(full.lines), said(2), full.lines.join("\n"));
});

const stays = (plugins) => `factory work: its code lives in the factory's ${plugins} plugin, which a cloud lane cannot fetch or push`;
const askCloud = ({ title = "Sort arcs", body = "Make the CLI's arc list sort by priority.", plugins = [], ...rest }, ask = whyNotCloud) => ask({ id: "x", capabilities: LISTED, title, body, plugins, ...rest });
const HELD_PLUGINS = ["experiments", "micks-agent-runner", "micks-dev-loop", "session-manager"];

test("14.22 · an increment whose code lives in a plugin that stands in the checkout's own factory/plugins is not kept off a cloud lane for that plugin, whether its stories or its text name it, and every other reason stands", () => {
  for (const name of HELD_PLUGINS) {
    assert.equal(askCloud({ plugins: [name] }), undefined, `${name} named by a story`);
    assert.equal(askCloud({ body: `Change factory/plugins/${name}/src/a.mjs.` }), undefined, `${name} named by a path in the body`);
    assert.equal(askCloud({ title: `Edit plugins/${name}/src/a.mjs` }), undefined, `${name} named by a path in the title`);
  }
  assert.equal(askCloud({ plugins: HELD_PLUGINS }), undefined, "all the held plugins at once");
  const held = { plugins: ["micks-dev-loop"] };
  assert.equal(askCloud({ ...held, machine: "laptop" }), "it needs laptop");
  assert.equal(askCloud({ ...held, body: "Run it under systemd." }), "box-only: it names systemd");
  assert.equal(askCloud({ ...held, body: "Change .claude/agents/explorer.md." }), "it may edit agent roles: it names .claude/agents");
  assert.equal(askCloud({ ...held, body: "Done: take a picture of the map." }), "look work: it names take a picture");
});

test("14.22 · an increment whose code lives in a plugin that does not stand in the checkout's factory/plugins is still kept off a cloud lane, and only such plugins are named", () => {
  assert.equal(askCloud({ plugins: ["voice"] }), stays("voice"));
  assert.equal(askCloud({ body: "Change plugins/voice/src/commit.ts." }), stays("voice"));
  for (const name of ["gcp-spend", "micks-dev", "session-manager-old"]) assert.equal(askCloud({ plugins: [name] }), stays(name), `${name} does not stand there`);
  assert.equal(askCloud({ plugins: ["micks-dev-loop", "voice"] }), stays("voice"), "both named by stories");
  assert.equal(askCloud({ plugins: ["micks-dev-loop"], body: "Change plugins/voice/src/commit.ts." }), stays("voice"), "the held one by a story, the other by a path");
  assert.equal(askCloud({ plugins: ["voice"], body: "Change factory/plugins/session-manager/src/run.js." }), stays("voice"), "the held one by a path, the other by a story");
  assert.equal(askCloud({ plugins: ["voice", "micks-dev-loop", "other-plugin"] }), stays("voice, other-plugin"), "every absent one is named");
});

test("14.22 · the plugins that keep no increment off a cloud lane are those of the checkout the runner stands in, not of the folder it is run from", async (t) => {
  const elsewhere = await mkdtemp(join(tmpdir(), "cloud-elsewhere-"));
  await mkdir(join(elsewhere, "factory", "plugins", "voice"), { recursive: true });
  const standing = await mkdtemp(join(tmpdir(), "cloud-standing-"));
  const plugins = join(standing, "factory", "plugins");
  const runner = join(plugins, "micks-agent-runner", "src");
  await mkdir(join(plugins, "made-up-plugin"), { recursive: true });
  const target = join(standing, "linked-target");
  await mkdir(target);
  await symlink(target, join(plugins, "linked-plugin"), "junction");
  await cp(new URL(".", import.meta.url), runner, { recursive: true });
  const copy = await import(pathToFileURL(join(runner, "cloud.mjs")).href);
  const from = process.cwd();
  t.after(() => removeTemp(elsewhere));
  t.after(() => removeTemp(standing));
  try {
    process.chdir(elsewhere);
    assert.equal(askCloud({ plugins: ["micks-agent-runner"] }), undefined);
    assert.equal(askCloud({ plugins: ["voice"] }), stays("voice"));
    assert.equal(askCloud({ plugins: ["made-up-plugin"] }, copy.whyNotCloud), undefined, "a plugin that stands beside the copied runner");
    assert.equal(askCloud({ plugins: ["linked-plugin"] }, copy.whyNotCloud), undefined, "a linked plugin folder that stands beside the copied runner");
    assert.equal(askCloud({ plugins: ["micks-dev-loop"] }, copy.whyNotCloud), stays("micks-dev-loop"), "a plugin the copied runner's factory/plugins lacks");
  } finally {
    process.chdir(from);
  }
});
