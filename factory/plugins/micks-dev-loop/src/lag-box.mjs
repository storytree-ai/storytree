import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { comparedRows, judgedThis, notReadyReasons } from "./desktop-lag.mjs";
import { LAG_DATABASE, lastWindow, openHistory, PROJECT } from "./lag-history.mjs";
import { appOpenOf, lagReadings, longestFramesOf, STUTTER_MS, stutterOf } from "./lag-readings.mjs";
import { afterEarlierRuns, BOX, boxBusy, boxPauses, holdBox, quietBy, releaseBox } from "./lag-quiet.mjs";
import { checkoutOf, heavyLockOf, reach } from "./reach.mjs";

export { boxBusy, boxPauses, holdBox, releaseBox };
export { LAG_DATABASE, lastWindow, openHistory };

const root = checkoutOf();
const { CATALOGUE } = await reach(root, "@storytree/map-renderer/actions");
const { connect } = await reach(root, "@storytree/library");
const { locateLibrary, storytreeHome } = await reach(root, "@storytree/project-and-caller", ["@storytree/repo-checks/library-server"]);
const { recordHealth } = await reach(root, "@storytree/ci-health", ["@storytree/repo-checks/library-server"]);
const { clearAbandonedHeavyLock, heavyRunAskedBy } = await heavyLockOf().module();
const DESKTOP_LAG = fileURLToPath(new URL("desktop-lag.mjs", import.meta.url));
const LAG_BOX = fileURLToPath(import.meta.url);
const LIMIT_MINUTES = 90;

const log = (...parts) => console.log(new Date().toISOString().slice(0, 19), ...parts);
const short = (commit) => (commit ?? "-").slice(0, 8);

function verdictOf(run, action) {
  const rows = (run.rows ?? []).filter((row) => row.name === action && row.notRun === undefined);
  if (rows.length === 0) return undefined;
  return rows.some((row) => row.verdict === "slower") ? "slower" : "within";
}

function newTo(run, action) {
  const rows = (run.rows ?? []).filter((row) => row.name === action);
  return rows.length > 0 && rows.every((row) => row.notRun?.startsWith("against: "));
}

const asks = (run, action) => run.actions === null || run.actions === undefined || run.actions.includes(action);

export function actionStates({ history, actions, log: mainLog }) {
  const states = {};
  for (const action of actions) {
    const state = { baseline: undefined, suspect: undefined, slowdown: undefined, rebaselined: undefined, runs: [] };
    for (const run of history) {
      if (!asks(run, action)) continue;
      if (run.purpose === "rebaseline") {
        Object.assign(state, { baseline: run.head, suspect: undefined, slowdown: undefined, rebaselined: { head: run.head, reason: run.reason } });
        continue;
      }
      if (run.state !== "done") continue;
      const verdict = verdictOf(run, action);
      if (verdict === undefined) continue;
      state.runs.push({ ...run, verdict });
      if (run.purpose === "bisect") {
        const halving = state.slowdown;
        if (halving !== undefined && halving.culprit === undefined && halving.crept === undefined && run.against === (halving.unconfirmed ? halving.baseline : halving.lo)) {
          if (halving.unconfirmed && run.head === halving.hi) {
            if (verdict === "slower") delete halving.unconfirmed;
            else if (halving.hi === halving.at) state.slowdown = undefined;
            else Object.assign(halving, { lo: run.head, hi: halving.at });
          } else if (verdict === "slower" && halving.pending !== run.head) halving.pending = run.head;
          else {
            if (verdict === "slower") Object.assign(halving, { hi: run.head, beneath: run.against });
            else if (run.head === halving.hi) halving.crept = creptAcross(mainLog, halving);
            else halving.lo = run.head;
            halving.pending = undefined;
          }
        }
        continue;
      }
      if (state.baseline !== undefined && run.against !== state.baseline) continue;
      if (verdict === "within") {
        Object.assign(state, { baseline: run.head, suspect: undefined, slowdown: undefined });
      } else if (state.slowdown !== undefined) {
        state.slowdown.latest = run.head;
      } else if (state.suspect !== undefined) {
        state.slowdown = { baseline: run.against, at: run.head, lo: run.against, hi: state.suspect, beneath: run.against, culprit: undefined };
        if (state.suspect !== run.head) state.slowdown.unconfirmed = true;
        state.suspect = undefined;
      } else {
        state.baseline = run.against;
        state.suspect = run.head;
      }
    }
    if (state.slowdown !== undefined && state.slowdown.crept === undefined) {
      const between = mergesBetween(mainLog, state.slowdown.lo, state.slowdown.hi);
      if (between.length === 0 && state.slowdown.pending === undefined && !state.slowdown.unconfirmed && state.slowdown.beneath === state.slowdown.lo) {
        state.slowdown.culprit = state.slowdown.hi;
        state.slowdown.pr = pullRequestOf(mainLog.find((entry) => entry.commit === state.slowdown.hi)?.subject);
      } else state.slowdown.between = between;
    }
    states[action] = state;
  }
  return states;
}

