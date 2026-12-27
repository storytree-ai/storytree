import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { join, posix } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";

import { blind, readOnly } from "./feed.mjs";
import { LOCAL_RUNNER, RUNNER } from "./pool-config.mjs";

export const POOL_CODE = ["launch.mjs", "feed.mjs", "queue.mjs", "runner.mjs", "engine.mjs", "kimi.mjs", "scope.mjs", "watch.mjs", "pool-config.mjs", "test-line.mjs",
  "pool-brief.md", "pool-brief-plan.md", "pool-brief-read-only.md"].map((name) => `${RUNNER}/${name}`);

export async function codeVersion({ repo, paths = POOL_CODE, config, live = [], exec = promisify(execFile) }) {
  const { stdout } = await exec("git", ["ls-tree", "HEAD", "--", ...paths], { cwd: repo });
  const configured = config ? settled(await readFile(config, "utf8").catch(() => ""), live) : "";
  return stdout.trim() ? createHash("sha1").update(stdout).update(configured).digest("hex").slice(0, 12) : undefined;
}

function settled(text, live) {
  if (!live.length) return text;
  try {
    const fields = JSON.parse(text);
    for (const name of live) delete fields[name];
    return JSON.stringify(fields);
  } catch { return text; }
}

const ENGINES = [["codex", "exec"], ["codex", "e"], ["claude", "-p"], ["claude", "--print"]];

const leadingWords = (args, count) => [...args.trim().matchAll(/"([^"]*)"|(\S+)/g)].slice(0, count).map((word) => word[1] ?? word[2]);

const programName = (path = "") => posix.basename(path.replace(/\\/g, "/")).replace(/\.(exe|cmd|js)$/i, "");

export function isEngine(args) {
  const words = leadingWords(args, 3);
  const start = /^node\d*$/i.test(programName(words[0])) ? 1 : 0;
  const name = programName(words[start]), verb = words[start + 1];
  return ENGINES.some(([engine, flag]) => name === engine && verb === flag);
}

export const WINDOWS_PROCESSES = ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
  "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress"]];

export function processTable(json) {
  if (!json.trim()) return "";
  const listed = JSON.parse(json);
  return (Array.isArray(listed) ? listed : [listed]).filter((one) => one.CommandLine)
    .map((one) => `${one.ProcessId} ${one.ParentProcessId} ${String(one.CommandLine).replace(/\s+/g, " ").trim()}`).join("\n");
}

export function countEngines(table) {
  return laneRows(table).length;
}

function laneRows(table) {
  const rows = table.split("\n").map((line) => /^\s*(\d+)\s+(\d+)\s+(\S.*|)$/.exec(line)).filter(Boolean)
    .map(([, pid, ppid, args]) => ({ pid, ppid, args }));
  const engines = new Set(rows.filter((row) => isEngine(row.args)).map((row) => row.pid));
  return rows.filter((row) => engines.has(row.pid) && !engines.has(row.ppid));
}

export function engineLanes(table, { kimiModel }) {
  const lanes = { codex: 0, claude: 0, kimi: 0 };
  for (const { args } of laneRows(table)) {
    const words = leadingWords(args, 3);
    const name = programName(words[/^node\d*$/i.test(programName(words[0])) ? 1 : 0]);
    const model = [...args.matchAll(/--model\s+(\S+)/g)].at(-1)?.[1];
    lanes[name === "codex" ? "codex" : model === kimiModel ? "kimi" : "claude"]++;
  }
  return lanes;
}

export function runningLanes(table) {
  const ids = table.split("\n").map((line) => /^\s*\d+\s+\d+\s+(\S.*|)$/.exec(line)?.[1]).filter((args) => args && isEngine(args))
    .map((args) => /Your increment: (increment_[0-9a-f]+)/.exec(args)?.[1]).filter(Boolean);
  return [...new Set(ids)];
}

export const isAlive = (pid) => {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === "EPERM"; }
};

export async function withLockFile(path, fn, { pid = process.pid, alive = isAlive, sleep = (ms) => wait(ms), write = writeFile } = {}) {
  for (;;) {
    try { await write(path, `${pid}\n`, { flag: "wx" }); break; }
    catch (error) { if (error.code !== "EEXIST" && error.code !== "EPERM") throw error; }
    const holder = Number((await readFile(path, "utf8").catch(() => "")).trim());
    if (holder && !alive(holder)) { await rm(path, { force: true }); continue; }
    await sleep(1000);
  }
  try { return await fn(); }
  finally { await rm(path, { force: true }); }
}

