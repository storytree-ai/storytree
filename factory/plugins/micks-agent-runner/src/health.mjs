import { execFile } from "node:child_process";
import { open, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { POLICY_MARKER } from "@storytree/agent-pool/kinds";

import { servicePath } from "./github-app.mjs";
import { readGrowth } from "./log-growth.mjs";
import { capacityOf, describeReading, readBoxReading, roomOf } from "./pace.mjs";
import { poolConfig, readCap } from "./pool-config.mjs";
import { countEngines, isAlive, isEngine, runningLanes } from "./queue.mjs";
import { heldNote, readHeavyQueue, readTestLine } from "./test-line.mjs";
import { readPull, repoOf } from "./watch.mjs";

const run = promisify(execFile);
const DISPATCHER = /launch\.mjs pool( |$)/;
const WATCHER = /watch\.mjs run( |$)/;
const STUCK_MS = 90 * 60_000;
const FLIP_GRACE_MS = 10 * 60_000;
const ENDED_MS = 24 * 3_600_000;
const CLAIM_REFUSED = 78;
const LAG_BOX = "storytree-lag-box.service";
const LAG_BOX_SCRIPT = fileURLToPath(new URL("../../micks-dev-loop/src/lag-box.mjs", import.meta.url));
const LAG_WINDOW_LIMIT_MS = 20_000;

const ago = (ms) => {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${minutes % 60}m`;
};
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const mtime = (path) => stat(path).then((found) => found.mtimeMs, () => undefined);

export function readSessions(text) {
  const running = new Map(), ended = [], started = new Map();
  for (const line of text.split("\n")) {
    const [at, word, id, , code] = line.split(" ");
    if (line.endsWith(" dispatcher started")) running.clear();
    else if (word === "start" && id) { started.set(id, at); running.set(id, at); }
    else if (word === "end" && id) {
      running.delete(id);
      ended.push({ id, at: started.get(id), endedAt: at, code: Number(code) });
    }
  }
  return { running: [...running].map(([id, at]) => ({ id, at })), ended, started };
}

async function logGrew(dir, prefix) {
  const names = (await readdir(dir).catch(() => [])).filter((name) => name.startsWith(prefix) && name.endsWith(".log") && !name.endsWith(".runner.log"));
  const read = (await Promise.all(names.map((name) => readGrowth(join(dir, name))))).filter(Boolean).sort((a, b) => b.modified - a.modified);
  return { grew: Math.max(-Infinity, ...read.map((one) => one.grew)), command: read[0]?.command };
}

function descends(table, pid, isRoot) {
  const rows = new Map(table.split("\n").map((line) => /^\s*(\d+)\s+(\d+)\s+(\S.*|)$/.exec(line)).filter(Boolean)
    .map(([, one, ppid, args]) => [Number(one), { ppid: Number(ppid), args }]));
  const seen = new Set();
  for (let at = pid; at && !seen.has(at); at = rows.get(at)?.ppid) {
    if (isRoot(at, rows.get(at)?.args ?? "")) return true;
    seen.add(at);
  }
  return false;
}

async function handOffs(dir) {
  const found = [];
  for (const name of (await readdir(dir).catch(() => [])).filter((one) => /^\d+\.json$/.test(one)).sort((a, b) => parseInt(a) - parseInt(b))) {
    try { found.push(JSON.parse(await readFile(join(dir, name), "utf8"))); } catch { }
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
      } catch { }
    }
    return [];
  } finally { await file.close(); }
}

const CREDENTIALS = [
  ["laneToken", "the lanes' Claude token (CLAUDE_CODE_OAUTH_TOKEN)"],
  ["cloudflareAccess", "the Cloudflare Access service token for cloud sessions"],
];
const DAY_MS = 86_400_000;
const WARN_DAYS = 30;

export async function credentialEnds({ record = {} }) {
  return CREDENTIALS.map(([key, name]) => ({ key, name, end: record?.[key] }));
}

function stalledGreen(raw) {
  const checks = raw.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? [];
  return raw.state === "OPEN" && !raw.isDraft && !(raw.labels?.nodes ?? []).some((label) => label.name === "hold")
    && raw.mergeStateStatus === "CLEAN" && !raw.mergeQueueEntry
    && checks.some((check) => check.name === "verify" && check.conclusion === "SUCCESS");
}

async function policyOutageConcerns(lanesDir, now) {
  const marker = join(lanesDir, POLICY_MARKER);
  const unreachable = await mtime(marker);
  if (unreachable === undefined) return [];
  return [`pool is stopped: the library cannot be reached, since ${new Date(unreachable).toISOString()} (${ago(now - unreachable)} ago): ${(await readFile(marker, "utf8").catch(() => "")).trim()}`];
}

async function laneReportHealth(lanesDir, now) {
  const reports = await readFile(join(lanesDir, "pool-cloud.json"), "utf8").then((text) => JSON.parse(text).reports).catch(() => undefined);
  const concerns = [], details = [];
  let note = "";
  if (reports?.state === "no-key") {
    details.push("lane reports: not collected, no Google login key on this machine");
    note = ", lane reports not collected (no Google login key)";
  } else if (reports?.state === "failing") {
    concerns.push(`lane reports not collected since ${reports.since} (${ago(now - Date.parse(reports.since))} ago): ${reports.why}`);
  } else if (reports?.state === "working") {
    const objects = Object.values(reports.objects ?? {});
    details.push(`lane reports: ${objects.filter((one) => one.recorded).length} recorded, ${objects.filter((one) => one.refused).length} refused`);
  }
  return { concerns, details, note };
}

async function lagBoxHealth(b, now) {
  const concerns = [], details = [];
  const lag = Object.fromEntries((await b.lagBox()).split("\n").filter((line) => line.includes("="))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
  if (lag.LoadState === "loaded") {
    const ended = Number(lag.InactiveEnterTimestamp?.replace(/^@/, "")) * 1000;
    const when = Number.isFinite(ended) && ended > 0 ? ` ${ago(now - ended)} ago` : "";
    if (lag.ActiveState === "failed") {
      concerns.push(`the lag box's last tick failed${when} (${LAG_BOX}: ${lag.Result}); journalctl --user -u ${LAG_BOX} names the step`);
    } else {
      details.push(`lag box: ${lag.ActiveState === "inactive" ? `last tick ended${when}` : `tick ${lag.ActiveState}`} (${lag.Result})`);
      const window = await b.lagWindow();
      if (window?.unread) details.push(`lag box: its last window could not be read (${window.unread})`);
      else if (window?.state === "not-run") concerns.push(`the lag box's last window ended NOT RUN ${ago(now - Date.parse(window.ended))} ago: ${window.reason}`);
    }
  }
  return { concerns, details };
}

