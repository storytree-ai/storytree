import { join } from "node:path";

import { recordWake, wakesDir } from "session-manager/wakes";
import { heldBack } from "./feed.mjs";
import { readBoxReading, roomOf } from "./pace.mjs";

export function blockedBy(survey, session, project) {
  const inProject = (one) => project === undefined || one.project === project;
  const mine = (survey.claims ?? []).filter((claim) => claim.session === session && claim.holder === "live" && inProject(claim));
  const own = new Set(mine.map((claim) => claim.increment).filter(Boolean));
  const back = heldBack({ ...survey, claims: (survey.claims ?? []).filter(inProject), increments: survey.increments.filter(inProject) });
  return [...new Set(mine.map((claim) => claim.capability).filter(Boolean))].map((capability) => ({
    capability,
    waiters: [...back].filter(([id, holds]) => !own.has(id) && holds.some((hold) => hold.capability === capability && hold.holder === session && !hold.on)).map(([id]) => id),
  })).filter((one) => one.waiters.length > 0);
}

export async function wakeManager({ reason, at, record, start, headroom, say = () => {} }) {
  await record({ reason, at });
  if (!(await headroom())) return "written";
  try { await start(); } catch (error) { say(`the woken manager run did not start (${String(error.message).split("\n")[0]}); its wake is written down`); return "written"; }
  return "started";
}

let loaderRegistered = false;

async function registerLoader() {
  if (loaderRegistered) return;
  const { register } = await import("tsx/esm/api");
  register();
  loaderRegistered = true;
}

export function boxSurvey({ projects, surveyOne }) {
  return async () => {
    await registerLoader();
    const { surveyLibrary, surveyProjects } = await import("./feed.mjs");
    const read = surveyOne ?? surveyLibrary;
    return surveyProjects(projects, async (project, options) => {
      const found = await read(project, options);
      return { ...found, claims: (found.claims ?? []).map((claim) => ({ ...claim, project })) };
    });
  };
}

export function holdStart(lines, claim) {
  const latest = (session, by, strict) => lines.filter((line) => line.session === session && (strict ? Date.parse(line.at) < by : Date.parse(line.at) <= by))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  let found = latest(claim.session, Date.parse(claim.since), false);
  if (!found) return claim.since;
  let began = found.at;
  while (found.takenOverFrom) {
    found = latest(found.takenOverFrom, Date.parse(found.at), true);
    if (!found) break;
    began = found.at;
  }
  return began;
}

export const HOTSPOT = { hours: 6, waiters: 3 };

export function hotspotHolds(survey) {
  return liveHolds(survey).filter((hold) => hold.waiters.length >= HOTSPOT.waiters);
}

function liveHolds(survey) {
  const live = (survey.claims ?? []).filter((claim) => claim.holder === "live");
  const claimed = new Set(live.map((claim) => claim.increment).filter(Boolean));
  const waits = survey.holds?.waits ?? {}, heldOn = survey.holds?.heldOn ?? {}, waitsFor = survey.holds?.waitsFor ?? {};
  const holds = [];
  for (const claim of live) {
    const base = { session: claim.session, project: claim.project, since: claim.since };
    if (claim.capability) holds.push({ ...base, capability: claim.capability, id: claim.capability, increment: claim.under });
    else if (claim.increment) {
      const held = survey.increments.find((one) => one.id === claim.increment && (claim.project === undefined || one.project === claim.project));
      for (const capability of held?.capabilities ?? []) holds.push({ ...base, capability, id: claim.increment, increment: claim.increment });
    }
  }
  const direct = (hold) => live.some((claim) => claim.capability === hold.capability && claim.session === hold.session && claim.project === hold.project);
  return holds.filter((hold) => hold.id === hold.capability || !direct(hold)).map((hold) => ({
    ...hold,
    waiters: survey.increments.filter((one) => one.status !== "closed" && one.arcState === "active" && one.id !== hold.increment && !claimed.has(one.id)
      && (hold.project === undefined || one.project === hold.project)
      && ((one.capabilities ?? []).includes(hold.capability) || (waits[one.id] ?? []).some((wait) => wait.on === hold.capability))
      && (waits[one.id] ?? []).every((wait) => wait.on === hold.capability)
      && !(heldOn[one.id] ?? []).length && !(waitsFor[one.id] ?? []).some((wait) => wait.holds)).map((one) => one.id).sort(),
  }));
}

const spellKey = (spell) => `${spell.project ?? ""}/${spell.capability}/${spell.increment ?? spell.holder}`;