function creptAcross(mainLog, { baseline, at }) {
  const merges = [...mergesBetween(mainLog, baseline, at), at];
  const pr = (commit) => pullRequestOf(mainLog.find((entry) => entry.commit === commit)?.subject);
  return { from: baseline, to: at, prs: [pr(merges[0]), pr(merges.at(-1))] };
}

function creptText(mainLog, { from, to, prs }) {
  const merges = mergesBetween(mainLog, from, to).length + 1;
  const named = prs.every((pr) => pr !== undefined) ? `, #${prs[0]}-#${prs[1]}` : "";
  return `crept in across ${merges} merge(s) after ${short(from)}${named}, none slower than its parent`;
}

function mergesBetween(mainLog, lo, hi) {
  const from = mainLog.findIndex((entry) => entry.commit === lo);
  const to = mainLog.findIndex((entry) => entry.commit === hi);
  if (to === -1) return [];
  return mainLog.slice(from + 1, to).map((entry) => entry.commit);
}

export function pullRequestOf(subject) {
  const found = /^Merge pull request #(\d+)/.exec(subject ?? "");
  return found === null ? undefined : Number(found[1]);
}

function grouped(asked, everyAction, lastRead) {
  const groups = new Map();
  for (const { purpose, head, against, action } of asked) {
    const key = `${purpose} ${head} ${against}`;
    if (!groups.has(key)) groups.set(key, { purpose, head, against, actions: [] });
    groups.get(key).actions.push(action);
  }
  const oldest = (group) => Math.min(...group.actions.map(lastRead));
  return [...groups.values()].sort((a, b) => oldest(a) - oldest(b))
    .map((group) => ({ ...group, actions: group.actions.length === everyAction.length ? null : group.actions }));
}

const NOT_RUN_TRIES = 3;

export function decide({ history, main, actions, log: mainLog }) {
  if (history.some((run) => run.state === "running")) return { why: "a run is going", comparisons: [], rebaselines: [] };
  const states = actionStates({ history, actions, log: mainLog });
  const held = new Set(mainLog.map((entry) => entry.commit));
  const rebaselines = actions.filter((action) => states[action].baseline !== undefined && !held.has(states[action].baseline))
    .map((action) => ({ action, head: main.parent, reason: `its baseline ${short(states[action].baseline)} is not in main's history, so it cannot be measured against` }));
  const lost = new Set(rebaselines.map(({ action }) => action));
  const fresh = rebaselines.map(({ action }) => ({ purpose: "measure", head: main.commit, against: main.parent, action }));
  const also = (why, asked, everyAction = []) => ({
    why: lost.size === 0 ? why : `${why}; ${lost.size} action(s) re-baselined on ${short(main.parent)}`,
    comparisons: grouped([...asked, ...fresh], everyAction, (action) => states[action].runs.at(-1)?.seq ?? -Infinity),
    rebaselines,
  });
  const own = actions.filter((action) => !lost.has(action));
  const halving = own.filter((action) => states[action].slowdown?.between !== undefined).map((action) => {
    const { baseline, between, pending, unconfirmed, hi, lo } = states[action].slowdown;
    return { purpose: "bisect", head: pending ?? (unconfirmed || between.length === 0 ? hi : between[Math.floor((between.length - 1) / 2)]), against: unconfirmed ? baseline : lo, action };
  });
  if (halving.length > 0) return also("halving the merges behind a slowdown", halving);
  const suspects = own.filter((action) => states[action].suspect !== undefined).map((action) => ({ purpose: "confirm", head: main.commit, against: states[action].baseline, action }));
  if (suspects.length > 0) return also("a slower verdict waits for a second run", suspects);
  const measuring = history.filter((run) => run.purpose === "measure" || run.purpose === "confirm");
  const unfinished = measuring.length - 1 - measuring.findLastIndex((run) => run.state === "done" || run.head !== main.commit);
  const atMain = measuring.filter((run) => run.head === main.commit && run.state === "done");
  const unread = own.filter((action) => !atMain.some((run) => asks(run, action)));
  if (unread.length === 0) return also(`main (${short(main.commit)}) is measured`, []);
  if (unfinished >= NOT_RUN_TRIES) return also(`main (${short(main.commit)}) ended NOT RUN ${unfinished} times in a row; waiting for main to move`, []);
  const asked = unread.map((action) => ({ purpose: "measure", head: main.commit, against: states[action].baseline ?? main.parent, action }));
  if (unread.length < own.length) return also(`main (${short(main.commit)}) is measured for ${own.length - unread.length} of ${own.length} action(s); measuring the rest`, asked, actions);
  return also(`main moved to ${short(main.commit)}`, asked, actions);
}

