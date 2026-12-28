import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

import { assessAllowance, engineControls, iso, kimiBackoff, laneSettings, pickEngine, readLatestAllowance } from "./engine.mjs";
import { capacityOf, describeReading, readBoxReading, roomOf } from "./pace.mjs";
import { poolConfig, readCap } from "./pool-config.mjs";
import { TOKEN_ARC } from "./recovery.mjs";
import { countEngines, engineLanes, processTable, reserveSlot, WINDOWS_PROCESSES } from "./queue.mjs";

const run = promisify(execFile);

export async function showStatus({ home, env, now = Date.now, say = console.log, table = processText }) {
  const settings = laneSettings({ home, env });
  const seconds = now() / 1000;
  const { until } = await engineControls(settings.lanesDir, seconds);
  say(`override: ${settings.override ? `${settings.override} (engines.override in ${settings.poolFile})` : "none (automatic)"}`);
  say(`exhausted marker: ${until === null ? "none" : `until ${iso(until)}`}`);
  const backoff = await kimiBackoff(settings.lanesDir, seconds);
  if (backoff !== null) say(`kimi back-off: no kimi lane starts until ${iso(backoff)}`);
  const set = [settings.inactive.length ? `inactive ${settings.inactive.join(", ")}` : "none inactive",
    settings.alwaysOn ? `always-on ${settings.alwaysOn.lanes} lane${Number(settings.alwaysOn.lanes) === 1 ? "" : "s"} on ${settings.alwaysOn.engine}` : "no always-on engine",
    settings.fallback.length ? `fallback ${settings.fallback.join(", ")}` : "no fallback"];
  say(`engine set: ${set.join("; ")}`);
  const lanes = engineLanes(await table(), { kimiModel: settings.models.kimi });
  say(`lanes running: codex ${lanes.codex}, claude ${lanes.claude}, kimi ${lanes.kimi}`);
  const reading = await readLatestAllowance(settings.sessionsDir);
  if (reading === null) say("latest reading: none");
  else {
    const live = assessAllowance(reading, seconds);
    const windows = ["primary", "secondary"].map((name) => {
      const window = reading[name];
      return `${name} ${window?.used_percent ?? "?"}% (window ${window?.window_minutes ?? "?"} min, resets ${Number.isFinite(window?.resets_at) ? iso(window.resets_at) : "?"})`;
    }).join("; ");
    say(`latest reading: ${reading.at} ${windows}; live used ${live.used} resets ${live.resets === null ? "?" : iso(live.resets)} reached ${live.reached} (${reading.rate_limit_reached_type ?? "none"}) credits ${JSON.stringify(reading.credits ?? null)}`);
  }
  const picked = await pickEngine({ ...settings, reading, now: seconds });
  const stale = picked.basis === "reading" && picked.engine === "claude" && !reading.rate_limit_reached_type && seconds - Date.parse(reading.at) / 1000 > 3600;
  say(`next lane: ${picked.engine} (${picked.reason}); switch at ${settings.stopAt}%${stale ? "; the reading is over an hour old, so the next lane takes a fresh one first" : ""}`);
}

async function processText() {
  if (process.platform === "win32") return processTable((await run(...WINDOWS_PROCESSES, { maxBuffer: 64 * 1024 * 1024 })).stdout);
  return (await run("ps", ["-eo", "pid=,ppid=,args="], { maxBuffer: 64 * 1024 * 1024 })).stdout;
}

async function enginesRunning() {
  return countEngines(await processText());
}

export async function reserveCap({ home = homedir(), env = process.env, now = Date.now, say = console.log, count = enginesRunning,
  reading = readBoxReading, sleep = (ms) => new Promise((done) => setTimeout(done, ms)), leases, slotKey, brief }) {
  const config = poolConfig({ home, env });
  let seen, running;
  const counting = async () => { running = await count(); return running; };
  const max = async () => {
    const [pin, read] = await Promise.all([readCap({ lanesDir: config.lanesDir, sessions: config.sessions }), reading()]);
    seen = describeReading(read, config.reserve);
    return capacityOf({ pin, running, room: roomOf(read, { reserve: config.reserve }) });
  };
  return reserveSlot({ leases, key: slotKey, max, count: counting, sleep, reason: `a lane started from the command line: ${basename(brief)}`,
    onWait: (running) => say(`${new Date(now()).toISOString().replace(/\.\d{3}Z$/, "Z")} waiting for room (${running} engines running; ${seen}) before starting an engine`) });
}

export async function checkoutProject(folder) {
  for (let at = resolve(folder); ; at = dirname(at)) {
    const text = await readFile(join(at, ".storytree", "project.json"), "utf8").catch(() => undefined);
    if (text !== undefined) { try { return JSON.parse(text).project || "storytree"; } catch { return "storytree"; } }
    if (dirname(at) === at) return "storytree";
  }
}

export function storytreeCommand(args, platform = process.platform, project = "storytree", installed = ["storytree"]) {
  if (project !== "storytree") return [installed[0], [...installed.slice(1), ...args]];
  return platform === "win32"
    ? [process.execPath, ["--import", "tsx", "packages/cli/src/bins/storytree.ts", ...args]]
    : ["pnpm", ["-s", "storytree", ...args]];
}

export async function refusals({ cwd, env, platform = process.platform, project = "storytree", installed,
  probe = (file, args) => run(file, args, { cwd, env, timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }) }) {
  const firstLine = (text) => String(text ?? "").split("\n").map((line) => line.trim()).find(Boolean);
  const refused = (name, file, args) => Promise.resolve().then(() => probe(file, args)).then(() => undefined,
    (error) => `${name}: ${firstLine(error?.stderr) ?? firstLine(error?.message) ?? "no answer"}`);
  const read = project === "storytree" ? ["library", "read", TOKEN_ARC, "--field", "title"] : ["arc", "list"];
  const said = await Promise.all([refused(`the library (storytree ${read.slice(0, 2).join(" ")})`, ...storytreeCommand(read, platform, project, installed)),
    refused("GitHub (gh api rate_limit)", "gh", ["api", "rate_limit"])]);
  return said.filter(Boolean);
}

export async function bothAnswer(options) {
  return (await refusals(options)).length === 0;
}
