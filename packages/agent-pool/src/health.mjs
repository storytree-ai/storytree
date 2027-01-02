import { execFile } from "node:child_process";
import { open, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { importFile } from "@storytree/plugin-loader";
import { storytreeHome } from "@storytree/project-and-caller";

import { agentRunnerEntry } from "./interface.mjs";
import { readGrowth } from "./log-growth.mjs";
import { POLICY_MARKER } from "./policy.mjs";
import { poolConfig, readCap } from "./pool-config.mjs";
import { countEngines, readProcesses } from "./queue.mjs";
import { isFixSession, readPull, repoOf } from "./watch.mjs";
import { startedDirectly } from "./started-directly.mjs";

const run = promisify(execFile);
const DISPATCHER = /launch\.mjs pool( |$)/;
const WATCHER = /watch\.mjs run( |$)/;
const STUCK_MS = 90 * 60_000;
const ENDED_MS = 24 * 3_600_000;
const CLAIM_REFUSED = 78;
const LANE_FAILED = 75;
const FAILED_START_MS = 3_600_000;
const FAILED_STARTS = 3;
const NOT_STARTING = /^\S+ not starting \S+: (.*): exit \d+$/;
const RUNNER_FAILED = /^\S+ lane runner: (.*?); exit \d+/;

const ago = (ms) => {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${minutes % 60}m`;
};
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const mtime = (path) => stat(path).then((found) => found.mtimeMs, () => undefined);

export function readSessions(text) {
  const running = new Map(), ended = [], started = new Map();
  let said;
  for (const line of text.split("\n")) {
    const [at, word, id, , code] = line.split(" ");
    const reason = NOT_STARTING.exec(line)?.[1] ?? RUNNER_FAILED.exec(line)?.[1];
    if (reason) said = reason;
    if (line.endsWith(" dispatcher started")) running.clear();
    else if (word === "start" && id) { started.set(id, at); running.set(id, at); said = undefined; }
    else if (word === "end" && id) {
      running.delete(id);
      ended.push({ id, at: started.get(id), endedAt: at, code: Number(code), said });
      said = undefined;
    }
  }
  return { running: [...running].map(([id, at]) => ({ id, at })), ended };
}

async function logGrew(dir, prefix) {
  const names = (await readdir(dir).catch(() => [])).filter((name) => name.startsWith(prefix) && name.endsWith(".log") && !name.endsWith(".runner.log"));
  const read = (await Promise.all(names.map((name) => readGrowth(join(dir, name))))).filter(Boolean).sort((a, b) => b.modified - a.modified);
  return { grew: Math.max(-Infinity, ...read.map((one) => one.grew)), command: read[0]?.command };
}

function judge({ now, concerns, details }, { name, line = name, at, log, awaitsLog }) {
  const started = Date.parse(at);
  const age = `running ${ago(now - started)}`;
  if (awaitsLog && log.grew === -Infinity) return details.push(`${line}: ${age}, no log yet`);
  const grew = Math.max(log.grew, started);
  if (now - grew <= STUCK_MS) return details.push(`${line}: ${age}, its log grew ${ago(now - grew)} ago`);
  const command = log.grew >= started ? log.command : undefined;
  if (!command) return concerns.push(`${name} stuck: ${age}, its log last grew ${ago(now - grew)} ago`);
  return concerns.push(`${name} hung: ${age}, in one command for ${ago(now - command.began)}, its log grown only by heartbeats: ${command.text}`);
}

async function judgeFix(judging, argsOf, record) {
  const fix = record.fixes?.at(-1), pid = record.fixing?.pid;
  if (!fix?.log || !pid || !isFixSession(await argsOf(pid))) return;
  const log = await logGrew(dirname(fix.log), `${basename(fix.log, ".log")}.`);
  judge(judging, { name: `PR #${record.pr} ${record.increment} fix session ${record.fixes.length}`, at: fix.at, log, awaitsLog: true });
}

async function handOffs(dir) {
  const found = [];
  for (const name of (await readdir(dir).catch(() => [])).filter((one) => /^\d+\.json$/.test(one)).sort((a, b) => parseInt(a) - parseInt(b))) {
    try { found.push(JSON.parse(await readFile(join(dir, name), "utf8"))); } catch {}
  }
  return found;
}

async function toolServers(path) {
  const file = await open(path, "r").catch(() => undefined);
  if (!file) return [];
  try {
    const { buffer, bytesRead } = await file.read({ buffer: Buffer.alloc(1 << 20), position: 0 });
    for (const line of buffer.toString("utf8", 0, bytesRead).split("\n")) {
      if (!line.includes('"init"')) continue;
      try {
        const event = JSON.parse(line);
        if (event.type === "system" && event.subtype === "init") return (event.mcp_servers ?? []).map((server) => server.name);
      } catch {}
    }
    return [];
  } finally { await file.close(); }
}

function stalledGreen(raw) {
  const checks = raw.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? [];
  return raw.state === "OPEN" && !raw.isDraft && !(raw.labels?.nodes ?? []).some((label) => label.name === "hold")
    && raw.mergeStateStatus === "CLEAN" && !raw.mergeQueueEntry
    && checks.some((check) => check.name === "verify" && check.conclusion === "SUCCESS");
}

export async function poolHealth(b) {
  const L = b.lanesDir, now = b.now();
  const concerns = [], details = [];
  const judging = { now, concerns, details };
  const alive = async (file, mark) => {
    const pid = (await readFile(file, "utf8").catch(() => "")).trim();
    return pid && mark.test(await b.argsOf(pid)) ? pid : undefined;
  };

  const dispatcher = await alive(join(L, "pool.pid"), DISPATCHER);
  const stopFile = await mtime(join(L, "pool-stop")) !== undefined;
  const kept = await b.serviceOn();
  let state;
  if (dispatcher) state = `running (pid ${dispatcher})${kept ? " under the service host's agent-pool/dispatcher" : ""}${stopFile ? ", stopping: pool-stop is there" : ""}`;
  else if (stopFile) state = "stopped on purpose (pool-stop is there)";
  else concerns.push(`dispatcher not running, and no pool-stop says that is on purpose${kept ? "; its service is on, so `storytree services` says why (between runs, or held after exit 75)" : ""}`);
  details.push(`dispatcher: ${state ?? "not running"}`);

  const unreachable = await mtime(join(L, POLICY_MARKER));
  if (unreachable !== undefined) concerns.push(`pool is stopped: the library cannot be reached, since ${new Date(unreachable).toISOString()} (${ago(now - unreachable)} ago): ${(await readFile(join(L, POLICY_MARKER), "utf8").catch(() => "")).trim()}`);

  const [engines, cap] = [await b.count(), await b.maxLanes()];
  if (engines > cap) concerns.push(`${engines} engines running, over the cap of ${cap}`);
  details.push(`slots: ${engines} of ${cap} in use`);

  const sessions = readSessions(await readFile(join(L, "pool.status"), "utf8").catch(() => ""));
  const running = dispatcher ? sessions.running : [];
  for (const { id, at } of running) {
    judge(judging, { name: id, line: `session ${id}`, at, log: await logGrew(L, `pool-${id}-`) });
  }
  for (const { id, at, endedAt, code } of sessions.ended) {
    if (now - Date.parse(endedAt) > ENDED_MS || code === CLAIM_REFUSED) continue;
    const report = await mtime(join(L, `pool-${id}.report.md`));
    if (report === undefined || (at && report < Date.parse(at))) concerns.push(`${id} ended ${ago(now - Date.parse(endedAt))} ago (exit ${code}) with no report`);
  }

  const lastStarts = sessions.ended.slice(-FAILED_STARTS);
  if (lastStarts.length === FAILED_STARTS && lastStarts.every(({ endedAt, code }) => now - Date.parse(endedAt) <= FAILED_START_MS && (code === CLAIM_REFUSED || code === LANE_FAILED))) {
    const latest = lastStarts.at(-1);
    concerns.push(`the last ${FAILED_STARTS} lane starts all failed within the past hour, the latest ${latest.id} (exit ${latest.code}): ${latest.said ?? "no reason in pool.status"}`);
  }

  for (const folder of ["", "watch"]) {
    for (const name of (await readdir(join(L, folder)).catch(() => [])).filter((one) => one.endsWith(".log")).sort()) {
      const path = join(L, folder, name), grew = await mtime(path);
      if (grew === undefined || now - grew > ENDED_MS) continue;
      const others = (await toolServers(path)).filter((server) => server !== "storytree");
      if (others.length) concerns.push(`${folder ? `${folder}/` : ""}${name}: its engine started with tool servers other than storytree (${others.join(", ")})`);
    }
  }
  if (b.credentials && await mtime(b.credentials) !== undefined) concerns.push(`a stored claude.ai login is on this box (${b.credentials}); lanes run only on the lane token, so sign the box out of claude.ai`);

  const handed = await handOffs(join(L, "watch"));
  if (handed.length && !(await alive(join(L, "watch", "watch.pid"), WATCHER))) concerns.push(`watcher not running while it holds ${plural(handed.length, "hand-off")}`);
  for (const record of handed) {
    const name = `PR #${record.pr} ${record.increment}`;
    const repo = repoOf(record);
    await judgeFix(judging, b.argsOf, record);
    let raw;
    try { raw = await b.pull(record.pr, repo); }
    catch (error) { concerns.push(`${name}: could not read it on GitHub (${String(error.message).split("\n")[0]})`); continue; }
    const pull = readPull(raw, { since: record.fixes?.at(-1)?.at ?? record.handedAt, now, graceMs: 10 * 60_000, home: repo });
    if (pull.state === "foreign") { concerns.push(`${name}: its head is not on ${repo}, or GitHub did not say where it is`); continue; }
    if (stalledGreen(raw)) concerns.push(`${name} stalled green: open, ready, clean and its verify passed, but not in the merge queue`);
    const fixes = record.fixes?.length ?? 0;
    details.push(`hand-off ${name}: handed ${ago(now - Date.parse(record.handedAt))} ago, ${pull.state}${pull.why ? ` (${pull.why})` : ""}, `
      + `${plural(fixes, "fix session")}${record.fixing ? ", one running" : ""}`);
  }

  const summary = `pool healthy: dispatcher ${state}, ${engines} of ${cap} slots, ${plural(running.length, "session")} running, ${plural(handed.length, "hand-off")}`;
  return { concerns, details, summary };
}

const QUERY = `query($owner: String!, $name: String!, $pr: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $pr) {
  state isDraft mergeStateStatus headRefOid headRefName isCrossRepository headRepository { nameWithOwner } mergeable mergeQueueEntry { state } labels(first: 20) { nodes { name } }
  commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { pageInfo { hasNextPage } nodes {
    __typename ... on CheckRun { name status conclusion detailsUrl checkSuite { workflowRun { event runNumber workflow { id } } } } ... on StatusContext { context state targetUrl } } } } } } }
  timelineItems(itemTypes: [REMOVED_FROM_MERGE_QUEUE_EVENT], last: 1) { nodes { ... on RemovedFromMergeQueueEvent { createdAt reason } } }
} } }`;

function boxDefaults({ home = homedir(), env = process.env } = {}) {
  const config = poolConfig({ home, env });
  const { lanesDir, checkout: repo } = config;
  return {
    lanesDir, credentials: join(home, ".claude", ".credentials.json"), now: Date.now, out: console.log,
    argsOf: async (pid) => (await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "")).split("\0").join(" ").trim(),
    count: async () => countEngines(await readProcesses({ run })),
    maxLanes: () => readCap({ lanesDir, sessions: config.sessions }),
    serviceOn: async () => (await import("@storytree/project-and-caller")).readServicesOn().includes("agent-pool/dispatcher"),
    pull: async (pr, slug) => JSON.parse((await run("gh", ["api", "graphql", "-f", `owner=${slug.split("/")[0]}`, "-f", `name=${slug.split("/")[1]}`, "-F", `pr=${pr}`, "-f", `query=${QUERY}`],
      { cwd: repo, maxBuffer: 16 * 1024 * 1024 })).stdout).data.repository.pullRequest,
  };
}

export async function main(args, box = {}) {
  const entry = agentRunnerEntry("./health", box.storytreeHome ?? storytreeHome());
  if (entry !== fileURLToPath(import.meta.url)) {
    const plugin = await importFile(entry);
    return await plugin.main(args);
  }
  const b = { ...boxDefaults({ home: box.home, env: box.env }), ...box };
  const { concerns, details, summary } = await poolHealth(b);
  for (const concern of concerns) b.out(`concern: ${concern}`);
  if (args.includes("--all")) for (const line of details) b.out(line);
  else if (!concerns.length) b.out(summary);
  return concerns.length ? 1 : 0;
}

if (startedDirectly(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
