import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import { takeWakes } from "session-manager/wakes";
import { NO_ROOM, ROOMY } from "./fixtures/readings.mjs";
import { blockedBy, boxHoldStarts, boxSurvey, boxWake, holdStart, HOTSPOT, hotspotHolds, watchHotspots } from "./manager-wake.mjs";
import * as limited from "./manager-wake.mjs";

const at = Date.parse("2026-12-11T12:00:00Z");
const RESERVE = { cores: 2, memoryBytes: 3 * 1024 ** 3 };

const holding = () => ({
  arcs: [{ id: "arc_a", state: "active" }],
  increments: [{ id: "i_listed", arc: "arc_a", arcState: "active", status: "proposal", capabilities: ["capability_x"] }],
  holds: { waits: {}, heldOn: {} },
  claims: [{ capability: "capability_x", session: "pull-request-41", holder: "live", since: "2026-12-11T11:00:00Z" }],
  refusals: [],
});

async function lanes(t) {
  const lanesDir = await mkdtemp(join(tmpdir(), "manager-wake-"));
  t.after(() => removeTemp(lanesDir));
  const runs = [];
  const base = { lanesDir, reserve: RESERVE, factory: "/srv/factory", run: async (command, args) => { runs.push([command, args]); }, say: () => {} };
  return { lanesDir, runs, base };
}

test("33.2 · the box's wake is written under the manager-runs wakes folder and, with room above the reserve, starts the woken run as its own systemd unit through the session-manager bin", async (t) => {
  const { lanesDir, runs, base } = await lanes(t);
  const result = await boxWake({ ...base, reading: async () => ROOMY })({ reason: "PR #41 holds capability_x", at: "2026-12-11T11:00:00.000Z" });
  assert.equal(result, "started");
  assert.deepEqual(await takeWakes(join(lanesDir, "manager-runs", "wakes")), [{ reason: "PR #41 holds capability_x", at: "2026-12-11T11:00:00.000Z" }]);
  assert.equal(runs.length, 1);
  const [command, args] = runs[0];
  assert.equal(command, "systemd-run");
  assert.ok(args.includes("--user"));
  assert.ok(args.some((arg) => /^--unit=session-manager-woken-\d+$/.test(arg)), JSON.stringify(args));
  assert.ok(args.includes("--working-directory=/srv/factory"));
  assert.deepEqual(args.slice(-4), ["--import", "tsx", "plugins/session-manager/src/bins/session-manager-run.ts", "--woken"]);
  assert.equal(args.at(-5), process.execPath);
});

test("33.2 · the box's wake below its reserve starts no run and leaves the wake written down for the next run", async (t) => {
  const { lanesDir, runs, base } = await lanes(t);
  const result = await boxWake({ ...base, reading: async () => NO_ROOM })({ reason: "PR #41 holds capability_x", at: "2026-12-11T11:00:00.000Z" });
  assert.equal(result, "written");
  assert.deepEqual(runs, []);
  assert.deepEqual((await takeWakes(join(lanesDir, "manager-runs", "wakes"))).map((one) => one.reason), ["PR #41 holds capability_x"]);
});

test("33.2 · a reading of the box that fails counts as room, so the woken run starts", async (t) => {
  const { runs, base } = await lanes(t);
  const result = await boxWake({ ...base, reading: async () => { throw new Error("no /proc"); } })({ reason: "PR #41 holds capability_x", at: "2026-12-11T11:00:00.000Z" });
  assert.equal(result, "started");
  assert.equal(runs.length, 1);
});

test("34.1 · the box's survey reads the library of each project the pool names, so a library that is not running is its error, never an empty plan", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "manager-wake-nolibrary-"));
  t.after(() => removeTemp(home));
  const was = process.env.STORYTREE_HOME;
  process.env.STORYTREE_HOME = home;
  t.after(() => { if (was === undefined) delete process.env.STORYTREE_HOME; else process.env.STORYTREE_HOME = was; });
  await assert.rejects(() => boxSurvey({ projects: ["storytree"] })(), /storytree isn't running/);
});

const live = (extra) => ({ session: "pull-request-41", holder: "live", since: "2026-12-11T11:00:00Z", ...extra });
const increment = (id, project, capabilities = []) => ({ id, arc: `arc_${project}`, arcState: "active", status: "proposal", capabilities, project });

const twoProjects = () => ({
  arcs: [{ id: "arc_storytree", state: "active", project: "storytree" }, { id: "arc_storytree-website", state: "active", project: "storytree-website" }],
  increments: [increment("increment_one", "storytree-website"), increment("w_waiter", "storytree-website", ["capability_y"]),
    increment("s_waiter", "storytree", ["capability_x"]), increment("s_same", "storytree", ["capability_y"])],
  holds: { waits: {}, heldOn: {} },
  claims: [live({ capability: "capability_y", project: "storytree-website" }), live({ capability: "capability_x", project: "storytree" }), live({ increment: "increment_one", project: "storytree-website" })],
  refusals: [],
});

test("35.2 · given a project, a live claim of the same pull request number tagged with another project holds back nothing", () => {
  const held = blockedBy(twoProjects(), "pull-request-41", "storytree-website");
  assert.deepEqual(held.map((one) => one.capability), ["capability_y"]);
  assert.deepEqual(blockedBy(twoProjects(), "pull-request-41", "storytree").map((one) => one.capability), ["capability_x"]);
});

test("35.2 · given a project, an increment of another project listing the held capability is not a waiter", () => {
  assert.deepEqual(blockedBy(twoProjects(), "pull-request-41", "storytree-website"), [{ capability: "capability_y", waiters: ["w_waiter"] }]);
});

test("35.2 · given no project, every project's claims and increments count, as before", () => {
  const held = blockedBy(twoProjects(), "pull-request-41");
  assert.deepEqual(held.map((one) => one.capability).sort(), ["capability_x", "capability_y"]);
  assert.deepEqual(held.find((one) => one.capability === "capability_y").waiters.sort(), ["s_same", "w_waiter"]);
});

test("34.1 · the box's survey tags each claim with the project it was read in, so two projects' claims of the same pull request session stay apart", async () => {
  const library = (id, claims) => ({ arcs: [{ id: `arc_${id}`, state: "active" }], increments: [increment(id, id)], holds: { waits: {}, heldOn: {} }, claims, refusals: [], failures: [] });
  const libraries = {
    storytree: library("storytree", [live({ capability: "capability_x" })]),
    "storytree-website": library("storytree-website", [live({ capability: "capability_y" }), live({ increment: "w_one" })]),
  };
  const asked = [];
  const found = await boxSurvey({ projects: ["storytree", "storytree-website"], surveyOne: async (project) => { asked.push(project); return libraries[project]; } })();
  assert.deepEqual(asked, ["storytree", "storytree-website"]);
  assert.deepEqual(found.claims.map((one) => [one.session, one.capability ?? one.increment, one.project]),
    [["pull-request-41", "capability_x", "storytree"], ["pull-request-41", "capability_y", "storytree-website"], ["pull-request-41", "w_one", "storytree-website"]]);
  assert.deepEqual(found.increments.map((one) => [one.id, one.project]), [["storytree", "storytree"], ["storytree-website", "storytree-website"]]);
});

