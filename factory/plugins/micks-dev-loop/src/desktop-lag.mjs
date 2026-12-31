import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { describeSize, seedLagProject, seedSize, SIZES } from "./lag-seed.mjs";
import { comeReady, countedReads } from "./page-reads.mjs";
import { checkoutOf, heavyLockOf, reach } from "./reach.mjs";
import { onStop, sweepLeft } from "./stopped-run.mjs";
import { workRecords } from "@storytree/work-records";

export { comeReady, countedReads, notReadyReasons } from "./page-reads.mjs";

const root = checkoutOf();
const { CATALOGUE, chooseIsland, isSettled, NAMED_STORY, turnFrames } = await reach(root, "@storytree/map-renderer/actions");
const { connect } = await reach(root, "@storytree/library");
const { start } = await reach(root, "@storytree/local-postgres");
const { openActivityLog } = await reach(root, "@storytree/session-management");
const { provision } = await reach(root, "@storytree/base-dev-loop/provision-worktree");
const SETTINGS = ["settings.json", "machine.json", "project-choice.json", "auth.json"];

function option(args, name, fallback) {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? fallback : args[at + 1];
}

const log = (...parts) => console.log(new Date().toISOString().slice(11, 23), ...parts);

export function lagHome({ home, homeFrom }) {
  if (home !== undefined && existsSync(path.join(home, "electron"))) return { home, warm: true };
  const made = home ?? mkdtempSync(path.join(tmpdir(), "lag-desktop-home-"));
  mkdirSync(made, { recursive: true });
  if (homeFrom !== "none") for (const file of SETTINGS) if (existsSync(path.join(homeFrom, file))) cpSync(path.join(homeFrom, file), path.join(made, file));
  if (existsSync(path.join(made, "auth.json"))) chmodSync(path.join(made, "auth.json"), 0o600);
  return { home: made, warm: false };
}

export function appHome({ home, homeFrom, seeded }) {
  return seeded === undefined ? lagHome({ home, homeFrom }) : { home: seeded.home(), warm: false };
}

export function seededHome(url, temp = tmpdir()) {
  const home = mkdtempSync(path.join(temp, "lag-desktop-home-"));
  const address = new URL(url);
  const key = decodeURIComponent(address.password);
  address.password = "";
  writeFileSync(path.join(home, "settings.json"), `${JSON.stringify({ library: { location: "postgres", address: address.toString() } }, null, 2)}\n`);
  writeFileSync(path.join(home, "auth.json"), JSON.stringify({ postgres: { key } }), { mode: 0o600 });
  chmodSync(path.join(home, "auth.json"), 0o600);
  return home;
}

const OBSERVE = `(() => {
  window.__ev = [];
  window.__loaf = [];
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) window.__ev.push({ name: e.name, start: e.startTime, duration: e.duration, inputDelay: e.processingStart - e.startTime, processing: e.processingEnd - e.processingStart, presentation: e.startTime + e.duration - e.processingEnd });
  }).observe({ type: "event", durationThreshold: 16, buffered: false });
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      window.__loaf.push({
        start: e.startTime, duration: e.duration, blocking: e.blockingDuration,
        render: e.renderStart ? e.startTime + e.duration - e.renderStart : 0,
        styleLayout: e.styleAndLayoutStart ? e.startTime + e.duration - e.styleAndLayoutStart : 0,
        scripts: e.scripts.map((s) => ({ fn: s.sourceFunctionName, src: (s.sourceURL || "").split("/").pop(), pos: s.sourceCharPosition, inv: s.invoker, type: s.invokerType, dur: s.duration })),
      });
    }
  }).observe({ type: "long-animation-frame", buffered: false });
})()`;

const INPUTS = `["pointerdown", "pointerover", "keydown"].reduce((sum, name) => sum + (performance.eventCounts?.get(name) ?? 0), 0)`;

export const READ_PAGE = `(async () => {
  await new Promise(requestAnimationFrame);
  const panel = document.querySelector(".story-panel");
  const shown = (element) => !element.hidden && element.getClientRects().length > 0;
  return { t: performance.now(), inputs: ${INPUTS}, selected: document.body.dataset.selected, note: document.body.dataset.note,
    panelOpen: panel !== null && !panel.hidden, mode: document.querySelector("[data-forest-mode]")?.dataset.forestMode,
    sessionSelected: document.querySelector(".session-row[data-selected]") !== null, project: document.body.dataset.project, still: window.storytreeGlobe?.still() ?? true,
    progress: [...document.querySelectorAll("[role=progressbar], [aria-busy=true]")].some(shown), startSettled: document.body.dataset.start === "settled",
    folds: [...document.querySelectorAll(".story-panel .panel-fold > .panel-handle[aria-expanded=true]")].map((handle) => handle.parentElement.dataset.fold),
    rings: document.body.dataset.rings === "drawn",
    part: document.querySelector(".story-panel .panel-detail[data-capability-id]")?.dataset.capabilityId,
    away: document.querySelector("button.whole-map") !== null, ...leftPanel(), ...overlays() };
  function overlays() {
    const menu = document.querySelector("#app-menu")?.matches(":popover-open") === true
      ? document.querySelector("#app-menu [data-app-section][aria-pressed=true]")?.dataset.appSection : undefined;
    const pane = menu === undefined ? null : document.querySelector("#app-" + menu);
    const corner = (selector) => document.querySelector(".feedback-corner " + selector + ":not([hidden])") !== null;
    return { menu, menuDrawn: pane !== null && !pane.hidden && !pane.matches("[aria-busy=true]") && pane.querySelector("[aria-busy=true]") === null,
      journal: document.querySelector(".teaching-journal h3") !== null, feedback: corner("[data-corner-picker]") || corner("[data-corner-composer]") };
  }
  function leftPanel() {
    const open = (element) => element !== null && !element.hidden;
    const tab = document.querySelector("#side-rail")?.dataset.surfaceId;
    const drawn = (tab === "arcs" || tab === "sessions") && open(document.querySelector(\`#rail-\${tab}\`))
      && document.querySelector(tab === "arcs" ? "#rail-arcs .arc-lanes" : "#rail-sessions .sessions-list") !== null;
    const unfolded = [...document.querySelectorAll("details.arc-question-row[open]")].filter((row) => open(row.querySelector(".arc-question")));
    return { tab: drawn ? tab : undefined, arc: document.querySelector(".arc-lane[aria-pressed=true]")?.dataset.arcSelect,
      questions: unfolded.map((row) => row.dataset.railQuestion ?? "") };
  }
})()`;

const ON_START = `${OBSERVE};
(() => {
  const look = () => {
    if ([...document.querySelectorAll("[role=progressbar], [aria-busy=true]")].some((element) => !element.hidden && element.getClientRects().length > 0)) {
      window.__progressAt = performance.now();
      return;
    }
    if (document.body?.dataset.start !== "settled") requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
  const flipped = new MutationObserver(() => {
    if (document.body?.dataset.start !== "settled") return;
    window.__startSettledAt = performance.now();
    flipped.disconnect();
  });
  flipped.observe(document, { subtree: true, attributes: true, attributeFilter: ["data-start"] });
})()`;

export class NotRun extends Error {}

class Stalled extends NotRun {}

function within(promise, ms, what, heard = () => undefined) {
  let timer;
  const stalled = new Promise((_, reject) => {
    const arm = (wait) => {
      timer = setTimeout(() => {
        const left = (heard() ?? -Infinity) + ms - Date.now();
        if (left > 0) arm(left);
        else reject(new Stalled(`nothing for ${ms} ms while waiting for ${what()}`));
      }, wait);
    };
    arm(ms);
  });
  return Promise.race([promise, stalled]).finally(() => clearTimeout(timer));
}

export const forStory = (catalogue, story) => {
  const named = (steps) => steps.map((step) => ((step.kind === "island" || step.kind === "part") && typeof step.island === "object" ? { ...step, island: { story } } : step));
  return catalogue.map((action) => ({ ...action, setup: named(action.setup), perform: named(action.perform) }));
};

export const roundDeadline = (action) => action.limitMs * (action.setup.length + action.perform.length + 1)
  + action.perform.reduce((sum, step) => sum + (step.kind === "idle" ? step.ms : 0), 0) + 60_000;

const PAGE_DEADLINE_MS = 60_000;

const stepName = (step) => [step.kind, step.key ?? step.selector].filter(Boolean).join(" ");