export const LAG_RUN = "lag run";

export function lagVerdicts({ history, actions, log: mainLog, owners, ran }) {
  const runs = history.filter((run) => ran.includes(run.seq) && (run.purpose === "measure" || run.purpose === "confirm"));
  const states = actionStates({ history, actions, log: mainLog });
  const standing = (action) => {
    const { baseline, suspect, slowdown } = states[action];
    if (slowdown !== undefined) {
      const named = slowdown.crept !== undefined ? `, ${creptText(mainLog, slowdown.crept)}` : slowdown.culprit === undefined ? "" : `, ${slowdown.pr === undefined ? `commit ${short(slowdown.culprit)}` : `pull request #${slowdown.pr}`}`;
      return { state: "failing", why: `${action} slower since ${short(slowdown.at)} against its baseline ${short(slowdown.baseline)}${named}` };
    }
    const run = runs.filter((one) => asks(one, action)).at(-1);
    if (baseline === undefined && run?.state === "done" && newTo(run, action)) return { state: "waiting" };
    if (run !== undefined && (run.state !== "done" || verdictOf(run, action) === undefined)) {
      return { state: "not-run", why: run.state === "done" ? `${action} could not be performed` : run.reason ?? "the run did not finish" };
    }
    if (suspect !== undefined || baseline === undefined) return { state: "waiting" };
    return { state: "passing", why: `${action} within the margin of its baseline ${short(baseline)}` };
  };
  const named = (action) => (states[action].slowdown?.culprit !== undefined || states[action].slowdown?.crept !== undefined) && history.some((run) => ran.includes(run.seq) && run.purpose === "bisect" && asks(run, action));
  const verdicts = new Map();
  for (const contract of new Set(actions.map((action) => owners[action]).filter(Boolean))) {
    const own = actions.filter((action) => owners[action] === contract);
    if (!own.some((action) => named(action) || runs.some((run) => asks(run, action)))) continue;
    const each = own.map(standing);
    const said = (state) => each.filter((one) => one.state === state).map(({ why }) => why).join("; ");
    if (each.some(({ state }) => state === "failing")) verdicts.set(contract, { number: contract, state: "failing", note: said("failing") });
    else if (each.some(({ state }) => state === "waiting")) continue;
    else if (each.some(({ state }) => state === "not-run")) verdicts.set(contract, { number: contract, state: "not-checked", skip: "other", reason: `NOT RUN: ${said("not-run")}` });
    else verdicts.set(contract, { number: contract, state: "passing", note: said("passing") });
  }
  return verdicts;
}

export function recordLagVerdicts(library, verdicts, { commit, evidence }) {
  const withEvidence = new Map([...verdicts].map(([contract, verdict]) => [contract, verdict.note === undefined ? verdict : { ...verdict, note: `${verdict.note}, evidence ${evidence}` }]));
  return recordHealth(library, new Map([...verdicts.keys()].map((contract) => [contract, contract])), withEvidence, { by: LAG_RUN, source: "local", commit });
}

export function culpritLines({ history, actions, log: mainLog, owners, verdicts }) {
  const states = actionStates({ history, actions, log: mainLog });
  const lines = new Map();
  for (const action of actions) {
    const contract = owners[action];
    const { slowdown, runs } = states[action];
    if (contract === undefined || verdicts.get(contract)?.state !== "failing" || slowdown?.culprit === undefined) continue;
    const bisect = runs.findLast((run) => run.purpose === "bisect");
    const who = slowdown.pr === undefined ? `commit ${short(slowdown.culprit)}` : `pull request #${slowdown.pr} (${short(slowdown.culprit)})`;
    const by = bisect === undefined ? "The lag run" : `The lag run's bisect (run ${bisect.seq})`;
    lines.set(contract, [...(lines.get(contract) ?? []), `${by} names ${who} as what slowed ${action} since ${short(slowdown.at)}.`]);
  }
  return lines;
}

