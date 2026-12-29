import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { renameIntoPlace } from "@storytree/file-replacement";

import { localBrief } from "./queue.mjs";

export const RELEASE_LIMIT_MS = 2 * 3600_000;
export const RELEASE_GAP_MS = 15 * 60_000;
export const RELEASE_EVERY_MS = 5 * 60_000;
export const RELEASE_ARC = "arc_312aa103bfca";
export const NIGHTLY_ARC = "arc_cc24a908a339";
export const NIGHTLY_LIMIT_MS = 26 * 3600_000;

const RED = new Set(["failure", "cancelled", "timed_out", "startup_failure"]);
const MAIN_RED = new Set(["failure", "timed_out", "startup_failure"]);

export const attempted = (jobs) => jobs.some((job) => !/^source\b/.test(job.name) && job.steps > 0);

export const failedJob = (jobs) => jobs.find((job) => job.steps > 0 && RED.has(job.conclusion))?.name;

export const isSecurityCheck = (name) => typeof name === "string" && (name.startsWith("CodeQL") || name.startsWith("Analyze (") || name === "secret-check");

export const securityJobs = (jobs) => jobs.filter((job) => job.steps > 0 && RED.has(job.conclusion) && isSecurityCheck(job.name)).map((job) => job.name);

export const RUNNER_ATTEMPTS = 4;
export const FOLLOWERS = new Set(["verify", "automerge"]);

export function runnerFault(jobs, log = "") {
  const red = jobs.filter((job) => RED.has(job.conclusion) && !FOLLOWERS.has(job.name));
  if (!red.length) return null;
  const why = [];
  const unrun = (job) => job.conclusion === "cancelled" && !job.steps && !job.runner;
  const noRunner = red.some(unrun);
  for (const job of red) {
    const said = log.split("\n").filter((line) => line.startsWith(`${job.name}\t`)).join("\n");
    if (unrun(job)) why.push(`${job.name}: no runner took it`);
    else if (/browserType\.launch\b/.test(said) && /signal=SIGSEGV/.test(said)) why.push(`${job.name}: the browser crashed at launch`);
    else if (noRunner && /Artifact not found for name:/.test(said)) why.push(`${job.name}: its artifact was never uploaded`);
    else return null;
  }
  return why.join("; ");
}

export function macShortage(jobs, log = "") {
  if (!runnerFault(jobs, log)) return false;
  const red = jobs.filter((job) => RED.has(job.conclusion) && !FOLLOWERS.has(job.name));
  const unrun = (job) => job.conclusion === "cancelled" && !job.steps && !job.runner;
  const said = (job) => log.split("\n").filter((line) => line.startsWith(`${job.name}\t`)).join("\n");
  return red.some(unrun) && red.every((job) => /\bmac/i.test(job.name) && (unrun(job) || /Artifact not found for name:/.test(said(job))));
}

export function runnerReruns(runs) {
  if (!runs.length) return null;
  const why = [];
  for (const run of runs) {
    const fault = run.status === "completed" && run.attempt < RUNNER_ATTEMPTS && runnerFault(run.jobs, run.log);
    if (!fault) return null;
    why.push(fault);
  }
  return { runs, why: why.join("; ") };
}

const named = (run) => ({ id: run.id, url: run.url, job: run.job, ...(run.security?.length ? { security: run.security } : {}) });