async function waitFor(page, until, island, limitMs, track = {}) {
  const readings = [];
  const end = Date.now() + limitMs;
  const was = track.waiting;
  for (;;) {
    track.waiting = `${was === undefined ? "" : `${was}: `}a frame of the page (requestAnimationFrame), to read whether it shows ${JSON.stringify(until)}`;
    const reading = await page.evaluate(READ_PAGE);
    readings.push(reading);
    if (isSettled(until, reading, island)) return readings;
    if (Date.now() > end) throw new NotRun(`settled (${JSON.stringify(until)}) not reached within ${limitMs} ms`);
  }
}

const covering = (page, { x, y }) => page.evaluate(`(() => { const at = document.elementFromPoint(${x}, ${y});
  return at === null ? "nothing" : at.tagName === "CANVAS" ? null : at.tagName.toLowerCase() + (at.className ? "." + String(at.className).split(" ")[0] : ""); })()`);

async function globePoint(page, places, what) {
  for (const place of places.filter((place) => place.visible)) if ((await covering(page, place)) === null) return place;
  throw new NotRun(places.some((place) => place.visible) ? `${what} is covered on screen` : `${what} is not in view`);
}

const partNames = (story) => `[...document.querySelectorAll(".planet-nameplate.capability")].filter((label) => label.dataset.islandId === ${JSON.stringify(story)}
  && !label.classList.contains("crowded") && label.checkVisibility()).map((label) => { const box = label.getBoundingClientRect();
  return { capability: label.dataset.capabilityId, x: box.x + box.width / 2, y: box.y + box.height / 2, visible: box.width > 0 && box.height > 0 }; })`;

const ZOOM = { notch: 120, notches: 20 };

const PLACES = `(() => { const globe = window.storytreeGlobe;
  return globe === undefined ? null : [...globe.islands(), ...globe.notes()].map((place) => [Math.round(place.x), Math.round(place.y)]); })()`;

const TURN_FRAMES = `(() => { window.__turnFrames = [];
  const tick = (time) => { if (window.__turnFrames === undefined) return; window.__turnFrames.push(time); requestAnimationFrame(tick); };
  requestAnimationFrame(tick); })()`;
const TURN_FRAMES_STOP = "(() => { const times = window.__turnFrames ?? []; window.__turnFrames = undefined; return times; })()";

const TURN = { steps: 360, across: 0.4, tilt: 0.08 };

async function canvasPoint(page, box) {
  for (const fy of [0.5, 0.4, 0.6, 0.3, 0.7]) for (const fx of [0.3, 0.4, 0.2]) {
    const at = { x: Math.round(box.x + box.width * fx), y: Math.round(box.y + box.height * fy) };
    if ((await covering(page, at)) === null) return at;
  }
  throw new NotRun("the globe canvas is covered on screen");
}

async function prepare(page, step, round, limitMs, track) {
  if (step.kind === "island" || step.kind === "part") {
    const islands = await page.evaluate("window.storytreeGlobe?.islands() ?? null");
    if (islands === null) throw new NotRun("the page offers no island locator (window.storytreeGlobe)");
    const story = chooseIsland(step.island, islands);
    const named = typeof step.island === "object" ? `"${step.island.story}"` : `with the ${step.island} capabilities`;
    if (story === undefined) throw new NotRun(`no island ${named} on the globe`);
    await page.evaluate(`window.storytreeGlobe.face(${JSON.stringify({ kind: "story", story })})`);
    await waitFor(page, { still: true }, undefined, limitMs, track);
    const at = await globePoint(page, (await page.evaluate("window.storytreeGlobe.islands()")).filter((island) => island.story === story), `the island ${named}`);
    round.island = story;
    if (step.kind === "island") return () => page.mouse.click(at.x, at.y);
    for (let notch = 0; ; notch++) {
      for (const name of (await page.evaluate(partNames(story))).filter((name) => name.visible)) {
        if ((await covering(page, name)) === null) return () => page.mouse.click(name.x, name.y);
      }
      if (notch === ZOOM.notches) throw new NotRun(`no part's name shows on the island ${named} after ${ZOOM.notches} notches of the wheel in`);
      const over = await globePoint(page, (await page.evaluate("window.storytreeGlobe.islands()")).filter((island) => island.story === story), `the island ${named}`);
      await page.mouse.move(over.x, over.y);
      await page.mouse.wheel(0, -ZOOM.notch);
      await waitFor(page, { still: true }, undefined, limitMs, track);
    }
  }
  if (step.kind === "note") {
    const end = Date.now() + limitMs;
    for (;;) {
      track.waiting = "a frame of the page (requestAnimationFrame) that draws a Library note in view";
      const notes = await page.evaluate("window.storytreeGlobe?.notes() ?? null");
      if (notes === null) throw new NotRun("the page offers no note locator (window.storytreeGlobe)");
      try {
        const at = await globePoint(page, notes, "a Library note");
        return () => page.mouse.click(at.x, at.y);
      } catch (error) {
        if (!(error instanceof NotRun) || Date.now() >= end) throw error;
      }
      await page.evaluate("new Promise(requestAnimationFrame)");
    }
  }
  if (step.kind === "click" || step.kind === "dblclick") {
    const found = await page.evaluate(`(() => { const all = [...document.querySelectorAll(${JSON.stringify(step.selector)})];
      const rect = all.map((element) => element.getBoundingClientRect()).find((rect) => rect.width > 0 && rect.height > 0);
      return { matches: all.length, box: rect === undefined ? null : { x: rect.x, y: rect.y, width: rect.width, height: rect.height } }; })()`);
    const { box } = found;
    if (box === null) {
      if (step.optional) return async () => {};
      throw new NotRun(found.matches === 0 ? `nothing on the page matches ${step.selector}` : `${step.selector} is not on show`);
    }
    return () => page.mouse[step.kind](box.x + box.width / 2, box.y + box.height / 2);
  }
  if (step.kind === "key") return () => page.keyboard.press(step.key);
  if (step.kind === "idle") return () => page.waitForTimeout(step.ms);
  if (step.kind === "turn") {
    const box = await page.locator("canvas").first().boundingBox({ timeout: 2000 }).catch(() => null);
    if (box === null) throw new NotRun("no globe canvas on the page");
    const at = await canvasPoint(page, box);
    const before = await page.evaluate(PLACES);
    if (before === null) throw new NotRun("the page offers no island locator (window.storytreeGlobe)");
    return async () => {
      await page.evaluate(TURN_FRAMES);
      await page.keyboard.down("Control");
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      for (let n = 1; n <= TURN.steps; n++) {
        await page.mouse.move(at.x + (box.width * TURN.across * n) / TURN.steps, at.y + box.height * TURN.tilt * Math.sin((4 * Math.PI * n) / TURN.steps));
        track.heard = Date.now();
      }
      await page.mouse.up();
      await page.keyboard.up("Control");
      round.turnTimes = await page.evaluate(TURN_FRAMES_STOP);
      if (JSON.stringify(await page.evaluate(PLACES)) === JSON.stringify(before)) throw new NotRun("the map did not turn: no island or note moved on screen");
    };
  }
  if (step.kind === "wait") return () => waitFor(page, step.until, round.island, limitMs, track);
  if (step.kind === "switch") {
    const home = track.home ?? (await page.evaluate(READ_PAGE)).project;
    const other = track.other ?? (await page.evaluate(`[...document.querySelectorAll("#project option:not([data-app-new-project])")]
      .map((option) => option.value).find((value) => value !== "" && value !== ${JSON.stringify(home ?? null)})`));
    const target = step.to === "home" ? home : other;
    if (target === undefined || target === null) throw new NotRun("no other project in the app bar's switcher to switch to");
    return async () => {
      await page.selectOption("#project", target);
      const end = Date.now() + limitMs;
      track.waiting = `the page to name the project ${target} (body's data-project)`;
      while ((await page.evaluate(READ_PAGE)).project !== target) {
        if (Date.now() > end) throw new NotRun(`the page did not name the project ${target} within ${limitMs} ms`);
      }
    };
  }
  if (step.kind === "start") {
    return async () => {
      await page.evaluate(`for (const key of Object.keys(localStorage)) if (${JSON.stringify(step.forget)}.some((prefix) => key.startsWith(prefix))) localStorage.removeItem(key)`);
      await page.reload({ waitUntil: "domcontentloaded", timeout: limitMs });
    };
  }
  const canvas = await page.locator("canvas").first().boundingBox({ timeout: 2000 }).catch(() => null);
  if (canvas === null) throw new NotRun("no globe canvas on the page");
  const cx = canvas.x + canvas.width / 2;
  const cy = canvas.y + canvas.height / 2;
  const r = Math.min(canvas.width, canvas.height) * 0.35;
  return async () => {
    await page.mouse.move(cx - r, cy - r * 0.3);
    await page.mouse.move(cx + r, cy + r * 0.3, { steps: 80 });
    await page.mouse.move(cx - r * 0.2, cy + r, { steps: 80 });
  };
}