export async function followCulprits(library, lines) {
  if (lines.size === 0) return 0;
  let told = 0;
  for (const increment of await library.list("increment")) {
    if (increment.fields.status === "closed") continue;
    const body = increment.fields.body ?? "";
    const missing = (increment.fields.links ?? []).flatMap((link) => lines.get(link) ?? []).filter((line) => !body.includes(line));
    if (missing.length === 0) continue;
    await library.editIncrement(increment.id, { body: [body, ...missing].join("\n\n") });
    told += 1;
  }
  return told;
}

const lastMeasured = (history) => history.filter((run) => run.state === "done" && (run.purpose === "measure" || run.purpose === "confirm")).at(-1);

const STALE_MS = 2 * 86_400_000;

export function staleVerdicts({ history, owners, reason, now }) {
  const measured = lastMeasured(history);
  if (measured === undefined || now - Date.parse(measured.ended) < STALE_MS) return { verdicts: new Map() };
  const why = `NOT RUN: not measured since ${when(measured.ended)} (${age(now - Date.parse(measured.ended))}): ${reason}`;
  const verdicts = new Map([...new Set(Object.values(owners))].map((contract) => [contract, { number: contract, state: "not-checked", skip: "other", reason: why }]));
  return { verdicts, commit: measured.head };
}

const when = (at) => String(at ?? "").slice(0, 16);
const age = (ms) => (ms >= 2 * 86_400_000 ? `${Math.floor(ms / 86_400_000)} days` : ms >= 2 * 3_600_000 ? `${Math.floor(ms / 3_600_000)} hours` : `${Math.max(0, Math.round(ms / 60_000))} min`);

export function statusText({ history, actions, log: mainLog, last = 3, now = new Date() }) {
  const states = actionStates({ history, actions, log: mainLog });
  const width = Math.max(...actions.map((action) => action.length));
  const lines = [];
  for (const action of actions) {
    const state = states[action];
    const { slowdown } = state;
    const standing = slowdown !== undefined
      ? `SLOWER since ${short(slowdown.at)}: ${slowdown.crept !== undefined ? creptText(mainLog, slowdown.crept) : slowdown.unconfirmed ? `running ${short(slowdown.hi)}, slower once, again` : slowdown.culprit === undefined ? `halving ${slowdown.between.length} merge(s) after ${short(slowdown.lo)}` : `${slowdown.pr === undefined ? "commit" : `pull request #${slowdown.pr}`} (${short(slowdown.culprit)})`}`
      : state.suspect !== undefined ? `slower once at ${short(state.suspect)}, waiting for a second run`
      : state.rebaselined !== undefined && state.rebaselined.head === state.baseline && !state.runs.some((run) => run.against === state.baseline) ? `re-baselined at ${short(state.rebaselined.head)}: ${state.rebaselined.reason}`
      : state.baseline === undefined ? "not measured yet" : "within the margin";
    lines.push(`${action.padEnd(width)}  baseline ${short(state.baseline)}  ${standing}`);
    for (const run of state.runs.slice(-last)) {
      const row = (run.rows ?? []).filter((one) => one.name === action && one.notRun === undefined).map((one) => `${one.size ?? "-"}${one.news ? "+news" : ""} ${Math.round(one.against)} -> ${Math.round(one.this)} ms`).join(", ");
      lines.push(`  ${String(run.ended ?? run.started ?? "").slice(0, 16)}  ${short(run.head)} against ${short(run.against)}  ${run.purpose.padEnd(7)}  ${run.verdict === "within" ? "same" : run.verdict}  ${row}`);
    }
  }
  const notRun = history.filter((run) => run.state === "not-run").slice(-last);
  for (const run of notRun) lines.push(run.purpose === "tick" ? `NOT RUN ${when(run.started)} to ${when(run.ended)}  tick: ${run.reason}` : `NOT RUN ${when(run.started)}  ${short(run.head)} against ${short(run.against)}: ${run.reason}`);
  const measured = history.filter((run) => run.state === "done" && run.purpose !== "rebaseline").at(-1);
  lines.push(measured === undefined ? "last measured: never" : `last measured ${when(measured.ended)} (${age(now - Date.parse(measured.ended))} ago)`);
  const failed = notRun.at(-1);
  if (failed !== undefined) lines.push(`last failure ${when(failed.ended ?? failed.started)}: ${failed.purpose}: ${failed.reason}`);
  return lines.join("\n");
}