function continues(hold, spell) {
  if (hold.capability !== spell.capability || (hold.project ?? "") !== (spell.project ?? "")) return false;
  if (hold.increment && hold.increment === spell.increment) return true;
  if (hold.session === spell.holder) return true;
  return Boolean(hold.increment) && hold.session === `fix-for-${hold.increment}` && String(spell.holder).startsWith("pull-request-");
}

export async function watchHotspots({ survey, holdStarts, spells, wake, dated, now }) {
  let found;
  try { found = await survey(); } catch (error) { dated(`the plan survey failed (${error.message.split("\n")[0]}): no manager wake this look`); return; }
  const live = liveHolds(found);
  const holds = live.filter((hold) => hold.waiters.length >= HOTSPOT.waiters);
  let starts = [];
  try { if (holds.length) starts = await holdStarts(holds); } catch (error) { dated(`the claim hotspots' hold starts could not be read (${error.message.split("\n")[0]}): no manager wake this look`); return; }
  const at = new Date(now()).toISOString();
  const recorded = await spells.read();
  const next = {};
  const covered = new Set();
  for (const spell of Object.values(recorded)) {
    const hold = live.find((one) => continues(one, spell));
    if (!hold) continue;
    covered.add(hold);
    const kept = { ...spell, increment: hold.increment, holder: hold.session };
    next[spellKey(kept)] = kept;
  }
  for (const [index, hold] of holds.entries()) {
    const aged = (now() - Date.parse(starts[index])) / 3_600_000;
    if (!(aged >= HOTSPOT.hours) || covered.has(hold)) continue;
    const reason = `Claim hotspot: ${hold.session} has held ${hold.capability} for ${Math.floor(aged)} h${hold.increment ? ` through ${hold.increment}` : ""}; waiting: ${hold.waiters.join(", ")}`;
    try {
      const result = await wake({ holder: hold.session, capability: hold.capability, increment: hold.increment, reason, at });
      const spell = { since: at, project: hold.project, capability: hold.capability, increment: hold.increment, holder: hold.session };
      next[spellKey(spell)] = spell;
      dated(`claim hotspot, the session manager is woken (${result ?? "woken"}): ${reason}`);
    } catch (error) { dated(`claim hotspot ${hold.capability} of ${hold.session}, but the manager could not be woken (${error.message.split("\n")[0]}); trying again next look`); }
  }
  if (JSON.stringify(next) !== JSON.stringify(recorded)) await spells.write(next);
}

export const LIMIT = { hours: 24 };

export const ESTIMATES = { samples: 100 };

export function estimateMargin(samples) {
  if (samples.length < 10) return 2;
  const ratios = samples.map((sample) => sample.held / sample.estimate).sort((a, b) => a - b);
  return Math.max(1, ratios[Math.ceil((ratios.length * 9) / 10) - 1]);
}

export async function watchLiveLimit({ survey, spells, estimates, wake, dated, now }) {
  let found;
  try { found = await survey(); } catch (error) { dated(`the plan survey failed (${error.message.split("\n")[0]}): no manager wake this look`); return; }
  const oldest = new Map();
  for (const claim of found.claims ?? []) {
    if (claim.holder !== "live" || String(claim.session).startsWith("pull-request-")) continue;
    const key = `${claim.project ?? ""}/${claim.session}`;
    if (!oldest.has(key) || Date.parse(claim.since) < Date.parse(oldest.get(key).since)) oldest.set(key, claim);
  }
  const estimateOf = new Map();
  for (const [key, claim] of oldest) {
    const increment = claim.capability ? claim.under : claim.increment;
    const hours = (found.increments ?? []).find((one) => one.id === increment && (one.project === undefined || claim.project === undefined || one.project === claim.project))?.estimateHours;
    if (hours !== undefined) estimateOf.set(key, { increment, estimate: hours, since: claim.since });
  }
  const at = new Date(now()).toISOString();
  const store = estimates ? await estimates.read() : { open: {}, samples: [] };
  const kept = { open: {}, samples: [...store.samples] };
  for (const [key, open] of Object.entries(store.open)) {
    const live = estimateOf.get(key);
    if (live?.increment === open.increment) kept.open[key] = open;
    else kept.samples.push({ increment: open.increment, estimate: open.estimate, held: (now() - Date.parse(open.since)) / 3_600_000 });
  }
  for (const [key, live] of estimateOf) kept.open[key] ??= live;
  kept.samples = kept.samples.slice(-ESTIMATES.samples);
  if (estimates && JSON.stringify(kept) !== JSON.stringify(store)) await estimates.write(kept);
  const margin = estimateMargin(kept.samples);
  const recorded = await spells.read();
  const next = {};
  for (const [key, claim] of oldest) {
    const aged = (now() - Date.parse(claim.since)) / 3_600_000;
    const estimated = estimateOf.get(key);
    const limit = estimated ? estimated.estimate * margin : LIMIT.hours;
    if (!(aged >= limit)) continue;
    if (recorded[key]) { next[key] = recorded[key]; continue; }
    const held = claim.capability ?? claim.increment;
    const said = estimated ? `limit ${limit} h: estimate ${estimated.estimate} h × margin ${margin}` : `limit ${limit} h`;
    const reason = `Past its time limit: ${claim.session} has held ${held} for ${Math.floor(aged)} h (${said}); its claims are kept`;
    try {
      const result = await wake({ holder: claim.session, increment: claim.capability ? claim.under : claim.increment, reason, at });
      next[key] = { since: at };
      dated(`live session past its time limit, the session manager is woken (${result ?? "woken"}): ${reason}`);
    } catch (error) { dated(`${claim.session} is past its time limit, but the manager could not be woken (${error.message.split("\n")[0]}); trying again next look`); }
  }
  if (JSON.stringify(next) !== JSON.stringify(recorded)) await spells.write(next);
}