const callSpan = (call) => (call.ms !== undefined ? { began: call.at - call.ms, ended: call.at } : { began: call.at, ended: call.ended });

async function newsArrived(ipc, news, at, limitMs, track) {
  const end = Date.now() + limitMs;
  track.waiting = "the stream's next write into the library";
  const written = await news.after(at);
  track.waiting = "the page's next changesSince call after the stream's write to answer";
  for (;;) {
    const heard = (await ipc.all()).some((call) => {
      if (!/^(storytree:)?changes-?since$/i.test(call.channel)) return false;
      const { began, ended } = callSpan(call);
      return began >= written && ended !== undefined;
    });
    if (heard) return;
    if (Date.now() > end) throw new NotRun(`no library news reached the page within ${limitMs} ms of the stream's write`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export async function performRound(page, action, ipc, track = {}, news = undefined, profile = undefined) {
  const starts = action.perform.some((step) => step.kind === "start");
  const round = {};
  for (const [at, step] of action.setup.entries()) {
    track.waiting = `${action.name}'s setup step ${at + 1} (${stepName(step)})`;
    await (await prepare(page, step, round, action.limitMs, track))();
  }
  let before;
  let calls;
  for (const [at, step] of action.perform.entries()) {
    track.waiting = `${action.name}'s step ${at + 1} (${stepName(step)}), getting it ready`;
    const act = await prepare(page, step, round, action.limitMs, track);
    if (before === undefined && profile !== undefined) {
      track.waiting = `the renderer's profiler to start, before ${action.name}'s first input`;
      await profile.begin();
    }
    before ??= await page.evaluate(`({ t: performance.now(), inputs: ${INPUTS} })`);
    calls ??= await ipc.mark();
    track.waiting = `${action.name}'s step ${at + 1} (${stepName(step)})`;
    await act();
  }
  const start = starts ? 0 : before.t;
  track.waiting = `${action.name} to settle`;
  let readings;
  let lost = false;
  try {
    readings = await waitFor(page, action.settled, round.island, action.limitMs, track);
  } catch (error) {
    if (news === undefined || !(error instanceof NotRun) || error instanceof Stalled) throw error;
    readings = [];
    lost = true;
  }
  if (profile !== undefined) {
    track.waiting = `the renderer's profile of ${action.name}'s round`;
    await profile.end();
  }
  const settledWall = Date.now();
  const settledAt = lost ? start + action.limitMs : (starts ? await page.evaluate("window.__startSettledAt ?? null") : null) ?? readings.at(-1).t;
  const settledCalls = await ipc.mark();
  track.waiting = `the two frames of the page (requestAnimationFrame) after ${action.name} settled`;
  await page.evaluate(READ_PAGE);
  const after = await page.evaluate(READ_PAGE);
  const { ev, loaf } = await page.evaluate(`(window.__ev ??= [], window.__loaf ??= [], { ev: window.__ev.filter((e) => e.start >= ${start} && e.start <= ${settledAt}),
    loaf: window.__loaf.filter((e) => e.start + e.duration >= ${start} && e.start <= ${settledAt}) })`);
  const shown = readings.findIndex((reading) => reading.progress);
  const watched = starts ? await page.evaluate("window.__progressAt ?? null") : null;
  const progressAt = [watched, shown === -1 ? null : readings[shown].t].filter((t) => t !== null);
  const held = readings.slice(Math.max(0, shown)).every((reading) => reading.progress || isSettled(action.settled, reading, round.island));
  if (!lost && news !== undefined && action.keptThroughNews) {
    await newsArrived(ipc, news, settledWall, action.limitMs, track);
    track.waiting = `the two frames of the page (requestAnimationFrame) after news reached ${action.name}`;
    await page.evaluate(READ_PAGE);
    lost = !isSettled(action.settled, await page.evaluate(READ_PAGE), round.island);
  }
  return {
    ...(round.island === undefined ? {} : { island: round.island }),
    inputs: starts ? 0 : after.inputs - before.inputs,
    response: ev.length === 0 ? null : Math.max(...ev.map((e) => e.duration)),
    frames: loaf.map((e) => ({ duration: e.duration, scripts: e.scripts.map((s) => `${s.inv}/${s.fn}`) })),
    ...(round.turnTimes === undefined ? {} : { turn: turnFrames(round.turnTimes, action.budget.frameMs) }),
    settled: Object.keys(action.settled).length === 0 ? null : lost ? action.limitMs : settledAt - start,
    ...(lost ? { lost: true } : {}),
    ...(progressAt.length === 0 ? {} : { progressAt: Math.min(...progressAt) - start, progressHeld: held }),
    ipc: await ipc.since(calls),
    ipcUntilSettled: await ipc.since(calls, settledCalls),
  };
}

export async function alternate(actions, rounds, sides, { deadlineMs = roundDeadline, news = undefined } = {}) {
  const performed = sides.map(() => []);
  const stalls = sides.map((side) => side.stalled);
  const bounded = (at, run, ms, what = () => sides[at].waiting?.() ?? "the page") => within(run(), ms, what, () => sides[at].heard?.());
  const stall = (at, action, error) => {
    if (error instanceof Stalled) sides[at].stalled = stalls[at] = `${action.name} stalled, ${error.message}`;
  };
  for (const action of actions) {
    const done = sides.map(() => ({ name: action.name, budget: action.budget, ...(news === undefined ? {} : { news: true }), rounds: [] }));
    for (const [at, side] of sides.entries()) {
      if (stalls[at] !== undefined) continue;
      try {
        await bounded(at, () => side.mark(action.name), PAGE_DEADLINE_MS, () => `the page's clock, to mark where ${action.name} begins`);
      } catch (error) {
        if (!(error instanceof NotRun)) throw error;
        stall(at, action, error);
      }
    }
    for (const [at, stalled] of stalls.entries()) if (stalled !== undefined) done[at].notRun = `not performed: ${stalled}`;
    for (let n = 0; n < rounds && done.every((one) => one.notRun === undefined); n++) {
      for (const [at, side] of sides.entries()) {
        try {
          done[at].rounds.push(await bounded(at, () => side.perform(action, news), deadlineMs(action)));
        } catch (error) {
          if (!(error instanceof NotRun)) throw error;
          done[at].notRun = error instanceof Stalled ? `stalled: ${error.message}` : error.message;
          stall(at, action, error);
          break;
        }
      }
    }
    log(action.name, ...(news === undefined ? [] : ["(news)"]), done.map((one) => (one.notRun === undefined ? `${one.rounds.length} rounds` : `NOT RUN: ${one.notRun}`)).join(" | "));
    done.forEach((one, at) => performed[at].push(one));
  }
  for (const [at, side] of sides.entries()) if (stalls[at] === undefined) await bounded(at, () => side.mark("end"), PAGE_DEADLINE_MS, () => "the page's clock, to mark the end").catch(() => {});
  return performed;
}

export async function startMeasuring({ page, ipc, state, readyMs, extra, other }, { out, size, windows, deadlineMs = PAGE_DEADLINE_MS }) {
  const track = {};
  const roundTrack = { other };
  const bounded = (waiting, run) => {
    track.waiting = waiting;
    return within(run(), deadlineMs, () => track.waiting);
  };
  const marks = [];
  const mark = async (label) => marks.push({ label, perf: await page.evaluate("performance.now()"), wall: Date.now() });
  let cdp;
  let stalled;
  try {
    await bounded("the page to stand still for 3 s", () => page.waitForTimeout(3000));
    await bounded("the page to start watching its frames and inputs", () => page.evaluate(OBSERVE));
    roundTrack.home = await bounded("the project the page shows", () => page.evaluate("document.body.dataset.project"));
    await bounded("the page to take the script its starts run", () => page.addInitScript(ON_START));
    cdp = await bounded("the renderer's profiler", () => page.context().newCDPSession(page));
    await bounded("the renderer's profiler to start", async () => {
      await cdp.send("Profiler.enable");
      await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
      if (!windows) await cdp.send("Profiler.start");
    });
  } catch (error) {
    if (!(error instanceof Stalled)) throw error;
    stalled = `the run stalled past state ready, ${error.message}`;
    log(stalled);
  }
  const read = (waiting, run) => bounded(waiting, run).catch((error) => {
    if (!(error instanceof Stalled)) throw error;
    log("result.json without", waiting, error.message);
    return null;
  });
  const rounds = [];
  let profiling = false;
  const profileOf = (label) => ({
    begin: async () => {
      if (profiling) await cdp.send("Profiler.stop");
      await cdp.send("Profiler.start");
      profiling = true;
    },
    end: async () => {
      profiling = false;
      rounds.push({ label, profile: (await cdp.send("Profiler.stop")).profile });
    },
  });
  const finish = async (performed) => {
    const stopped = cdp === undefined || (windows && !profiling) ? null : await read("the renderer's profile", () => cdp.send("Profiler.stop"));
    mkdirSync(out, { recursive: true });
    if (windows && rounds.length > 0) {
      rmSync(path.join(out, "rounds"), { recursive: true, force: true });
      mkdirSync(path.join(out, "rounds"));
      for (const [at, { label, profile }] of rounds.entries()) writeFileSync(path.join(out, "rounds", `${String(at + 1).padStart(3, "0")}-${label}.cpuprofile`), JSON.stringify(profile));
      writeFileSync(path.join(out, "renderer.cpuprofile"), JSON.stringify(sumProfiles(rounds.map((round) => round.profile))));
    } else if (!windows && stopped !== null) writeFileSync(path.join(out, "renderer.cpuprofile"), JSON.stringify(stopped.profile));
    const ev = (await read("the page's input timings", () => page.evaluate("window.__ev"))) ?? [];
    const loaf = (await read("the page's long frames", () => page.evaluate("window.__loaf"))) ?? [];
    const mem = await read("the page's memory", () => page.evaluate("({ heap: performance.memory?.usedJSHeapSize, nodes: document.getElementsByTagName('*').length })"));
    const actions = performed.map((action) => ({ ...action, size }));
    const ipcCalls = (await read("the app's IPC calls", () => ipc.all())) ?? [];
    const more = (await read("the app's own readings", () => extra())) ?? {};
    writeFileSync(path.join(out, "result.json"), JSON.stringify({ state, readyMs, size, marks, actions, ev, loaf, ipc: ipcCalls, mem, ...more, ...(stalled === undefined ? {} : { stalled }) }, null, 1));
    log("wrote", path.join(out, "result.json"));
  };
  const perform = (action, news) => performRound(page, action, ipc, roundTrack, news, windows && cdp !== undefined ? profileOf(`${action.name}${news === undefined ? "" : "+news"}`) : undefined);
  return { side: { mark, perform, waiting: () => roundTrack.waiting, heard: () => roundTrack.heard, stalled }, finish };
}

export function sumProfiles(profiles) {
  const [first] = profiles;
  const root = { ...first.nodes.find((node) => !first.nodes.some((other) => other.children?.includes(node.id))) };
  root.children = [...(root.children ?? [])];
  const nodes = first.nodes.map((node) => (node.id === root.id ? root : node));
  const samples = [...first.samples];
  const timeDeltas = [...first.timeDeltas];
  const highest = (profile) => profile.nodes.reduce((most, node) => Math.max(most, node.id), -Infinity);
  let offset = highest(first);
  for (const profile of profiles.slice(1)) {
    const own = profile.nodes.find((node) => !profile.nodes.some((other) => other.children?.includes(node.id)));
    const id = (at) => (at === own.id ? root.id : at + offset);
    for (const child of own.children ?? []) root.children.push(id(child));
    for (const node of profile.nodes) if (node !== own) nodes.push({ ...node, id: id(node.id), ...(node.children === undefined ? {} : { children: node.children.map(id) }) });
    for (const sample of profile.samples) samples.push(id(sample));
    for (const delta of profile.timeDeltas) timeDeltas.push(delta);
    offset += highest(profile);
  }
  return { nodes, startTime: first.startTime, endTime: profiles.at(-1).endTime, samples, timeDeltas };
}

export async function closeApp(app, ms = PAGE_DEADLINE_MS) {
  try {
    await within(app.close(), ms, () => "the app to close");
  } catch (error) {
    log("killing the app:", error.message);
    app.process().kill("SIGKILL");
  }
}

export async function measureBuilds(builds, { actions, rounds, size, news, start = (session, at) => startMeasuring(session, { out: builds[at].out, size, windows: builds.length > 1 }) }) {
  const started = [];
  const run = async (at) => {
    if (at < builds.length) return builds[at].open(async (session) => {
      started.push(await start(session, at));
      await run(at + 1);
    });
    const sides = started.map((one) => one.side);
    const performed = await alternate(actions, rounds, sides);
    if (news !== undefined) {
      const stream = await news();
      try {
        const heard = await alternate(actions, rounds, sides, { news: stream });
        heard.forEach((more, at) => performed[at].push(...more));
      } finally {
        await stream.stop();
      }
    }
    for (const [at, one] of started.entries()) await one.finish(performed[at]);
  };
  await run(0);
}

export async function electronOf(checkout) {
  const playwright = await reach(checkout, "playwright-core", ["@storytree/map-renderer"]);
  return playwright._electron ?? playwright.default?._electron;
}

async function openElectron({ appDir, exe, extraArgs, home: reuse, homeFrom, seeded, project, other, recorder }, use) {
  const _electron = await electronOf(root);
  const { home, warm } = appHome({ home: reuse, homeFrom, seeded });
  log("app", appDir, "home", home, seeded !== undefined ? `(the seeded library, project ${project})` : warm ? "(warm: reused)" : homeFrom === "none" ? "(empty)" : `(settings from ${homeFrom})`);

  const began = Date.now();
  const app = await _electron.launch({ executablePath: exe, args: [...extraArgs, appDir, ...(project ? ["--project", project] : [])], env: { ...process.env, STORYTREE_HOME: home, ...(recorder === "off" ? { STORYTREE_LAG_RECORDER: "off" } : {}) }, timeout: 180_000 });
  app.process().stdout.on("data", (data) => process.stdout.write(`[main] ${data}`));
  app.process().stderr.on("data", (data) => process.stdout.write(`[main!] ${data}`));
  try {
    const wrapped = await app.evaluate(({ ipcMain }) => {
      globalThis.__ipc = [];
      globalThis.__lag = [];
      const wrap = (channel, fn) => async (...args) => {
        const start = performance.now();
        try {
          const answer = await fn(...args);
          let size = 0;
          try {
            size = JSON.stringify(answer)?.length ?? 0;
          } catch {}
          globalThis.__ipc.push({ channel, at: Date.now(), ms: performance.now() - start, size });
          return answer;
        } catch (error) {
          globalThis.__ipc.push({ channel, at: Date.now(), ms: performance.now() - start, error: String(error?.message ?? error) });
          throw error;
        }
      };
      const handlers = ipcMain._invokeHandlers;
      if (handlers) for (const [channel, fn] of handlers) handlers.set(channel, wrap(channel, fn));
      const handle = ipcMain.handle.bind(ipcMain);
      ipcMain.handle = (channel, fn) => handle(channel, wrap(channel, fn));
      let last = performance.now();
      setInterval(() => {
        const now = performance.now();
        const lag = now - last - 50;
        if (lag > 20) globalThis.__lag.push({ at: Date.now(), lag });
        last = now;
      }, 50).unref();
      return handlers ? handlers.size : -1;
    });
    log("wrapped IPC handlers:", wrapped);

    const page = await app.firstWindow();
    log("window after", Date.now() - began, "ms");
    await page.waitForFunction(() => document.body?.dataset.state === "ready" || document.body?.dataset.state === "error", null, { timeout: 180_000, polling: 100 });
    const state = await page.evaluate(() => document.body.dataset.state);
    const readyMs = Date.now() - began;
    log("state", state, "after", readyMs, "ms");
    const read = () => app.evaluate(() => globalThis.__ipc);
    const ipc = { mark: async () => (await read()).length, since: async (from, to) => byChannel((await read()).slice(from, to)), all: read };
    await use({ page, ipc, state, readyMs, other, extra: async () => ({ lag: await app.evaluate(() => globalThis.__lag), recorder }) });
  } finally {
    await closeApp(app);
  }
}

function snapshotAnswers(kit, snapshot) {
  const { seed, survey } = kit.captureSeed(snapshot);
  let current = seed.projects[0];
  return {
    projectSelection: async () => ({ projects: seed.projects, current }),
    chooseProject: async (name) => ({ projects: seed.projects, current: (current = name) }),
    listProjects: async () => seed.projects,
    projectTree: async () => seed.tree,
    changesSince: async (_, cursor) => (cursor === 0 ? seed.changes : { changes: [], cursor: seed.changes.cursor }),
    linesSince: async (_, cursor) => (cursor === 0 ? seed.lines : { lines: [], cursor: seed.lines.cursor }),
    frontCovers: async (_, id) => seed.covers[id] ?? [],
    ...(survey === undefined ? {} : { codeSurvey: async () => survey }),
  };
}

export const NEWS_EVERY_MS = 2000;

export function newsStream(write, { everyMs = NEWS_EVERY_MS, schedule = setTimeout, cancel = clearTimeout } = {}) {
  const writes = [];
  const waiting = [];
  let stopped = false;
  let going = Promise.resolve();
  let timer;
  const tick = (n) => {
    going = (async () => {
      await write(n);
      const ended = Date.now();
      writes.push(ended);
      for (const waiter of waiting.splice(0)) (ended > waiter.at ? waiter.resolve(ended) : waiting.push(waiter));
      if (!stopped) timer = schedule(() => tick(n + 1), everyMs);
    })();
    going.catch((error) => log("a news write failed:", error.message));
  };
  timer = schedule(() => tick(0), everyMs);
  return {
    writes,
    after: (at) => new Promise((resolve) => {
      const ended = writes.find((one) => one > at);
      if (ended !== undefined) resolve(ended);
      else waiting.push({ at, resolve });
    }),
    stop: async () => {
      stopped = true;
      cancel(timer);
      await going.catch(() => {});
    },
  };
}

async function newsSource(storytree, project) {
  const library = await storytree.openProject(project);
  const contracts = (await library.list("contract"))
    .map(({ id, fields }) => ({ id, title: fields?.title ?? id }))
    .sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
  if (contracts.length === 0) throw new Error(`the seeded project ${project} holds no contract to report on`);
  return { library, contracts };
}

function reportNews({ library, contracts }, n) {
  return library.reportHealth(contracts[n % contracts.length].id, n % 2 === 0 ? "failing" : "passing");
}

export async function seededNews(storytree, project, options) {
  const source = await newsSource(storytree, project);
  return newsStream((n) => reportNews(source, n), options);
}

async function pairedSeededNews(seeded, against, options) {
  const [ours, theirs] = await Promise.all([newsSource(seeded.storytree, seeded.project), newsSource(against.storytree, against.project)]);
  return newsStream((n) => Promise.all([reportNews(ours, n), reportNews(theirs, n)]), options);
}

export async function libraryAnswers({ storytree, project, other, openActivityLog }) {
  const names = other === undefined ? [project] : [project, other];
  const libraries = new Map(await Promise.all(names.map(async (name) => [name, await storytree.openProject(name)])));
  const log = await openActivityLog(storytree);
  let current = project;
  const library = (name) => libraries.get(name) ?? libraries.get(project);
  const selection = async () => ({ projects: names, current });
  return {
    answers: {
      projectSelection: selection,
      chooseProject: async (name) => {
        current = name;
        return selection();
      },
      listProjects: async () => names,
      projectTree: (name) => library(name).projectTree(),
      changesSince: (name, cursor) => library(name).changesSince(cursor),
      linesSince: (name, cursor) => log.since(libraries.has(name) ? name : project, cursor),
      frontCovers: (name, id) => library(name).frontCovers(id),
      relatedNotes: (name, id) => library(name).relatedNotes(id),
      inherited: (name) => library(name).inherited(),
      arcViews: (name) => workRecords(library(name)).arcViews(),
      boardArcs: (name, closed) => workRecords(library(name)).boardArcs(closed),
      closedArcs: (name, window) => workRecords(library(name)).closedArcs(window),
      holds: (name) => workRecords(library(name)).holds(),
      prCutover: (name) => library(name).prCutover(),
      feedbackSetup: async () => ({ offered: true, surfaces: [] }),
    },
    close: () => log.close(),
  };
}

async function libraryOf(from, url, storytree) {
  if (from === root) return { storytree, openActivityLog };
  const load = (name) => import(pathToFileURL(path.join(from, "packages", name, "src", "index.ts")).href);
  const [library, sessions] = [await load("library"), await load("session-management")];
  return { storytree: await library.connect({ url }), openActivityLog: sessions.openActivityLog };
}

async function openChromium({ from = root, snapshot, url, storytree, project, other, size, out, recorder }, use) {
  const { register } = await import("tsx/esm/api");
  register();
  const kit = await import(pathToFileURL(path.join(from, "apps", "desktop", "src", "capture", "index.ts")).href);
  const library = snapshot === undefined ? await libraryOf(from, url, storytree) : undefined;
  const seeded = library === undefined ? undefined : await libraryAnswers({ ...library, project, other });
  const recorded = [];
  const answers = {
    ...(seeded?.answers ?? snapshotAnswers(kit, snapshot)),
    recordLag: async (readings) => { recorded.push(...readings); },
  };
  const dist = path.join(out, "page");
  mkdirSync(out, { recursive: true });
  await kit.buildCapture({ dist });
  const { answers: wrapped, calls, failed } = countedReads(answers);
  const bridge = kit.fakeBridge(wrapped);
  try {
    await kit.withCapture({ folder: path.join(out, "capture"), dist, softwareGL: true }, async ({ browser, origin }) => {
    const began = Date.now();
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1, colorScheme: "dark" });
    await bridge.install(page);
    await page.goto(`${origin}/index.html${recorder === "off" ? "?lag-recorder=off" : ""}`, { waitUntil: "domcontentloaded", timeout: 180_000 });
    await comeReady(() => bridge.ready(page, 180_000), { failed, out });
    const readyMs = Date.now() - began;
    log("state ready after", readyMs, "ms, on", snapshot === undefined ? `the ${size} seed` : `the ${snapshot} snapshot`, from === root ? "" : `(${from})`);
    const ipc = { mark: async () => calls.length, since: async (start, end) => byChannel(calls.slice(start, end)), all: async () => calls };
    await use({ page, ipc, state: "ready", readyMs, other, extra: async () => ({ lag: [], page: "chromium", ...(snapshot === undefined ? {} : { snapshot }), recorder, recorded, defaulted: bridge.defaulted }) });
    });
  } finally {
    await seeded?.close();
    if (from !== root) await library?.storytree.close();
  }
}

function byChannel(calls) {
  const counts = {};
  for (const call of calls) counts[call.channel] = (counts[call.channel] ?? 0) + 1;
  return counts;
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)];