const minutes = (ms) => (ms >= 60_000 ? `${(ms / 60_000).toFixed(ms % 60_000 === 0 ? 0 : 1)} min` : `${Math.round(ms / 1000)} s`);

export function runBounded(command, args, { cwd, env = process.env, limitMs, graceMs = 30_000, log: say = log, output = "inherit", setTimer = setTimeout }) {
  return new Promise((resolve, reject) => {
    const windows = process.platform === "win32";
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", output, output], detached: !windows });
    let ended = false;
    let stopped;
    let killer;
    const signal = (sent) => {
      try {
        if (windows) execFileSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", timeout: 3_000 });
        else process.kill(-child.pid, sent);
      } catch {}
    };
    const stop = (reason) => {
      if (stopped !== undefined || ended) return;
      stopped = { timedOut: true, reason };
      say(`lag:box: the run ${reason}; stopping it`);
      signal("SIGTERM");
      killer = setTimer(() => signal("SIGKILL"), graceMs);
    };
    const timer = setTimer(() => stop(`passed its limit of ${minutes(limitMs)}`), limitMs);
    child.once("error", reject);
    child.once("close", async (code) => {
      ended = true;
      clearTimeout(timer);
      clearTimeout(killer);
      try {
        if (stopped !== undefined) await clearAbandonedHeavyLock(env.STORYTREE_HOME);
        resolve({ timedOut: false, ...stopped, code });
      } catch (error) {
        reject(error);
      }
    });
  });
}

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function readMain(repo) {
  git(repo, "fetch", "-q", "origin", "main");
  const commit = git(repo, "rev-parse", "origin/main");
  const lines = git(repo, "log", "--first-parent", "-n", "2000", "--format=%H%x09%s", "origin/main").split("\n").filter(Boolean).reverse();
  return { main: { commit, parent: git(repo, "rev-parse", "origin/main^1") }, log: lines.map((line) => ({ commit: line.split("\t")[0], subject: line.split("\t").slice(1).join("\t") })) };
}

function takeRunLock(home = storytreeHome()) {
  const file = path.join(home, "lag-box.lock");
  mkdirSync(path.dirname(file), { recursive: true });
  for (let tries = 0; tries < 2; tries += 1) {
    try {
      writeFileSync(file, JSON.stringify({ pid: process.pid, since: new Date().toISOString() }), { flag: "wx" });
      return () => rmSync(file, { force: true });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      let holder;
      try {
        holder = JSON.parse(readFileSync(file, "utf8"));
        process.kill(holder.pid, 0);
        return undefined;
      } catch {
        rmSync(file, { force: true });
      }
    }
  }
  return undefined;
}

