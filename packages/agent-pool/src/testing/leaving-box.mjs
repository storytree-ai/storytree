import { link, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

import { main } from "../launch.mjs";
import { box } from "./launch-box.mjs";

export const BOUND = 180_000;

export async function within(promise, ms, what) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, fail) => { timer = setTimeout(() => fail(new Error(what)), ms); })]); }
  finally { clearTimeout(timer); }
}

export const recordsDir = (lanesDir) => join(lanesDir, "running-lanes");

export async function records(lanesDir) {
  const names = await readdir(recordsDir(lanesDir)).catch(() => []);
  const read = await Promise.all(names.filter((name) => name.endsWith(".json")).sort()
    .map((name) => readFile(join(recordsDir(lanesDir), name), "utf8").then((text) => JSON.parse(text)).catch(() => undefined)));
  return read.filter(Boolean);
}

export async function leftRecord(lanesDir, facts) {
  await mkdir(recordsDir(lanesDir), { recursive: true });
  const file = join(recordsDir(lanesDir), `${facts.increment}.json`);
  await writeFile(`${file}.part`, JSON.stringify(facts));
  await link(`${file}.part`, file);
  await rm(`${file}.part`);
}

export const said = (session) => `${JSON.stringify({ type: "system", subtype: "init", session_id: session })}\n`;

export const engineArgs = (increment) => `claude -p Your increment: ${increment}.`;

export function board(claims, events = []) {
  const held = new Map(claims.map(([kind, id, session]) => [id, { kind, session }]));
  const calls = [], exits = [], refuse = new Map();
  const state = { unreadable: false };
  const storytreeFor = (project, cwd) => async (args, as) => {
    calls.push({ project, cwd, args, as: as?.as });
    if (args[0] === "noticeboard") {
      if (state.unreadable) throw Object.assign(new Error("Command failed"), { stderr: "connect ECONNREFUSED 127.0.0.1:5432\n" });
      return `${[`${held.size} claims now:`, ...[...held].map(([id, { kind, session }]) => `  - ${kind} ${id}  storytree ${session} (idle), since then: A title`)].join("\n")}\n`;
    }
    if (args[0] === "workspace" && args[1] === "release") {
      events.push(`release ${args[2]}`);
      if (refuse.has(args[2])) throw Object.assign(new Error("Command failed"), { stderr: `${refuse.get(args[2])}\n` });
      held.delete(args[2]);
    }
    return "";
  };
  const exited = async (line, project) => { exits.push({ ...line, project }); };
  const releases = () => calls.filter(({ args }) => args[0] === "workspace" && args[1] === "release");
  return { storytreeFor, exited, calls, exits, refuse, state, releases, released: () => releases().map(({ args }) => `${args[2]} from ${args[4]}`).sort() };
}

const stoppers = new WeakMap();

function atEnd(t, stop, removers) {
  if (!stoppers.has(t)) {
    const all = [];
    stoppers.set(t, all);
    t.after(async () => {
      for (const one of all) await one.stop();
      for (const one of all) for (const remove of one.removers) await remove();
    });
  }
  stoppers.get(t).push({ stop, removers });
}

export async function dispatching(t, extra = {}) {
  const removers = [], open = new Set(), controller = new AbortController();
  const state = { finishing: false };
  let run;
  const hold = () => {
    let release;
    const promise = new Promise((done) => { release = done; if (state.finishing) done(0); });
    open.add(release);
    return { promise, release };
  };
  const b = await box({ after: (remove) => removers.push(remove) }, {
    count: async () => 0, maxLanes: async () => 2, rules: async () => "Pool rules.\n",
    lanes: async () => [],
    leaving: controller.signal,
    ...extra,
  });
  const bounds = [];
  b.sleep = extra.sleep ?? (async (ms, { signal } = {}) => {
    if (ms !== (extra.leaveMs ?? BOUND)) {
      b.events.push("sleep");
      await wait(5, undefined, { signal }).catch(() => {});
      return;
    }
    const held = hold();
    bounds.push({ ms, release: () => held.release(0) });
    signal?.addEventListener("abort", () => held.release(0), { once: true });
    await held.promise;
  });
  atEnd(t, async () => {
    state.finishing = true;
    await writeFile(join(b.lanesDir, "pool-stop"), "");
    for (const release of open) release(0);
    controller.abort();
    if (run) await within(run, 5_000, "the dispatcher to stop").catch(() => {});
  }, removers);
  return { b, bounds, hold, state, leave: () => controller.abort(), leaving: controller.signal, start: () => (run ??= main(["pool"], b)) };
}

export const turn = () => new Promise((done) => setImmediate(done));

export function settling(promise) {
  let done = false;
  const mark = () => { done = true; };
  promise.then(mark, mark);
  return () => done;
}

export const ended = (lines) => lines.at(-1)?.endsWith(" dispatcher ended") === true;