export function judge({ name, size, news, budget, rounds, notRun }) {
  const sized = { ...(size === undefined ? {} : { size }), ...(news ? { news: true } : {}) };
  if (notRun !== undefined) return { name, ...sized, rounds: rounds.length, notRun };
  const responses = rounds.filter((round) => round.inputs > 0 && round.turn === undefined).map((round) => round.response ?? 0);
  const turns = rounds.flatMap((round) => (round.turn === undefined ? [] : [round.turn]));
  const longest = Math.max(0, ...rounds.flatMap((round) => round.frames.map((frame) => frame.duration)), ...turns.map((turn) => turn.max));
  const settled = rounds.map((round) => round.settled).filter((ms) => ms !== null);
  const ipc = rounds.map((round) => Object.values(round.ipc).reduce((sum, n) => sum + n, 0));
  const lost = rounds.filter((round) => round.lost).length;
  const settledWithin = (round) => round.settled === null || round.settled <= budget.settledMs || (round.progressAt !== undefined && round.progressAt <= budget.responseMs && round.progressHeld);
  return {
    name, ...sized, rounds: rounds.length,
    response: responses.length === 0 ? undefined : { median: median(responses), worst: Math.max(...responses) },
    longestFrame: longest,
    settled: settled.length === 0 ? undefined : { median: median(settled), worst: Math.max(...settled) },
    ipc: median(ipc),
    ...(lost === 0 ? {} : { lost }),
    ...(turns.length === 0 ? {} : { turn: { p50: median(turns.map((turn) => turn.p50)), p95: median(turns.map((turn) => turn.p95)), max: Math.max(...turns.map((turn) => turn.max)),
      over: turns.reduce((sum, turn) => sum + turn.over, 0) } }),
    verdict: {
      response: responses.length === 0 ? "n/a" : Math.max(...responses) <= budget.responseMs ? "within" : "missed",
      smooth: longest <= budget.frameMs ? "within" : "missed",
      settled: lost > 0 ? "lost" : settled.length === 0 ? "n/a" : rounds.every(settledWithin) ? "within" : "missed",
    },
  };
}