async function measure(comparison, { checkout, limitMs }) {
  git(checkout, "fetch", "-q", "origin", "main");
  git(checkout, "checkout", "-q", "--detach", comparison.head);
  execFileSync("pnpm", ["install", "--frozen-lockfile"], { cwd: checkout, stdio: "inherit" });
  const out = mkdtempSync(path.join(tmpdir(), "lag-box-"));
  const actions = comparison.actions === null ? [] : ["--action", comparison.actions.join(",")];
  const command = ["--import", "tsx", DESKTOP_LAG, "--chromium", "--against", comparison.against, ...actions, "--out", out];
  const began = Date.now();
  const ran = await runBounded(process.execPath, [heavyLockOf().file, "--", process.execPath, ...command], { cwd: checkout, limitMs });
  const took = minutes(Date.now() - began);
  try {
    if (ran.timedOut) return { state: "not-run", reason: `${ran.reason} (the heavy-run lock's queue included)` };
    const rows = comparedRows(out);
    if (rows.length === 0) return { state: "not-run", reason: noComparison({ code: ran.code, took, out }) };
    return { state: "done", rows, judged: judgedThis(out), reason: `took ${took}` };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

async function writeLagReadings(storytree, { history, seq, checkout, project, head, judged = [], readAt, say }) {
  try {
    const { measureReadersOf, measureReadingsPool, writeReadings } = await reach(root, "@storytree/code-measures");
    const committed = new Date(git(checkout, "log", "-1", "--format=%cI", head)).toISOString();
    const earlier = (await history.read()).filter((run) => run.seq < seq && run.state === "done");
    const stutter = stutterOf({ frames: longestFramesOf(judged), earlier, appOpen: appOpenOf(CATALOGUE) });
    const rows = lagReadings({ readers: await measureReadersOf(checkout), judged, project, commit: head, committed, readAt, stutter });
    if (rows.length === 0) return;
    await writeReadings(await measureReadingsPool(storytree), rows);
    say(`lag:box: ${rows.length} measure reading(s) written at ${short(head)}`);
    if (rows.some((row) => row.unit === "actions")) say(`lag:box: ${stutter.counted.length === 0 ? "none stuttered twice" : `stuttered twice (a longest frame over ${STUTTER_MS} ms in this run and the run before): ${stutter.counted.join(", ")}`}`);
  } catch (error) {
    say(`lag:box: measure readings not written: ${error.message.split("\n")[0]}`);
  }
}

async function withHistory(use) {
  const library = locateLibrary();
  if (!library.found) throw new Error(library.message);
  const storytree = await connect(library.connect);
  try {
    return await use(await openHistory(storytree), storytree);
  } finally {
    await storytree.close();
  }
}

const ACTIONS = CATALOGUE.map((action) => action.name);
const OWNERS = Object.fromEntries(CATALOGUE.map((action) => [action.name, action.owner.contract]));

function option(args, name, fallback) {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? fallback : args[at + 1];
}

export function noComparison({ code, took, out }) {
  const reasons = notReadyReasons(out);
  return [`lag:desktop exited ${code} with no comparison, after ${took}`, ...reasons].join("; ");
}

export function runLimitMs(args) {
  return Number(option(args, "limit-minutes", LIMIT_MINUTES)) * 60_000;
}

const QUIET_MINUTES = 180;
const WINDOW_MINUTES = 360;

const sameComparison = (one, other) => one.purpose === other.purpose && one.head === other.head && one.against === other.against && JSON.stringify(one.actions) === JSON.stringify(other.actions);
const readSlower = (comparison, result) => (result.rows ?? []).some((row) => row.verdict === "slower" && asks(comparison, row.name));

export async function tick(args, { box = BOX, home = storytreeHome(), open = withHistory, log: say = log, now = () => new Date(), project = PROJECT, owners = OWNERS, run = measure, quiet = () => boxBusy({ home }), askedBefore = (at) => heavyRunAskedBy(at, home), sleep = (ms) => wait(ms), pauses = boxPauses(box) } = {}) {
  const release = takeRunLock(home);
  if (release === undefined) return say("lag:box: another tick is running");
  try {
    const checkout = path.join(box, "measure");
    const bounds = { limitMs: runLimitMs(args), quietMs: Number(option(args, "quiet-minutes", QUIET_MINUTES)) * 60_000, windowMs: Number(option(args, "window-minutes", WINDOW_MINUTES)) * 60_000 };
    await open(async (history, storytree) => {
      await history.abandon();
      const at = { history, storytree, say, now, project, owners, checkout, run, quiet, askedBefore, sleep, pauses, ...bounds };
      try {
        if (!existsSync(checkout)) throw new Error(`no measuring checkout at ${checkout}: run pnpm lag:box install`);
        Object.assign(at, readMain(checkout));
      } catch (error) {
        const reason = error.message.split("\n")[0];
        const when = now();
        await history.failed(reason, when);
        await markStale(at, reason, when);
        throw error;
      }
      const first = await decideNext(at);
      if (first === undefined) return;
      const ran = await runWindow(at, first);
      if (ran.length > 0) await mintVerdicts(at, ran);
    });
  } finally {
    release();
  }
}

async function markStale({ history, storytree, say, project, owners }, reason, at) {
  const { verdicts, commit } = staleVerdicts({ history: await history.read(), owners, reason, now: at });
  if (verdicts.size === 0) return;
  const library = await storytree.openProject(project);
  try {
    const written = await recordLagVerdicts(library, verdicts, { commit, evidence: "pnpm lag:box" });
    if (written.marked > 0) say(`lag:box: ${written.marked} lag verdict(s) not renewed for two days, marked not re-run`);
  } finally {
    await library.close();
  }
}

async function decideNext({ history, say, main, log: mainLog }) {
  const next = decide({ history: await history.read(), main, actions: ACTIONS, log: mainLog });
  say(`lag:box: ${next.why}`);
  for (const rebaseline of next.rebaselines) {
    await history.rebaseline(rebaseline);
    say(`lag:box: ${rebaseline.action}: baseline ${short(rebaseline.head)}, because ${rebaseline.reason}`);
  }
  return next.comparisons[0];
}

async function runOne({ history, storytree, say, now, project, checkout, run, limitMs }, comparison) {
  const seq = await history.start(comparison);
  say(`lag:box: ${comparison.purpose} ${short(comparison.head)} against ${short(comparison.against)}${comparison.actions === null ? "" : ` (${comparison.actions.join(", ")})`}`);
  let result;
  try {
    result = await run(comparison, { checkout, limitMs });
  } catch (error) {
    result = { state: "not-run", reason: error.message.split("\n")[0] };
  }
  await history.finish(seq, result);
  say(`lag:box: ${result.state}${result.reason === undefined ? "" : `: ${result.reason}`}`);
  if (result.state === "done") await writeLagReadings(storytree, { history, seq, checkout, project, head: comparison.head, judged: result.judged, readAt: now().toISOString(), say });
  return { seq, result };
}

async function runWindow(at, comparison) {
  const { history, say, now, pauses, windowMs } = at;
  const start = now().getTime();
  const ran = [];
  const firstWait = afterEarlierRuns(at, start);
  try {
    await holdBox(pauses, { now });
    while (comparison !== undefined) {
      if (now().getTime() - start >= windowMs) {
        say(`lag:box: the window's ${minutes(windowMs)} have passed; what is left is due at the next window`);
        break;
      }
      const busy = await quietBy(at, ran.length === 0 ? firstWait : () => start + windowMs);
      if (busy !== undefined) {
        const reason = `no quiet box: ${busy}`;
        say(`lag:box: ${reason}`);
        const when = now();
        await history.failed(reason, when);
        if (ran.length === 0) await markStale(at, reason, when);
        break;
      }
      const { seq, result } = await runOne(at, comparison);
      ran.push(seq);
      if (result.state !== "done") break;
      const after = await decideNext(at);
      if (after !== undefined && sameComparison(after, comparison) && !(comparison.purpose === "bisect" && readSlower(comparison, result))) {
        say(`lag:box: the ${comparison.purpose} just run is asked for again; it waits for the next window`);
        break;
      }
      comparison = after;
    }
  } finally {
    await releaseBox(pauses);
  }
  return ran;
}

async function mintVerdicts({ history, storytree, say, project, owners, main, log: mainLog }, ran) {
  const runs = await history.read();
  console.log(statusText({ history: runs, actions: ACTIONS, log: mainLog }));
  const verdicts = lagVerdicts({ history: runs, actions: ACTIONS, log: mainLog, owners, ran });
  if (verdicts.size === 0) return;
  const library = await storytree.openProject(project);
  try {
    const written = await recordLagVerdicts(library, verdicts, { commit: main.commit, evidence: `pnpm lag:box, run ${ran.join(", ")}` });
    say(`lag:box: recorded as a lag run: ${written.passing} passing, ${written.failing} failing, ${written.marked} not re-run`);
    const told = await followCulprits(library, culpritLines({ history: runs, actions: ACTIONS, log: mainLog, owners, verdicts }));
    if (told > 0) say(`lag:box: ${told} open increment(s) told which pull request the bisect named`);
  } finally {
    await library.close();
  }
}

const LOCK_REASON = "pnpm lag:box: the lag run's checkout, kept from the session worktree reaper (ADR-0790)";

export function makeCheckouts({ repo, box, dry = false, say = console.log, setUp = (tree) => execFileSync("pnpm", ["install", "--frozen-lockfile"], { cwd: tree, stdio: "inherit" }) }) {
  for (const name of ["runner", "measure"]) {
    const tree = path.join(box, name);
    if (existsSync(tree)) {
      say(`${tree} is there; git worktree lock`);
      if (dry) continue;
      try {
        git(repo, "worktree", "lock", "--reason", LOCK_REASON, tree);
      } catch (error) {
        if (!/already locked/.test(String(error.stderr ?? error.message))) throw error;
      }
    } else {
      say(`git worktree add --detach --lock ${tree} origin/main`);
      if (dry) continue;
      mkdirSync(box, { recursive: true });
      git(repo, "fetch", "-q", "origin", "main");
      git(repo, "worktree", "add", "--detach", "--lock", "--reason", LOCK_REASON, tree, "origin/main");
      setUp(tree);
    }
  }
}

export function units({ runner, box, pnpm, path: searchPath, execPath = process.execPath, script = LAG_BOX }) {
  const service = [
    "[Unit]", "Description=Storytree: measure main's lag in a daily window (pnpm lag:box)", "",
    "[Service]", "Type=oneshot", `WorkingDirectory=${runner}`, `Environment=PATH=${searchPath}`,
    `ExecStartPre=/usr/bin/git -C ${runner} fetch -q origin main`, `ExecStartPre=/usr/bin/git -C ${runner} checkout -q --detach FETCH_HEAD`,
    `ExecStartPre=${pnpm} install --frozen-lockfile`, `ExecStart=${execPath} --import tsx ${script} tick`, `ExecStopPost=${execPath} --import tsx ${script} release`,
    "TimeoutStartSec=8h", "Nice=5", `StandardOutput=append:${path.join(box, "tick.log")}`, `StandardError=append:${path.join(box, "tick.log")}`, "",
  ].join("\n");
  const timer = ["[Unit]", "Description=Storytree: start the lag window once a day at 04:00", "", "[Timer]", "OnCalendar=*-*-* 04:00:00", "", "[Install]", "WantedBy=timers.target", ""].join("\n");
  return { service, timer };
}

function install(args) {
  const dry = args.includes("--dry-run");
  const say = (line) => console.log(dry ? `DRY RUN ${line}` : line);
  const linger = execFileSync("loginctl", ["show-user", userInfo().username, "-p", "Linger"], { encoding: "utf8" }).trim();
  if (linger !== "Linger=yes") throw new Error(`Linger is off, so a user timer stops at logout; the owner runs: sudo loginctl enable-linger ${userInfo().username}`);
  makeCheckouts({ repo: path.join(homedir(), "code", "storytree03"), box: BOX, dry, say });
  const pnpm = execFileSync("which", ["pnpm"], { encoding: "utf8" }).trim();
  const searchPath = (process.env.PATH ?? "").split(":").filter((dir) => !dir.includes("node_modules") && !dir.includes("corepack")).join(":");
  const { service, timer } = units({ runner: path.join(BOX, "runner"), box: BOX, pnpm, path: searchPath });
  const folder = path.join(homedir(), ".config", "systemd", "user");
  for (const [file, text] of [["storytree-lag-box.service", service], ["storytree-lag-box.timer", timer]]) {
    say(`write ${path.join(folder, file)}`);
    if (dry) console.log(text);
    else {
      mkdirSync(folder, { recursive: true });
      writeFileSync(path.join(folder, file), text);
    }
  }
  say("systemctl --user daemon-reload && systemctl --user enable --now storytree-lag-box.timer");
  if (!dry) {
    execFileSync("systemctl", ["--user", "daemon-reload"]);
    execFileSync("systemctl", ["--user", "enable", "--now", "storytree-lag-box.timer"]);
    console.log(execFileSync("systemctl", ["--user", "list-timers", "storytree-lag-box.timer", "--no-pager"], { encoding: "utf8" }));
  }
}

async function main(args) {
  const [verb = "status", ...rest] = args;
  if (verb === "tick") return tick(rest);
  if (verb === "install") return install(rest);
  if (verb === "release") return releaseBox(boxPauses(BOX));
  if (verb === "last-window") return withHistory(async (history) => console.log(JSON.stringify((await lastWindow(history)) ?? null)));
  if (verb === "rebaseline") {
    const [action] = rest;
    const reason = option(rest, "reason", undefined);
    if (!ACTIONS.includes(action)) throw new Error(`usage: pnpm lag:box rebaseline <action> --reason <why> [--at <commit>]; actions: ${ACTIONS.join(", ")}`);
    if (!reason) throw new Error("a re-baseline records why the cost was accepted: --reason <why>");
    return withHistory(async (history) => {
      const head = option(rest, "at", undefined) ?? git(root, "rev-parse", "origin/main");
      await history.rebaseline({ action, head, reason });
      console.log(`${action}: baseline ${short(head)}, because ${reason}`);
    });
  }
  if (verb !== "status") throw new Error("usage: pnpm lag:box [status | last-window | rebaseline <action> --reason <why> [--at <commit>] | tick [--limit-minutes <n>] [--quiet-minutes <n>] [--window-minutes <n>] | release | install [--dry-run]]");
  return withHistory(async (history) => {
    const runs = await history.read();
    if (runs.length === 0) return console.log("lag:box: no runs yet");
    git(root, "fetch", "-q", "origin", "main");
    const mainLog = git(root, "log", "--first-parent", "-n", "2000", "--format=%H%x09%s", "origin/main").split("\n").filter(Boolean).reverse().map((line) => ({ commit: line.split("\t")[0], subject: line.split("\t").slice(1).join("\t") }));
    console.log(statusText({ history: runs, actions: ACTIONS, log: mainLog }));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    () => process.exit(0),
    (error) => {
      console.error(`lag:box: ${error.message}`);
      process.exit(1);
    },
  );
}