export function judgeReleases({ release, attempts, main, now, limitMs = RELEASE_LIMIT_MS }) {
  const published = (run) => run.sha === release.sha;
  const since = attempts.filter((run) => Date.parse(run.created) > Date.parse(release.at) || published(run));
  const done = since.filter((run) => run.status === "completed");
  const head = main[0];
  const released = main.find((run) => run.sha === release.sha)?.created ?? release.at;
  const waiting = main.filter((run) => run.conclusion === "success" && Date.parse(run.created) > Date.parse(released)).at(-1);
  const reruns = [];
  const top = since[0];
  const spent = waiting ? now - Date.parse(waiting.updated) > limitMs : top && now - Date.parse(top.created) > limitMs;
  let held = false;
  if (top?.status === "completed" && RED.has(top.conclusion) && top.attempt === 1) {
    reruns.push({ what: "release", run: top, why: `release run ${top.id} ended ${top.conclusion}` });
  } else if (top?.status === "completed" && RED.has(top.conclusion) && top.fault && !spent) {
    if (now - Date.parse(top.updated) >= RELEASE_GAP_MS * 2 ** (top.attempt - 2)) {
      reruns.push({ what: "release", run: top, why: `release run ${top.id} ended ${top.conclusion} at attempt ${top.attempt} on the runner (${top.fault})` });
    } else held = true;
  }
  if (head?.status === "completed" && MAIN_RED.has(head.conclusion) && (head.attempt === 1 || (head.fault && head.attempt < RUNNER_ATTEMPTS))) {
    reruns.push({ what: "main", run: head, why: `main's CI run ${head.id} on ${head.sha.slice(0, 8)} ended ${head.conclusion}${head.fault ? ` on the runner (${head.fault})` : ""}` });
  }
  const retrying = [since[0], head].some((run) => run && run.attempt > 1 && run.status !== "completed");
  if (reruns.length || retrying) return { reruns, alarm: null };
  if (head?.status === "completed" && MAIN_RED.has(head.conclusion)) {
    return { reruns, alarm: { why: `main's CI is still red on ${head.sha.slice(0, 8)} after its rerun`, run: named(head) } };
  }
  if (held) return { reruns, alarm: null };
  const stopped = (alarm) => top?.shortage && top.status === "completed" && published(top) && !(waiting && now - Date.parse(waiting.updated) > limitMs)
    ? { reruns, alarm: null, shortage: top.fault } : { reruns, alarm };
  if (since.length >= 2 && since.slice(0, 2).every((run) => run.status === "completed" && RED.has(run.conclusion))) {
    return stopped({ why: "the last two release attempts both ended failed or cancelled", run: named(since[0]) });
  }
  if (since[0] && published(since[0]) && since[0].status === "completed" && RED.has(since[0].conclusion)) {
    return stopped({ why: `${release.tag} published without one platform's new build, and its rerun ended ${since[0].conclusion} too`, run: named(since[0]) });
  }
  if (waiting && now - Date.parse(waiting.updated) > limitMs) {
    const red = done.find((run) => RED.has(run.conclusion));
    return { reruns, alarm: { why: `${waiting.sha.slice(0, 8)} has been green on main since ${waiting.updated} and is in no published release`,
      run: named(red ?? waiting) } };
  }
  return { reruns, alarm: null };
}

export function judgeNightly(runs, { now, limitMs = NIGHTLY_LIMIT_MS } = {}) {
  const head = runs[0];
  const start = now === undefined || (head && now - Date.parse(head.created) <= limitMs) ? {}
    : { start: { why: head ? `main's newest macOS nightly, run ${head.id}, began ${minute(head.created)}, over ${limitMs / 3600_000} hours ago`
      : "there is no macOS nightly run on main" } };
  if (head?.status !== "completed" || !MAIN_RED.has(head.conclusion)) return { reruns: [], alarm: null, green: head?.status === "completed" && head.conclusion === "success", ...start };
  const said = `the macOS nightly run ${head.id} on main's ${head.sha.slice(0, 8)} ended ${head.conclusion}`;
  if (head.fault && head.attempt < RUNNER_ATTEMPTS) return { reruns: [{ what: "main", run: head, why: `${said} on the runner (${head.fault})` }], alarm: null, green: false, ...start };
  return { reruns: [], alarm: { why: said, run: named(head), since: head.created }, green: false, ...start };
}

export function nightlyOnGitHub({ exec, repo, home }) {
  return {
    startNightly: () => exec("gh", ["workflow", "run", "macos-nightly.yml", "--ref", "main", "-R", home], { cwd: repo }),
    mergedAt: async (pr) => JSON.parse((await exec("gh", ["api", `repos/${home}/pulls/${pr}`], { cwd: repo })).stdout).merged_at ?? undefined,
  };
}

const statePath = (dir, stop = "release") => join(dir, `${stop}.json`);
export async function writeWhole(path, text) {
  await writeFile(`${path}.tmp`, text);
  await renameIntoPlace(`${path}.tmp`, path);
}
const save = (dir, state, stop) => writeWhole(statePath(dir, stop), `${JSON.stringify(state, null, 2)}\n`);
const load = async (dir, stop) => { try { return JSON.parse(await readFile(statePath(dir, stop), "utf8")); } catch { return null; } };
const minute = (at) => `${new Date(at).toISOString().slice(0, 16).replace("T", " ")}Z`;
export const stopName = (at) => `Releases stopped since ${minute(at)}`;
export const nightlyName = (at) => `macOS nightly red, ${minute(at)}`;