const sizeCell = (row) => `${row.size ?? "-"}${row.news ? "+news" : ""}`;

export function actionTable(rows) {
  const ms = (n) => (n === 0 ? "<16" : n.toFixed(0));
  const lines = [["action", "size", "rounds", "response p50/worst", "longest frame", "settled p50/worst", "IPC", "response", "smooth", "settled"]];
  for (const row of rows) {
    if (row.notRun !== undefined) lines.push([row.name, sizeCell(row), String(row.rounds), `NOT RUN: ${row.notRun}`]);
    else lines.push([row.name, sizeCell(row), String(row.rounds), row.response === undefined ? "-" : `${ms(row.response.median)} / ${ms(row.response.worst)} ms`,
      row.longestFrame === 0 ? "none over 50" : `${row.longestFrame.toFixed(0)} ms`, row.settled === undefined ? "-" : `${row.settled.median.toFixed(0)} / ${row.settled.worst.toFixed(0)} ms`,
      String(row.ipc), row.verdict.response, row.verdict.smooth, row.verdict.settled]);
  }
  const widths = lines[0].map((_, column) => Math.max(...lines.filter((line) => line.length > 4).map((line) => line[column].length)));
  const turns = rows.filter((row) => row.turn !== undefined).map(({ name, size, news, turn }) =>
    `${name}${size === undefined ? "" : ` (${sizeCell({ size, news })})`} frames: p50 ${turn.p50.toFixed(0)} / p95 ${turn.p95.toFixed(0)} ms, longest ${turn.max.toFixed(0)} ms, ${turn.over} over 50 ms`);
  return [...lines.map((line) => (line.length > 4 ? line.map((cell, column) => cell.padEnd(widths[column])).join("  ") : `${line.slice(0, 3).map((cell, column) => cell.padEnd(widths[column])).join("  ")}  ${line[3]}`).trimEnd()), ...turns].join("\n");
}

