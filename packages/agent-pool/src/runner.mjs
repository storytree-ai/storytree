import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants, homedir, hostname } from "node:os";
import { appendFile, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { FUNCTION_HOOKS, PLUGIN_FOLDER, SESSION_FILE } from "@storytree/claude-code-mod";

import { LANE_FAILURES, recordLaneFailure, withLibrary } from "./feed.mjs";
import { assessAllowance, detectLimitHit, engineControls, iso, laneSettings, pickEngine, pickFresh, readLatestAllowance, readOptional } from "./engine.mjs";
import { laneMemoryMax, poolConfig, readCap } from "./pool-config.mjs";
import { countEngines, ENGINE_SLOTS, processTable, reserveSlot, WINDOWS_PROCESSES } from "./queue.mjs";

async function loginEnvironment(home, env, identity) {
  const login = { ...env };
  const names = ["CLAUDE_CODE_OAUTH_TOKEN"];
  if (names.some((name) => !login[name])) {
    const source = await readOptional(join(home, ".storytree", "secrets.json"));
    let secrets;
    try { secrets = source ? JSON.parse(source) : {}; }
    catch { throw new Error("Could not read lane login settings from secrets.json"); }
    for (const name of names) if (!login[name]) login[name] = secrets[name] ?? "";
  }
  for (const name of ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN", "ANTHROPIC_API_KEY"]) delete login[name];
  if (!login.CLAUDE_CODE_OAUTH_TOKEN.trim()) throw Object.assign(new Error("no lane token (CLAUDE_CODE_OAUTH_TOKEN, in the environment or ~/.storytree/secrets.json): the lane does not start"), { code: "lane-token" });
  login.ENABLE_CLAUDEAI_MCP_SERVERS = "false";
  if (identity) for (const [name, value] of Object.entries({ GIT_AUTHOR_NAME: identity.name, GIT_AUTHOR_EMAIL: identity.email,
    GIT_COMMITTER_NAME: identity.name, GIT_COMMITTER_EMAIL: identity.email })) login[name] ||= value;
  return login;
}

const TOKEN_QUESTION = "lane-token.question";
const TOKEN_ARC = "arc_cae8dffd9fe7";

async function askForToken({ lanesDir, increment, storytree, dated }) {
  const file = join(lanesDir, TOKEN_QUESTION);
  const asked = await readFile(file, "utf8").catch(() => null);
  if (asked !== null) {
    const id = asked.trim();
    if (!id && await stat(file).then((found) => Date.now() - found.mtimeMs < 10 * 60_000, () => true)) return;
    const open = id && await storytree(["question", "show", id]).then((text) => !/, (settled|retired)\b/.test(text.split("\n")[1] ?? ""), () => true);
    if (open) { dated(`no lane token: the owner was asked in ${id}`); return; }
    await rm(file, { force: true });
  }
  try { await writeFile(file, "", { flag: "wx" }); } catch { return; }
  try {
    const arc = increment ? (await storytree(["library", "read", increment, "--field", "arc"])).trim() : "";
    const machine = hostname();
    const raised = await storytree(["question", "new", "--arc", arc || TOKEN_ARC, "--title", `Make a new lane token for ${machine}`,
      "--stakes", `No pool lane, fix session or release fix on ${machine} starts until it has its own lane token: lanes run only on that token, never on the machine's claude.ai login (ADR-1175).`,
      "--statement", "The lane runner found no lane token (CLAUDE_CODE_OAUTH_TOKEN, in its environment or ~/.storytree/secrets.json), or an empty one, so it started no lane. Will you make a new one and put it there?",
      "--context", `Lanes stay queued and start again on their own once the token is in place. The runner asks this once, while this question stands open, however often it retries.${increment ? ` First refused: ${increment}.` : ""}`,
      "--options", `A. Make a new token with \`claude setup-token\` on ${machine} and save it as CLAUDE_CODE_OAUTH_TOKEN in ~/.storytree/secrets.json, then settle this question. B. Leave the pool stopped for now: write pool-stop in the lanes folder.`]);
    const id = /question_\w+/.exec(raised)?.[0];
    if (!id) throw new Error("no question id in its answer");
    await writeFile(file, id);
    dated(`no lane token: asked the owner to make one in ${id}`);
  } catch (error) {
    await rm(file, { force: true });
    dated(`no lane token, and asking the owner for one failed: ${String(error.message).split("\n")[0]}`);
  }
}

const run = promisify(execFile);

const MOD = ["--plugin-dir", PLUGIN_FOLDER];
const MOD_VARIABLES = [...Object.keys(FUNCTION_HOOKS), "CLAUDE_CODE_PLUGIN_DIRS", SESSION_FILE];
async function recordLaneExit(line, project) {
  const { openActivityLog } = await import("@storytree/session-management");
  return withLibrary(project, async (_library, storytree) => (await openActivityLog(storytree)).append(project, line));
}

const HARNESSES = { claude: "claude-code", codex: "codex" };
const sessionFile = (log) => `${log.replace(/\.log$/, "")}.session`;
function engineEnvironment(engine, login, log) {
  const { AGENT_POOL_CONFIG: _config, ...lane } = login;
  if (engine === "claude") return { ...lane, ...FUNCTION_HOOKS, [SESSION_FILE]: sessionFile(log) };
  const codex = { ...lane };
  for (const name of MOD_VARIABLES) delete codex[name];
  return codex;
}

function argumentsFor(engine, brief, addDirs, resume, model) {
  const adds = [...addDirs.flatMap((directory) => ["--add-dir", directory]), ...(engine === "claude" ? MOD : [])];
  const models = model ? ["--model", model] : [];
  if (resume) return engine === "codex"
    ? ["exec", "resume", resume, brief, ...models, "--dangerously-bypass-approvals-and-sandbox", "--dangerously-bypass-hook-trust", "--json"]
    : ["-p", brief, "--resume", resume, ...models, "--permission-mode", "bypassPermissions", ...adds, "--output-format", "stream-json", "--verbose"];
  return engine === "codex"
    ? ["exec", brief, ...models, "--sandbox", "danger-full-access", "--dangerously-bypass-hook-trust", ...adds, "--json"]
    : ["-p", brief, ...models, "--permission-mode", "bypassPermissions", ...adds, "--output-format", "stream-json", "--verbose"];
}

export const SIGNALED = 76;

export const OUT_OF_MEMORY = 77;

export function laneScope(command, { unit, memoryMax, env = process.env, platform = process.platform }) {
  if (platform !== "linux" || !env.INVOCATION_ID || !memoryMax) return { command };
  return { unit, command: ["systemd-run", "--user", "--scope", "--quiet", `--unit=${unit}`, "-p", `MemoryMax=${memoryMax}`, "-p", "OOMPolicy=stop", ...command] };
}

async function killedOutOfMemory(unit, env) {
  const result = await run("systemctl", ["--user", "show", "-p", "Result", "--value", unit], { env }).then(({ stdout }) => stdout.trim(), () => "");
  await run("systemctl", ["--user", "reset-failed", unit], { env }).catch(() => {});
  return result === "oom-kill";
}

const HOLDERS = 5, HOLDERS_EVERY_MS = 5_000;

async function scopeFolder(pid, unit) {
  const path = (await readFile(`/proc/${pid}/cgroup`, "utf8").catch(() => "")).trim().split("\n").find((line) => line.startsWith("0::"))?.slice(3);
  return path?.endsWith(`/${unit}`) ? `/sys/fs/cgroup${path}` : undefined;
}

async function oomKills(folder) {
  const events = await readFile(join(folder, "memory.events"), "utf8").catch(() => null);
  return events === null ? null : Number(/^oom_kill (\d+)$/m.exec(events)?.[1] ?? 0);
}

export async function readHolders(folder, proc = "/proc") {
  if (await oomKills(folder) !== 0) return undefined;
  const pids = (await readFile(join(folder, "cgroup.procs"), "utf8").catch(() => "")).split("\n").filter(Boolean);
  const found = [];
  for (const pid of pids) {
    const status = await readFile(join(proc, pid, "status"), "utf8").catch(() => "");
    const bytes = (field) => Number(new RegExp(`^${field}:\\s+(\\d+) kB$`, "m").exec(status)?.[1] ?? NaN) * 1024;
    const rss = bytes("VmRSS");
    if (Number.isNaN(rss)) continue;
    const command = (await readFile(join(proc, pid, "cmdline"), "utf8").catch(() => "")).split("\0").filter(Boolean).join(" ");
    found.push({ pid: Number(pid), command, rss, swap: bytes("VmSwap") || 0 });
  }
  if (await oomKills(folder) !== 0) return undefined;
  return found.sort((a, b) => b.rss + b.swap - a.rss - a.swap).slice(0, HOLDERS);
}

export const LANE_RUN = "STORYTREE_LANE_RUN";
const REAP = { settleMs: 60_000, graceMs: 10_000, killWaitMs: 5_000, everyMs: 1_000 };

async function leftBehind({ group, mark }) {
  const found = [];
  for (const name of await readdir("/proc").catch(() => [])) {
    if (!/^\d+$/.test(name) || Number(name) === process.pid) continue;
    const status = await readFile(`/proc/${name}/stat`, "utf8").catch(() => "");
    const [state, , pgrp] = status.slice(status.lastIndexOf(")") + 2).split(" ");
    if (!status || state === "Z") continue;
    const environ = await readFile(`/proc/${name}/environ`, "utf8").catch(() => "");
    if (Number(pgrp) !== group && !environ.split("\0").includes(`${LANE_RUN}=${mark}`)) continue;
    const command = (await readFile(`/proc/${name}/cmdline`, "utf8").catch(() => "")).split("\0").filter(Boolean).join(" ");
    found.push({ pid: Number(name), command });
  }
  return found;
}

async function reapLeftovers({ group, mark, dated, reap = REAP }) {
  if (process.platform !== "linux") return;
  const { settleMs, graceMs, killWaitMs, everyMs } = { ...REAP, ...reap };
  const pause = () => new Promise((done) => setTimeout(done, everyMs));
  const until = async (ms) => {
    const end = performance.now() + ms;
    let left = await leftBehind({ group, mark });
    while (left.length && performance.now() < end) { await pause(); left = await leftBehind({ group, mark }); }
    return left;
  };
  const signal = (pids, name) => { for (const pid of pids) try { process.kill(pid, name); } catch {} };
  const survivors = await until(settleMs);
  if (!survivors.length) return;
  signal(survivors.map((one) => one.pid), "SIGTERM");
  const stubborn = await until(graceMs);
  signal(stubborn.map((one) => one.pid), "SIGKILL");
  if (stubborn.length) await until(killWaitMs);
  const killed = new Set(stubborn.map((one) => one.pid));
  for (const { pid, command } of new Map([...survivors, ...stubborn].map((one) => [one.pid, one])).values()) {
    dated(`left running by the engine, stopped${killed.has(pid) ? " by SIGKILL" : ""}: pid ${pid} (${command})`);
  }
}

async function runEngineOnce(command, args, { cwd, env, log, err, watch, dated = () => {}, reap, onSpawn, memoryMax, holdersEveryMs = HOLDERS_EVERY_MS }) {
  const output = await open(log, "w");
  let errors;
  try {
    errors = await open(err, "w");
    const mark = `${process.pid}-${randomUUID()}`;
    const scope = laneScope([...command, ...args], { unit: `storytree-lane-${mark}.scope`, memoryMax, env });
    return await new Promise((done) => {
      const child = spawn(scope.command[0], scope.command.slice(1), { cwd, env: { ...env, [LANE_RUN]: mark },
        detached: process.platform === "linux", stdio: ["ignore", output.fd, errors.fd] });
      if (child.pid) onSpawn?.();
      let interrupted = false;
      const forward = (signal) => { interrupted = true; child.kill(signal); };
      const interrupt = () => forward("SIGINT"), terminate = () => forward("SIGTERM");
      process.on("SIGINT", interrupt); process.on("SIGTERM", terminate);
      let failure, stalled = false, closed = false, timer;
      let holders, reading, folder;
      const readScope = async () => {
        folder ??= await scopeFolder(child.pid, scope.unit);
        const read = folder && await readHolders(folder);
        if (read?.length) holders = { at: performance.now(), list: read };
        if (!closed && (!folder || read)) reading = setTimeout(readScope, holdersEveryMs);
      };
      if (scope.unit && child.pid) reading = setTimeout(readScope, 0);
      if (watch) {
        let size = -1, quietSince = watch.clock();
        const look = async () => {
          const grown = await stat(log).then((found) => found.size, () => 0);
          if (grown !== size) { size = grown; quietSince = watch.clock(); }
          else if (watch.clock() - quietSince >= watch.quietMs) {
            if (await watch.online()) quietSince = watch.clock();
            else if (!closed) {
              stalled = true;
              child.kill("SIGTERM");
              setTimeout(() => child.kill("SIGKILL"), 30_000).unref();
              return;
            }
          }
          if (!closed) timer = setTimeout(look, watch.everyMs);
        };
        timer = setTimeout(look, watch.everyMs);
      }
      child.on("error", (error) => { failure = error; });
      child.on("close", async (code, signal) => {
        closed = true;
        const ended = performance.now();
        clearTimeout(timer);
        clearTimeout(reading);
        process.off("SIGINT", interrupt); process.off("SIGTERM", terminate);
        if (failure) await errors.write(`${failure.message}\n`);
        if (child.pid) await reapLeftovers({ group: child.pid, mark, dated, reap });
        const oom = Boolean(scope.unit && await killedOutOfMemory(scope.unit, env));
        done({ code: failure ? 127 : code ?? 128 + (constants.signals[signal] ?? 1), interrupted, signaled: signal !== null, stalled, oom,
          ...(oom && holders ? { holders: { ...holders, msBefore: Math.round(ended - holders.at) } } : {}) });
      });
    });
  } finally { await output.close(); await errors?.close(); }
}

const PROBE = "Reply with the single word OK. Do not run any command or read any file.";

async function probeCodex(command, { cwd, env, log, model, timeoutMs = 180_000 }) {
  const output = await open(log, "w");
  try {
    await new Promise((done, fail) => {
      const child = spawn(command[0], [...command.slice(1), ...argumentsFor("codex", PROBE, [], undefined, model)], { cwd, env, stdio: ["ignore", output.fd, output.fd] });
      const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
      child.on("error", (error) => { clearTimeout(timer); fail(error); });
      child.on("close", () => { clearTimeout(timer); done(); });
    });
  } finally { await output.close(); }
}

const CARRY_ON = `Before anything else, find what it left: its worktree and branch for this increment (\`git worktree list\`),
commits and any pull request on that branch whose head is on this repository (\`gh pr list --head <branch> --state all --json number,state,isCrossRepository\`,
keeping only those with isCrossRepository false: a fork's pull request on a branch of the same name is never this lane's), and the last lines of its log.
Carry on from that work rather than starting again. If a claim is refused as held by that session, it has stopped:
a claim whose holder has gone idle is taken over by claiming it again, so retry once it reads idle; never build without the claim.`;

function handoverBrief(log, original) {
  return `# Handover: Codex's weekly allowance ran out mid-lane

A Codex lane on this box started the brief below and stopped when Codex's weekly allowance ran out (its log: ${log}).
You are Claude Code, carrying the same lane on (the pool switches its lanes to Claude when Codex's allowance is used up).
${CARRY_ON}

${original}`;
}

function reconnectBrief(logs, original) {
  return `# Handover: a lane lost its connection and its session could not be resumed

A lane on this machine started the brief below and lost its network connection; once the library and GitHub answered again,
its own session was resumed and ended with the work unfinished (its logs: ${logs.join(", ")}).
You are a fresh lane carrying the same work on (decision_5b03e773d46b D4).
${CARRY_ON}

${original}`;
}

const CONTINUE = "You ended your turn while your work was unfinished: continue. You left no report and pushed no branch for your increment."
  + " Pick up where you stopped, carry the brief you were given through to its end (a handed-over pull request and your report, or residue and a report), and never end a turn to wait for something you started.";

async function remoteHeads(increment, cwd) {
  const { stdout } = await run("git", ["ls-remote", "--heads", "origin"], { cwd, maxBuffer: 64 * 1024 * 1024 });
  const mark = `increment-${increment.replace(/^increment_/, "")}`;
  const heads = {};
  for (const line of stdout.split("\n")) {
    const [sha, ref] = line.split("\t");
    if (ref?.includes(mark)) heads[ref.replace(/^refs\/heads\//, "")] = sha;
  }
  return heads;
}

async function traces({ increment, lanesDir, heads }) {
  const report = await stat(join(lanesDir, `pool-${increment}.report.md`)).then((found) => found.mtimeMs, () => null);
  return { report, heads: await heads(increment).catch(() => null) };
}

function leftSomething(before, after) {
  if (after.report !== null && after.report !== before.report) return true;
  if (!before.heads || !after.heads) return true;
  return Object.entries(after.heads).some(([name, sha]) => before.heads[name] !== sha);
}

async function sessionOf(log) {
  return (await readOptional(sessionFile(log)))?.trim() || /"(?:session_id|thread_id)":"([^"]+)"/.exec(await readOptional(log) ?? "")?.[1];
}

async function releaseClaims({ session, reason, storytree, dated }) {
  const tell = (args) => storytree(args).catch((error) => { dated(`storytree ${args.slice(0, 3).join(" ")} refused: ${String(error.message).split("\n")[0]}`); return ""; });
  const released = [];
  if (!session) return released;
  for (const line of (await tell(["noticeboard"])).split("\n")) {
    const held = /^\s*- (?:increment|capability) (\S+)\s/.exec(line);
    if (held && line.includes(` ${session} (`)) {
      await tell(["workspace", "release", held[1], "--holder", session, "--reason", reason]);
      released.push(held[1]);
    }
  }
  return released;
}

async function leaveResidue({ increment, session, logs, storytree, day, dated }) {
  const tell = (args) => storytree(args).catch((error) => { dated(`storytree ${args.slice(0, 3).join(" ")} refused: ${String(error.message).split("\n")[0]}`); return ""; });
  const released = await releaseClaims({ session, reason: "the lane ended twice having left nothing; released by the lane runner", storytree, dated });
  const body = (await tell(["library", "read", increment, "--field", "body"])).trimEnd();
  const residue = `Residue (lane runner, ${day}): a pool lane's engine exited 0 having left no report and pushed no branch for this increment, twice (started, then resumed once).`
    + ` ${session ? `Released its session ${session}'s claims${released.length ? ` (${released.join(", ")})` : " (none held)"}.` : "Its session id was not in its log, so no claim was released."}`
    + ` Logs: ${logs.join(", ")}. Read the logs and any worktree it left before starting again.`;
  await tell(["arc", "increment", "edit", increment, "--body", body ? `${body}\n\n${residue}` : residue]);
  dated(`residue written on ${increment}${released.length ? `; released ${released.join(", ")}` : ""}`);
}

const firstLine = (error) => String(error?.stderr || error?.message || error).trim().split("\n")[0];

async function recoveryDiagnostics(logs) {
  const found = [];
  for (const log of logs) {
    const err = `${log.replace(/\.log$/, "")}.err`;
    const output = await readFile(log, "utf8").then((text) => ({ text }), (error) => ({ error }));
    const errors = await readFile(err, "utf8").then((text) => ({ text }), (error) => ({ error }));
    const events = [];
    if (output.text !== undefined) for (const line of output.text.trimEnd().split("\n").slice(-20)) {
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (!event || typeof event !== "object") continue;
      if (event.type === "result" && ("result" in event || "error" in event)) events.push({ result: event.result, error: event.error });
      if (event.type === "error" || event.type === "turn.failed") events.push({ error: event.error ?? event.message });
    }
    found.push(`${log}; corresponding err ${err}: diagnostic JSON result/error ${output.error ? `unreadable (${firstLine(output.error)})` : events.length ? JSON.stringify(events) : "none"}; stderr ${errors.error ? `unreadable (${firstLine(errors.error)})` : errors.text.trim() ? errors.text.trimEnd().split("\n").slice(-5).join("\n") : "none"}`);
  }
  return found.join("\n") || "none";
}

async function recoveryWorktrees({ increment, cwd, git, roots = [{ label: "storytree", folder: cwd }] }) {
  const mark = `increment-${increment.replace(/^increment_/, "")}`;
  const found = [];
  for (const { label, folder } of roots) {
    let listing;
    try { listing = await Promise.resolve().then(() => git(["worktree", "list", "--porcelain"], folder)); }
    catch (error) { found.push(`${label} repository ${folder}: worktrees unreadable (${firstLine(error)})`); continue; }
    const matching = [];
    for (const record of String(listing).split(/\r?\n\r?\n/)) {
      const lines = record.split(/\r?\n/);
      const path = lines.find((line) => line.startsWith("worktree "))?.slice(9);
      const ref = lines.find((line) => line.startsWith("branch "))?.slice(7);
      if (path && ref?.includes(mark)) matching.push({ path, branch: ref.replace(/^refs\/heads\//, "") });
    }
    if (!matching.length) found.push(`${label} repository ${folder}: no matching worktrees`);
    for (const { path, branch } of matching) {
      let changes, unpushed;
      try {
        const status = await Promise.resolve().then(() => git(["status", "--porcelain"], path));
        const count = String(status).split("\n").filter(Boolean).length;
        changes = `${count} uncommitted change${count === 1 ? "" : "s"}`;
      } catch (error) { changes = `uncommitted changes unreadable (${firstLine(error)})`; }
      try {
        const reading = String(await Promise.resolve().then(() => git(["rev-list", "--count", "HEAD", "--not", "--remotes"], path))).trim();
        if (!/^\d+$/.test(reading)) throw new Error(`not a commit count: ${reading || "empty"}`);
        const count = Number(reading);
        unpushed = `${count} unpushed commit${count === 1 ? "" : "s"}`;
      } catch (error) { unpushed = `unpushed commits unreadable (${firstLine(error)})`; }
      found.push(`${label} repository: worktree ${path}; branch ${branch}; ${changes}; ${unpushed}`);
    }
  }
  return found.join("\n");
}

async function recoveryDetail({ failure, started, why, logs, increment, cwd, git }) {
  const current = failure ?? { at: started, why, logs };
  const files = current.logs ?? logs;
  const diagnostics = await recoveryDiagnostics(files).catch((error) => `unreadable (${firstLine(error)})`);
  const worktrees = await recoveryWorktrees({ increment, cwd, git }).catch((error) => `worktrees unreadable (${firstLine(error)})`);
  return ` This failure: ${current.at ?? started}: ${current.why ?? why}. Logs and engine diagnostics:\n${diagnostics}\nWorktrees:\n${worktrees}\nWarning: library records may describe unbuilt behaviour and must be checked against the branch.`;
}

function noMoreResidue({ failures, increment, project, day }) {
  return `Residue (lane runner, ${day}): this increment's pool lanes failed ${failures.length} times, so the pool offers it no more (Agent runner 2.27) until a session that fixed the cause offers it again: node packages/agent-pool/src/feed.mjs reoffer ${increment}${project === "storytree" ? "" : ` --project ${project}`} --reason "what was fixed" (2.28).`
    + ` Each failure: ${failures.map((one, n) => `${n + 1}. ${one.at}: ${one.why}${one.logs?.length ? ` (${one.logs.join(", ")})` : ""}`).join("; ")}.`
    + " Read those logs and any worktree they left before starting again.";
}

async function laneFailed({ increment, project, why, logs, lane, started, failed, storytree, day, dated, cwd, git, recovery = false, release = true }) {
  const failures = await Promise.resolve().then(() => failed({ increment, why, logs, ...(lane ? { lane } : {}), started }, project))
    .catch((error) => { dated(`failed lane on ${increment} not recorded: ${String(error.message).split("\n")[0]}`); return null; });
  const releaseLaneClaims = async () => {
    const released = release ? await releaseClaims({ session: lane, reason: `the lane failed (${why}); released by the lane runner`, storytree, dated }) : [];
    if (released.length) dated(`released ${lane}'s claims: ${released.join(", ")}`);
  };
  if (failures && recovery) {
    const detail = await recoveryDetail({ failure: failures.at(-1), started, why, logs, increment, cwd, git });
    const residue = `${failures.length === LANE_FAILURES ? noMoreResidue({ failures, increment, project, day }) : `Residue (lane runner, ${day}): a pool lane failed: ${why}.`}${detail}`;
    try {
      await appendResidue({ increment, residue, storytree, dated, required: true });
    } catch (error) {
      await releaseLaneClaims();
      throw error;
    }
    dated(`residue written on ${increment}`);
  }
  await releaseLaneClaims();
  if (!failures) return;
  dated(`lane on ${increment} failed (${why}): ${failures.length} of ${LANE_FAILURES}`);
  if (recovery || failures.length !== LANE_FAILURES) return;
  await appendResidue({ increment, residue: noMoreResidue({ failures, increment, project, day }), storytree, dated });
  dated(`residue written on ${increment}: the pool offers it no more`);
}

const CUT_OFF = /^API Error: (?:Unable to connect to API|Connection dropped|Connection refused|Can't reach the API server|No internet route|Request timed out)|stream disconnected before completion|error sending request for url/;

async function lostConnection({ log, err }) {
  const said = [];
  for (const line of (await readOptional(log)).trimEnd().split("\n").slice(-20)) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (event.type === "result" && event.is_error) said.push(String(event.result ?? ""));
    if (event.type === "error") said.push(String(event.message ?? ""));
    if (event.type === "turn.failed") said.push(String(event.error?.message ?? ""));
  }
  said.push(...(await readOptional(err)).trimEnd().split("\n").slice(-5));
  return said.some((text) => CUT_OFF.test(text.trim()));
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

const OFFLINE = { ceilingMs: 12 * 3_600_000, pollMs: 60_000, quietMs: 15 * 60_000, everyMs: 60_000, clock: () => performance.now() };

async function appendResidue({ increment, residue, storytree, dated, required = false }) {
  const tell = (args) => required ? storytree(args) : storytree(args).catch((error) => { dated(`storytree ${args.slice(0, 3).join(" ")} refused: ${String(error.message).split("\n")[0]}`); return ""; });
  const body = (await tell(["library", "read", increment, "--field", "body"])).trimEnd();
  await tell(["arc", "increment", "edit", increment, "--body", body ? `${body}\n\n${residue}` : residue]);
}

async function holdForNetwork({ reachable, sleep, now, offline }) {
  const began = now();
  let interrupted = false;
  const stop = () => { interrupted = true; };
  process.on("SIGINT", stop); process.on("SIGTERM", stop);
  try {
    for (;;) {
      if (interrupted) return { interrupted };
      if (await reachable()) return { back: true, waited: now() - began };
      if (now() - began >= offline.ceilingMs) return { back: false };
      await sleep(offline.pollMs);
    }
  } finally { process.off("SIGINT", stop); process.off("SIGTERM", stop); }
}

const LOST_STALLED = "its log stopped growing while the library and GitHub did not answer";

const lostWhy = (result) => (result.stalled ? LOST_STALLED : `it exited ${result.code} on a connection error`);

const cutOff = async (result, files) => result.stalled || (result.code !== 0 && !result.signaled && await lostConnection(files));

const signaled = (lane) => {
  lane.dated(`lane runner stopped by a signal: exit ${SIGNALED} so the runner keeps this lane queued`);
  return SIGNALED;
};

const trace = (lane) => traces({ increment: lane.increment, lanesDir: lane.settings.lanesDir, heads: lane.heads });

const nothingLeft = async (lane) => lane.before && lane.result.code === 0 && !leftSomething(lane.before, await trace(lane));

async function outOfMemory(lane, logs) {
  const { dated, increment, storytree, day, memoryMax, project, failed, began, result } = lane;
  dated(`lane killed out of memory (its scope's limit, ${memoryMax} bytes): exit ${OUT_OF_MEMORY}, recorded failed`);
  const { holders } = result;
  const MB = (bytes) => Math.round(bytes / 1024 ** 2);
  const held = holders ? `its largest processes by memory, read ${Math.round(holders.msBefore / 1000)} s before the lane ended: ${holders.list.map(({ pid, command, rss, swap }) =>
    `pid ${pid}, ${MB(rss)} MB resident${swap ? ` and ${MB(swap)} MB swapped` : ""}: ${command.length > 160 ? `${command.slice(0, 160)}…` : command}`).join("; ")}` : "no reading of its scope's processes was taken";
  dated(`out of memory: ${held}`);
  if (increment) await appendResidue({ increment, storytree, dated, residue: `Residue (lane runner, ${day}): a pool lane was killed out of memory at its scope's limit (${memoryMax} bytes, Agent runner 1.27); ${held} (1.31). Logs: ${logs.join(", ")}.` });
  if (increment) await laneFailed({ increment, project, why: `killed out of memory (its scope's limit, ${memoryMax} bytes)`, logs, lane: await sessionOf(logs.at(-1)), started: began, failed, storytree, day, dated });
  return OUT_OF_MEMORY;
}

async function ended(lane, code, from) {
  if (lane.result.signaled) return code;
  const session = await sessionOf(from);
  const released = await releaseClaims({ session, reason: "the lane ended; released by the lane runner", storytree: lane.storytree, dated: lane.dated });
  if (released.length) lane.dated(`released ${session}'s claims at the lane's end: ${released.join(", ")}`);
  return code;
}

async function launchEngine(lane, engine, text, { session, files, watched = true }) {
  const { commands, settings, login, addDirs, cwd, dated, reap, holdersEveryMs, onSpawn, memoryMax, exited, watch } = lane;
  const result = await runEngineOnce(commands[engine], argumentsFor(engine, text, addDirs, session, settings.models[engine]),
    { cwd, env: engineEnvironment(engine, login, files.log), log: files.log, err: files.err, ...(watched ? { watch } : {}), dated, reap, holdersEveryMs, onSpawn, memoryMax });
  const found = await sessionOf(files.log);
  try { if (found) await exited({ session: found, harness: HARNESSES[engine], source: "tool", kind: "turn-ended", background: 0, exits: true }); }
  catch (error) { dated(`session ${found}'s exit not recorded: ${String(error.message).split("\n")[0]}`); }
  lane.result = result;
  dated(`engine ${engine} exit ${result.code}`);
}

async function beginLane(options) {
  const { brief, log, err, cwd, home, env, commands, now, say, increment, storytree, limits } = options;
  const original = await readFile(brief, "utf8");
  if (!original.trim()) throw new Error(`brief ${brief} is empty`);
  const settings = laneSettings({ home, env });
  const dated = (message) => say(`${new Date(now()).toISOString().replace(/\.\d{3}Z$/, "Z")} ${message}`);
  const memoryMax = await laneMemoryMax(settings);
  const login = await loginEnvironment(home, env, settings.identity).catch(async (error) => {
    if (error.code === "lane-token") await askForToken({ lanesDir: settings.lanesDir, increment, storytree, dated });
    throw error;
  });
  const refresh = () => probeCodex(commands.codex, { cwd, env: engineEnvironment("codex", login, log), model: settings.models.codex, log: `${log.replace(/\.log$/, "")}.probe.log` });
  const picked = await pickFresh({ ...settings, now: now() / 1000, refresh });
  dated(`engine ${picked.engine} ${picked.reason}`);
  const began = new Date(now()).toISOString();
  const before = increment ? await traces({ increment, lanesDir: settings.lanesDir, heads: options.heads }) : null;
  const offline = { ...OFFLINE, ...limits };
  return { ...options, original, settings, dated, memoryMax, login, picked, began, day: began.slice(0, 10), before, offline,
    watch: { quietMs: offline.quietMs, everyMs: offline.everyMs, clock: offline.clock, online: options.reachable }, last: { engine: picked.engine, log, err }, started: now() };
}

async function handOverToClaude(lane) {
  const { log, original, dated, now } = lane;
  const base = log.replace(/\.log$/, "");
  const handover = handoverBrief(log, original);
  await writeFile(`${base}.claude-brief.md`, handover);
  dated(`engine claude (Codex stopped on its usage limit; handing over, log ${base}.claude.log)`);
  lane.last = { engine: "claude", log: `${base}.claude.log`, err: `${base}.claude.err` };
  lane.started = now();
  await launchEngine(lane, "claude", handover, { files: lane.last });
}

async function firstAttempt(lane) {
  const { picked, original, log, err, settings } = lane;
  await launchEngine(lane, picked.engine, original, { files: { log, err } });
  if (picked.engine === "codex" && !lane.result.interrupted && await detectLimitHit({ ...settings, log, err,
    reading: await readLatestAllowance(settings.sessionsDir), now: lane.now() / 1000 })) await handOverToClaude(lane);
}

async function giveUp(lane, { why, session, logs }) {
  const { dated, offline, increment, storytree, now } = lane;
  dated(`the library and GitHub did not answer within ${offline.ceilingMs / 3_600_000} h: exit 75 so the runner keeps this lane queued`);
  if (increment) await appendResidue({ increment, storytree, dated, residue: `Residue (lane runner, ${new Date(now()).toISOString().slice(0, 10)}): a pool lane lost its connection (${why}), and the library and GitHub did not answer within ${offline.ceilingMs / 3_600_000} h, so it was not resumed${session ? ` (its session ${session})` : ""}. Logs: ${logs.join(", ")}. Read the logs and any worktree it left before starting again.` });
  return 75;
}

async function holdAndResume(lane, { n, base, session, logs, why }) {
  const { dated, increment, offline, now, reachable, sleep, last } = lane;
  const holding = `lane${increment ? ` on ${increment}` : ""} lost its connection (${why}): holding until the library and GitHub answer, for up to ${offline.ceilingMs / 3_600_000} h`;
  dated(holding);
  await appendFile(logs.at(-1), `\n${new Date(now()).toISOString()} lane runner: ${holding}\n`).catch(() => {});
  const held = await holdForNetwork({ reachable, sleep, now, offline });
  if (held.interrupted) return { exit: signaled(lane) };
  if (!held.back) return { exit: await giveUp(lane, { why, session, logs }) };
  if (!session) return {};
  const resumed = { log: `${base}.reconnect${n > 1 ? `-${n}` : ""}.log`, err: `${base}.reconnect${n > 1 ? `-${n}` : ""}.err` };
  logs.push(resumed.log);
  dated(`connection back after ${Math.round(held.waited / 60_000)} min: resuming session ${session}, log ${resumed.log}`);
  lane.started = now();
  await launchEngine(lane, last.engine, CONTINUE, { session, files: resumed });
  const { result } = lane;
  if (result.interrupted) return { exit: signaled(lane) };
  if (result.oom) return { exit: await outOfMemory(lane, logs) };
  if (await cutOff(result, resumed)) return { why: lostWhy(result) };
  if (result.code === 0 && (!lane.before || leftSomething(lane.before, await trace(lane)))) return { exit: await ended(lane, 0, resumed.log) };
  return {};
}

async function freshLane(lane, { base, logs, session }) {
  const { increment, storytree, dated, now, original, last } = lane;
  if (increment) await appendResidue({ increment, storytree, dated, residue: `Residue (lane runner, ${new Date(now()).toISOString().slice(0, 10)}): a pool lane lost its connection; ${session ? `its session ${session} was resumed once the library and GitHub answered and ended with the work unfinished` : "its session id was not in its log, so it could not be resumed"}, so a fresh lane carries it on from its worktree, branch, pull request and logs (${logs.join(", ")}).` });
  const fresh = { engine: last.engine, log: `${base}.fresh.log`, err: `${base}.fresh.err` };
  const brief = reconnectBrief(logs, original);
  await writeFile(`${base}.fresh-brief.md`, brief);
  dated(`handing the lane to a fresh ${fresh.engine} session, log ${fresh.log}`);
  lane.last = fresh;
  lane.started = now();
  await launchEngine(lane, fresh.engine, brief, { files: fresh });
  if (lane.result.interrupted) return signaled(lane);
  if (lane.result.oom) return outOfMemory(lane, [...logs, fresh.log]);
  return undefined;
}

async function reconnect(lane) {
  const session = await sessionOf(lane.last.log);
  const base = lane.last.log.replace(/\.log$/, "");
  const logs = [lane.last.log];
  let why = lostWhy(lane.result);
  for (let n = 1; ; n++) {
    const step = await holdAndResume(lane, { n, base, session, logs, why });
    if (step.exit !== undefined) return step.exit;
    if (!step.why) break;
    why = step.why;
  }
  return freshLane(lane, { base, logs, session });
}

async function resumeSilent(lane) {
  const { last, original, dated, increment, project, began, failed, storytree, day, before, cwd, git } = lane;
  const session = await sessionOf(last.log);
  const base = last.log.replace(/\.log$/, "");
  const resumed = { log: `${base}.resume.log`, err: `${base}.resume.err` };
  dated(`engine ${last.engine} exit 0 having left no report or push for ${increment}: ${session ? `resuming session ${session}` : "restarting"} once, log ${resumed.log}`);
  await launchEngine(lane, last.engine, session ? CONTINUE : `${CONTINUE}\n\n${original}`, { session, files: resumed, watched: false });
  const { result } = lane;
  if (result.interrupted) return signaled(lane);
  if (result.oom) return outOfMemory(lane, [last.log, resumed.log]);
  if (leftSomething(before, await trace(lane))) return ended(lane, result.code, resumed.log);
  if (result.signaled) await leaveResidue({ increment, session, logs: [last.log, resumed.log], storytree, day, dated });
  else await laneFailed({ increment, project, why: `exit 0 with no report and no push, twice (started, then resumed once; the resume exited ${result.code})`, logs: [last.log, resumed.log],
    lane: session, started: began, failed, storytree, day, dated, cwd, git, recovery: true });
  return 1;
}

async function finishLane(lane) {
  const { env, now, started, dated, result, before, last, increment, project, began, failed, storytree, day, cwd, git } = lane;
  const fastFail = Number(env.FAST_FAIL_S ?? 120);
  if (result.code !== 0 && (now() - started) / 1000 < fastFail) {
    dated(`engine failed within ${fastFail}s: exit 75 so the runner keeps this lane queued`);
    return 75;
  }
  if (before && result.code !== 0 && !result.signaled && !leftSomething(before, await trace(lane))) {
    await laneFailed({ increment, project, why: `exit ${result.code} with no report and no push`, logs: [last.log], lane: await sessionOf(last.log), started: began, failed, storytree, day, dated, cwd, git, recovery: true });
    return result.code;
  }
  return ended(lane, result.code, last.log);
}

export async function runLane({ brief, log, err, addDirs = [], cwd = process.cwd(), home = homedir(), env = process.env,
  commands = { codex: ["codex"], claude: ["claude"] }, now = Date.now, say = console.log, increment, project = "storytree",
  heads = (id) => remoteHeads(id, cwd), git = async (args, folder) => (await run("git", args, { cwd: folder, maxBuffer: 16 * 1024 * 1024 })).stdout,
  failed = (failure, where) => recordLaneFailure(failure, where), exited = (line) => recordLaneExit(line, project),
  storytree = async (args) => (await run(...storytreeCommand(args, process.platform, project, commands.storytree), { cwd, env, maxBuffer: 16 * 1024 * 1024 })).stdout,
  reachable = () => bothAnswer({ cwd, env, project, installed: commands.storytree }), sleep = (ms) => new Promise((done) => setTimeout(done, ms)), offline: limits = {}, reap, holdersEveryMs, onSpawn }) {
  const lane = await beginLane({ brief, log, err, addDirs, cwd, home, env, commands, now, say, increment, project, heads, git, failed, exited, storytree, reachable, sleep, limits, reap, holdersEveryMs, onSpawn });
  await firstAttempt(lane);
  if (lane.result.interrupted) return signaled(lane);
  if (lane.result.oom) return outOfMemory(lane, [lane.last.log]);
  if (await cutOff(lane.result, lane.last)) {
    const out = await reconnect(lane);
    if (out !== undefined) return out;
  }
  if (await nothingLeft(lane)) return resumeSilent(lane);
  return finishLane(lane);
}

async function showStatus({ home, env, now = Date.now, say = console.log }) {
  const settings = laneSettings({ home, env });
  const seconds = now() / 1000;
  const { override, until } = await engineControls(settings.lanesDir, seconds);
  say(`override: ${override || "none (automatic)"}`);
  say(`exhausted marker: ${until === null ? "none" : `until ${iso(until)}`}`);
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

async function enginesRunning() {
  if (process.platform === "win32") return countEngines(processTable((await run(...WINDOWS_PROCESSES, { maxBuffer: 64 * 1024 * 1024 })).stdout));
  return countEngines((await run("ps", ["-eo", "pid=,ppid=,args="], { maxBuffer: 64 * 1024 * 1024 })).stdout);
}

async function reserveCap({ home = homedir(), env = process.env, now = Date.now, say = console.log, count = enginesRunning,
  sleep = (ms) => new Promise((done) => setTimeout(done, ms)) }) {
  const config = poolConfig({ home, env });
  const max = () => readCap({ lanesDir: config.lanesDir, sessions: config.sessions });
  return reserveSlot({ dir: join(config.lanesDir, ENGINE_SLOTS), max, count, sleep, onWait: (running) => say(`${new Date(now()).toISOString().replace(/\.\d{3}Z$/, "Z")} waiting for a slot (${running} engines running) before starting an engine`) });
}

export async function checkoutProject(folder) {
  for (let at = resolve(folder); ; at = dirname(at)) {
    const text = await readFile(join(at, ".storytree", "project.json"), "utf8").catch(() => undefined);
    if (text !== undefined) { try { return JSON.parse(text).project || "storytree"; } catch { return "storytree"; } }
    if (dirname(at) === at) return "storytree";
  }
}

export async function main(args, options = {}) {
  const complain = options.say ?? console.error;
  try {
    if (args[0] === "status" || args.length === 0) { await showStatus(options); return 0; }
    if (args[0] !== "run" || args.length < 4) {
      complain("usage: runner.mjs run <brief-file> <log> <err> [add-dir ...] | status");
      return 2;
    }
    const slot = await reserveCap(options);
    const project = options.project ?? await checkoutProject(options.cwd ?? process.cwd());
    try { return await runLane({ ...options, project, brief: args[1], log: args[2], err: args[3], addDirs: args.slice(4), onSpawn: slot.release }); }
    finally { await slot.release(); }
  } catch (error) {
    complain(`lane runner: ${error.message}; exit 75 so the runner keeps this lane queued`);
    return 75;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