test("34.1 · the box's survey resolves under plain node, the watcher's look loop, loading a storytree TypeScript package its read needs", () => {
  const plugin = join(dirname(fileURLToPath(import.meta.url)), "..");
  const script = `
    const { boxSurvey } = await import(${JSON.stringify(pathToFileURL(join(plugin, "src", "manager-wake.mjs")).href)});
    const surveyOne = async () => { await import("@storytree/session-management"); return { increments: [], claims: [] }; };
    try { const found = await boxSurvey({ projects: ["storytree"], surveyOne })(); console.log("SURVEYED " + JSON.stringify(found.increments)); }
    catch (error) { console.log("REJECTED " + (error.code ?? "") + " " + String(error.message).split("\\n")[0]); process.exitCode = 1; }
  `;
  const env = { ...process.env };
  env.NODE_OPTIONS = (env.NODE_OPTIONS ?? "").split(/\s+/).filter((one) => one && !/tsx/.test(one)).join(" ");
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: plugin, encoding: "utf8", env, execArgv: [] });
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  assert.equal(run.stdout.trim(), "SURVEYED []");
});

test("34.1 · the box's survey registers the TypeScript loader once however many looks survey, so a watcher's minutely looks stack no loaders", () => {
  const plugin = join(dirname(fileURLToPath(import.meta.url)), "..");
  const script = `
    import Module, { syncBuiltinESMExports } from "node:module";
    let registered = 0;
    for (const name of ["register", "registerHooks"]) {
      const real = Module[name];
      if (typeof real === "function") Module[name] = (...args) => { registered += 1; return real.apply(Module, args); };
    }
    syncBuiltinESMExports();
    const { boxSurvey } = await import(${JSON.stringify(pathToFileURL(join(plugin, "src", "manager-wake.mjs")).href)});
    const survey = boxSurvey({ projects: ["storytree"], surveyOne: async () => ({ increments: [], claims: [] }) });
    await survey(); await survey(); await survey();
    console.log("REGISTERED " + registered);
  `;
  const env = { ...process.env };
  env.NODE_OPTIONS = (env.NODE_OPTIONS ?? "").split(/\s+/).filter((one) => one && !/tsx/.test(one)).join(" ");
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: plugin, encoding: "utf8", env, execArgv: [] });
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  assert.equal(run.stdout.trim(), "REGISTERED 1");
});

const HOUR = 3_600_000;
const ago = (hours) => new Date(at - hours * HOUR).toISOString();
const waiter = (id, extra = {}) => ({ id, arc: "arc_a", arcState: "active", status: "proposal", capabilities: ["capability_x"], ...extra });
const hot = ({ hours = 7.5, project, extra = {} } = {}) => ({
  arcs: [{ id: "arc_a", state: "active" }],
  increments: [waiter("increment_one", { project }), waiter("w_c", { project }), waiter("w_a", { project }), waiter("w_b", { project })],
  holds: { waits: {}, heldOn: {}, waitsFor: {} },
  claims: [{ session: "pull-request-41", holder: "live", since: ago(hours), capability: "capability_x", under: "increment_one", ...(project ? { project } : {}) }],
  refusals: [],
  ...extra,
});
const waitersOf = (survey) => hotspotHolds(survey).flatMap((one) => one.waiters);

test("34.3 · a capability a live claim holds directly, with 3 ready waiters, is a hotspot naming the holder, the capability, the holding increment, the claim's since and the waiters sorted", () => {
  assert.deepEqual(HOTSPOT, { hours: 6, waiters: 3 });
  const found = hotspotHolds(hot({ project: "storytree" }));
  assert.equal(found.length, 1);
  assert.deepEqual({ ...found[0] }, { session: "pull-request-41", project: "storytree", capability: "capability_x", id: "capability_x", increment: "increment_one", since: ago(7.5), waiters: ["w_a", "w_b", "w_c"] });
});

test("34.3 · a capability on the list of an increment a live claim holds is held through that increment, which is the hotspot's id and holding increment; a direct claim of the same capability wins", () => {
  const through = hot({ extra: { claims: [{ session: "pull-request-41", holder: "live", since: ago(7), increment: "increment_one" }] } });
  const [one, ...rest] = hotspotHolds(through);
  assert.deepEqual(rest, []);
  assert.deepEqual([one.session, one.capability, one.id, one.increment, one.since, one.waiters], ["pull-request-41", "capability_x", "increment_one", "increment_one", ago(7), ["w_a", "w_b", "w_c"]]);
  const both = hot({ extra: { claims: [{ session: "pull-request-41", holder: "live", since: ago(7), increment: "increment_one" }, { session: "pull-request-41", holder: "live", since: ago(9), capability: "capability_x", under: "increment_one" }] } });
  const direct = hotspotHolds(both);
  assert.equal(direct.length, 1);
  assert.deepEqual([direct[0].id, direct[0].since], ["capability_x", ago(9)]);
});

test("34.3 · a capability with fewer than 3 ready waiters, or held by a claim that is not live, is no hotspot; each held capability of a session with enough waiters is its own", () => {
  assert.deepEqual(hotspotHolds(hot({ extra: { increments: hot().increments.slice(0, 3) } })), []);
  assert.deepEqual(hotspotHolds(hot({ extra: { claims: [{ session: "pull-request-41", holder: "gone", since: ago(9), capability: "capability_x", under: "increment_one" }] } })), []);
  const two = hot();
  two.increments.push(...["y_a", "y_b", "y_c"].map((id) => waiter(id, { capabilities: ["capability_y"] })));
  two.claims.push({ session: "pull-request-41", holder: "live", since: ago(8), capability: "capability_y", under: "increment_one" });
  assert.deepEqual(hotspotHolds(two).map((one) => [one.capability, one.waiters]).sort(), [["capability_x", ["w_a", "w_b", "w_c"]], ["capability_y", ["y_a", "y_b", "y_c"]]]);
});

test("34.3 · a waiter is an open increment on an active arc that lists the capability or waits on it, unless it is closed, on a parked arc, claimed live itself, held on a question, waiting for the owner or an event, or waiting on other work", () => {
  const survey = hot();
  survey.arcs.push({ id: "arc_p", state: "parked" });
  survey.increments.push(
    waiter("w_wait_on", { capabilities: [] }),
    waiter("w_gone_claim"),
    waiter("w_closed", { status: "closed" }),
    waiter("w_parked", { arc: "arc_p", arcState: "parked" }),
    waiter("w_claimed", { capabilities: [] }),
    waiter("w_question"),
    waiter("w_owner"),
    waiter("w_event"),
    waiter("w_other_wait", { capabilities: [] }),
    waiter("w_both_waits"),
    waiter("w_refused", { capabilities: [] }),
    waiter("w_unrelated", { capabilities: ["capability_y"] }),
  );
  survey.holds = {
    waits: { w_wait_on: [{ on: "capability_x" }], w_claimed: [{ on: "capability_x" }], w_other_wait: [{ on: "capability_y" }], w_both_waits: [{ on: "capability_x" }, { on: "increment_zzz" }] },
    heldOn: { w_question: ["question_1"] },
    waitsFor: { w_owner: [{ releaser: "owner", note: "do it", holds: true }], w_event: [{ releaser: "event", note: "later", holds: true }], w_released: [{ releaser: "owner", note: "done", holds: false }] },
  };
  survey.increments.push(waiter("w_released"));
  survey.claims.push({ session: "someone-else", holder: "live", since: ago(1), increment: "w_claimed" }, { session: "someone-else", holder: "gone", since: ago(1), increment: "w_gone_claim" });
  survey.refusals = [{ capability: "capability_x", under: "w_refused", holder: "pull-request-41" }];
  assert.deepEqual(waitersOf(survey), ["w_a", "w_b", "w_c", "w_gone_claim", "w_released", "w_wait_on"]);
});

