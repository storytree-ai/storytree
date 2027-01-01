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
const WEEK_VERDICT = /check-week-behind: ((?:did not finish loading|error|memory|never behind|no memory reading): .*)/;
const CAPTURE_FAILED = /Z {3}(packages\/\S+\.mjs: .*)/;
const saidBy = (log, name) => log.split("\n").filter((line) => line.startsWith(`${name}\t`)).join("\n");
const captureFailures = (said) => said.split("\n").map((line) => CAPTURE_FAILED.exec(line)?.[1].trimEnd()).filter(Boolean);
const launchCrashed = (said) => /browserType\.launch\b/.test(said) && /signal=SIGSEGV/.test(said);
export const NIGHTLIES = [
  {
    key: "nightly",
    workflow: "macos-nightly.yml",
    name: "macOS nightly",
    session: "macOS nightly",
    flag: "--nightly",
    arc: NIGHTLY_ARC,
    stakes: "Main is red on macOS, which no pull request tests, and the stable pin cannot move past the last green nightly until it is green again.",
    heading: "main is red on macOS",
    unseen: "macOS runs on no pull request,\nso nothing else will see it.",
    job: "make main green on macOS",
    prove: "Pull requests run no macOS job, so prove the fix on macOS before it",
  },
  {
    key: "week-behind",
    workflow: "week-behind-nightly.yml",
    name: "week-behind nightly",
    session: "week-behind",
    flag: "--nightly week-behind",
    arc: "arc_c1d6a5bcc2ae",
    stakes: "Someone who opens the desktop app a week behind a large project may not get it loaded, or meets an error or heavy memory use, and no pull request checks for this.",
    heading: "main is red on the week-behind check",
    unseen: "no pull request runs this check,\nso nothing else will see it.",
    about: "The check: once a night, on Linux, apps/desktop/check-week-behind.mjs opens the real app about a week behind a large project, and fails when it does not finish loading, shows an error or uses too much memory.",
    job: "get the week-behind check passing on main",
    prove: "Pull requests do not run this check, so reproduce the failure and prove the fix before it",
    rules: [
      "The failed run's artifact holds the screenshot, the app's log and the memory readings (`gh run download <the failing run's id>`).",
      "Never raise the memory limit (PEAK_LIMIT_MB in apps/desktop/week-behind.mjs), nor cut the seeded sizes, without new readings from GitHub's runner written down with their source.",
      "A question to the owner gives the reason it does not pass, or the options he must choose between.",
    ],
    verdicts: (log) => log.split("\n").map((line) => WEEK_VERDICT.exec(line)?.[1].trimEnd()).filter(Boolean),
  },
  {
    key: "captures",
    workflow: "captures-nightly.yml",
    name: "captures nightly",
    session: "captures",
    flag: "--nightly captures",
    arc: "arc_505293b9310c",
    limitMs: 30 * 3600_000,
    stakes: "A capture or build script that a change broke stays broken until someone needs its picture, and no pull request runs them.",
    heading: "main is red on the captures nightly",
    unseen: "no pull request runs the captures,\nso nothing else will see it.",
    about: "The run: once a night, on Linux, `pnpm captures:run` runs every capture and build script under packages/*/testing headless in Chrome, in six shards, and names each run that fails with its first error.",
    job: "get every capture run passing on main",
    otherwise: "a new arc of its own when none does",
    proof: `The workflow always checks out main, so starting it
  on your branch proves nothing about that branch. Prove the fix before it lands by running the named captures' steps from
  packages/repo-checks/src/capture-runs/capture-runs.json on your branch, each as \`node --import tsx <script> <arguments>\`, where no storytree can be reached,
  with STORYTREE_HOME set to a new empty folder (an empty value counts as unset and reads the real library).`,
    rules: [
      "Fix every red shard and capture, not only the first.",
      "Never drop a capture from that list to get to green without asking the owner.",
      "A question to the owner gives the reason the run does not pass, or the options he must choose between.",
    ],
    crashed: (said) => {
      const failed = captureFailures(said);
      return failed.length > 0 && failed.every(launchCrashed);
    },
    verdicts: (log, jobs) => jobs.filter((job) => RED.has(job.conclusion)).flatMap((job) => {
      const failed = captureFailures(saidBy(log, job.name));
      return failed.length ? failed.map((line) => `${job.name}: ${line}`)
        : [`${job.name}: ended ${job.conclusion}${job.failed ? ` at step "${job.failed}"` : ""}`];
    }),
  },
];

const RED = new Set(["failure", "cancelled", "timed_out", "startup_failure"]);
const MAIN_RED = new Set(["failure", "timed_out", "startup_failure"]);