export const exitCode = (rows) => (rows.some((row) => row.notRun !== undefined) ? 3 : 0);

export const MARGIN = { ratio: 0.2, ms: 50 };

export const SLOWER_SHARE = 0.75;

function slowerShare(mine, theirs) {
  let slower = 0;
  for (const one of mine) for (const other of theirs) slower += one - other > MARGIN.ms ? 1 : other - one > MARGIN.ms ? 0 : 0.5;
  return slower / (mine.length * theirs.length);
}

const POLL = new Set(["changesSince", "linesSince", "projectSelection", "recordLag"]);

function measureOf(rounds) {
  if (rounds.some((round) => round.turn !== undefined)) return { measure: "frame p95", of: (round) => round.turn?.p95 ?? null };
  if (rounds.some((round) => round.settled !== null)) return { measure: "settled", of: (round) => round.settled };
  if (rounds.some((round) => round.inputs > 0)) return { measure: "response", of: (round) => round.response ?? 0 };
  return { measure: "frames", of: (round) => round.frames.reduce((sum, frame) => sum + frame.duration, 0) };
}

function readsPerRound(rounds) {
  const name = (channel) => channel.replace(/^storytree:/, "");
  const channels = new Set(rounds.flatMap((round) => Object.keys(round.ipc).map(name)));
  const counts = {};
  for (const channel of [...channels].filter((channel) => !POLL.has(channel))) {
    counts[channel] = median(rounds.map((round) => Object.entries(round.ipc).filter(([called]) => name(called) === channel).reduce((sum, [, n]) => sum + n, 0)));
  }
  return counts;
}

export function compareAction(ours, theirs) {
  const sized = { ...(ours.size === undefined ? {} : { size: ours.size }), ...(ours.news ? { news: true } : {}) };
  const rounds = Math.min(ours.rounds.length, theirs.rounds.length);
  const notRun = ours.notRun !== undefined ? `this build: ${ours.notRun}` : theirs.notRun !== undefined ? `against: ${theirs.notRun}` : undefined;
  if (notRun !== undefined) return { name: ours.name, ...sized, rounds, notRun };
  const { measure, of } = measureOf([...ours.rounds, ...theirs.rounds]);
  const valuesOf = (performed) => performed.map(of).filter((value) => value !== null);
  const [theirValues, ourValues] = [valuesOf(theirs.rounds), valuesOf(ours.rounds)];
  const [against, mine] = [median(theirValues), median(ourValues)];
  const difference = mine - against;
  const share = slowerShare(ourValues, theirValues);
  const past = (by, quicker, most) => by > MARGIN.ms && by > quicker * MARGIN.ratio && most >= SLOWER_SHARE;
  const [theirReads, ourReads] = [readsPerRound(theirs.rounds), readsPerRound(ours.rounds)];
  const counts = [...new Set([...Object.keys(theirReads), ...Object.keys(ourReads)])].sort()
    .map((channel) => ({ channel, against: theirReads[channel] ?? 0, this: ourReads[channel] ?? 0 }))
    .filter((count) => !ours.news && count.against !== count.this);
  return { name: ours.name, ...sized, rounds, measure, against, this: mine, difference, verdict: past(difference, against, share) ? "slower" : past(-difference, mine, 1 - share) ? "faster" : "same", counts };
}

export function compareTable(rows) {
  const signed = (n) => `${n < 0 ? "-" : "+"}${Math.abs(n).toFixed(0)}`;
  const lines = [["action", "size", "rounds", "measure", "against p50", "this p50", "difference", "verdict"]];
  for (const row of rows) {
    if (row.notRun !== undefined) lines.push([row.name, sizeCell(row), String(row.rounds), `NOT RUN: ${row.notRun}`]);
    else lines.push([row.name, sizeCell(row), String(row.rounds), row.measure, `${row.against.toFixed(0)} ms`, `${row.this.toFixed(0)} ms`,
      `${signed(row.difference)} ms (${row.against === 0 ? "-" : `${signed((100 * row.difference) / row.against)}%`})`, row.verdict]);
  }
  const widths = lines[0].map((_, column) => Math.max(...lines.filter((line) => line.length > 4).map((line) => line[column].length)));
  const table = lines.map((line) => (line.length > 4 ? line.map((cell, column) => cell.padEnd(widths[column])).join("  ") : `${line.slice(0, 3).map((cell, column) => cell.padEnd(widths[column])).join("  ")}  ${line[3]}`).trimEnd());
  const counts = rows.flatMap((row) => (row.counts ?? []).map((count) => `count: ${row.name}${row.size === undefined ? "" : ` (${sizeCell(row)})`} ${count.channel} ${count.against} -> ${count.this} per round`));
  return [...table, ...counts].join("\n");
}

export function checkoutCommit(dir) {
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  try {
    return `${git("rev-parse", "HEAD")} (${git("status", "--porcelain") === "" ? "clean" : "dirty"})`;
  } catch {
    return "no commit (not a git checkout)";
  }
}

export function thisSide(appDir) {
  const checkout = path.resolve(appDir, "..", "..");
  return `this ${checkout} at ${checkoutCommit(checkout)}`;
}

export async function withAgainst(against, { root: repo = root, install = (tree) => provision({ root: tree, log }), build, temp = tmpdir(), now = Date.now() }, use) {
  if (existsSync(against) && statSync(against).isDirectory()) return use(path.resolve(against));
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const remove = (folder) => {
    try {
      git("worktree", "remove", "--force", path.join(folder, "checkout"));
    } catch {}
    rmSync(folder, { recursive: true, force: true });
    try {
      git("worktree", "prune");
    } catch {}
  };
  await sweepLeft(temp, now, ["lag-against-"], remove, log);
  const folder = mkdtempSync(path.join(temp, "lag-against-"));
  const tree = path.join(folder, "checkout");
  try {
    git("worktree", "add", "--detach", tree, against);
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw new Error(`--against ${against} is neither a folder nor a ref git can check out: ${String(error.stderr ?? error.message).trim()}`);
  }
  const stopped = onStop(() => remove(folder));
  try {
    log("against", against, `(${git("rev-parse", `${against}^{commit}`).trim()})`, "checked out in", tree);
    const installed = install(tree);
    if (!installed.ok) throw new Error(`could not install ${against} in ${tree} (exit ${installed.code})`);
    await build?.(tree);
    return await use(path.join(tree, "apps", "desktop"));
  } finally {
    stopped();
    remove(folder);
  }
}

function sizeRuns(out) {
  return Object.keys(SIZES).filter((size) => existsSync(path.join(out, size, "result.json"))).map((size) => path.join(out, size));
}

const actionsIn = (dir) => JSON.parse(readFileSync(path.join(dir, "result.json"), "utf8")).actions ?? [];

function judgedRows(out) {
  const results = existsSync(path.join(out, "result.json")) ? [out] : sizeRuns(out);
  return results.flatMap((dir) => actionsIn(dir).map(judge));
}

function comparedRuns(out) {
  return Object.keys(SIZES).map((size) => path.join(out, size)).filter((dir) => ["this", "against"].every((side) => existsSync(path.join(dir, side, "result.json"))));
}

