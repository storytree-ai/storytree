import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import * as cloudModule from "./cloud.mjs";
import { CLAIM_GRACE_MS, cloudOverflow, cloudSecrets, FIRE_BACKOFF_MS, fireCloud, judgeLanes, whyNotCloud } from "./cloud.mjs";
import { main, runPool } from "./launch.mjs";

const T0 = Date.parse("2026-11-06T04:00:00Z");
const SATURATED = { hold: "pause", windows: ["cpu"], reason: "box saturated: CPU load 19.5 on 12 cores" };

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
    pace: async () => (paces ? paces.shift() : SATURATED), stopFile: "/lanes/pool-stop", exists: async () => stop, now: clock, say: (line) => lines.push(line),
    launch: async (one, { engineUp }) => { started.push(one.id); engineUp(); return 0; },
    sleep: async () => { looked += 1; await new Promise((go) => setImmediate(go)); if (looked >= looks) stop = true; },
  });
  return { started, lines };
}

test("3.40 · while the box reads saturated and the overflow is switched on, the dispatcher fires the cloud task for ready increments up to the cloud cap, naming each by id, and claims nothing; switched off, or with the box clear, it fires nothing", async () => {
  const on = overflowOf();
  const { started } = await poolRun({ found: work(["a", "b", "c"]), cloud: on.cloud });
  assert.deepEqual(on.fires.map((fire) => fire.text), ["a", "b"], "two fired, the cap: the third waits");
  assert.deepEqual(on.fires.map((fire) => fire.trigger), ["trig_01abc", "trig_01abc"]);
  assert.deepEqual(started, [], "saturated: the box itself starts nothing");
  assert.ok(on.lines.some((line) => /cloud lane fired for a \(box saturated\): session session_a/.test(line)), on.lines.join("\n"));
  assert.deepEqual(JSON.parse(on.ledger.text).lanes.map((lane) => [lane.increment, lane.state]), [["a", "live"], ["b", "live"]], "each fire is kept, live");

  const off = overflowOf({ config: { enabled: false, cap: 2, trigger: "trig_01abc" } });
  await poolRun({ found: work(["a"]), cloud: off.cloud });
  assert.deepEqual(off.fires, [], "switched off: no fire");

  const clear = overflowOf();
  const box = await poolRun({ found: work(["a"]), cloud: clear.cloud, paces: [undefined, undefined, undefined], looks: 2 });
  assert.deepEqual(clear.fires, [], "a clear box starts its own lanes and fires nothing");
  assert.deepEqual(box.started, ["a"]);

  const ledger = { text: JSON.stringify({ lanes: [{ increment: "z", session: "session_z", at: new Date(T0).toISOString(), state: "live" }], fireErrors: 0 }) };
  const topped = overflowOf({ ledger });
  await poolRun({ found: work(["a", "b", "z"]), cloud: topped.cloud });
  assert.deepEqual(topped.fires.map((fire) => fire.text), ["a"], "the cap counts the lane already live");

  const laptop = overflowOf();
  let looked = 0;
  await runPool({
    survey: async () => work(["a"]), maxLanes: async () => 1, count: async () => 0, cloud: laptop.cloud, idleMs: 0, machineOnly: true,
    pace: async () => SATURATED, stopFile: "/lanes/pool-stop", exists: async () => looked >= 3, now: () => T0, say: () => {},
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

test("3.40 · with every engine slot taken and the box not saturated, the dispatcher fires the cloud task for ready increments up to the cloud cap, and starts nothing on the box", async () => {
  const on = overflowOf();
  const { started } = await fullSlotsRun({ cloud: on.cloud, engines: 3, cap: 3, looks: 3, stepMs: 0, idleMs: 0, found: work(["a", "b", "c"]) });
  assert.deepEqual(on.fires.map((fire) => fire.text), ["a", "b"], "two fired, the cap: the third waits");
  assert.deepEqual(started, [], "no slot free: the box itself starts nothing");
  assert.deepEqual(JSON.parse(on.ledger.text).lanes.map((lane) => [lane.increment, lane.state]), [["a", "live"], ["b", "live"]]);

  const over = stubCloud();
  await fullSlotsRun({ cloud: over, engines: 5, cap: 3, looks: 1, stepMs: 0 });
  assert.deepEqual(over.calls, [["a", "b"]], "more engines than slots counts as taken, and the overflow gets the survey's ready work");
});

test("3.40 · with every engine slot taken, a cloud switched off or at its cap fires nothing", async () => {
  const off = overflowOf({ config: { enabled: false, cap: 2, trigger: "trig_01abc" } });
  await fullSlotsRun({ cloud: off.cloud, engines: 3, cap: 3, looks: 3, stepMs: 0, idleMs: 0 });
  assert.deepEqual(off.fires, [], "switched off: no fire");

  const ledger = { text: JSON.stringify({ lanes: ["x", "y"].map((increment) => ({ increment, session: `session_${increment}`, at: new Date(T0).toISOString(), state: "live" })), fireErrors: 0 }) };
  const capped = overflowOf({ ledger });
  await fullSlotsRun({ cloud: capped.cloud, engines: 3, cap: 3, looks: 3, stepMs: 0, idleMs: 0 });
  assert.deepEqual(capped.fires, [], "two lanes already live under a cap of two: no fire");

  const wanting = stubCloud({ wants: false });
  await fullSlotsRun({ cloud: wanting, engines: 3, cap: 3, looks: 3, stepMs: 0, idleMs: 0 });
  assert.deepEqual(wanting.calls, [], "a cloud that does not want work is never asked to overflow");
});

test("3.40 · with a box slot free and the box not saturated, the dispatcher starts the work itself and the cloud overflow is not asked", async () => {
  const cloud = stubCloud();
  const { started } = await fullSlotsRun({ cloud, engines: 2, cap: 3, looks: 2, stepMs: 0, idleMs: 0, found: work(["a"]) });
  assert.deepEqual(started, ["a"]);
  assert.deepEqual(cloud.calls, [], "a free slot and a clear box: nothing overflows");
});

test("3.40 · with every engine slot taken, looks within one idle interval ask the cloud overflow once, and the next look after the interval asks it again", async () => {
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
  const after = await poolRun({ found: work(["a"]), cloud, paces: [SATURATED, undefined, undefined], looks: 3, clock: () => clock });
  assert.deepEqual(fires.map((fire) => fire.text), ["a"], "never fired a second time");
  assert.deepEqual(after.started, ["a"], "the box takes it once clear");

  const quiet = overflowOf({ clock: () => clock });
  await quiet.cloud.overflow(work(["c"]), {});
  clock += CLAIM_GRACE_MS + 1;
  assert.deepEqual(await quiet.cloud.live(work(["c"])), [], "no claim within the grace: failed");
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
  assert.ok(lines.includes("cloud lanes: 5 fired, 1 landed, 2 failed, 1 live, 1 with the watcher; 1 fire error"), lines.join("\n"));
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
  assert.equal(out[1], "cloud lanes: 5 fired, 1 landed, 2 failed, 1 live, 1 with the watcher; 1 fire error");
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
  assert.equal(await blind.cloud.wants(), false, "a saturated box does not survey for a fire that cannot happen");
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
  assert.match(whyNotCloud({ id: "x", capabilities: LISTED, title: "quality take's mechanical checks read the brief's --diff range", body: "Make quality take read the range.", plugins: ["micks-dev-loop"] }), /factory.*micks-dev-loop|micks-dev-loop.*factory/);
  assert.match(whyNotCloud({ id: "x", capabilities: LISTED, title: "Sort", body: "x", plugins: ["other-plugin"] }), /other-plugin/);
  const path = whyNotCloud({ id: "x", capabilities: LISTED, title: "Fix take", body: "Change plugins/micks-dev-loop/src/code-review/review/take.ts", plugins: [] });
  assert.match(path, /factory/);
  assert.match(path, /micks-dev-loop/);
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
    return one.id === "plug" ? ["micks-dev-loop"] : [];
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
  for (const plugins of [null, [], ["micks-dev-loop"], undefined]) {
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
  assert.match(whyNotCloud({ id: "inc", capabilities: LISTED, title: "Sort", body: "x", plugins: ["micks-dev-loop"] }), /factory.*micks-dev-loop|micks-dev-loop.*factory/);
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

test("3.56 · the overflow fires an increment whose plugins read empty and whose text names the factory or the Mint box, and still skips one that names a real box need", async () => {
  const [factory, recorder] = [INCIDENTAL_RECORDS[0], INCIDENTAL_RECORDS[2]];
  const found = work([factory.id, recorder.id, "increment_box"]);
  found.increments[0].title = factory.title;
  found.increments[1].title = recorder.title;
  const bodies = { [factory.id]: factory.body, [recorder.id]: recorder.body, increment_box: "Run the dispatcher under systemd on the Mint box." };
  const { cloud, fires } = overflowOf({ config: { enabled: true, cap: 6, trigger: "trig_01abc", reviews: true }, body: async (one) => bodies[one.id], plugins: async () => [] });
  await poolRun({ found, cloud });
  assert.deepEqual(fires.map((fire) => fire.text).sort(), [factory.id, recorder.id].sort(), "the incidental words fire, the systemd one stays home");
});

test("3.56 · an increment whose plugins read empty stays home as box-only when its text names infra/, systemd, ssh mint, lag runs, a GPU, the desktop app or apps/desktop", async () => {
  const needs = [
    ["infra/", "Change infra/pool.service to restart on failure."],
    ["systemd", "Run the pool service under systemd."],
    ["ssh mint", "Check the log with ssh mint."],
    ["lag runs", "Repeat the lag runs."],
    ["gpu", "Draw the globe on the GPU."],
    ["desktop app", "Open the desktop app and click the tab."],
    ["apps/desktop", "Edit apps/desktop/main.ts."],
  ];
  for (const [marker, body] of needs) {
    assert.match(whyNotCloud({ id: "x", capabilities: LISTED, title: "Sort arcs", body, plugins: [] }), new RegExp(`box-only: it names ${marker}`, "i"), `${marker} keeps it home`);
  }
});

test("3.56 · an increment whose plugins read empty keeps its other reasons: a machine, an agent role, read-only work and a factory plugin", async () => {
  assert.match(whyNotCloud({ id: "x", capabilities: LISTED, title: "Sort", body: "The factory logged it.", machine: "laptop", plugins: [] }), /needs laptop/);
  assert.match(whyNotCloud({ id: "x", capabilities: LISTED, title: "Sort", body: "Change .claude/agents/explorer.md for the factory.", plugins: [] }), /agent roles/);
  assert.match(whyNotCloud({ id: "x", capabilities: LISTED, title: "Sort", body: "needs: read-only. The factory.", plugins: [] }), /read-only or blind/);
  assert.match(whyNotCloud({ id: "x", capabilities: LISTED, title: "Sort", body: "The factory.", plugins: ["micks-dev-loop"] }), /factory.*micks-dev-loop/);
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

test("3.50 · a lane seen claimed whose claim is gone reads its report as well, one with no standing claim and no history keeps the grace, and a standing live claim is still live", async () => {
  const seen = overflowOf({ ledger: { text: JSON.stringify({ lanes: [liveLane({ claimed: "session_cloud" })], fireErrors: 0 }) }, clock: () => T0 + 20 * 60_000, body: async () => REPORT });
  assert.deepEqual(await seen.cloud.live(work(["a"])), []);
  const [lane] = JSON.parse(seen.ledger.text).lanes;
  assert.deepEqual([lane.state, lane.claimed, lane.why], ["failed", "session_cloud", REPORT_WHY]);

  const quiet = overflowOf({ ledger: { text: JSON.stringify({ lanes: [liveLane()], fireErrors: 0 }) }, clock: () => T0 + 10 * 60_000, history: async () => [], body: async () => REPORT });
  assert.deepEqual(await quiet.cloud.live(work(["a"])), ["a"], "no claim yet, within the grace: still live");
  assert.equal(JSON.parse(quiet.ledger.text).lanes[0].claimed, undefined);
  const clock = { now: T0 + CLAIM_GRACE_MS + 1 };
  const late = overflowOf({ ledger: { text: JSON.stringify({ lanes: [liveLane()], fireErrors: 0 }) }, clock: () => clock.now, history: async () => [], body: async () => REPORT });
  assert.deepEqual(await late.cloud.live(work(["a"])), []);
  assert.equal(JSON.parse(late.ledger.text).lanes[0].why, "no claim within 30 minutes of its fire");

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

const MIN = 60_000;
const iso = (ms) => new Date(ms).toISOString();
const beatLedger = (lanes, beatsSeen) => JSON.stringify({ lanes, fireErrors: 0, ...(beatsSeen === undefined ? {} : { beatsSeen }) });
const heldBy = (since, session = "session_cloud") => work(["a"], { claims: [{ increment: "a", session, holder: "live", since }] });

test("3.50 · once the ledger has seen a cloud lane's beat, a lane fired after that with no beat and no claim within 10 minutes of its fire fails as never started, and one fired before keeps the 30-minute grace", async () => {
  const NEVER = "never started: no beat and no claim within 10 minutes of its fire";
  const seenAt = iso(T0 - 5 * MIN);
  const lanes = (at) => [liveLane({ at })];
  const run = async (at, late, beatsSeen = seenAt) => {
    const one = overflowOf({ ledger: { text: beatLedger(lanes(at), beatsSeen) }, clock: () => Date.parse(at) + late, history: async () => [], beats: async () => undefined });
    const flying = await one.cloud.live(work(["a"]));
    return { flying, lane: JSON.parse(one.ledger.text).lanes[0], lines: one.lines };
  };

  const early = await run(iso(T0), 10 * MIN - 1);
  assert.deepEqual([early.flying, early.lane.state], [["a"], "live"], "within the 10 minutes");
  const late = await run(iso(T0), 10 * MIN + 1);
  assert.deepEqual([late.flying, late.lane.state, late.lane.why], [[], "failed", NEVER]);
  assert.ok(late.lines.includes(`cloud lane for a failed: ${NEVER}`), late.lines.join("\n"));
  const exact = await run(seenAt, 10 * MIN + 1);
  assert.deepEqual([exact.lane.state, exact.lane.why], ["failed", NEVER], "a lane fired at the moment the first beat was seen is judged by it");

  const before = await run(iso(T0 - 6 * MIN), 11 * MIN);
  assert.deepEqual([before.flying, before.lane.state], [["a"], "live"], "fired before any beat was seen: the 30-minute grace alone");
  const past = await run(iso(T0 - 6 * MIN), CLAIM_GRACE_MS + 1);
  assert.deepEqual([past.lane.state, past.lane.why], ["failed", "no claim within 30 minutes of its fire"]);

  const unseen = await run(iso(T0), 11 * MIN, undefined);
  assert.deepEqual([unseen.flying, unseen.lane.state], [["a"], "live"], "before any beat is seen the 30-minute grace alone judges");
});

test("3.50 · the dispatcher records when it first read any cloud lane's beat, once and in the ledger file, and a beat older than its lane's fire is no beat", async () => {
  const asked = [];
  const fresh = overflowOf({ ledger: { text: beatLedger([liveLane()]) }, clock: () => T0 + 2 * MIN, history: async () => [],
    beats: async (lane) => { asked.push(lane.increment); return { session: "session_cloud", at: iso(T0 + MIN) }; } });
  assert.deepEqual(await fresh.cloud.live(work(["a"])), ["a"], "a lane with a beat and no claim is live");
  assert.deepEqual(asked, ["a"], "the beat is asked of the live lane's increment");
  const stamped = JSON.parse(fresh.ledger.text).beatsSeen;
  assert.ok(Date.parse(stamped) >= T0 + MIN && Date.parse(stamped) <= T0 + 2 * MIN, `beatsSeen is when the beat was read: ${stamped}`);
  assert.equal(JSON.parse(fresh.ledger.text).lanes[0].state, "live", "no lane changed state: the stamp is saved on its own");

  const again = overflowOf({ ledger: fresh.ledger, clock: () => T0 + 3 * MIN, history: async () => [], beats: async () => ({ session: "session_cloud", at: iso(T0 + 2 * MIN) }) });
  await again.cloud.live(work(["a"]));
  assert.equal(JSON.parse(again.ledger.text).beatsSeen, stamped, "the first time only");

  const stale = overflowOf({ ledger: { text: beatLedger([liveLane({ at: iso(T0) })]) }, clock: () => T0 + 11 * MIN, history: async () => [],
    beats: async () => ({ session: "session_old", at: iso(T0 - MIN) }) });
  assert.deepEqual(await stale.cloud.live(work(["a"])), ["a"]);
  assert.equal(JSON.parse(stale.ledger.text).beatsSeen, undefined, "a beat from before the fire is not a beat of this lane: nothing seen");
  const staleAfter = overflowOf({ ledger: { text: beatLedger([liveLane({ at: iso(T0) })], iso(T0 - 5 * MIN)) }, clock: () => T0 + 11 * MIN, history: async () => [],
    beats: async () => ({ session: "session_old", at: iso(T0 - MIN) }) });
  await staleAfter.cloud.live(work(["a"]));
  assert.equal(JSON.parse(staleAfter.ledger.text).lanes[0].why, "never started: no beat and no claim within 10 minutes of its fire", "and does not spare the lane the 10 minutes");
});

test("3.50 · a lane with a beat and no claim yet keeps the 30-minute grace, then fails as never claimed; a lane holding a claim is never failed as never started, with or without a beat", async () => {
  const seenAt = iso(T0 - 5 * MIN);
  const beat = async () => ({ session: "session_cloud", at: iso(T0 + MIN) });
  const waiting = overflowOf({ ledger: { text: beatLedger([liveLane()], seenAt) }, clock: () => T0 + 20 * MIN, history: async () => [], beats: beat });
  assert.deepEqual(await waiting.cloud.live(work(["a"])), ["a"], "a beat and no claim at 20 minutes: still live");
  const done = overflowOf({ ledger: { text: beatLedger([liveLane()], seenAt) }, clock: () => T0 + CLAIM_GRACE_MS + 1, history: async () => [], beats: beat });
  assert.deepEqual(await done.cloud.live(work(["a"])), []);
  assert.equal(JSON.parse(done.ledger.text).lanes[0].why, "no claim within 30 minutes of its fire");

  const silentButHeld = overflowOf({ ledger: { text: beatLedger([liveLane()], seenAt) }, clock: () => T0 + 20 * MIN, history: async () => [], beats: async () => undefined });
  assert.deepEqual(await silentButHeld.cloud.live(heldBy(iso(T0 + 2 * MIN))), ["a"], "a lane that holds a claim and cannot beat is live");
});

test("3.50 · a lane holding a live claim whose beats stopped, its last beat ended or older than a minute, fails as went silent at its last beat's time, holding its claim; a fresh beat keeps it live", async () => {
  const claimed = iso(T0 + 2 * MIN);
  const lastBeat = iso(T0 + 10 * MIN);
  const judge = async (now, beat) => {
    const one = overflowOf({ ledger: { text: beatLedger([liveLane()], iso(T0 - MIN)) }, clock: () => now, history: async () => [], beats: async () => beat });
    const flying = await one.cloud.live(heldBy(claimed));
    return { flying, lane: JSON.parse(one.ledger.text).lanes[0], lines: one.lines };
  };
  const WHY = `went silent at ${lastBeat}, holding its claim`;

  const fresh = await judge(Date.parse(lastBeat) + 59_000, { session: "session_cloud", at: lastBeat });
  assert.deepEqual([fresh.flying, fresh.lane.state, fresh.lane.claimed], [["a"], "live", "session_cloud"], "a beat under a minute old: live");
  const stopped = await judge(Date.parse(lastBeat) + 61_000, { session: "session_cloud", at: lastBeat });
  assert.deepEqual([stopped.flying, stopped.lane.state, stopped.lane.why], [[], "failed", WHY]);
  assert.ok(stopped.lines.includes(`cloud lane for a failed: ${WHY}`), stopped.lines.join("\n"));
  const ended = await judge(Date.parse(lastBeat) + 5_000, { session: "session_cloud", at: lastBeat, ended: iso(Date.parse(lastBeat)) });
  assert.deepEqual([ended.flying, ended.lane.state, ended.lane.why], [[], "failed", WHY], "a last beat that ended: silent at once");

  const unbeaten = await judge(T0 + 40 * MIN, undefined);
  assert.deepEqual([unbeaten.flying, unbeaten.lane.state], [["a"], "live"], "no beat to go silent: a live claim stays live");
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
  await poolRun({ found: work(["a", "b", "c"]), cloud: full.cloud });
  assert.deepEqual(full.fires, [], "two preps live under a cap of two: nothing fires");
  assert.equal(await full.cloud.wants(), false, "the cap taken by preps: it does not want to fire");

  const ledger = { text: JSON.stringify({ lanes: [{ increment: "z", session: "session_z", at: new Date(T0).toISOString(), state: "live" }], fireErrors: 0 }) };
  const both = overflowOf({ ledger, preps: async () => 1 });
  await poolRun({ found: work(["a", "b", "z"]), cloud: both.cloud });
  assert.deepEqual(both.fires, [], "one live lane and one live prep fill a cap of two");
  assert.equal(await both.cloud.wants(), false);
});