export const ENGINE_SLOTS = "engine-slots";

export async function reserveSlot({ leases = openLibraryLeases, key = ENGINE_SLOTS, max, count, sleep, onWait, reason, pid = process.pid, alive = isAlive, machine = hostname() }) {
  const { LeaseOutage, takeLease } = await import("@storytree/leases");
  const { isUnreachable } = await import("@storytree/library/connection-error");
  let opened;
  try { opened = await leases(); }
  catch (error) { throw isUnreachable(error) ? new LeaseOutage(error) : error; }
  const { db, close } = opened;
  let lease;
  try {
    lease = await takeLease({ db, key, capacity: max, outside: count, holder: { reason, machine, pid }, alive, sleep, pollMs: 60_000, onWait });
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
  let released;
  const release = () => released ??= lease.release().catch(() => {}).then(() => close()).catch(() => {});
  return { running: lease.inUse, release };
}

export async function openLibraryLeases() {
  const { locateLibrary } = await import("@storytree/project-and-caller");
  const { connect } = await import("@storytree/library");
  const { ConnectionError } = await import("@storytree/library/connection-error");
  const { leasesPool } = await import("@storytree/leases");
  const where = locateLibrary();
  if (!where.found) throw new ConnectionError("unreachable", where.message);
  const server = await connect(where.connect);
  try { return { db: await leasesPool(server), close: () => server.close() }; }
  catch (error) { await server.close().catch(() => {}); throw error; }
}

export function localBrief(text, { checkout, lanes, pool, runner = LOCAL_RUNNER, home = homedir() } = {}) {
  let local = text.replaceAll("{runner}", () => runner).replaceAll("{home}", () => home);
  if (checkout) local = local.replaceAll("{checkout}", () => checkout);
  if (lanes) local = local.replaceAll("{lanes}", () => lanes);
  if (pool) local = local.replaceAll("{pool}", () => pool);
  return local;
}

export function composeBrief({ title, intro, notes = "", common }) {
  return [`# ${title}`, "", intro, "", ...(notes ? [notes.replace(/(?<!\n)\n*$/, ""), ""] : []), common].join("\n");
}

export async function holdRunner({ pidFile, pid = process.pid, marks, argsOf }) {
  const old = (await readFile(pidFile, "utf8").catch(() => "")).trim();
  if (old && old !== String(pid)) {
    const args = await argsOf(old);
    if (marks.some((mark) => mark.test(args))) return { held: false, by: old };
  }
  await writeFile(pidFile, `${pid}\n`);
  return { held: true };
}

async function rulesFile(name, briefsDir) {
  const lf = (text) => text.replace(/\r\n/g, "\n");
  if (briefsDir) {
    const own = await readFile(join(briefsDir, name), "utf8").catch((error) => { if (error.code === "ENOENT") return undefined; throw error; });
    if (own !== undefined) return lf(own);
  }
  return lf(await readFile(new URL(`./${name}`, import.meta.url), "utf8"));
}

export async function planRules(briefsDir) {
  return rulesFile("pool-brief-plan.md", briefsDir);
}

export async function poolRules(body, briefsDir) {
  return rulesFile(readOnly(body) || blind(body) ? "pool-brief-read-only.md" : "pool-brief.md", briefsDir);
}

export async function projectReadOnlyRules({ name }, briefsDir) {
  return (await rulesFile("pool-brief-project-read-only.md", briefsDir)).replaceAll("{project}", () => name);
}

export async function projectPlanRules({ name }, briefsDir) {
  return (await rulesFile("pool-brief-project-plan.md", briefsDir)).replaceAll("{project}", () => name);
}

export async function projectRules({ name, checks = [], review }, briefsDir) {
  const lines = checks.length ? checks.map((check) => `  - \`${check}\``).join("\n")
    : `  - This project's entry in the pool's configuration names no checks of its own: run the checks its CI runs, as its CI runs them, and say in your report which you ran.`;
  return (await rulesFile("pool-brief-project.md", briefsDir)).replaceAll("{project}", () => name).replaceAll("{checks}", () => lines)
    .replaceAll("{review}", () => review ?? "This project's entry in the pool's configuration names no review of its own: its checks above and its CI are the check, and your report says no review ran.");
}
