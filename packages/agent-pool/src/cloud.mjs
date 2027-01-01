import { readFile, writeFile } from "node:fs/promises";

import { blind, HANDED, pickPool, readOnly } from "./feed.mjs";

export const fireUrl = (trigger) => `https://api.anthropic.com/v1/claude_code/routines/${encodeURIComponent(trigger)}/fire`;
export const CLAIM_GRACE_MS = 30 * 60_000;
export const FIRE_BACKOFF_MS = 30 * 60_000;
export const NEVER_STARTED_MS = 10 * 60_000;
export const SILENT_MS = 60_000;
export const QUEUE_LIMIT_MS = 8 * 60 * 60_000;
export const LIBRARY_RETRY_MS = 60 * 60_000;
const JOURNAL_LEAD_MS = 10 * 60_000;

const BOX_ONLY = /\binfra\/|\bsystemd\b|\bssh mint\b|\bmint box\b|\bthe box\b|\bwatcher\b|\bdispatcher\b|\blag runs?\b|\bgpu\b|\bdesktop app\b|\bapps\/desktop\b|\blaptop\b|\bwindows\b|\bmacos\b|\bfactory\b/i;
const BOX_NEEDS = /\binfra\/|\bsystemd\b|\bssh mint\b|\blag runs?\b|\bgpu\b|\bapps\/desktop\b/i;
const PLUGIN_PATH = /\bplugins\/([\w.-]+)\//g;
const ROLES = /\bagent roles?\b|\.claude\/agents\b|\bguidance\b|\bhabits card\b/i;

const LOOK_WORK = /\b(?:take|takes|taking|took|compare|compares|comparing)\s+(?:(?:a|an|the|its|their|some|two|three)\s+)?(?:pictures?|screenshots?)\b|\blook checks?\b/i;

export function whyNotCloud(one) {
  if (one.plan) return "a planning lane";
  if (one.project && one.project !== "storytree") return `${one.project}'s work: the cloud task is storytree's`;
  if (one.machine) return `it needs ${one.machine}`;
  if (readOnly(one.body ?? "") || blind(one.body ?? "")) return "read-only or blind work: the cloud task briefs builds only";
  if (!one.capabilities?.length) return "its capabilities list is empty: nothing tells what it writes";
  const text = `${one.title ?? ""}\n${one.body ?? ""}`;
  const plugins = [...new Set([...(one.plugins ?? []), ...[...text.matchAll(PLUGIN_PATH)].map((found) => found[1])])];
  if (plugins.length) return `factory work: its code lives in the factory's ${plugins.join(", ")} plugin, which a cloud lane cannot fetch or push`;
  const box = text.match(Array.isArray(one.plugins) ? BOX_NEEDS : BOX_ONLY);
  if (box) return `box-only: it names ${box[0]}`;
  const role = text.match(ROLES);
  if (role) return `it may edit agent roles: it names ${role[0]}`;
  const look = text.match(LOOK_WORK);
  if (look) return `look work: it names ${look[0]}`;
  return undefined;
}

export async function readPlugins(library, id) {
  const record = await library.get(id);
  if (!record) return [];
  const linked = await Promise.all((record.fields.links ?? []).map((link) => library.get(link)));
  const own = [...new Set([...(record.fields.capabilities ?? []), ...linked.filter((one) => one?.type === "contract").map((one) => one.fields.capability)].filter(Boolean))];
  const arc = own.length || !record.fields.arc ? undefined : await library.get(record.fields.arc);
  const siblings = arc ? (await library.naming(arc.id)).filter((one) => one.type === "increment" && one.fields.arc === arc.id && one.id !== id) : [];
  const capabilities = own.length ? own : [...new Set(siblings.flatMap((one) => one.fields.capabilities ?? []))];
  const capabilityRecords = await Promise.all(capabilities.map((capability) => library.get(capability)));
  const storyIds = [...new Set([...capabilityRecords.map((one) => one?.fields.story), ...(arc?.fields.stories ?? [])].filter(Boolean))];
  if (!own.length && !storyIds.length) return null;
  const stories = await Promise.all(storyIds.map((story) => library.get(story)));
  return [...new Set(stories.map((one) => one?.fields.plugin).filter(Boolean))].sort();
}