function fixBrief({ release, alarm, tail, n, limit, name, findings }) {
  return `# Release fix session ${n} of ${limit}: releases are stopped

The pool's watcher started you: no release has published since ${release.tag} (${release.at}), and ${alarm.why}.
The failing run: ${alarm.run.url}${alarm.run.job ? `, job "${alarm.run.job}"` : ""}. Any failed release attempt and main's red CI run were
already rerun once; a release attempt only the runner failed was rerun on a growing schedule up to the release limit.${tail ? `\nThe log's last lines:\n\n\`\`\`\n${tail}\n\`\`\`` : ""}

Your job is to get releases moving and nothing else. Work from {checkout} and follow its AGENTS.md as the session-orchestrator.
- First name your row: \`pnpm storytree session name "${name}"\`.
- Read the failing log (\`gh run view ${alarm.run.id} --log-failed\`) and the arc ${RELEASE_ARC} (\`pnpm storytree arc show ${RELEASE_ARC}\`).
- A fix in the code: queue an increment for it on ${RELEASE_ARC}, make its workspace (it claims it), build it to a green \`pnpm gate\`
  in the foreground, open a NON-DRAFT pull request and hand it over: \`node {runner}/watch.mjs hand <pr> <increment>\`.
  Then record it, so no second session starts while it lands: \`node {runner}/watch.mjs release-fix --pr <pr>\`.
  Never force-push, squash or \`gh pr merge\`.
- A stop no session can move (an outside party such as Apple, a secret only the owner sets): raise the question on ${RELEASE_ARC}
  (\`pnpm storytree question new --arc ${RELEASE_ARC} …\`), written so he can answer it cold, and record it:
  \`node {runner}/watch.mjs release-fix --question <question>\`. The alarm stays quiet until it is settled.
- If a claim you need is refused, leave the branch alone and hand back with
  \`node {runner}/watch.mjs release-fix --refused --capability <capability> --holder <session>\`, naming the refusal's capability and holder, then close out and end.
- You exit when you end a turn, so run \`pnpm gate\` in the foreground until its table prints; never end a turn to wait.
- Whatever the outcome, before closing out write \`${findings}\` as JSON with the keys failed (the job, the step, the error or the failing tests), tried, found, left
  (its pull request or branch, or the claim it backed off from, or nothing) and next (what it would do next, and why).
- Then \`pnpm storytree session close-out --safe yes --why "…"\`, and end.
`;
}

function nightlyBrief({ alarm, tail, n, limit, name, findings }) {
  return `# Nightly fix session ${n} of ${limit}: main is red on macOS

The pool's watcher started you: ${alarm.why}. A red nightly is a red on main (ADR-1303 D2), and macOS runs on no pull request,
so nothing else will see it. The failing run: ${alarm.run.url}${alarm.run.job ? `, job "${alarm.run.job}"` : ""}. It was rerun only if the runner alone failed it.${tail ? `\nThe log's last lines:\n\n\`\`\`\n${tail}\n\`\`\`` : ""}

Your job is to make main green on macOS and nothing else. Work from {checkout} and follow its AGENTS.md as the session-orchestrator.
- First name your row: \`pnpm storytree session name "${name}"\`.
- Read the failing log (\`gh run view ${alarm.run.id} --log-failed\`) and the arc ${NIGHTLY_ARC} (\`pnpm storytree arc show ${NIGHTLY_ARC}\`).
- A fix in the code: queue an increment for it on the arc that owns what failed (${NIGHTLY_ARC} when none does), make its workspace
  (it claims it), build it to a green \`pnpm gate\` in the foreground, open a NON-DRAFT pull request and hand it over:
  \`node {runner}/watch.mjs hand <pr> <increment>\`. Then record it, so no second session starts while it lands:
  \`node {runner}/watch.mjs release-fix --pr <pr> --nightly\`. Pull requests run no macOS job, so prove the fix on macOS before it
  lands: \`gh workflow run macos-nightly.yml --ref <your branch>\`, and watch that run in the foreground. Never force-push, squash or \`gh pr merge\`.
- A stop no session can move: raise the question on ${NIGHTLY_ARC} (\`pnpm storytree question new --arc ${NIGHTLY_ARC} …\`), written so
  he can answer it cold, and record it: \`node {runner}/watch.mjs release-fix --question <question> --nightly\`. The alarm stays quiet until it is settled.
- If a claim you need is refused, leave the branch alone and hand back with
  \`node {runner}/watch.mjs release-fix --refused --capability <capability> --holder <session> --nightly\`, naming the refusal's capability and holder, then close out and end.
- You exit when you end a turn, so run \`pnpm gate\` in the foreground until its table prints; never end a turn to wait.
- Whatever the outcome, before closing out write \`${findings}\` as JSON with the keys failed (the job, the step, the error or the failing tests), tried, found, left
  (its pull request or branch, or the claim it backed off from, or nothing) and next (what it would do next, and why).
- Then \`pnpm storytree session close-out --safe yes --why "…"\`, and end.
`;
}

