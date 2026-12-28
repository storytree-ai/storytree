import { createReadStream } from "node:fs";
import { mkdir, open, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { poolConfig } from "./pool-config.mjs";

export function laneSettings({ home = homedir(), env = process.env, config = poolConfig({ home, env }) } = {}) {
  return {
    home,
    lanesDir: config.lanesDir,
    sessionsDir: join(home, ".codex", "sessions"),
    stopAt: config.switchAt,
    override: config.override,
    inactive: config.inactive,
    alwaysOn: config.alwaysOn,
    fallback: config.fallback,
    poolFile: config.file,
    models: { ...config.models, kimi: config.kimi?.model ?? "k3.1-pro" },
    kimi: { baseUrl: config.kimi?.baseUrl ?? "https://api.kimi.ai/coding/", backoffMinutes: Number(config.kimi?.backoffMinutes) || 60 },
    identity: config.identity,
    sessions: config.sessions,
    reserve: config.reserve,
    laneMemory: config.laneMemory,
    laneCpu: config.laneCpu,
  };
}

export async function readOptional(path) {
  try { return await readFile(path, "utf8"); }
  catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

async function entries(path) {
  try { return await readdir(path, { withFileTypes: true }); }
  catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

function parsedEvent(line) {
  let event;
  try { event = JSON.parse(line.endsWith("\r") ? line.slice(0, -1) : line); } catch { return null; }
  return event && typeof event === "object" && !Array.isArray(event) ? event : null;
}

async function* events(path) {
  const input = createReadStream(path, { encoding: "utf8" });
  try {
    let pending = "";
    for await (const chunk of input) {
      pending += chunk;
      let end = pending.indexOf("\n");
      while (end !== -1) {
        const event = parsedEvent(pending.slice(0, end));
        pending = pending.slice(end + 1);
        if (event) yield event;
        end = pending.indexOf("\n");
      }
    }
    const event = parsedEvent(pending);
    if (event) yield event;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  } finally {
    input.destroy();
  }
}

export async function readLatestAllowance(sessionsDir, { newestFiles = 8 } = {}) {
  let directories = [sessionsDir];
  for (const pattern of [/^\d{4}$/, /^\d{2}$/, /^\d{2}$/]) {
    const next = [];
    for (const directory of directories) {
      for (const entry of await entries(directory)) {
        if (entry.isDirectory() && pattern.test(entry.name)) next.push(join(directory, entry.name));
      }
    }
    directories = next;
  }
  const files = [];
  for (const directory of directories) {
    for (const entry of await entries(directory)) {
      if (!entry.isFile() || !/^rollout-.*\.jsonl$/.test(entry.name)) continue;
      const path = join(directory, entry.name);
      try { files.push({ path, modified: (await stat(path)).mtimeMs }); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
    }
  }
  files.sort((a, b) => b.modified - a.modified || a.path.localeCompare(b.path));
  let latest = null, latestAt = -Infinity;
  for (const { path } of files.slice(0, newestFiles)) {
    for await (const event of events(path)) {
      const limits = event.payload?.rate_limits;
      if (!limits || typeof limits !== "object" || Array.isArray(limits)) continue;
      const at = Date.parse(event.timestamp);
      if (Number.isFinite(at) && at >= latestAt) {
        latestAt = at;
        latest = { ...limits, at: event.timestamp };
      }
    }
  }
  return latest;
}

export function assessAllowance(reading, now) {
  let used = null, resets = null;
  const taken = Date.parse(reading?.at) / 1000;
  for (const name of ["primary", "secondary"]) {
    const window = reading?.[name];
    if (!window || window.used_percent == null) continue;
    const percent = Number(window.used_percent);
    const until = Number.isFinite(window.resets_at) ? window.resets_at
      : Number.isFinite(window.window_minutes) ? taken + 60 * window.window_minutes : NaN;
    if (!Number.isFinite(percent) || !Number.isFinite(until) || until <= now) continue;
    if (used === null || percent > used) { used = percent; resets = until; }
  }
  return { used, resets, reached: Boolean(reading?.rate_limit_reached_type) && used !== null };
}

export const iso = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 16) + "Z";
export async function engineControls(lanesDir, now) {
  const marker = Number((await readOptional(join(lanesDir, "codex-exhausted-until"))).trim());
  return { until: Number.isInteger(marker) && marker > now ? marker : null };
}

export async function pickFixed({ engine, settings, now }) {
  const always = engine && !settings.inactive.includes(engine) ? engine : undefined;
  const overridden = always ? { engine: always, basis: "always-on", reason: `always-on by engines.alwaysOn in ${settings.poolFile}` } : await pickEngine({ ...settings, reading: null, now });
  const fixed = overridden.basis === "override" || overridden.basis === "always-on";
  return { overridden, fixed, kimi: fixed && overridden.engine === "kimi" };
}

export async function pickEngine({ lanesDir, reading, now, stopAt = 100, override, inactive = [], poolFile }) {
  const { until } = await engineControls(lanesDir, now);
  const named = String(override ?? "").trim().toLowerCase();
  const forced = inactive.includes(named === "kimi-first" ? "kimi" : named) ? "" : named;
  const source = `engines.override in ${poolFile ?? "the pool file"}`;
  if (["codex", "claude", "kimi"].includes(forced)) return { engine: forced, basis: "override", reason: `forced by ${source}` };
  if (forced === "kimi-first") {
    const backoff = await kimiBackoff(lanesDir, now);
    return backoff === null
      ? { engine: "kimi", basis: "override", first: true, reason: `kimi-first by ${source}; no Kimi Code back-off stands` }
      : { engine: "claude", basis: "override", reason: `kimi-first by ${source}; Kimi Code's back-off stands until ${iso(backoff)}` };
  }
  if (inactive.includes("codex")) return { engine: "claude", basis: "inactive", reason: `Codex is inactive in ${poolFile ?? "the pool file"}` };
  if (until !== null) return { engine: "claude", basis: "marker", reason: `Codex stopped on its usage limit; Codex is tried again from ${iso(until)}` };
  if (!reading) return { engine: "codex", basis: "none", reason: "no Codex allowance reading yet" };
  const { used, resets, reached } = assessAllowance(reading, now);
  if (used === null) return { engine: "codex", basis: "none", reason: "no live Codex window in the last reading (reset since, or undated)" };
  return { engine: reached || used >= stopAt ? "claude" : "codex", basis: "reading", reason: `Codex weekly allowance ${used}% used, resets ${iso(resets)}` };
}

export async function pickFresh({ lanesDir, sessionsDir, stopAt = 100, override, inactive, poolFile, now, refresh, staleAfter = 3600 }) {
  const reading = inactive?.includes("codex") ? null : await readLatestAllowance(sessionsDir);
  const picked = await pickEngine({ lanesDir, reading, now, stopAt, override, inactive, poolFile });
  const age = now - Date.parse(reading?.at) / 1000;
  if (picked.basis !== "reading" || picked.engine !== "claude" || !(age > staleAfter) || reading.rate_limit_reached_type || !refresh) return { ...picked, reading };
  const hours = `${Math.round(age / 360) / 10}h`;
  try { await refresh(); }
  catch (error) { return { ...picked, reason: `${picked.reason} (a fresh reading for one ${hours} old failed: ${error.message})`, reading }; }
  const fresh = await readLatestAllowance(sessionsDir);
  if (!fresh || fresh.at === reading.at) return { ...picked, reason: `${picked.reason} (no fresh reading came back for one ${hours} old)`, reading };
  const again = await pickEngine({ lanesDir, reading: fresh, now, stopAt, override, inactive, poolFile });
  return { ...again, reason: `${again.reason} (refreshed a reading ${hours} old)`, reading: fresh };
}

export const KIMI_BACKOFF = "kimi-backoff-until";

export async function kimiBackoff(lanesDir, now) {
  const until = Number((await readOptional(join(lanesDir, KIMI_BACKOFF))).trim());
  return Number.isInteger(until) && until > now ? until : null;
}

export async function kimiHold({ lanesDir, now, override }) {
  const until = await kimiBackoff(lanesDir, now);
  if (String(override ?? "").trim().toLowerCase() !== "kimi" || until === null) return undefined;
  return { hold: "pause", windows: ["kimi"], reason: `Kimi Code refused a lane for its usage or rate limit; kimi lanes start again from ${iso(until)}` };
}

async function stderrTail(path) {
  if (!path) return "";
  let file;
  try {
    file = await open(path, "r");
    const { size } = await file.stat();
    const bytes = Buffer.alloc(Math.min(size, 20000));
    await file.read(bytes, 0, bytes.length, Math.max(0, size - bytes.length));
    return bytes.toString("utf8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  } finally { await file?.close(); }
}

export async function detectLimitHit({ log, err, lanesDir, reading, now, stopAt = 100 }) {
  let lastTurn, failed = false, worded = false;
  const limitWords = /usage limit|usage_limit|hit your usage|hit your limit/i;
  for await (const event of events(log)) {
    if (typeof event.type === "string" && event.type.startsWith("turn.")) lastTurn = event.type;
    if (event.type === "error" || event.type === "turn.failed") {
      failed = true;
      worded ||= limitWords.test(JSON.stringify(event.type === "error" ? event.message : event.error));
    }
  }
  if (lastTurn === "turn.completed") return false;
  worded ||= limitWords.test(await stderrTail(err));
  const { used, resets, reached } = assessAllowance(reading, now);
  const spent = reached || (used !== null && used >= stopAt);
  if (!worded && !(failed && spent)) return false;
  const until = spent && resets > now ? resets : now + 3600;
  await mkdir(lanesDir, { recursive: true });
  await writeFile(join(lanesDir, "codex-exhausted-until"), `${Math.floor(until)}\n`);
  return true;
}