export const whyRefused = (config) => (config.enabled === true && config.reviews !== true
  ? "a cloud lane cannot run the change-reviewer (the cloud switch's reviews is not true: the cloud environment does not load the plugin that provides storytree quality)"
  : undefined);

export async function fireCloud({ trigger, token, text, fetch = globalThis.fetch }) {
  const response = await fetch(fireUrl(trigger), {
    method: "POST", body: JSON.stringify({ text }), signal: AbortSignal.timeout(30_000),
    headers: { authorization: `Bearer ${token}`, "anthropic-version": "2023-06-01", "content-type": "application/json" },
  });
  if (!response.ok) {
    const retryAfter = Number(response.headers?.get?.("retry-after"));
    throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status, ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfter } : {}) });
  }
  const body = await response.json();
  if (!body?.claude_code_session_id) throw new Error("the fire answered with no session");
  return { session: body.claude_code_session_id, url: body.claude_code_session_url };
}

const REPORT_HEAD = /^\s*Cloud lane report/;
const reportLine = (body) => (String(body ?? "").split(/\n\s*\n/).filter((paragraph) => REPORT_HEAD.test(paragraph)).pop() ?? "").trim().split("\n")[0];

export async function claimHistory(log, project, increment, since) {
  const lines = await log.lines(project, { kinds: ["claimed"], where: { increment }, since });
  return lines.map((line) => ({ session: line.session, at: line.at }));
}

const TUNNEL_STOPPED = /systemd\[\d+\]: (?:Stopping|Stopped|Started) |Main process exited/;
const CONNECTION_LOST = /Serve tunnel error|Connection terminated|Retrying connection|Failed to dial|Unregistered tunnel connection/;
const CONNECTION_UP = /Registered tunnel connection/;

export function tunnelDropped(lines, since) {
  const down = new Set();
  for (const line of lines) {
    const index = /connIndex=([0-3])\b/.exec(line)?.[1];
    if (TUNNEL_STOPPED.test(line)) for (const each of "0123") down.add(each);
    else if (index && CONNECTION_LOST.test(line)) down.add(index);
    else if (index && CONNECTION_UP.test(line)) {
      if (down.size === 4 && Date.parse(line.split(" ")[0]) >= Date.parse(since)) return true;
      down.delete(index);
    }
  }
  return down.size === 4;
}

export async function routeSince(since, journal) {
  const unit = ["-u", "storytree-cloudflared", "-q", "-o", "short-iso-precise"];
  try {
    const from = `@${Math.floor((Date.parse(since) - JOURNAL_LEAD_MS) / 1000)}`;
    const lines = (await journal([...unit, "--since", from])).split("\n").filter(Boolean);
    if (lines.length) return tunnelDropped(lines, since) ? "dropped" : "up";
    return (await journal([...unit, "-n", "1"])).trim() ? "up" : "unknown";
  } catch { return "unknown"; }
}