export async function raisedSince(storytree, { arc = RELEASE_ARC, title, since }) {
  const listed = await storytree(["library", "list", "question", "--where", `arc=${arc}`, "--where", `title=${title}`]);
  for (const id of listed.match(/question_\w+/g) ?? []) {
    const created = /^Created: (\S+)/m.exec(await storytree(["library", "read", id]))?.[1];
    if (created && Date.parse(created) >= Date.parse(since)) return id;
  }
  return undefined;
}

export async function watchReleases({ dir, readReleases, rerun, startNightly, tail, alive, room, questionOpen, raise, raised = async () => undefined, startFix, startedAs = async () => undefined, mergedAt = async () => undefined, limit, storytree, folders = {}, now = Date.now, say }) {
  const dated = (message) => say(`${new Date(now()).toISOString().replace(/\.\d{3}Z$/, "Z")} releases: ${message}`);
  const { release, reruns, alarm, shortage, nightly } = await readReleases();
  let state = await settleStart({ dir, state: await load(dir), file: "release", startedAs, dated });
  if (state && state.stop !== release.tag) {
    await rm(statePath(dir), { force: true });
    dated(`${release.tag} published: the stop after ${state.stop} ended`);
    state = null;
  }
  let night = await settleStart({ dir, state: await load(dir, "nightly"), file: "nightly", startedAs, dated });
  if (night && nightly?.green) {
    await rm(statePath(dir, "nightly"), { force: true });
    dated(`the macOS nightly is green again: the stop since ${night.since} ended`);
    night = null;
  }
  for (const { what, run, why } of [...reruns, ...(nightly?.reruns ?? [])]) {
    try { await rerun(run); dated(`${why}: rerun once`); }
    catch (error) { dated(`${why}: the rerun was refused (${error.message.split("\n")[0]})`); continue; }
    try { await storytree?.(["workspace", "rerun", String(run.id), "--repo", run.repo, "--attempt", String(run.attempt + 1), "--what", what]); }
    catch (error) { dated(`recording the rerun of ${run.id} failed (${error.message.split("\n")[0]})`); }
  }
  let started = false;
  if (nightly?.start && startNightly) {
    try { await startNightly(); started = true; dated(`${nightly.start.why}: started one on main`); }
    catch (error) { dated(`${nightly.start.why}: starting one was refused (${error.message.split("\n")[0]})`); }
  }
  if (shortage && !alarm) dated(`releases are stopped by GitHub's Mac runner shortage, the owner's call (question_0428a44ba8e1): ${shortage}`);
  const stop = { dir, tail, alive, room, questionOpen, raise, raised, startFix, limit, storytree, folders, now, dated };
  if (alarm) {
    const since = (state ??= { stop: release.tag, since: release.at, fixes: [], fixing: null, pr: null, question: null }).since;
    await answerStop({ ...stop, state, alarm, file: "release", arc: RELEASE_ARC, name: stopName(since),
      brief: (fix) => fixBrief({ release, alarm, ...fix }),
      owner: {
        title: `${stopName(since)}, and ${limit} fix sessions could not move it`,
        stakes: "Every platform's development builds stay where they are, and no urgent fix can reach a stable install, until a release publishes again.",
        statement: `No release has published since ${release.tag} (${release.at}): ${alarm.why}. The failing run: ${alarm.run.url}${alarm.run.job ? ` (${alarm.run.job})` : ""}. What should move it?`,
      } });
  }
  if (nightly?.alarm) {
    const since = (night ??= { stop: "nightly", since: nightly.alarm.since, fixes: [], fixing: null, pr: null, question: null }).since;
    await answerStop({ ...stop, mergedAt, startNightly, started, state: night, alarm: nightly.alarm, file: "nightly", arc: NIGHTLY_ARC, name: nightlyName(since),
      brief: (fix) => nightlyBrief({ alarm: nightly.alarm, ...fix }),
      owner: {
        title: `${nightlyName(since)}, and ${limit} fix sessions could not move it`,
        stakes: "Main is red on macOS, which no pull request tests, and the stable pin cannot move past the last green nightly until it is green again.",
        statement: `${nightly.alarm.why}, red since ${since}. The failing run: ${nightly.alarm.run.url}${nightly.alarm.run.job ? ` (${nightly.alarm.run.job})` : ""}. What should move it?`,
      } });
  }
}