async function credentialHealth(b, now) {
  const concerns = [], details = [];
  for (const { key, name, end } of await b.credentialEnds()) {
    const endMs = /^\d{4}-\d{2}-\d{2}$/.test(end ?? "") ? Date.parse(`${end}T00:00:00Z`) : NaN;
    if (Number.isNaN(endMs)) { concerns.push(`${name}: its end date is unknown; record it as credentialEnds.${key} in ~/.storytree/agent-pool.json`); continue; }
    const days = Math.ceil((endMs - now) / DAY_MS);
    if (days < 0) concerns.push(`${name} lapsed on ${end}`);
    else if (days <= WARN_DAYS) concerns.push(`${name} ends on ${end}, in ${plural(days, "day")}`);
    else details.push(`credential ${name}: ends on ${end}`);
  }
  return { concerns, details };
}

function judgingOf(b, now, concerns, details) {
  let processes, queue;
  return {
    now, concerns, details,
    processes: () => processes ??= b.processes(),
    heavyRuns: () => queue ??= Promise.resolve().then(b.heavyRuns)
      .then((runs) => ({ runs }), (error) => ({ runs: [], unread: String(error.message).split("\n")[0] })),
  };
}

async function judge({ now, concerns, details, processes, heavyRuns }, { name, line = name, at, log, isRoot, awaitsLog }) {
  const started = at ? Date.parse(at) : -Infinity;
  const grew = awaitsLog && log.grew === -Infinity ? -Infinity : Math.max(log.grew, started);
  const age = at ? `running ${ago(now - started)}` : "running, its start not in the status lines";
  if (grew === -Infinity) return details.push(`${line}: ${age}, no log yet`);
  if (now - grew <= STUCK_MS) return details.push(`${line}: ${age}, its log grew ${ago(now - grew)} ago`);
  const command = log.grew >= started ? log.command : undefined;
  if (!command) return concerns.push(`${name} stuck: ${age}, its log last grew ${ago(now - grew)} ago`);
  const { runs, unread } = await heavyRuns();
  const table = await processes();
  const mine = runs.filter((run) => descends(table, run.pid, isRoot));
  const ticket = mine.find((run) => run.heldAt) ?? mine[0];
  const inIt = `${age}, in one command for ${ago(now - command.began)}`;
  if (ticket && !ticket.heldAt) return details.push(`${line}: ${inIt}, queued for the heavy-run lock since ${ago(now - ticket.since)} ago: ${command.text}`);
  if (ticket && now - ticket.heldAt <= STUCK_MS) return details.push(`${line}: ${inIt}, holding the heavy-run lock since ${ago(now - ticket.heldAt)} ago: ${command.text}`);
  return concerns.push(`${name} hung: ${inIt}, its log grown only by heartbeats: ${command.text}${unread ? ` (the heavy-run queue could not be read: ${unread})` : ""}`);
}