test("34.3 · a waiter is in the claim's project when the claim has one, and the holding increment is never its own waiter", () => {
  const survey = hot({ project: "storytree" });
  survey.increments.push(waiter("w_other_project", { project: "storytree-website" }), waiter("w_no_project"));
  assert.deepEqual(waitersOf(survey), ["w_a", "w_b", "w_c"]);
  assert.ok(!hotspotHolds(hot())[0].waiters.includes("increment_one"));
});

test("34.3 · the red-hold wake's count of held-back work still counts an increment held on a question or waiting for the owner, as before", () => {
  const survey = { arcs: [{ id: "arc_a", state: "active" }], increments: [waiter("increment_one"), waiter("w_question"), waiter("w_owner")],
    holds: { waits: {}, heldOn: { w_question: ["question_1"] }, waitsFor: { w_owner: [{ releaser: "owner", note: "do it", holds: true }] } },
    claims: [{ session: "pull-request-41", holder: "live", since: ago(1), capability: "capability_x" }, { session: "pull-request-41", holder: "live", since: ago(1), increment: "increment_one" }], refusals: [] };
  assert.deepEqual(blockedBy(survey, "pull-request-41").map((one) => [...one.waiters].sort()), [["w_owner", "w_question"]]);
});

const claimed = (session, minutesAgo, extra = {}) => ({ session, at: ago(minutesAgo / 60), ...extra });

test("34.2 · a hold with no claim line by its session at or before its since began at its since", () => {
  const claim = { session: "pull-request-41", since: ago(8) };
  assert.equal(holdStart([], claim), claim.since);
  assert.equal(holdStart([claimed("someone-else", 600), claimed("pull-request-41", 400)], claim), claim.since);
});

test("34.2 · a hold begins at the latest claim line by its session at or before its since, whatever the order of the lines", () => {
  const claim = { session: "pull-request-41", since: ago(8) };
  const lines = [claimed("pull-request-41", 300), claimed("pull-request-41", 540), claimed("someone-else", 500), claimed("pull-request-41", 700)];
  assert.equal(holdStart(lines, claim), ago(9));
});

test("34.2 · a claim taken over from another session begins where that session's own hold began, through every hand-over in the chain", () => {
  const claim = { session: "pull-request-41", since: ago(8) };
  const lines = [
    claimed("pull-request-41", 480, { takenOverFrom: "lane-b" }),
    claimed("lane-b", 600, { takenOverFrom: "lane-a" }),
    claimed("lane-b", 300),
    claimed("lane-a", 720),
    claimed("lane-a", 100),
    claimed("someone-else", 650),
  ];
  assert.equal(holdStart(lines, claim), ago(12));
  assert.equal(holdStart(lines.filter((line) => line.session !== "lane-a"), claim), ago(10));
});

test("34.2 · an earlier claim by the same lane that another session's claim followed is not counted: only the takenOverFrom chain is", () => {
  const claim = { session: "lane-a", since: ago(2) };
  const lines = [claimed("lane-a", 600), claimed("someone-else", 400), claimed("lane-a", 120)];
  assert.equal(holdStart(lines, claim), ago(2));
});

const hotLooks = (overrides = {}) => {
  const state = { spells: {}, writes: 0, wakes: [], lines: [], surveys: 0, asked: [] };
  const options = {
    survey: async () => { state.surveys += 1; return state.found ?? hot(); },
    holdStarts: async (candidates) => { state.asked.push(candidates.map((one) => one.id)); return candidates.map((one) => (state.starts ?? {})[one.id] ?? ago(7.5)); },
    spells: { read: async () => structuredClone(state.spells), write: async (next) => { state.writes += 1; state.spells = structuredClone(next); } },
    wake: async (one) => { state.wakes.push(one); },
    dated: (line) => state.lines.push(line),
    now: () => at,
    ...overrides,
  };
  return { state, options };
};

test("34.1 · a hold 6 h old or more with 3 ready waiters wakes the manager once, the reason naming the holder, the capability, the hold's age in whole hours, the holding increment and every waiter, said as a claim hotspot", async () => {
  const { state, options } = hotLooks();
  await watchHotspots(options);
  assert.deepEqual(state.asked, [["capability_x"]]);
  assert.equal(state.wakes.length, 1);
  const [wake] = state.wakes;
  assert.ok(wake.reason.startsWith("Claim hotspot: "), wake.reason);
  for (const name of ["pull-request-41", "capability_x", "increment_one", "w_a", "w_b", "w_c"]) assert.ok(wake.reason.includes(name), `${name} missing from: ${wake.reason}`);
  assert.match(wake.reason, /\b7 h\b/);
  assert.equal(wake.holder, "pull-request-41");
  assert.equal(wake.capability, "capability_x");
  assert.equal(wake.at, new Date(at).toISOString());
  assert.ok(state.lines.some((line) => /claim hotspot/i.test(line)), state.lines.join("\n"));
  await watchHotspots(options);
  assert.equal(state.wakes.length, 1, "the hold woke the manager again at the next look");
});

const heldBy = (session, extra = {}) => hot({ extra: { claims: [{ session, holder: "live", since: ago(7.5), capability: "capability_x", under: "increment_one", ...extra }] } });
const heldThrough = (session) => hot({ extra: { claims: [{ session, holder: "live", since: ago(7.5), increment: "increment_one" }] } });
const dipped = () => hot({ extra: { increments: hot().increments.slice(0, 3) } });
const released = () => hot({ extra: { claims: [] } });

test("34.1 · the same capability held in two projects is two holds, woken once each; one ending forgets only its own, and it wakes again when held anew", async () => {
  const { state, options } = hotLooks();
  const both = () => {
    const storytree = hot({ project: "storytree" }), website = hot({ project: "storytree-website" });
    return { ...storytree, arcs: storytree.arcs, increments: [...storytree.increments, ...website.increments], claims: [...storytree.claims, ...website.claims] };
  };
  state.found = both();
  await watchHotspots(options);
  await watchHotspots(options);
  assert.equal(state.wakes.length, 2, "each project's hold wakes once");
  state.found = { ...both(), claims: both().claims.filter((claim) => claim.project === "storytree") };
  await watchHotspots(options);
  assert.equal(state.wakes.length, 2);
  state.found = both();
  await watchHotspots(options);
  assert.equal(state.wakes.length, 3, "the project whose hold ended did not wake when held anew");
  assert.equal(state.wakes[2].holder, "pull-request-41");
  assert.match(state.wakes[2].reason, /capability_x/);
});

test("34.1 · a hold passing from its session to its pull request's, keeping its increment, wakes once over every look", async () => {
  const { state, options } = hotLooks();
  state.found = heldBy("lane-a");
  await watchHotspots(options);
  state.found = heldBy("pull-request-41");
  await watchHotspots(options);
  await watchHotspots(options);
  assert.equal(state.wakes.length, 1, "the hold's hand-over woke the manager again");
  assert.equal(state.wakes[0].holder, "lane-a");
});

test("34.1 · a hold held through an increment's claim and handed over to its pull request wakes once, as does one passing between a capability claim and an increment claim", async () => {
  const through = hotLooks();
  through.state.found = heldThrough("lane-a");
  await watchHotspots(through.options);
  through.state.found = heldThrough("pull-request-41");
  await watchHotspots(through.options);
  await watchHotspots(through.options);
  assert.equal(through.state.wakes.length, 1, "an increment claim's hand-over woke the manager again");
  const mixed = hotLooks();
  mixed.state.found = heldBy("lane-a");
  await watchHotspots(mixed.options);
  mixed.state.found = heldThrough("pull-request-41");
  await watchHotspots(mixed.options);
  assert.equal(mixed.state.wakes.length, 1, "a hold passing from a capability claim to its increment's claim woke the manager again");
});