export const attempted = (jobs) => jobs.some((job) => !/^source\b/.test(job.name) && job.steps > 0);

export const failedJob = (jobs) => jobs.find((job) => job.steps > 0 && RED.has(job.conclusion))?.name;

export const isSecurityCheck = (name) => typeof name === "string" && (name.startsWith("CodeQL") || name.startsWith("Analyze (") || name === "secret-check");

export const securityJobs = (jobs) => jobs.filter((job) => job.steps > 0 && RED.has(job.conclusion) && isSecurityCheck(job.name)).map((job) => job.name);

export const RUNNER_ATTEMPTS = 4;
export const FOLLOWERS = new Set(["verify", "automerge"]);

export function runnerFault(jobs, log = "", crashed = launchCrashed) {
  const red = jobs.filter((job) => RED.has(job.conclusion) && !FOLLOWERS.has(job.name));
  if (!red.length) return null;
  const why = [];
  const unrun = (job) => job.conclusion === "cancelled" && !job.steps && !job.runner;
  const noRunner = red.some(unrun);
  for (const job of red) {
    const said = saidBy(log, job.name);
    if (unrun(job)) why.push(`${job.name}: no runner took it`);
    else if (crashed(said)) why.push(`${job.name}: the browser crashed at launch`);
    else if (noRunner && /Artifact not found for name:/.test(said)) why.push(`${job.name}: its artifact was never uploaded`);
    else return null;
  }
  return why.join("; ");
}

export function macShortage(jobs, log = "") {
  if (!runnerFault(jobs, log)) return false;
  const red = jobs.filter((job) => RED.has(job.conclusion) && !FOLLOWERS.has(job.name));
  const unrun = (job) => job.conclusion === "cancelled" && !job.steps && !job.runner;
  return red.some(unrun) && red.every((job) => /\bmac/i.test(job.name) && (unrun(job) || /Artifact not found for name:/.test(saidBy(log, job.name))));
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

const named = (run) => ({ id: run.id, url: run.url, job: run.job, ...(run.security?.length ? { security: run.security } : {}), ...(run.failed !== undefined ? { failed: run.failed } : {}), ...(run.attempt > 1 ? { attempt: run.attempt, repo: run.repo } : {}) });

export function judgeReleases({ release, attempts, main, now, limitMs = RELEASE_LIMIT_MS }) {
  const published = (run) => run.sha === release.sha;
  const since = attempts.filter((run) => Date.parse(run.created) > Date.parse(release.at) || published(run));
  const done = since.filter((run) => run.status === "completed");
  const head = main[0];
  const released = main.find((run) => run.sha === release.sha)?.created ?? release.at;
  const waiting = main.filter((run) => run.conclusion === "success" && Date.parse(run.created) > Date.parse(released)).at(-1);
  const reruns = [];
  const top = since[0];
  const raised = (why, run) => ({ why, run: named(run), since: run.created });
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
    return { reruns, alarm: raised(`main's CI is still red on ${head.sha.slice(0, 8)} after its rerun`, head) };
  }
  if (held) return { reruns, alarm: null };
  const stopped = (alarm) => top?.shortage && top.status === "completed" && published(top) && !(waiting && now - Date.parse(waiting.updated) > limitMs)
    ? { reruns, alarm: null, shortage: top.fault } : { reruns, alarm };
  if (since.length >= 2 && since.slice(0, 2).every((run) => run.status === "completed" && RED.has(run.conclusion))) {
    return stopped(raised("the last two release attempts both ended failed or cancelled", since[0]));
  }
  if (since[0] && published(since[0]) && since[0].status === "completed" && RED.has(since[0].conclusion)) {
    return stopped(raised(`${release.tag} published without one platform's new build, and its rerun ended ${since[0].conclusion} too`, since[0]));
  }
  if (waiting && now - Date.parse(waiting.updated) > limitMs) {
    const red = done.find((run) => RED.has(run.conclusion));
    return { reruns, alarm: raised(`${waiting.sha.slice(0, 8)} has been green on main since ${waiting.updated} and is in no published release`, red ?? waiting) };
  }
  return { reruns, alarm: null };
}