export async function watchRedHolds({ watched, red, save, survey, wake, dated, now, repoOf }) {
  const held = watched.filter((record) => red(record) && !record.redHold && now() - Date.parse(record.handedAt) > LIMIT.hours * 3_600_000);
  if (!held.length) return;
  let found;
  try { found = await survey(); } catch (error) { dated(`the plan survey failed (${error.message.split("\n")[0]}): no manager wake this look`); return; }
  for (const record of held) {
    const blocked = blockedBy(found, `pull-request-${record.pr}`, found.increments.find((one) => one.id === record.increment)?.project);
    if (!blocked.length) continue;
    const at = new Date(now()).toISOString();
    const waiting = [...new Set(blocked.flatMap((one) => one.waiters))];
    const reason = `PR #${record.pr} on ${repoOf(record)} has been red and held for ${Math.floor((now() - Date.parse(record.handedAt)) / 3_600_000)} h; waiting: ${waiting.join(", ")}`;
    try {
      const result = await wake({ pr: record.pr, increment: record.increment, reason, at });
      record.redHold = { since: at };
      await save(record);
      dated(`PR #${record.pr} is red and holds back work past its time limit: the session manager is woken (${result ?? "woken"}): ${reason}`);
    } catch (error) { dated(`PR #${record.pr} is red and holds back work past its time limit, but the manager could not be woken (${error.message.split("\n")[0]}); trying again next look`); }
  }
}

export function boxHoldStarts({ openLog = openLibraryLog } = {}) {
  return async (holds) => {
    const starts = new Array(holds.length);
    for (const project of new Set(holds.map((hold) => hold.project ?? "storytree"))) {
      await openLog(project, async (log) => {
        for (const [index, hold] of holds.entries()) {
          if ((hold.project ?? "storytree") !== project) continue;
          const lines = await log.lines(project, { kinds: ["claimed"], where: hold.id.startsWith("capability_") ? { capability: hold.id } : { increment: hold.id } });
          starts[index] = holdStart(lines, hold);
        }
      });
    }
    return starts;
  };
}

async function openLibraryLog(project, use) {
  await registerLoader();
  const { withLibrary } = await import("./feed.mjs");
  const { openActivityLog } = await import("@storytree/session-management");
  return withLibrary(project, async (_library, storytree) => use(await openActivityLog(storytree)));
}

export function boxWake({ lanesDir, reserve, factory, run, reading = readBoxReading, say = () => {} }) {
  return ({ reason, at }) => wakeManager({ reason, at, say,
    record: (written) => recordWake(wakesDir(join(lanesDir, "manager-runs")), written),
    headroom: async () => { try { return roomOf(await reading(), { reserve }) >= 1; } catch { return true; } },
    start: async () => {
      const unit = `session-manager-woken-${new Date().toISOString().replace(/\D/g, "")}`;
      await run("systemd-run", ["--user", `--unit=${unit}`, "--collect", "--quiet", `--working-directory=${factory}`,
        process.execPath, "--import", "tsx", "plugins/session-manager/src/bins/session-manager-run.ts", "--woken"]);
    } });
}