test("34.1 · a pull request's hop of the capability to its fix keeps the hold: no second wake over the hop and the looks after it", async () => {
  const { state, options } = hotLooks();
  const hopped = () => {
    const found = hot();
    found.increments.push(waiter("increment_fix"));
    found.claims = [{ session: "fix-for-increment_fix", holder: "live", since: ago(0.1), capability: "capability_x", under: "increment_fix" }];
    return found;
  };
  state.found = heldBy("pull-request-41");
  await watchHotspots(options);
  state.found = hopped();
  await watchHotspots(options);
  await watchHotspots(options);
  assert.equal(state.wakes.length, 1, "the hop to the fix woke the manager again");
  state.found = released();
  await watchHotspots(options);
  state.found = hopped();
  await watchHotspots(options);
  assert.equal(state.wakes.length, 2, "the fix's hold after the hold ended did not wake as a new hold");
  assert.equal(state.wakes[1].holder, "fix-for-increment_fix");
});

test("34.1 · ready waiters dipping below 3 for a look, or two, and back wake no second time", async () => {
  const { state, options } = hotLooks();
  await watchHotspots(options);
  state.found = dipped();
  await watchHotspots(options);
  state.found = hot({ extra: { increments: hot().increments.slice(0, 1) } });
  await watchHotspots(options);
  state.found = undefined;
  await watchHotspots(options);
  assert.equal(state.wakes.length, 1, "the waiters' dip ended the hold's spell");
});

test("34.1 · a hold changing holder with no hand-over between increments is a new hold and wakes", async () => {
  const { state, options } = hotLooks();
  state.found = heldBy("lane-a");
  await watchHotspots(options);
  state.found = heldBy("lane-b", { under: "increment_two" });
  await watchHotspots(options);
  assert.equal(state.wakes.length, 2);
  assert.equal(state.wakes[1].holder, "lane-b");
  assert.match(state.wakes[1].reason, /increment_two/);
  await watchHotspots(options);
  assert.equal(state.wakes.length, 2);
});

test("34.1 · a hold of the capability by another increment after the first ended is a new hold and wakes, once", async () => {
  const { state, options } = hotLooks();
  await watchHotspots(options);
  state.found = released();
  await watchHotspots(options);
  state.found = heldBy("pull-request-52", { under: "increment_two" });
  await watchHotspots(options);
  await watchHotspots(options);
  assert.equal(state.wakes.length, 2, "a later hold by another increment was taken for the first");
  assert.equal(state.wakes[1].holder, "pull-request-52");
  assert.match(state.wakes[1].reason, /increment_two/);
});

test("34.1 · a hold under 6 h, or one with only 2 ready waiters, wakes nothing; exactly 6 h wakes", async () => {
  const young = hotLooks();
  young.state.starts = { capability_x: ago(5.9) };
  await watchHotspots(young.options);
  assert.deepEqual(young.state.wakes, []);
  assert.deepEqual(young.state.spells, {});
  const few = hotLooks();
  few.state.found = hot({ extra: { increments: hot().increments.slice(0, 3) } });
  await watchHotspots(few.options);
  assert.deepEqual(few.state.wakes, []);
  const edge = hotLooks();
  edge.state.starts = { capability_x: ago(6) };
  await watchHotspots(edge.options);
  assert.equal(edge.state.wakes.length, 1);
  assert.match(edge.state.wakes[0].reason, /\b6 h\b/);
});

test("34.1 · a hold that ends, its capability held by no live claim, has its spell forgotten and written, and a new hold of it wakes again", async () => {
  const { state, options } = hotLooks();
  await watchHotspots(options);
  await watchHotspots(options);
  await watchHotspots(options);
  assert.equal(state.wakes.length, 1, "a hold still going woke the manager again");
  const wrote = state.writes;
  state.found = released();
  await watchHotspots(options);
  assert.equal(state.wakes.length, 1);
  assert.deepEqual(state.spells, {}, "an ended hold stayed recorded");
  assert.ok(state.writes > wrote, "the forgetting was not written");
  state.found = undefined;
  await watchHotspots(options);
  assert.equal(state.wakes.length, 2, "a new hold after the end did not wake");
  state.found = heldBy("pull-request-41", { holder: "gone" });
  await watchHotspots(options);
  assert.deepEqual(state.spells, {}, "a claim that is not live kept the hold");
  state.found = undefined;
  await watchHotspots(options);
  assert.equal(state.wakes.length, 3);
});

test("34.1 · a hold ending forgets only its own spell: another capability still held stays recorded and wakes nothing, and the ended one wakes again when held anew", async () => {
  const { state, options } = hotLooks();
  const found = (withY) => {
    const survey = hot();
    survey.increments.push(...["y_a", "y_b", "y_c"].map((id) => waiter(id, { capabilities: ["capability_y"] })));
    if (withY) survey.claims.push({ session: "pull-request-52", holder: "live", since: ago(9), capability: "capability_y", under: "increment_two" });
    return survey;
  };
  state.found = found(true);
  await watchHotspots(options);
  assert.deepEqual(state.wakes.map((one) => one.capability).sort(), ["capability_x", "capability_y"]);
  state.found = found(false);
  await watchHotspots(options);
  assert.equal(state.wakes.length, 2);
  state.found = found(true);
  await watchHotspots(options);
  assert.deepEqual(state.wakes.map((one) => one.capability).sort(), ["capability_x", "capability_y", "capability_y"], "the hold still going woke again, or the ended one did not");
});

test("34.1 · every hold of every session is its own hotspot, woken separately, and a young hold beside an old one is not woken", async () => {
  const { state, options } = hotLooks();
  const found = hot();
  found.increments.push(...["y_a", "y_b", "y_c"].map((id) => waiter(id, { capabilities: ["capability_y"] })), ...["z_a", "z_b", "z_c"].map((id) => waiter(id, { capabilities: ["capability_z"] })));
  found.claims.push({ session: "pull-request-52", holder: "live", since: ago(10), capability: "capability_y", under: "increment_two" }, { session: "pull-request-53", holder: "live", since: ago(1), capability: "capability_z", under: "increment_three" });
  state.found = found;
  state.starts = { capability_y: ago(10), capability_z: ago(1) };
  await watchHotspots(options);
  assert.deepEqual(state.wakes.map((one) => [one.holder, one.capability]).sort(), [["pull-request-41", "capability_x"], ["pull-request-52", "capability_y"]]);
  await watchHotspots(options);
  assert.equal(state.wakes.length, 2, "a hold still going woke the manager again");
});

test("34.1 · a wake that fails is said and not recorded, so the next look tries again", async () => {
  let failing = true;
  const { state, options } = hotLooks({ wake: async (one) => { state.wakes.push(one); if (failing) throw new Error("no runner here\nsecond line"); } });
  await watchHotspots(options);
  assert.equal(state.wakes.length, 1);
  assert.deepEqual(state.spells, {});
  assert.ok(state.lines.some((line) => line.includes("no runner here") && !line.includes("second line")), state.lines.join("\n"));
  failing = false;
  await watchHotspots(options);
  assert.equal(state.wakes.length, 2);
  await watchHotspots(options);
  assert.equal(state.wakes.length, 2, "a wake that succeeded was not recorded");
});