export function judgeNightly(runs, { now, nightly = NIGHTLIES[0], limitMs = nightly.limitMs ?? NIGHTLY_LIMIT_MS } = {}) {
  const head = runs[0];
  const start = now === undefined || (head && now - Date.parse(head.created) <= limitMs) ? {}
    : { start: { why: head ? `main's newest ${nightly.name}, run ${head.id}, began ${minute(head.created)}, over ${limitMs / 3600_000} hours ago`
      : `there is no ${nightly.name} run on main` } };
  if (head?.status !== "completed" || !MAIN_RED.has(head.conclusion)) return { reruns: [], alarm: null, green: head?.status === "completed" && head.conclusion === "success", ...start };
  const said = `the ${nightly.name} run ${head.id} on main's ${head.sha.slice(0, 8)} ended ${head.conclusion}`;
  if (head.fault && head.attempt < RUNNER_ATTEMPTS) return { reruns: [{ what: "main", run: head, why: `${said} on the runner (${head.fault})` }], alarm: null, green: false, ...start };
  return { reruns: [], alarm: { why: said, run: named(head), since: head.created }, green: false, ...start };
}

export function nightlyOnGitHub({ exec, repo, home }) {
  return {
    startNightly: (nightly = NIGHTLIES[0]) => exec("gh", ["workflow", "run", nightly.workflow, "--ref", "main", "-R", home], { cwd: repo }),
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
export const nightlyName = (at, nightly = NIGHTLIES[0]) => `${nightly.session} red, ${minute(at)}`;
const verdictsSaid = (failed) => {
  if (failed === undefined) return "";
  if (failed === null) return "The failing run's log could not be read, so which check failed is not known.";
  return failed.length ? `The check's verdict lines:\n${failed.map((line) => `- ${line}`).join("\n")}` : "The run ended before the check gave a verdict.";
};

const earlierAttempts = ({ id, attempt, repo }) => attempt ? ` The log command reads only the latest attempt, number ${attempt}. For ${attempt === 2 ? "attempt 1" : `attempts 1 to ${attempt - 1}`}, \`gh api repos/${repo}/actions/runs/${id}/attempts/<n>/jobs\` lists an attempt's jobs and shows whether it ran a step, and \`gh api repos/${repo}/actions/jobs/<job>/logs\` prints a job's log.` : "";

function fixBrief({ release, alarm, tail, n, limit, name, findings }) {
  return `# Release fix session ${n} of ${limit}: releases are stopped

The pool's watcher started you: no release has published since ${release.tag} (${release.at}), and ${alarm.why}.
The failing run: ${alarm.run.url}${alarm.run.job ? `, job "${alarm.run.job}"` : ""}. Any failed release attempt and main's red CI run were
already rerun once; a release attempt only the runner failed was rerun on a growing schedule up to the release limit.${tail ? `\nThe log's last lines:\n\n\`\`\`\n${tail}\n\`\`\`` : ""}

Your job is to get releases moving and nothing else. Work from {checkout} and follow its AGENTS.md as the session-orchestrator.
- First name your row: \`pnpm storytree session name "${name}"\`.
- Read the failing log (\`gh run view ${alarm.run.id} --log-failed\`) and the arc ${RELEASE_ARC} (\`pnpm storytree arc show ${RELEASE_ARC}\`).${earlierAttempts(alarm.run)}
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

function nightlyBrief({ nightly, alarm, tail, n, limit, name, findings }) {
  const said = verdictsSaid(alarm.run.failed);
  return `# Nightly fix session ${n} of ${limit}: ${nightly.heading}

The pool's watcher started you: ${alarm.why}. A red nightly is a red on main (ADR-1303 D2), and ${nightly.unseen} The failing run: ${alarm.run.url}${alarm.run.job ? `, job "${alarm.run.job}"` : ""}. It was rerun only if the runner alone failed it.${tail ? `\nThe log's last lines:\n\n\`\`\`\n${tail}\n\`\`\`` : ""}
${said ? `\n${said}\n` : ""}${nightly.about ? `\n${nightly.about}\n` : ""}
Your job is to ${nightly.job} and nothing else. Work from {checkout} and follow its AGENTS.md as the session-orchestrator.
- First name your row: \`pnpm storytree session name "${name}"\`.
- Read the failing log (\`gh run view ${alarm.run.id} --log-failed\`) and the arc ${nightly.arc} (\`pnpm storytree arc show ${nightly.arc}\`).${earlierAttempts(alarm.run)}
- A fix in the code: queue an increment for it on the arc that owns what failed (${nightly.otherwise ?? `${nightly.arc} when none does`}), make its workspace
  (it claims it), build it to a green \`pnpm gate\` in the foreground, open a NON-DRAFT pull request and hand it over:
  \`node {runner}/watch.mjs hand <pr> <increment>\`. Then record it, so no second session starts while it lands:
  \`node {runner}/watch.mjs release-fix --pr <pr> ${nightly.flag}\`. ${nightly.proof ?? `${nightly.prove}
  lands: \`gh workflow run ${nightly.workflow} --ref <your branch>\`, and watch that run in the foreground.`} Never force-push, squash or \`gh pr merge\`.
${(nightly.rules ?? []).map((rule) => `- ${rule}\n`).join("")}- A stop no session can move: raise the question on ${nightly.arc} (\`pnpm storytree question new --arc ${nightly.arc} …\`), written so
  he can answer it cold, and record it: \`node {runner}/watch.mjs release-fix --question <question> ${nightly.flag}\`. The alarm stays quiet until it is settled.
- If a claim you need is refused, leave the branch alone and hand back with
  \`node {runner}/watch.mjs release-fix --refused --capability <capability> --holder <session> ${nightly.flag}\`, naming the refusal's capability and holder, then close out and end.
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
  const read = await readReleases();
  const { release, reruns, alarm, shortage } = read;
  let state = await settleStart({ dir, state: await load(dir), file: "release", startedAs, dated });
  if (state && state.stop !== release.tag) {
    await rm(statePath(dir), { force: true });
    dated(`${release.tag} published: the stop after ${state.stop} ended`);
    state = null;
  }
  const nights = [];
  for (const nightly of NIGHTLIES) {
    const judged = read[nightly.key];
    let night = await settleStart({ dir, state: await load(dir, nightly.key), file: nightly.key, startedAs, dated });
    if (night && judged?.green) {
      await rm(statePath(dir, nightly.key), { force: true });
      dated(`the ${nightly.name} is green again: the stop since ${night.since} ended`);
      night = null;
    }
    nights.push({ nightly, judged, night, started: false });
  }
  for (const { what, run, why } of [...reruns, ...nights.flatMap(({ judged }) => judged?.reruns ?? [])]) {
    try { await rerun(run); dated(`${why}: rerun once`); }
    catch (error) { dated(`${why}: the rerun was refused (${error.message.split("\n")[0]})`); continue; }
    try { await storytree?.(["workspace", "rerun", String(run.id), "--repo", run.repo, "--attempt", String(run.attempt + 1), "--what", what]); }
    catch (error) { dated(`recording the rerun of ${run.id} failed (${error.message.split("\n")[0]})`); }
  }
  for (const one of nights) {
    const start = one.judged?.start;
    if (!start || !startNightly) continue;
    try { await startNightly(one.nightly); one.started = true; dated(`${start.why}: started one on main`); }
    catch (error) { dated(`${start.why}: starting one was refused (${error.message.split("\n")[0]})`); }
  }
  if (shortage && !alarm) dated(`releases are stopped by GitHub's Mac runner shortage, the owner's call (question_0428a44ba8e1): ${shortage}`);
  const stop = { dir, tail, alive, room, questionOpen, raise, raised, startFix, mergedAt, limit, storytree, folders, now, dated };
  if (alarm) {
    const since = (state ??= { stop: release.tag, since: release.at, fixes: [], fixing: null, pr: null, question: null }).since;
    await answerStop({ ...stop, state, alarm, file: "release", arc: RELEASE_ARC, name: stopName(since), subject: "Releases stopped",
      brief: (fix) => fixBrief({ release, alarm, ...fix }),
      owner: {
        title: `${stopName(since)}, and ${limit} fix sessions could not move it`,
        stakes: "Every platform's development builds stay where they are, and no urgent fix can reach a stable install, until a release publishes again.",
        statement: `No release has published since ${release.tag} (${release.at}): ${alarm.why}. The failing run: ${alarm.run.url}${alarm.run.job ? ` (${alarm.run.job})` : ""}. What should move it?`,
      } });
  }
  for (const { nightly, judged, night: held, started } of nights) {
    if (!judged?.alarm) continue;
    const { why, run } = judged.alarm;
    const night = held ?? { stop: nightly.key, since: judged.alarm.since, fixes: [], fixing: null, pr: null, question: null };
    const since = night.since;
    const said = verdictsSaid(run.failed);
    await answerStop({ ...stop, startNightly: () => startNightly(nightly), started, state: night, alarm: judged.alarm, file: nightly.key, arc: nightly.arc,
      name: nightlyName(since, nightly), subject: `Main's ${nightly.name} red`,
      brief: (fix) => nightlyBrief({ nightly, alarm: judged.alarm, ...fix }),
      owner: {
        title: `${nightly.name} red, ${minute(since)}, and ${limit} fix sessions could not move it`,
        stakes: nightly.stakes,
        statement: `${why}, red since ${since}. The failing run: ${run.url}${run.job ? ` (${run.job})` : ""}.${said ? `\n${said}\n` : " "}What should move it?`,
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
  dated(`${file === "release" ? "" : `${file} `}fix session ${n} ${found ? "had started before the watcher stopped, and is counted" : "never started before the watcher stopped"}`);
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

async function awaitsProof({ dir, state, alarm, file, mergedAt, startNightly, started, now, dated }) {
  let merged;
  try { merged = await mergedAt(state.pr); }
  catch (error) { dated(`${file}: asking GitHub whether #${state.pr} merged failed (${error.message.split("\n")[0]})`); return true; }
  const release = file === "release";
  if (!merged || Date.parse(alarm.since) >= Date.parse(merged) || (release && now() - Date.parse(merged) > RELEASE_LIMIT_MS)) return false;
  if (state.proving === state.pr) return true;
  const said = `${file}: #${state.pr} merged after the red run began`;
  if (release) dated(`#${state.pr} merged after the alarm's run was created: waiting for a run from after the merge`);
  else if (!started) {
    try { await startNightly(); dated(`${said}: started one on main`); }
    catch (error) { dated(`${said}: starting one on main was refused (${error.message.split("\n")[0]})`); return true; }
  }
  state.proving = state.pr;
  await save(dir, state, file);
  return true;
}

async function answerStop({ dir, state, alarm, file, arc, name, subject, brief, owner, tail, alive, room, questionOpen, raise, raised, startFix, mergedAt, startNightly, started, limit, storytree, folders, now, dated }) {
  if (state.fixing && await alive(state.fixing.pid)) return;
  if (state.fixing) { state.fixing = null; await save(dir, state, file); }
  if (state.pr && existsSync(join(dir, `${state.pr}.json`))) return;
  if (state.pr && await awaitsProof({ dir, state, alarm, file, mergedAt, startNightly, started, now, dated })) return;
  if (state.pr) { state.pr = null; await save(dir, state, file); }
  if (state.asking) {
    const { title, since } = state.asking;
    const found = state.question ?? await raised({ arc, title, since });
    if (found) state.question = found;
    delete state.asking;
    await save(dir, state, file);
    dated(`${file === "release" ? "" : `${file}: `}${found ? `${found} had been raised before the watcher stopped, and is adopted` : `"${title}" was never raised before the watcher stopped`}`);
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
      title: `${subject} on a failed security check (${checks})`,
      stakes: "No release publishes until it passes, and the watcher starts no fix session for it, since a fix session's commits and pull request are public.",
      statement: `Run ${alarm.run.id} failed the security check ${checks}. What should be done about it?`,
      context: `The pool's watcher reads ${checks} as a security check (4.41): it puts no log or alert text anywhere and asks you instead. Read the run on GitHub, signed in.`,
      options: "A. Fix it yourself, privately. B. Judge it a false alarm and dismiss it on GitHub.",
    });
    dated(`run ${alarm.run.id} failed the security check ${checks}: asked the owner in ${state.question}, with no fix session`);
    return;
  }
  const last = state.fixes.at(-1);
  if (last?.refused && last.capability) {
    const board = await storytree?.(["noticeboard"]) ?? "";
    if (board.split("\n").some((line) => line.trimStart().startsWith(`- capability ${last.capability} `))) return;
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

export async function releaseFixCommand(args, b, out) {
  const flag = (name) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
  const after = flag("--nightly");
  const nightly = after && !after.startsWith("--") ? after : NIGHTLIES[0].key;
  const stop = args.includes("--nightly") ? nightly : "release";
  if (!NIGHTLIES.some((one) => one.key === nightly)) {
    out(`--nightly takes ${NIGHTLIES.map((one) => one.key).join(" or ")}, or no name for the macOS one, not "${nightly}"`);
    return 2;
  }
  if (args.includes("--refused")) {
    const recorded = await recordFix({ dir: b.dir, stop, refused: true, capability: flag("--capability"), holder: flag("--holder"), now: b.now });
    out(recorded ? `Recorded the claim refusal on the ${stop} stop: it does not count against the fix limit.`
      : `No ${stop} stop is recorded: nothing to attach the refusal to.`);
    return recorded ? 0 : 1;
  }
  if (/^--(pr|question)$/.test(args[1] ?? "") && args[2]) {
    const recorded = await recordFix({ dir: b.dir, stop, ...(args[1] === "--pr" ? { pr: Number(args[2]) } : { question: args[2] }) });
    out(recorded ? `Recorded ${args[2]} on the ${stop} stop: the watcher starts no other fix session while it is open.`
      : `No ${stop} stop is recorded: nothing to attach it to.`);
    return recorded ? 0 : 1;
  }
  return undefined;
}