export function judgeLanes(lanes, found, now, seen = {}, beatsSeen = undefined) {
  const byId = new Map(found.increments.map((one) => [one.id, one]));
  const judgeOne = (lane) => {
    const beat = seen[lane.increment]?.beat;
    const fail = (extra) => ({ ...lane, ...extra, state: "failed" });
    if (lane.state === "landed" || lane.state === "failed") return lane;
    const one = byId.get(lane.increment);
    if (!one) return fail({ why: "its increment is no longer in the survey" });
    if (one.status === "closed") return one.disposition === "landed" ? { ...lane, state: "landed" } : fail({ why: `its increment closed ${one.disposition ?? "with no outcome"}` });
    if (lane.state === "handed") return lane;
    if ((found.holds.waitsFor?.[one.id] ?? []).some((hold) => hold.holds && HANDED.test(hold.note))) return { ...lane, state: "handed" };
    const claim = found.claims.find((held) => held.increment === one.id && Date.parse(held.since) >= Date.parse(lane.at));
    if (claim) {
      const claimed = lane.claimed ?? claim.session;
      const quiet = beat ? now - Date.parse(beat.at) : 0;
      const cutOff = quiet > SILENT_MS && !beat.ended && seen[one.id].route !== "up" && quiet <= LIBRARY_RETRY_MS + SILENT_MS;
      if (cutOff) return { ...lane, state: "live", claimed };
      if (claim.holder !== "live") return fail({ why: `its holder ${claim.session} reads idle` });
      if (beat?.ended || quiet > SILENT_MS) return fail({ claimed, why: `went silent at ${beat.at}, holding its claim` });
      return { ...lane, state: "live", claimed };
    }
    const past = seen[one.id];
    const claimed = lane.claimed ?? past?.history?.[0]?.session;
    if (claimed) {
      const report = reportLine(past?.body);
      return fail({ claimed, why: report ? `ended without a hand-over: ${report}` : "its claim was released with no hand-over" });
    }
    const neverStarted = !beat && beatsSeen !== undefined && Date.parse(lane.at) >= Date.parse(beatsSeen) && now - Date.parse(lane.at) > NEVER_STARTED_MS;
    if (lane.state !== "waiting" && !neverStarted && now - Date.parse(lane.at) <= CLAIM_GRACE_MS) return lane;
    if (beat?.ended) return fail({ why: "ended without a claim" });
    if (now - Date.parse(lane.at) > QUEUE_LIMIT_MS) return fail({ why: `no claim within ${QUEUE_LIMIT_MS / 3_600_000} hours of its fire` });
    return lane.state === "waiting" ? lane : { ...lane, state: "waiting" };
  };
  return lanes.map((lane) => {
    const next = judgeOne(lane);
    if (next.state === "live" || next.state === "waiting") return next;
    const beat = seen[lane.increment]?.beat;
    const stillBeating = beat ? !beat.ended && now - Date.parse(beat.at) <= QUEUE_LIMIT_MS : false;
    const marked = lane.beating && !beat ? now - Date.parse(lane.at) <= QUEUE_LIMIT_MS : stillBeating;
    const { beating, ...rest } = next;
    return marked ? { ...next, beating: true } : rest;
  });
}

export function cloudCounts({ lanes = [], fireErrors = 0 }) {
  const count = (state) => lanes.filter((lane) => lane.state === state).length;
  const beating = lanes.filter((lane) => lane.beating).length;
  return `cloud lanes: ${lanes.length} fired, ${count("landed")} landed, ${count("failed")} failed, ${count("live")} live, ${count("waiting")} waiting, ${count("handed")} with the watcher, ${beating} finished but still beating; ${fireErrors} fire error${fireErrors === 1 ? "" : "s"}`;
}

export async function cloudSecrets(file, read = (path) => readFile(path, "utf8")) {
  try {
    const secrets = JSON.parse(await read(file));
    return { token: secrets.CLOUD_TRIGGER_TOKEN || undefined, trigger: secrets.CLOUD_TRIGGER_ID || undefined };
  } catch { return {}; }
}

async function readLanes(lanes, found, { beats, history, body, route, now }) {
  const seen = {};
  const stands = (lane) => found.claims.some((held) => held.increment === lane.increment && Date.parse(held.since) >= Date.parse(lane.at));
  for (const lane of lanes) {
    const beat = await beats(lane).catch(() => undefined);
    seen[lane.increment] = beat && Date.parse(beat.at) >= Date.parse(lane.at) ? { beat } : {};
    if (lane.state !== "live" && lane.state !== "waiting") continue;
    const own = seen[lane.increment];
    if (!stands(lane)) Object.assign(own, { history: await history(lane).catch(() => []), body: await body({ id: lane.increment }).catch(() => "") });
    else if (own.beat && now() - Date.parse(own.beat.at) > SILENT_MS) own.route = await route(own.beat.at).catch(() => "unknown");
  }
  return seen;
}

const firstLine = (error) => String(error.message).split("\n")[0];