test("34.1 · a survey that fails is said and changes nothing that look: no wake, no written spells", async () => {
  const { state, options } = hotLooks({ survey: async () => { throw new Error("the library is down\nmore"); } });
  state.spells = { "/pull-request-41/capability_x": { since: ago(1) } };
  await watchHotspots(options);
  assert.deepEqual(state.wakes, []);
  assert.equal(state.writes, 0);
  assert.deepEqual(Object.keys(state.spells), ["/pull-request-41/capability_x"]);
  assert.ok(state.lines.some((line) => /plan survey failed \(the library is down\)/.test(line)), state.lines.join("\n"));
});

test("34.1 · hold starts that cannot be read are said and change nothing that look", async () => {
  const { state, options } = hotLooks({ holdStarts: async () => { throw new Error("the log is gone\nmore"); } });
  state.spells = { "/pull-request-41/capability_x": { since: ago(1) }, "/pull-request-99/capability_old": { since: ago(2) } };
  await watchHotspots(options);
  assert.deepEqual(state.wakes, []);
  assert.equal(state.writes, 0);
  assert.equal(Object.keys(state.spells).length, 2);
  assert.ok(state.lines.some((line) => line.includes("the log is gone")), state.lines.join("\n"));
});

const holdOf = (id, project, session = "pull-request-41") => ({ session, project, capability: id, id, since: ago(8) });

function logs(linesOf) {
  const opened = [], asked = [];
  const openLog = async (project, use) => { opened.push(project); return use({ lines: async (name, filter) => { asked.push([name, filter]); return linesOf(filter.where.capability ?? filter.where.increment); } }); };
  return { opened, asked, openLog };
}

test("34.2 · the box's hold starts open each project's log once, a hold with no project in storytree's own, and read each hold's lines in its project", async () => {
  const { opened, asked, openLog } = logs(() => []);
  await boxHoldStarts({ openLog })([holdOf("capability_a", undefined), holdOf("capability_b", "storytree-website"), holdOf("capability_c", "storytree"), holdOf("capability_d", "storytree-website")]);
  assert.deepEqual([...opened].sort(), ["storytree", "storytree-website"]);
  assert.deepEqual(asked.map(([project, filter]) => [project, filter.where.capability]).sort(), [["storytree", "capability_a"], ["storytree", "capability_c"], ["storytree-website", "capability_b"], ["storytree-website", "capability_d"]]);
});

test("34.2 · the box's hold starts read only the claimed lines of the held id: a capability's by its capability, an increment's by its increment", async () => {
  const { asked, openLog } = logs(() => []);
  await boxHoldStarts({ openLog })([holdOf("capability_a"), { ...holdOf("increment_b"), capability: "capability_a" }]);
  assert.deepEqual(asked.map(([, filter]) => filter).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    [{ kinds: ["claimed"], where: { capability: "capability_a" } }, { kinds: ["claimed"], where: { increment: "increment_b" } }]);
});

test("34.2 · the box's hold starts return each hold's own start by holdStart, in the order of the holds across projects", async () => {
  const claimedBy = { capability_a: [claimed("pull-request-41", 700)], capability_b: [claimed("pull-request-41", 500, { takenOverFrom: "lane-a" }), claimed("lane-a", 900)], increment_c: [] };
  const { openLog } = logs((id) => claimedBy[id] ?? []);
  const holds = [holdOf("capability_a", "storytree"), holdOf("capability_b", "storytree-website"), holdOf("increment_c", "storytree")];
  assert.deepEqual(await boxHoldStarts({ openLog })(holds), [ago(700 / 60), ago(900 / 60), ago(8)]);
});

test("34.2 · the box's hold starts, on the real library of an empty home, fail with the library's own error, never an empty answer", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "manager-wake-nolibrary-"));
  t.after(() => removeTemp(home));
  const was = process.env.STORYTREE_HOME;
  process.env.STORYTREE_HOME = home;
  t.after(() => { if (was === undefined) delete process.env.STORYTREE_HOME; else process.env.STORYTREE_HOME = was; });
  await assert.rejects(() => boxHoldStarts()([holdOf("capability_a", "storytree")]), /storytree isn't running/);
});

const heldFor = (hours, extra = {}) => ({ session: "lane-old", holder: "live", since: ago(hours), increment: "increment_old", ...extra });
const surveyOf = (...claims) => ({ arcs: [], increments: [], holds: { waits: {}, heldOn: {}, waitsFor: {} }, claims, refusals: [] });
const limitLooks = (overrides = {}) => {
  const state = { spells: {}, writes: 0, wakes: [], lines: [], found: surveyOf(heldFor(30)) };
  const options = {
    survey: async () => state.found,
    spells: { read: async () => structuredClone(state.spells), write: async (next) => { state.writes += 1; state.spells = structuredClone(next); } },
    wake: async (one) => { state.wakes.push(one); },
    dated: (line) => state.lines.push(line),
    now: () => at,
    ...overrides,
  };
  return { state, options };
};

test("35.1 · a live session holding a claim 24 h or more wakes the manager once, naming the session, its claim and the hold's age in whole hours, said, and leaves every claim as it was", async () => {
  assert.deepEqual(limited.LIMIT, { hours: 24 });
  const { state, options } = limitLooks();
  state.found = surveyOf(heldFor(30.6));
  const before = structuredClone(state.found);
  await limited.watchLiveLimit(options);
  assert.equal(state.wakes.length, 1);
  const [wake] = state.wakes;
  assert.equal(wake.holder, "lane-old");
  assert.equal(wake.increment, "increment_old");
  assert.equal(wake.at, new Date(at).toISOString());
  for (const name of ["lane-old", "increment_old"]) assert.ok(wake.reason.includes(name), `${name} missing from: ${wake.reason}`);
  assert.match(wake.reason, /\b30 ?(h|hours?)\b/);
  assert.ok(state.lines.some((line) => line.includes("lane-old")), state.lines.join("\n"));
  assert.equal(Object.keys(state.spells).length, 1);
  assert.ok(Object.keys(state.spells)[0].includes("lane-old"));
  assert.deepEqual(state.found, before, "the survey's claims were touched");
  assert.deepEqual(Object.keys(wake).sort(), ["at", "holder", "increment", "reason"]);
});

test("35.1 · a session within 24 h wakes nothing, one at exactly 24 h wakes, and nothing is written for the one within", async () => {
  const young = limitLooks();
  young.state.found = surveyOf(heldFor(23.9));
  await limited.watchLiveLimit(young.options);
  assert.deepEqual(young.state.wakes, []);
  assert.deepEqual(young.state.spells, {});
  assert.equal(young.state.writes, 0);
  const edge = limitLooks();
  edge.state.found = surveyOf(heldFor(24));
  await limited.watchLiveLimit(edge.options);
  assert.equal(edge.state.wakes.length, 1);
  assert.match(edge.state.wakes[0].reason, /\b24 ?(h|hours?)\b/);
});

test("35.1 · a session's hold is as old as its oldest live claim, named by its capability when that is the oldest, one wake for the session whatever its claim count", async () => {
  const { state, options } = limitLooks();
  state.found = surveyOf(heldFor(1), heldFor(30, { increment: undefined, capability: "capability_old", under: "increment_old" }), heldFor(26, { increment: "increment_mid" }));
  await limited.watchLiveLimit(options);
  assert.equal(state.wakes.length, 1);
  assert.ok(state.wakes[0].reason.includes("capability_old"), state.wakes[0].reason);
  assert.doesNotMatch(state.wakes[0].reason, /increment_mid/);
  assert.match(state.wakes[0].reason, /\b30 ?(h|hours?)\b/);
  const young = limitLooks();
  young.state.found = surveyOf(heldFor(30), heldFor(2, { session: "lane-new" }));
  await limited.watchLiveLimit(young.options);
  assert.deepEqual(young.state.wakes.map((one) => one.holder), ["lane-old"]);
});