async function judgeLane(judging, lanesDir, { id, at }) {
  const log = await logGrew(lanesDir, `pool-${id}-`);
  const brief = new RegExp(`Your increment: ${id}\\b`), session = log.command?.session;
  const isRoot = (pid, args) => isEngine(args) && (brief.test(args) || Boolean(session) && args.includes(session));
  await judge(judging, { name: id, line: `session ${id}`, at, log, isRoot });
}

async function judgeFix(judging, b, record) {
  const fix = record.fixes?.at(-1), runner = record.fixing?.pid;
  if (!fix || !runner || !await b.argsOf(runner)) return;
  const log = fix.log ? await logGrew(dirname(fix.log), `${basename(fix.log, ".log")}.`) : { grew: -Infinity };
  const name = `PR #${record.pr} ${record.increment} fix session ${record.fixes.length}`;
  await judge(judging, { name, at: fix.at, log, awaitsLog: true, isRoot: (pid) => pid === runner });
}

export async function poolHealth(b) {
  const L = b.lanesDir, now = b.now();
  const concerns = [], details = [];
  const judging = judgingOf(b, now, concerns, details);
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

  concerns.push(...await policyOutageConcerns(L, now));

  const [engines, pin, reading, held] = [await b.count(), await b.pin(), await b.reading(), await heldNote(b.testLine)];
  const room = Math.max(0, capacityOf({ pin, running: engines, room: roomOf(reading, { reserve: b.reserve }) }) - engines);
  if (pin !== undefined && engines > pin) concerns.push(`${engines} engines running, over the hand pin of ${pin}`);
  details.push(`slots: ${engines} engines running, room for ${room} more (${describeReading(reading, b.reserve)})${held}`);

  const sessions = readSessions(await readFile(join(L, "pool.status"), "utf8").catch(() => ""));
  const running = dispatcher ? [...sessions.running] : [];
  for (const id of await b.lanes()) {
    if (!running.some((one) => one.id === id)) running.push({ id, at: sessions.started.get(id) });
  }
  for (const session of running) await judgeLane(judging, L, session);
  for (const { id, at, endedAt, code } of sessions.ended) {
    if (now - Date.parse(endedAt) > ENDED_MS || code === CLAIM_REFUSED) continue;
    const report = await mtime(join(L, `pool-${id}.report.md`));
    if (report === undefined || (at && report < Date.parse(at))) concerns.push(`${id} ended ${ago(now - Date.parse(endedAt))} ago (exit ${code}) with no report`);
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
    await judgeFix(judging, b, record);
    let raw;
    try { raw = await b.pull(record.pr, repo); }
    catch (error) { concerns.push(`${name}: could not read it on GitHub (${String(error.message).split("\n")[0]})`); continue; }
    const pull = readPull(raw, { since: record.fixes?.at(-1)?.at ?? record.handedAt, now, graceMs: 10 * 60_000, home: repo });
    if (pull.state === "foreign") { concerns.push(`${name}: its head is not on ${repo}, or GitHub did not say where it is`); continue; }
    const flipped = Date.parse(record.jobless?.retriggered);
    if (pull.jobless && record.jobless?.head === pull.head && now - flipped > FLIP_GRACE_MS) {
      concerns.push(`${name} stuck: no CI job has started on its head in ${ago(now - Date.parse(record.jobless.since))}, and the watcher's draft-and-back flip ${ago(now - flipped)} ago started none`);
    }
    if (stalledGreen(raw)) concerns.push(`${name} stalled green: open, ready, clean and its verify passed, but not in the merge queue`);
    const fixes = record.fixes?.length ?? 0;
    details.push(`hand-off ${name}: handed ${ago(now - Date.parse(record.handedAt))} ago, ${pull.state}${pull.why ? ` (${pull.why})` : ""}, `
      + `${plural(fixes, "fix session")}${record.fixing ? ", one running" : ""}`);
  }

  const laneReports = await laneReportHealth(L, now);
  concerns.push(...laneReports.concerns);
  details.push(...laneReports.details);

  const lagBox = await lagBoxHealth(b, now);
  concerns.push(...lagBox.concerns);
  details.push(...lagBox.details);

  const credentials = await credentialHealth(b, now);
  concerns.push(...credentials.concerns);
  details.push(...credentials.details);

  const summary = `pool healthy: dispatcher ${state}, ${engines} engines running with room for ${room} more, ${plural(running.length, "session")} running, ${plural(handed.length, "hand-off")}${held}${laneReports.note}`;
  return { concerns, details, summary };
}