async function whyLeftOut(pick, { fired, body, plugins, once }) {
  if (fired.has(pick.id)) return "already fired once";
  let one;
  try { one = { ...pick, body: await body(pick) }; }
  catch (error) { once(`body unread: ${pick.id}`, `cloud overflow skipped ${pick.id}: its body is unread (${firstLine(error)})`); return "its body is unread"; }
  try { one.plugins = await plugins(pick); }
  catch (error) { once(`plugins unread: ${pick.id}`, `cloud overflow skipped ${pick.id}: its plugins are unread (${firstLine(error)})`); return "its plugins are unread"; }
  return whyNotCloud(one);
}

async function chooseForCloud(found, options, room, reads) {
  const passed = new Set(), left = new Map();
  for (;;) {
    const increments = found.increments.filter((one) => !left.has(one.id));
    const pool = pickPool({ ...found, increments }, options);
    const picks = pool.picks.slice(0, room);
    const next = picks.find((one) => !passed.has(one.id));
    if (!next) {
      const shared = pool.skipped.filter((one) => one.why.startsWith("shares ")).map(() => "it shares a capability with a running lane");
      return { picks, reasons: [...left.values(), ...shared] };
    }
    const why = await whyLeftOut(next, reads);
    if (why) left.set(next.id, why);
    else passed.add(next.id);
  }
}

const reasonSet = (reasons) => JSON.stringify([...new Set(reasons)].sort());

function placesLine(room, reasons) {
  if (!reasons.length) return `cloud places free: ${room}, no increment is ready`;
  const grouped = [...Map.groupBy(reasons, (why) => why)].sort(([a, these], [b, those]) => those.length - these.length || a.localeCompare(b));
  return `cloud places free: ${room}, no ready increment can be fired: ${grouped.map(([why, all]) => `${all.length} ${why}`).join("; ")}`;
}

export function cloudOverflow({ config, secrets, file, fire = fireCloud, now = Date.now, say, body = async (one) => one.body ?? "",
  plugins = async () => [], history = async () => [], beats = async () => undefined, route = async () => "unknown", preps = async () => 0,
  read = (path) => readFile(path, "utf8"), write = (path, text) => writeFile(path, text) }) {
  const at = (ms) => new Date(ms).toISOString();
  let ledger, until = 0, said = new Set(), saidPlaces, counted;
  const load = async () => (ledger ??= await read(file).then((text) => JSON.parse(text), () => undefined) ?? { lanes: [], fireErrors: 0 });
  const save = () => write(file, `${JSON.stringify(ledger, null, 2)}\n`);
  const once = (key, line = key) => { if (!said.has(key)) { said.add(key); say(line); } };
  const recount = () => { const line = cloudCounts(ledger); if (line !== counted) { counted = line; say(line); } };
  const liveOnes = () => ledger.lanes.filter((lane) => lane.state === "live" || lane.state === "waiting");
  const readOnes = () => ledger.lanes.filter((lane) => lane.state === "live" || lane.state === "waiting" || lane.state === "handed" || lane.beating);
  const lookBack = async (found) => {
    const seen = await readLanes(readOnes(), found, { beats, history, body, route, now });
    if (ledger.beatsSeen === undefined && Object.values(seen).some((one) => one.beat)) { ledger.beatsSeen = at(now()); await save(); }
    return seen;
  };
  const live = async (found) => {
    await load();
    const judged = judgeLanes(ledger.lanes, found, now(), await lookBack(found), ledger.beatsSeen);
    if (JSON.stringify(judged) !== JSON.stringify(ledger.lanes)) {
      for (const [i, lane] of judged.entries()) if (lane.state !== ledger.lanes[i].state) say(`cloud lane for ${lane.increment} ${lane.state}${lane.why ? `: ${lane.why}` : ""}`);
      ledger.lanes = judged;
      await save();
      recount();
    }
    return liveOnes().map((lane) => lane.increment);
  };
  return {
    live,
    watching: async () => (await load()).lanes.filter((lane) => lane.state !== "landed" && lane.state !== "failed").map((lane) => lane.increment),
    wants: async () => config.enabled === true && !whyRefused(config) && now() >= until && (await load(), liveOnes().length + await preps() < config.cap),
    overflow: async (found, { attempts, running = [], leaving } = {}) => {
      if (!config.enabled) return;
      const refused = whyRefused(config);
      if (refused) { once(`cloud overflow is switched on, but ${refused}: firing nothing`); return; }
      const flying = await live(found);
      const room = config.cap - liveOnes().length - await preps();
      if (room <= 0 || now() < until) return;
      const { token, trigger: stored } = await secrets();
      const trigger = config.trigger ?? stored;
      if (!trigger || !token) { once("cloud overflow is switched on but has no trigger or token (CLOUD_TRIGGER_TOKEN in secrets.json): firing nothing"); return; }
      const fired = new Set(ledger.lanes.map((lane) => lane.increment));
      const { picks, reasons } = await chooseForCloud(found, { attempts, running: [...running, ...flying], max: Infinity, now: now() }, room, { fired, body, plugins, once });
      if (!picks.length && reasonSet(reasons) !== saidPlaces) {
        saidPlaces = reasonSet(reasons);
        say(placesLine(room, reasons));
      }
      for (const one of picks) {
        if (leaving?.aborted) break;
        try {
          const { session, url } = await fire({ trigger, token, text: one.id });
          ledger.lanes.push({ increment: one.id, session, url, at: at(now()), state: "live" });
          said = new Set();
          await save();
          say(`cloud lane fired for ${one.id} (box saturated): session ${session}${url ? ` ${url}` : ""}`);
        } catch (error) {
          until = now() + (error.retryAfter ? error.retryAfter * 1000 : FIRE_BACKOFF_MS);
          ledger.fireErrors = (ledger.fireErrors ?? 0) + 1;
          await save();
          const why = String(error.message).split("\n")[0];
          once(`fire failed: ${why}`, `cloud fire failed (${why}): ${one.id} stays ready for the box; no fire before ${at(until)}`);
          break;
        }
      }
      recount();
    },
  };
}