async function settleStart({ dir, state, file, startedAs, dated }) {
  if (!state?.starting) return state;
  const { stamp, n, entry } = state.starting;
  const found = await startedAs({ name: `release-fix-${stamp}-${n}`, since: entry.at });
  if (found) {
    state.fixing = found.pid ? { pid: found.pid } : null;
    state.fixes.push({ ...entry, ...(found.pid ? { pid: found.pid } : {}), log: found.log });
  }
  delete state.starting;
  await save(dir, state, file);
  dated(`${file === "release" ? "" : "nightly "}fix session ${n} ${found ? "had started before the watcher stopped, and is counted" : "never started before the watcher stopped"}`);
  return state;
}

async function ownerQuestion({ owner, counted, backoffs, alarm, tail }) {
  const left = await Promise.all(counted.map(async (fix) => {
    try { return JSON.parse(await readFile(fix.findings, "utf8")) ?? undefined; } catch { return undefined; }
  }));
  const latest = left.findLast((found) => found?.failed);
  const failed = latest?.failed ?? `${alarm.run.job ? `job "${alarm.run.job}": ` : ""}${await tail(alarm.run).catch(() => "")}`;
  const next = left.findLast((found) => found?.next);
  return {
    ...owner,
    context: [
      `What failed: ${failed}.`,
      ...left.map((found, i) => found ? `Fix session ${i + 1}: tried ${found.tried}; found ${found.found}; left ${found.left}.` : `Fix session ${i + 1} left no findings.`),
      `The pool's watcher reran the failing runs it could and started ${counted.length} fix sessions; their logs: ${counted.map((fix) => fix.log).join(", ")}. It starts no other until this is settled (ADR-1032 D2).`,
      ...(backoffs.length ? [`Back-offs:\n${backoffs.map((fix) => `Capability ${fix.capability}; holder ${fix.holder}; log ${fix.log}.`).join("\n")}`] : []),
    ].join("\n\n"),
    recommendation: next ? `Non-binding, from fix session ${left.lastIndexOf(next) + 1}: ${next.next}` : "None was named by a fix session: it is yours to choose what a next one should try.",
    options: "A. Name what only you can do (a secret, a sign-in, an outside party) and do it. B. Say what a next fix session should try.",
  };
}

async function awaitsProof({ dir, state, alarm, file, mergedAt, startNightly, started, dated }) {
  let merged;
  try { merged = await mergedAt(state.pr); }
  catch (error) { dated(`nightly: asking GitHub whether #${state.pr} merged failed (${error.message.split("\n")[0]})`); return true; }
  if (!merged || Date.parse(alarm.since) >= Date.parse(merged)) return false;
  if (state.proving === state.pr) return true;
  const said = `nightly: #${state.pr} merged after the red run began`;
  if (!started) {
    try { await startNightly(); dated(`${said}: started one on main`); }
    catch (error) { dated(`${said}: starting one on main was refused (${error.message.split("\n")[0]})`); return true; }
  }
  state.proving = state.pr;
  await save(dir, state, file);
  return true;
}