const QUERY = `query($owner: String!, $name: String!, $pr: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $pr) {
  state isDraft mergeStateStatus headRefOid headRefName isCrossRepository headRepository { nameWithOwner } mergeable mergeQueueEntry { state } labels(first: 20) { nodes { name } }
  commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { pageInfo { hasNextPage } nodes {
    __typename ... on CheckRun { name status conclusion detailsUrl checkSuite { workflowRun { event runNumber workflow { id } } } } ... on StatusContext { context state targetUrl } } } } checkSuites(first: 20) { nodes { status conclusion app { slug } workflowRun { databaseId } checkRuns { totalCount } } } } } }
  timelineItems(itemTypes: [REMOVED_FROM_MERGE_QUEUE_EVENT], last: 1) { nodes { ... on RemovedFromMergeQueueEvent { createdAt reason } } }
} } }`;

function boxDefaults({ home = homedir(), env = process.env, exec = run } = {}) {
  const config = poolConfig({ home, env });
  const { lanesDir, checkout: repo } = config;
  // eslint-disable-next-line storytree/posix-commands -- pool health reads the Mint box's processes, on that Linux machine.
  const processes = async () => (await run("ps", ["-eo", "pid=,ppid=,args="], { maxBuffer: 64 * 1024 * 1024 })).stdout;
  return {
    lanesDir, credentials: join(home, ".claude", ".credentials.json"), now: Date.now, out: console.log,
    argsOf: async (pid) => (await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "")).split("\0").join(" ").trim(),
    count: async () => countEngines(await processes()),
    lanes: async () => runningLanes(await processes()),
    processes,
    heavyRuns: async () => (await readHeavyQueue({ env, home })).filter((one) => isAlive(one.pid)),
    pin: () => readCap({ lanesDir, sessions: config.sessions }),
    reading: () => readBoxReading(),
    reserve: config.reserve,
    testLine: config.machineOnly ? undefined : () => readTestLine({ limit: config.testLine, env, home }),
    lagBox: () => run("systemctl", ["--user", "show", LAG_BOX, "-p", "LoadState", "-p", "ActiveState", "-p", "Result", "-p", "InactiveEnterTimestamp", "--timestamp=unix"])
      .then(({ stdout }) => stdout, () => ""),
    lagWindow: () => exec(process.execPath, ["--import", "tsx", LAG_BOX_SCRIPT, "last-window"], { cwd: repo, env, timeout: LAG_WINDOW_LIMIT_MS })
      .then(({ stdout }) => JSON.parse(stdout) ?? undefined)
      .catch((error) => ({ unread: error.killed ? `no answer within ${LAG_WINDOW_LIMIT_MS / 1000} s` : (error.stderr?.trim() || error.message).split("\n")[0] })),
    credentialEnds: () => credentialEnds({ record: config.credentialEnds }),
    serviceOn: async () => (await import("@storytree/project-and-caller")).readServicesOn().includes("agent-pool/dispatcher"),
    pull: async (pr, slug) => JSON.parse((await run("gh", ["api", "graphql", "-f", `owner=${slug.split("/")[0]}`, "-f", `name=${slug.split("/")[1]}`, "-F", `pr=${pr}`, "-f", `query=${QUERY}`],
      { cwd: repo, env: servicePath(env, { config }), maxBuffer: 16 * 1024 * 1024 })).stdout).data.repository.pullRequest,
  };
}

export async function main(args, box = {}) {
  const b = { ...boxDefaults({ home: box.home, env: box.env, exec: box.exec }), ...box };
  const { concerns, details, summary } = await poolHealth(b);
  for (const concern of concerns) b.out(`concern: ${concern}`);
  if (args.includes("--all")) for (const line of details) b.out(line);
  else if (!concerns.length) b.out(summary);
  return concerns.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