const firstRecord = (lines) => {
  for (const line of lines) {
    try { return JSON.parse(line) ?? {}; } catch { continue; }
  }
  return {};
};

function startedText(started) {
  if (!started) return "start facts not recorded";
  const { head, hook, library } = started;
  return [
    head ? `started on ${head}` : "head not recorded",
    hook ? (hook.ok ? "SessionStart hook ok" : `SessionStart hook failed${hook.error ? `: ${hook.error}` : ""}`) : "no SessionStart hook outcome recorded",
    library ? (library.reachable ? "library reachable" : `library not reachable${library.error ? `: ${library.error}` : ""}`) : "library not checked",
  ].join(", ");
}

async function laneText(log, project, session, beat, lines) {
  const state = beat ? `last beat ${beat.at}, ${beat.ended ? `ended ${beat.ended}` : "not ended"}` : "no beat";
  const raw = (await log.transcripts.text(project, session))?.split("\n").filter(Boolean) ?? [];
  const first = firstRecord(raw);
  const facts = [first.version ? `version ${first.version}` : undefined, first.gitBranch ? `branch ${first.gitBranch}` : undefined].filter(Boolean);
  return [`${session}: ${state}`, ...(facts.length ? [`  ${facts.join(", ")}`] : []), `  ${startedText(beat?.started)}`, ...(lines > 0 ? raw.slice(-lines) : [])].join("\n");
}

export async function cloudLog(log, project, increment, { lines = 20 } = {}) {
  const history = (await log.lines(project, { kinds: ["claimed", "released"], where: { increment } })).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const named = (await log.beats.ofIncrements(project, [increment])).get(increment);
  const claimed = [...new Set(history.map((line) => line.session))].filter((session) => session !== named?.session);
  const beats = await log.beats.of(project, claimed);
  const lanes = [
    ...(named ? [[named.session, named]] : []),
    ...claimed.map((session) => [session, beats.get(session)]),
  ];
  if (!lanes.length) return `Nothing found for ${increment}: no cloud lane beat, transcript or claim names it.`;
  const texts = await Promise.all(lanes.map(([session, beat]) => laneText(log, project, session, beat, lines)));
  return [
    ...texts,
    ...(history.length ? ["claim history, oldest first:", ...history.map((line) => `${line.at} ${line.kind} ${line.session}`)] : []),
  ].join("\n");
}