test("35.1 · a handed-over pull request's session, and a claim that is not live, wake nothing however old", async () => {
  const { state, options } = limitLooks();
  state.found = surveyOf(heldFor(60, { session: "pull-request-41" }), heldFor(60, { session: "lane-gone", holder: "gone" }), heldFor(2, { session: "lane-live" }));
  await limited.watchLiveLimit(options);
  assert.deepEqual(state.wakes, []);
  assert.deepEqual(state.spells, {});
});

test("35.1 · a session past the limit at the next look wakes nothing; once it is no longer past its spell is forgotten and written, and a new spell wakes again", async () => {
  const { state, options } = limitLooks();
  await limited.watchLiveLimit(options);
  await limited.watchLiveLimit(options);
  await limited.watchLiveLimit(options);
  assert.equal(state.wakes.length, 1, "a spell still going woke the manager again");
  state.found = surveyOf();
  await limited.watchLiveLimit(options);
  assert.equal(state.wakes.length, 1);
  assert.deepEqual(state.spells, {}, "a cleared spell stayed recorded");
  state.found = surveyOf(heldFor(25));
  await limited.watchLiveLimit(options);
  assert.equal(state.wakes.length, 2, "a new spell after the clear did not wake");
});

test("35.1 · a session's claims are grouped by project: the same session name past the limit in two projects is two spells, and its young claim in another project does not shorten an old one", async () => {
  const { state, options } = limitLooks();
  state.found = surveyOf(heldFor(30, { project: "storytree" }), heldFor(30, { project: "other" }), heldFor(1, { project: "third" }));
  await limited.watchLiveLimit(options);
  assert.equal(state.wakes.length, 2);
  assert.equal(Object.keys(state.spells).length, 2);
  const split = limitLooks();
  split.state.found = surveyOf(heldFor(30, { project: "storytree" }), heldFor(1, { project: "other", increment: "increment_new" }));
  await limited.watchLiveLimit(split.options);
  assert.equal(split.state.wakes.length, 1);
  assert.ok(!split.state.wakes[0].reason.includes("increment_new"), split.state.wakes[0].reason);
});

test("35.1 · a wake that fails is said and not recorded, so the next look tries again", async () => {
  let failing = true;
  const { state, options } = limitLooks({ wake: async (one) => { state.wakes.push(one); if (failing) throw new Error("no runner here\nsecond line"); } });
  await limited.watchLiveLimit(options);
  assert.equal(state.wakes.length, 1);
  assert.deepEqual(state.spells, {});
  assert.ok(state.lines.some((line) => line.includes("no runner here") && !line.includes("second line")), state.lines.join("\n"));
  failing = false;
  await limited.watchLiveLimit(options);
  assert.equal(state.wakes.length, 2);
  assert.equal(Object.keys(state.spells).length, 1);
});

test("35.1 · a survey that fails is said and changes nothing that look: no wake, no written spells", async () => {
  const { state, options } = limitLooks({ survey: async () => { throw new Error("the library is down\nmore"); } });
  state.spells = { "/lane-old": { since: ago(1) } };
  await limited.watchLiveLimit(options);
  assert.deepEqual(state.wakes, []);
  assert.equal(state.writes, 0);
  assert.deepEqual(Object.keys(state.spells), ["/lane-old"]);
  assert.ok(state.lines.some((line) => /plan survey failed \(the library is down\)/.test(line)), state.lines.join("\n"));
});

const redWaiting = () => ({ ...holding(), claims: [{ capability: "capability_x", session: "pull-request-41", holder: "live", since: ago(40) }] });
const redLooks = (overrides = {}) => {
  const record = { pr: 41, increment: "increment_one", handedAt: ago(30) };
  const state = { saved: [], wakes: [], lines: [], redPrs: new Set([41]), found: redWaiting(), record };
  const options = {
    watched: [record],
    red: (one) => state.redPrs.has(one.pr),
    save: async (one) => { state.saved.push(structuredClone(one)); },
    survey: async () => state.found,
    wake: async (one) => { state.wakes.push(one); },
    dated: (line) => state.lines.push(line),
    now: () => at,
    repoOf: () => "storytree-ai/storytree",
    ...overrides,
  };
  return { state, options };
};

test("35.2 · a red hand-off handed over more than 24 h ago whose claim holds back work wakes the manager once, naming the pull request, the hold's age and the work waiting, saves the hold on its record, and keeps the claim", async () => {
  const { state, options } = redLooks();
  const before = structuredClone(state.found);
  await limited.watchRedHolds(options);
  assert.equal(state.wakes.length, 1);
  const [wake] = state.wakes;
  assert.equal(wake.pr, 41);
  assert.equal(wake.increment, "increment_one");
  assert.equal(wake.at, new Date(at).toISOString());
  assert.ok(wake.reason.includes("41"), wake.reason);
  assert.ok(wake.reason.includes("i_listed"), wake.reason);
  assert.match(wake.reason, /\b30 ?(h|hours?)\b/);
  assert.deepEqual(state.record.redHold, { since: new Date(at).toISOString() });
  assert.equal(state.saved.length, 1);
  assert.deepEqual(state.saved[0].redHold, { since: new Date(at).toISOString() });
  assert.ok(state.lines.some((line) => line.includes("41")), state.lines.join("\n"));
  assert.deepEqual(state.found, before, "the survey's claims were touched");
});

test("35.2 · a hold wakes once: a look still red wakes nothing, and neither does red again after a green look", async () => {
  const { state, options } = redLooks();
  await limited.watchRedHolds(options);
  await limited.watchRedHolds(options);
  state.redPrs.clear();
  await limited.watchRedHolds(options);
  state.redPrs.add(41);
  await limited.watchRedHolds(options);
  assert.equal(state.wakes.length, 1, "a hold woke the manager again");
  assert.equal(state.saved.length, 1);
  assert.ok(state.record.redHold, "green forgot the hold");
});

test("35.2 · a green hand-off, one whose claim holds back nothing, and one handed over within 24 h wake nothing and are not saved", async () => {
  const green = redLooks();
  green.state.redPrs.clear();
  await limited.watchRedHolds(green.options);
  const idle = redLooks();
  idle.state.found = { ...redWaiting(), increments: [] };
  await limited.watchRedHolds(idle.options);
  const noClaim = redLooks();
  noClaim.state.found = { ...redWaiting(), claims: [] };
  await limited.watchRedHolds(noClaim.options);
  const recent = redLooks();
  recent.state.record.handedAt = ago(23.9);
  await limited.watchRedHolds(recent.options);
  for (const one of [green, idle, noClaim, recent]) {
    assert.deepEqual(one.state.wakes, []);
    assert.deepEqual(one.state.saved, []);
    assert.equal(one.state.record.redHold, undefined);
  }
});

test("35.2 · a red hand-off is judged on its own claim: another pull request's claim holding back work wakes nothing for it, and each red hold wakes for itself", async () => {
  const { state, options } = redLooks();
  const other = { pr: 42, increment: "increment_two", handedAt: ago(30) };
  const alone = { pr: 43, increment: "increment_three", handedAt: ago(30) };
  state.redPrs.add(42).add(43);
  options.watched.push(other, alone);
  const waiting = redWaiting();
  state.found = { ...waiting, increments: [...waiting.increments, { ...waiting.increments[0], id: "i_listed_y", capabilities: ["capability_y"] }], claims: [...waiting.claims, { capability: "capability_y", session: "pull-request-42", holder: "live", since: ago(40) }] };
  await limited.watchRedHolds(options);
  assert.deepEqual(state.wakes.map((one) => one.pr), [41, 42]);
  assert.equal(alone.redHold, undefined);
});