export function comparedRows(out) {
  return comparedRuns(out).flatMap((dir) => {
    const theirs = actionsIn(path.join(dir, "against"));
    return actionsIn(path.join(dir, "this")).map((ours) => compareAction(ours, theirs.find((one) => one.name === ours.name && !one.news === !ours.news) ?? { ...ours, rounds: [], notRun: "not measured" }));
  });
}

export function judgedThis(out) {
  return comparedRuns(out).flatMap((dir) => actionsIn(path.join(dir, "this")).map(judge));
}

const runRows = (out) => (comparedRuns(out).length > 0 ? comparedRows(out) : judgedRows(out));

export function summary(out) {
  const compared = existsSync(path.join(out, "result.json")) ? [] : comparedRuns(out);
  if (compared.length > 0) {
    return [`${compareTable(comparedRows(out))}\n`, ...compared.flatMap((dir) => ["this", "against"].map((side) => `== ${path.basename(dir)}: ${side} ==\n${actionTable(actionsIn(path.join(dir, side)).map(judge))}\n`))].join("\n");
  }
  if (!existsSync(path.join(out, "result.json"))) {
    const runs = sizeRuns(out);
    if (runs.length === 0) throw new Error(`${out} holds no run: no result.json, in it or in a folder per size`);
    return [`${actionTable(judgedRows(out))}\n`, ...runs.map((dir) => `== ${path.basename(dir)} ==\n${summary(dir)}`)].join("\n");
  }
  const r = JSON.parse(readFileSync(path.join(out, "result.json"), "utf8"));
  const lines = [];
  const say = (...parts) => lines.push(parts.join(" "));
  const q = (values, p) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : NaN;
  };
  const f = (n) => (Number.isFinite(n) ? n.toFixed(0) : "-").padStart(6);
  if (r.actions !== undefined) say(`${actionTable(r.actions.map(judge))}\n`);
  say(`state ${r.state} after ${r.readyMs} ms`);
  say("marks", r.marks.map((m) => `${m.label}@${new Date(m.wall).toISOString().slice(14, 23)}`).join("  "));
  const t0 = r.ipc[0]?.at;
  const t1 = r.ipc.at(-1)?.at;
  say(`\nIPC: ${r.ipc.length} calls over ${(((t1 ?? 0) - (t0 ?? 0)) / 1000).toFixed(0)} s`);
  const by = {};
  for (const call of r.ipc) (by[call.channel] ??= []).push(call);
  say("channel".padEnd(34), "  n   p50   p90   max  avgKB  errs");
  for (const [channel, calls] of Object.entries(by).sort((a, b) => b[1].length - a[1].length)) {
    const ms = calls.map((c) => c.ms);
    say(channel.padEnd(34), String(calls.length).padStart(3), f(q(ms, 0.5)), f(q(ms, 0.9)), f(Math.max(...ms)), (calls.reduce((s, c) => s + (c.size ?? 0), 0) / calls.length / 1024).toFixed(1).padStart(6), String(calls.filter((c) => c.error).length).padStart(5));
  }
  for (let i = 0; i < r.marks.length - 1; i++) {
    const [a, b] = [r.marks[i].wall, r.marks[i + 1].wall];
    const [pa, pb] = [r.marks[i].perf, r.marks[i + 1].perf];
    const calls = r.ipc.filter((c) => c.at >= a && c.at < b);
    const counts = {};
    for (const c of calls) counts[c.channel.replace("storytree:", "")] = (counts[c.channel.replace("storytree:", "")] ?? 0) + 1;
    const ev = r.ev.filter((e) => e.start >= pa && e.start < pb);
    const lf = r.loaf.filter((e) => e.start >= pa && e.start < pb);
    const lg = (r.lag ?? []).filter((e) => e.at >= a && e.at < b);
    const blocked = lf.reduce((s, e) => s + e.duration, 0);
    say(`\n[${r.marks[i].label}] ${((b - a) / 1000).toFixed(1)} s: ${calls.length} IPC ->`, JSON.stringify(counts));
    say(`   blocked ${((100 * blocked) / (pb - pa)).toFixed(1)}%  long frames ${lf.length}, longest ${f(Math.max(0, ...lf.map((e) => e.duration)))} ms  events>=16ms ${ev.length}, longest ${f(Math.max(0, ...ev.map((e) => e.duration)))} ms  main lag>20ms ${lg.length}, worst ${f(Math.max(0, ...lg.map((e) => e.lag)))} ms`);
  }
  say("\nEvent timing by name (>=16 ms):");
  const named = {};
  for (const e of r.ev) (named[e.name] ??= []).push(e);
  for (const [name, es] of Object.entries(named)) say(name.padEnd(14), es.length, "p50", f(q(es.map((e) => e.duration), 0.5)), "max", f(Math.max(...es.map((e) => e.duration))), " delay p50", f(q(es.map((e) => e.inputDelay), 0.5)), "processing p50", f(q(es.map((e) => e.processing), 0.5)), "presentation p50", f(q(es.map((e) => e.presentation), 0.5)));
  say("\nTop long-frame script attributions (total ms):");
  const scripts = {};
  for (const l of r.loaf) for (const s of l.scripts) scripts[`${s.type}:${s.inv} ${s.fn}@${s.src}:${s.pos}`] = (scripts[`${s.type}:${s.inv} ${s.fn}@${s.src}:${s.pos}`] ?? 0) + s.dur;
  for (const [k, v] of Object.entries(scripts).sort((a, b) => b[1] - a[1]).slice(0, 15)) say(f(v), k);
  say("\nLongest frames:");
  for (const l of [...r.loaf].sort((a, b) => b.duration - a.duration).slice(0, 8)) say(f(l.duration), "render", f(l.render), "style/layout", f(l.styleLayout), l.scripts.map((s) => `${s.inv}/${s.fn}:${s.dur.toFixed(0)}`).join(" | "));
  say("\nmain lag worst:", [...(r.lag ?? [])].sort((a, b) => b.lag - a.lag).slice(0, 8).map((l) => l.lag.toFixed(0)).join(", "), " page", JSON.stringify(r.mem));
  const profile = path.join(out, "renderer.cpuprofile");
  if (existsSync(profile)) lines.push(...profileSummary(JSON.parse(readFileSync(profile, "utf8"))));
  return lines.join("\n");
}