async function answerStop({ dir, state, alarm, file, arc, name, brief, owner, tail, alive, room, questionOpen, raise, raised, startFix, mergedAt, startNightly, started, limit, storytree, folders, now, dated }) {
  if (state.fixing && await alive(state.fixing.pid)) return;
  if (state.fixing) { state.fixing = null; await save(dir, state, file); }
  if (state.pr && existsSync(join(dir, `${state.pr}.json`))) return;
  if (state.pr && mergedAt && await awaitsProof({ dir, state, alarm, file, mergedAt, startNightly, started, dated })) return;
  if (state.pr) { state.pr = null; await save(dir, state, file); }
  if (state.asking) {
    const { title, since } = state.asking;
    const found = state.question ?? await raised({ arc, title, since });
    if (found) state.question = found;
    delete state.asking;
    await save(dir, state, file);
    dated(`${file === "release" ? "" : "nightly: "}${found ? `${found} had been raised before the watcher stopped, and is adopted` : `"${title}" was never raised before the watcher stopped`}`);
  }
  if (state.question) {
    if (await questionOpen(state.question)) return;
    dated(`${state.question} is settled: the alarm may start fix sessions again`);
    Object.assign(state, { question: null, fixes: [] });
    await save(dir, state, file);
  }
  const ask = async (question) => {
    state.asking = { title: question.title, since: new Date(now()).toISOString() };
    await save(dir, state, file);
    state.question = await raise({ arc, ...question });
    delete state.asking;
    await save(dir, state, file);
  };
  if (alarm.run.security?.length) {
    const checks = alarm.run.security.join(", ");
    await ask({
      title: `${file === "release" ? "Releases stopped" : "Main's macOS nightly red"} on a failed security check (${checks})`,
      stakes: "No release publishes until it passes, and the watcher starts no fix session for it, since a fix session's commits and pull request are public.",
      statement: `Run ${alarm.run.id} failed the security check ${checks}. What should be done about it?`,
      context: `The pool's watcher reads ${checks} as a security check (4.41): it puts no log or alert text anywhere and asks you instead. Read the run on GitHub, signed in.`,
      options: "A. Fix it yourself, privately. B. Judge it a false alarm and dismiss it on GitHub.",
    });
    dated(`run ${alarm.run.id} failed the security check ${checks}: asked the owner in ${state.question}, with no fix session`);
    return;
  }
  const last = state.fixes.at(-1);
  if (last?.refused && last.capability && last.holder) {
    const board = await storytree?.(["noticeboard"]) ?? "";
    if (board.split("\n").some((line) => /^\s*- capability /.test(line) && line.includes(` ${last.capability} `) && line.includes(` ${last.holder} `))) return;
  }
  const counted = state.fixes.filter((fix) => !fix.refused);
  const backoffs = state.fixes.filter((fix) => fix.refused);
  if (counted.length >= limit) {
    await ask(await ownerQuestion({ owner, counted, backoffs, alarm, tail }));
    dated(`${alarm.why}; ${limit} fix sessions ran: asked the owner in ${state.question}`);
    return;
  }
  if (!(await room())) return;
  const n = counted.length + 1;
  const stamp = now();
  const findings = join(dir, `${file}-fix-${stamp}-${n}-findings.json`);
  const text = localBrief(brief({ tail: await tail(alarm.run).catch(() => ""), n, limit, name, findings }), folders);
  const entry = { at: new Date(now()).toISOString(), run: alarm.run.id, findings };
  state.starting = { stamp, n, entry };
  await save(dir, state, file);
  const fix = await startFix({ n, stamp, brief: text });
  state.fixing = { pid: fix.pid };
  state.fixes.push({ ...entry, pid: fix.pid, log: fix.log });
  delete state.starting;
  await save(dir, state, file);
  dated(`${alarm.why}: fix session ${n} of ${limit} started, log ${fix.log}`);
}

export async function recordFix({ dir, pr, question, refused = false, capability, holder, stop = "release", now = Date.now }) {
  const state = await load(dir, stop);
  if (!state) return false;
  const last = state.fixes.at(-1);
  if (refused && last) Object.assign(last, { refused: true, refusedAt: new Date(now()).toISOString() }, capability ? { capability } : {}, holder ? { holder } : {});
  await save(dir, { ...state, ...(pr ? { pr } : {}), ...(question ? { question } : {}) }, stop);
  return true;
}