test("35.2 · a red hand-off is judged in the project its own increment is tagged with in the survey: another project's claim of the same pull request number wakes nothing, and its work is not named", async () => {
  const { state, options } = redLooks();
  state.found = twoProjects();
  await limited.watchRedHolds(options);
  assert.equal(state.wakes.length, 1);
  assert.match(state.wakes[0].reason, /w_waiter/);
  assert.doesNotMatch(state.wakes[0].reason, /s_waiter|s_same/, state.lines.join("\n"));
  const quiet = redLooks();
  quiet.state.found = twoProjects();
  quiet.state.found.claims = quiet.state.found.claims.filter((one) => one.project !== "storytree-website");
  await limited.watchRedHolds(quiet.options);
  assert.deepEqual(quiet.state.wakes, [], "a claim of another project's pull request woke the manager");
  assert.equal(quiet.state.record.redHold, undefined);
});

test("35.2 · the red-hold wake's reason names the hand-off's repository after its pull request", async () => {
  const { state, options } = redLooks({ repoOf: () => "acme/shop" });
  state.found = twoProjects();
  await limited.watchRedHolds(options);
  assert.equal(state.wakes.length, 1);
  assert.ok(state.wakes[0].reason.startsWith("PR #41 on acme/shop "), state.wakes[0].reason);
});

test("35.2 · a wake that fails is said and not recorded, so the next look tries again", async () => {
  let failing = true;
  const { state, options } = redLooks({ wake: async (one) => { state.wakes.push(one); if (failing) throw new Error("no runner here\nsecond line"); } });
  await limited.watchRedHolds(options);
  assert.equal(state.wakes.length, 1);
  assert.equal(state.record.redHold, undefined);
  assert.deepEqual(state.saved, []);
  assert.ok(state.lines.some((line) => line.includes("no runner here") && !line.includes("second line")), state.lines.join("\n"));
  failing = false;
  await limited.watchRedHolds(options);
  assert.equal(state.wakes.length, 2);
  assert.ok(state.record.redHold);
});

test("35.2 · a survey that fails is said and wakes nothing that look", async () => {
  const { state, options } = redLooks({ survey: async () => { throw new Error("the library is down\nmore"); } });
  await limited.watchRedHolds(options);
  assert.deepEqual(state.wakes, []);
  assert.deepEqual(state.saved, []);
  assert.ok(state.lines.some((line) => /plan survey failed \(the library is down\)/.test(line)), state.lines.join("\n"));
});

const estimated = (hours, extra = {}) => ({ id: "increment_old", arc: "arc_a", arcState: "active", status: "proposal", capabilities: [], estimateHours: hours, ...extra });
const estimateLooks = ({ increments = [estimated(1.5)], claims = [heldFor(5, { project: "storytree" })], store = { open: {}, samples: [] } } = {}) => {
  const { state, options } = limitLooks();
  state.found = { ...surveyOf(...claims), increments };
  state.store = structuredClone(store);
  state.storeWrites = 0;
  options.estimates = { read: async () => structuredClone(state.store), write: async (next) => { state.storeWrites += 1; state.store = structuredClone(next); } };
  return { state, options };
};
const sampled = (ratio, count) => Array.from({ length: count }, () => ({ increment: "increment_x", estimate: 2, held: 2 * ratio }));

test("35.3 · a live session holding an increment that carries an estimate is woken at its estimate times the margin, 2 with no samples, its wake naming that limit, not at 24 h", async () => {
  const within = estimateLooks({ claims: [heldFor(2.9)] });
  await limited.watchLiveLimit(within.options);
  assert.deepEqual(within.state.wakes, []);
  const edge = estimateLooks({ claims: [heldFor(3)] });
  await limited.watchLiveLimit(edge.options);
  assert.equal(edge.state.wakes.length, 1);
  assert.ok(edge.state.wakes[0].reason.includes("(limit 3 h: estimate 1.5 h × margin 2)"), edge.state.wakes[0].reason);
  const past = estimateLooks({ claims: [heldFor(10)] });
  await limited.watchLiveLimit(past.options);
  assert.equal(past.state.wakes.length, 1);
  assert.equal(past.state.wakes[0].holder, "lane-old");
  assert.ok(past.state.wakes[0].reason.includes("(limit 3 h: estimate 1.5 h × margin 2)"), past.state.wakes[0].reason);
  assert.doesNotMatch(past.state.wakes[0].reason, /limit 24 h/);
});

test("35.3 · a capability claim is judged against the estimate of the increment it is under", async () => {
  const claim = heldFor(4, { increment: undefined, capability: "capability_old", under: "increment_old" });
  const { state, options } = estimateLooks({ claims: [claim] });
  await limited.watchLiveLimit(options);
  assert.equal(state.wakes.length, 1);
  assert.equal(state.wakes[0].increment, "increment_old");
  assert.ok(state.wakes[0].reason.includes("capability_old"), state.wakes[0].reason);
  assert.ok(state.wakes[0].reason.includes("(limit 3 h: estimate 1.5 h × margin 2)"), state.wakes[0].reason);
});

test("35.3 · a session whose increment carries no estimate keeps the 24 h limit, whether the survey names the increment without one or not at all", async () => {
  for (const increments of [[estimated(undefined)], []]) {
    const young = estimateLooks({ increments, claims: [heldFor(23.9)] });
    await limited.watchLiveLimit(young.options);
    assert.deepEqual(young.state.wakes, []);
    const old = estimateLooks({ increments, claims: [heldFor(24)] });
    await limited.watchLiveLimit(old.options);
    assert.equal(old.state.wakes.length, 1);
    assert.ok(old.state.wakes[0].reason.includes("(limit 24 h)"), old.state.wakes[0].reason);
  }
});

test("35.3 · the margin is the one the stored samples give: nine samples of 3 times the estimate keep 2, ten make it 3", async () => {
  const nine = estimateLooks({ claims: [heldFor(5.9, { project: "storytree" })], store: { open: {}, samples: sampled(3, 9) } });
  await limited.watchLiveLimit(nine.options);
  assert.equal(nine.state.wakes.length, 1);
  assert.ok(nine.state.wakes[0].reason.includes("estimate 1.5 h × margin 2)"), nine.state.wakes[0].reason);
  const ten = estimateLooks({ claims: [heldFor(4.4, { project: "storytree" })], store: { open: {}, samples: sampled(3, 10) } });
  await limited.watchLiveLimit(ten.options);
  assert.deepEqual(ten.state.wakes, []);
  ten.state.found = { ...surveyOf(heldFor(4.5, { project: "storytree" })), increments: [estimated(1.5)] };
  await limited.watchLiveLimit(ten.options);
  assert.equal(ten.state.wakes.length, 1);
  assert.ok(ten.state.wakes[0].reason.includes("(limit 4.5 h: estimate 1.5 h × margin 3)"), ten.state.wakes[0].reason);
});

test("35.4 · the margin is 2 while fewer than 10 samples are kept, whatever they show", () => {
  assert.equal(limited.estimateMargin([]), 2);
  assert.equal(limited.estimateMargin(sampled(5, 9)), 2);
  assert.equal(limited.estimateMargin(sampled(0.5, 9)), 2);
});