function profileSummary(p) {
  const byId = new Map(p.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const self = new Map();
  let total = 0;
  for (let i = 0; i < p.samples.length; i++) {
    const ms = (p.timeDeltas[i] ?? 0) / 1000;
    total += ms;
    self.set(p.samples[i], (self.get(p.samples[i]) ?? 0) + ms);
  }
  const name = (n) => `${n.callFrame.functionName || "(anon)"} ${n.callFrame.url.split("/").pop()}:${n.callFrame.lineNumber + 1}`;
  const selfBy = {};
  const inclusive = {};
  for (const [id, ms] of self) {
    selfBy[name(byId.get(id))] = (selfBy[name(byId.get(id))] ?? 0) + ms;
    const seen = new Set();
    for (let at = id; at !== undefined; at = parent.get(at)) {
      const k = name(byId.get(at));
      if (!seen.has(k)) inclusive[k] = (inclusive[k] ?? 0) + ms;
      seen.add(k);
    }
  }
  const top = (by, n) => Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${v.toFixed(0).padStart(7)} ${k}`);
  return [`\nCPU profile: ${total.toFixed(0)} ms`, "Top self:", ...top(selfBy, 25), "\nTop inclusive:", ...top(inclusive, 45)];
}

const USAGE = `usage:
  pnpm lag:desktop [--sizes standard,large] [--action <name>[,<name>...]] [--rounds <n>] [--story <title>] [--out <dir>] [--recorder on|off] [--news on|off]
  pnpm lag:desktop --live [--action <name>] [--rounds <n>] [--story <title>] [--project <name>] [--out <dir>]
                   [--home-from <dir>|none] [--home <dir>] [--recorder on|off]
  pnpm lag:desktop --chromium [--sizes standard,large | --snapshot code-rows|forest] [--action <name>] [--rounds <n>] [--story <title>] [--out <dir>]
                   [--recorder on|off]
  pnpm lag:desktop [--chromium] --against <ref | built app dir> [--sizes …] [--action <name>] [--rounds <n>] [--out <dir>]
  pnpm lag:desktop --analyze <dir>      reprint a run's table and summary

The forms without --chromium launch the desktop app in Electron, which needs a display and a built app: build it first with
pnpm --filter @storytree/desktop build (or set APP_DIR to a built app). On the Mint box Electron cannot open a display, so measure
there with --chromium, as pnpm lag:box's own runs do (it builds its own page; no desktop build needed).`;

async function main(args) {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(USAGE);
    return 0;
  }
  const analyze = option(args, "analyze", undefined);
  if (analyze !== undefined) {
    console.log(summary(path.resolve(analyze)));
    return 0;
  }
  const story = option(args, "story", NAMED_STORY);
  const named = option(args, "action", undefined);
  const catalogue = forStory(CATALOGUE, story);
  const names = named?.split(",");
  const unknown = names?.filter((name) => !catalogue.some((action) => action.name === name)) ?? [];
  if (unknown.length > 0) throw new Error(`no action ${unknown.join(", ")} in the catalogue: ${CATALOGUE.map((action) => action.name).join(", ")}`);
  const actions = catalogue.filter((action) => names === undefined || names.includes(action.name));
  const rounds = Number(option(args, "rounds", "5"));
  if (!Number.isInteger(rounds) || rounds < 1) throw new Error("--rounds takes a whole number of at least 1");
  const out = path.resolve(option(args, "out", path.join(tmpdir(), `lag-desktop-${new Date().toISOString().replace(/[:.]/g, "-")}`)));
  mkdirSync(out, { recursive: true });
  const chromium = args.includes("--chromium");
  const live = args.includes("--live");
  const snapshot = option(args, "snapshot", undefined);
  const against = option(args, "against", undefined);
  if (live && chromium) throw new Error("--live reads the real library through the desktop app; --chromium reads the seeded library, or a --snapshot");
  if (snapshot !== undefined && !chromium) throw new Error("--snapshot is a --chromium run's");
  if (against !== undefined && (live || snapshot !== undefined)) throw new Error("--against compares two builds on the seeded library, not with --live or --snapshot");
  const newsPhase = option(args, "news", "on");
  if (newsPhase !== "on" && newsPhase !== "off") throw new Error("--news takes on or off");
  const recorder = option(args, "recorder", "on");
  if (recorder !== "on" && recorder !== "off") throw new Error("--recorder takes on or off");
  const sizes = option(args, "sizes", Object.keys(SIZES).join(",")).split(",");
  for (const size of sizes) seedSize(size);
  const electron = (appDir) => {
    if (!existsSync(path.join(appDir, "dist", "main.cjs"))) throw new Error(`${appDir} has no dist/main.cjs: build it first (pnpm --filter @storytree/desktop build), or set APP_DIR to a built app`);
    const exe = process.env.ELECTRON_EXE ?? createRequire(path.join(appDir, "package.json"))("electron");
    return { appDir, exe, extraArgs: (process.env.ELECTRON_ARGS ?? "").split(" ").filter(Boolean) };
  };
  const ourApp = path.resolve(process.env.APP_DIR ?? path.join(root, "apps", "desktop"));
  const { acquireHeavyLock } = await heavyLockOf().module();
  const release = await acquireHeavyLock({ root, what: "pnpm lag:desktop" });
  try {
    if (snapshot !== undefined) await measureBuilds([{ out, open: (use) => openChromium({ snapshot, size: snapshot, out, recorder }, use) }], { actions, rounds, size: snapshot });
    else if (live) {
      const homeFrom = option(args, "home-from", process.env.STORYTREE_HOME ?? path.join(homedir(), ".storytree", "0.3"));
      const home = option(args, "home", undefined);
      const opened = { ...electron(ourApp), home: home === undefined ? undefined : path.resolve(home), homeFrom, project: option(args, "project", undefined), recorder };
      await measureBuilds([{ out, open: (use) => openElectron(opened, use) }], { actions, rounds, size: "live" });
    } else {
      const build = (appDir, dir, seeded) => (chromium
        ? { out: dir, open: (use) => openChromium({ from: path.resolve(appDir, "..", ".."), ...seeded, out: dir, recorder }, use) }
        : { out: dir, open: (use) => openElectron({ ...electron(appDir), seeded, project: seeded.project, other: seeded.other, recorder }, use) });
      const measure = (theirApp) => withSeededLibrary(sizes, async (seeded) => {
        for (const size of sizes) {
          const sized = path.join(out, size);
          const ours = { url: seeded.url, storytree: seeded.storytree, project: seeded.projects[size], other: seeded.other, size, home: seeded.home };
          const theirs = seeded.against === undefined ? undefined : { url: seeded.against.url, storytree: seeded.against.storytree, project: seeded.against.projects[size], other: seeded.against.other, size, home: seeded.against.home };
          log(size, "seed:", describeSize(size));
          const builds = theirApp === undefined ? [build(ourApp, sized, ours)] : [build(ourApp, path.join(sized, "this"), ours), build(theirApp, path.join(sized, "against"), theirs)];
          await measureBuilds(builds, { actions, rounds, size, ...(newsPhase === "on" ? { news: () => theirs === undefined ? seededNews(ours.storytree, ours.project) : pairedSeededNews(ours, theirs) } : {}) });
        }
      }, { against: theirApp === undefined ? undefined : path.resolve(theirApp, "..", "..") });
      if (against === undefined) await measure(undefined);
      else {
        if (!chromium) electron(ourApp);
        log(thisSide(ourApp));
        const buildDesktop = (tree) => execFileSync(process.platform === "win32" ? "pnpm.cmd" : "pnpm", ["--filter", "@storytree/desktop", "build"], { cwd: tree, stdio: "inherit", shell: process.platform === "win32" });
        await withAgainst(against, { build: chromium ? undefined : buildDesktop }, measure);
      }
    }
  } finally {
    await release();
  }
  console.log(`\n${summary(out)}`);
  console.log(`\nlag:desktop: the run is in ${out}`);
  return exitCode(runRows(out));
}

const OTHER_PROJECT = "lag-other";
const OTHER_SIZE = { arcs: 3, stories: 2, sessions: 2, logLines: 8 };

export async function withSeededLibrary(sizes, measure, { temp = tmpdir(), now = Date.now(), against } = {}) {
  await sweepLeft(temp, now, ["lag-desktop-pg-", "lag-desktop-home-"], (folder) => rmSync(folder, { recursive: true, force: true }), log);
  const servers = [];
  const folders = [];
  const homes = [];
  const contexts = [];
  const clean = async () => {
    for (const home of homes) rmSync(home, { recursive: true, force: true });
    await Promise.all(servers.reverse().map((server) => server.stop()));
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  };
  const stopped = onStop(clean);
  const open = async (from) => {
    let url = from === undefined && against === undefined ? process.env.STORYTREE_TEST_PG_URL : undefined;
    if (!url) {
      const folder = mkdtempSync(path.join(temp, "lag-desktop-pg-"));
      folders.push(folder);
      const server = await start({ dataDir: path.join(folder, "pgdata"), owner: "a `pnpm lag:desktop` run" });
      servers.push(server);
      url = server.url;
    }
    const home = () => {
      const made = seededHome(url, temp);
      homes.push(made);
      return made;
    };
    let code = { connect, openActivityLog };
    if (from !== undefined) {
      const load = (name) => import(pathToFileURL(path.join(from, "packages", name, "src", "index.ts")).href);
      const [library, sessions] = await Promise.all([load("library"), load("session-management")]);
      code = { connect: library.connect, openActivityLog: sessions.openActivityLog };
    }
    const storytree = await code.connect({ url });
    const projects = Object.fromEntries(sizes.map((size) => [size, `lag-${size}`]));
    const context = { url, storytree, projects, other: OTHER_PROJECT, home };
    contexts.push(context);
    for (const size of sizes) {
      await storytree.dropProject(projects[size]).catch(() => {});
      const began = Date.now();
      await seedLagProject(storytree, url, projects[size], size, code.openActivityLog);
      log("seeded", size, from === undefined ? "" : `for ${from}`, "in", Date.now() - began, "ms");
    }
    await storytree.dropProject(OTHER_PROJECT).catch(() => {});
    await seedLagProject(storytree, url, OTHER_PROJECT, OTHER_SIZE, code.openActivityLog);
    return context;
  };
  try {
    const seeded = await open();
    if (against !== undefined) seeded.against = await open(against);
    await measure(seeded);
  } finally {
    try {
      await Promise.all(contexts.reverse().map(async ({ storytree, projects, other }) => {
        for (const project of [...Object.values(projects), other]) await storytree.dropProject(project).catch(() => {});
        await storytree.close();
      }));
    } finally {
      stopped();
      await clean();
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(`lag:desktop: ${error.message}`);
      process.exit(1);
    },
  );
}