test("35.4 · from 10 samples the margin is the nearest-rank 90th percentile of hours held over estimate, in any order, and never below 1", () => {
  const ratios = [7, 1, 9, 3, 10, 2, 8, 4, 6, 5];
  const samples = ratios.map((ratio, index) => ({ increment: `increment_${index}`, estimate: 4, held: 4 * ratio }));
  assert.equal(limited.estimateMargin(samples), 9);
  const eleven = [...samples, { increment: "increment_11", estimate: 1, held: 11 }];
  assert.equal(limited.estimateMargin(eleven), 10);
  assert.equal(limited.estimateMargin(sampled(0.5, 10)), 1);
  assert.equal(limited.estimateMargin(sampled(1.5, 10)), 1.5);
});

test("35.4 · each look records a live estimated hold as open under its project and session, with the increment, estimate and when it began, and records nothing for an unestimated hold or a handed-over pull request's", async () => {
  const claims = [heldFor(5, { project: "storytree" }), heldFor(5, { session: "lane-bare", increment: "increment_bare", project: "storytree" }), heldFor(5, { session: "pull-request-41", project: "storytree" })];
  const { state, options } = estimateLooks({ claims, increments: [estimated(1.5), estimated(undefined, { id: "increment_bare" })] });
  await limited.watchLiveLimit(options);
  assert.deepEqual(state.store, { open: { "storytree/lane-old": { increment: "increment_old", estimate: 1.5, since: ago(5) } }, samples: [] });
});

test("35.4 · a look that changes nothing writes no estimates store, whether nothing is estimated or the same hold is seen again", async () => {
  const bare = estimateLooks({ increments: [estimated(undefined)] });
  await limited.watchLiveLimit(bare.options);
  assert.equal(bare.state.storeWrites, 0);
  const { state, options } = estimateLooks();
  await limited.watchLiveLimit(options);
  assert.equal(state.storeWrites, 1);
  await limited.watchLiveLimit(options);
  assert.equal(state.storeWrites, 1);
});

test("35.4 · a recorded hold no longer among the live claims moves to the samples with the hours it was held, and a hold still live stays open", async () => {
  const store = { open: {
    "storytree/lane-gone": { increment: "increment_gone", estimate: 2, since: ago(5) },
    "storytree/lane-old": { increment: "increment_old", estimate: 1.5, since: ago(1) },
  }, samples: [{ increment: "increment_first", estimate: 1, held: 1.5 }] };
  const { state, options } = estimateLooks({ store, claims: [heldFor(1, { project: "storytree" })] });
  await limited.watchLiveLimit(options);
  assert.deepEqual(state.store, {
    open: { "storytree/lane-old": { increment: "increment_old", estimate: 1.5, since: ago(1) } },
    samples: [{ increment: "increment_first", estimate: 1, held: 1.5 }, { increment: "increment_gone", estimate: 2, held: 5 }],
  });
});

test("35.4 · a hold that ends is kept as a sample whose ratio the next look's margin reads", async () => {
  const store = { open: { "storytree/lane-gone": { increment: "increment_gone", estimate: 2, since: ago(8) } }, samples: sampled(4, 9) };
  const { state, options } = estimateLooks({ store, claims: [] });
  await limited.watchLiveLimit(options);
  assert.equal(state.store.samples.length, 10);
  state.found = { ...surveyOf(heldFor(5.9, { project: "storytree" })), increments: [estimated(1.5)] };
  await limited.watchLiveLimit(options);
  assert.deepEqual(state.wakes, []);
  state.found = { ...surveyOf(heldFor(6, { project: "storytree" })), increments: [estimated(1.5)] };
  await limited.watchLiveLimit(options);
  assert.equal(state.wakes.length, 1);
  assert.ok(state.wakes[0].reason.includes("(limit 6 h: estimate 1.5 h × margin 4)"), state.wakes[0].reason);
});

const numbered = (count) => Array.from({ length: count }, (_, index) => ({ increment: `increment_${index}`, estimate: 2, held: 3 }));
const gone = { "storytree/lane-gone": { increment: "increment_gone", estimate: 2, since: ago(5) } };

test("35.5 · a look that adds a sample to a store already at its bound writes exactly that many, the oldest dropped and the new one last", async () => {
  const bound = 100;
  const old = numbered(bound);
  const { state, options } = estimateLooks({ store: { open: gone, samples: old }, claims: [] });
  await limited.watchLiveLimit(options);
  assert.equal(state.store.samples.length, bound);
  assert.deepEqual(state.store.samples.slice(0, bound - 1), old.slice(1));
  assert.deepEqual(state.store.samples[bound - 1], { increment: "increment_gone", estimate: 2, held: 5 });
  assert.equal(limited.ESTIMATES.samples, bound);
});

test("35.5 · a store within its bound keeps every sample, the one that reaches the bound included", async () => {
  const bound = 100;
  const old = numbered(bound - 1);
  const { state, options } = estimateLooks({ store: { open: gone, samples: old }, claims: [] });
  await limited.watchLiveLimit(options);
  assert.deepEqual(state.store.samples, [...old, { increment: "increment_gone", estimate: 2, held: 5 }]);
});

test("35.5 · the margin that look uses reads only the newest samples kept, never those dropped", async () => {
  const bound = 100;
  const high = Array.from({ length: 20 }, () => ({ increment: "increment_high", estimate: 2, held: 16 }));
  const low = Array.from({ length: bound - 10 }, () => ({ increment: "increment_low", estimate: 2, held: 2 }));
  const { state, options } = estimateLooks({ store: { open: gone, samples: [...high, ...low] }, claims: [heldFor(1.5, { project: "storytree" })] });
  await limited.watchLiveLimit(options);
  assert.equal(state.wakes.length, 1);
  assert.ok(state.wakes[0].reason.includes("(limit 1.5 h: estimate 1.5 h × margin 1)"), state.wakes[0].reason);
});

test("35.1 · the said line names the wake's result, started or written, and says woken when the wake gives none", async () => {
  for (const [result, said] of [["started", "(started)"], ["written", "(written)"], [undefined, "(woken)"]]) {
    const { state, options } = limitLooks({ wake: async () => result });
    await limited.watchLiveLimit(options);
    assert.ok(state.lines.some((line) => line.includes(`is woken ${said}: `)), `${result}: ${state.lines.join("\n")}`);
  }
});

test("35.2 · the said line names the wake's result, started or written, and says woken when the wake gives none", async () => {
  for (const [result, said] of [["started", "(started)"], ["written", "(written)"], [undefined, "(woken)"]]) {
    const { state, options } = redLooks({ wake: async () => result });
    await limited.watchRedHolds(options);
    assert.ok(state.lines.some((line) => line.includes(`is woken ${said}: `)), `${result}: ${state.lines.join("\n")}`);
  }
});

test("36.1 · what a claim holds back is read from the shared read: a capability hopped to a fix (held by fix-for-<fix>) holds back the other increments needing it but not the fix", () => {
  const work = {
    arcs: [{ id: "arc_a", state: "active" }],
    increments: ["increment_flakefix", "increment_ordinary"].map((id) => ({ id, arc: "arc_a", arcState: "active", status: "proposal", capabilities: ["capability_x"] })),
    holds: { waits: {}, heldOn: {} },
    claims: [{ capability: "capability_x", session: "fix-for-increment_flakefix", holder: "live", since: "2026-12-11T11:00:00Z" }],
    refusals: [],
  };
  assert.deepEqual(blockedBy(work, "fix-for-increment_flakefix"), [{ capability: "capability_x", waiters: ["increment_ordinary"] }]);
});
