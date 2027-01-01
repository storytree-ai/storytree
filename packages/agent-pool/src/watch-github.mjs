import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { attempted, failedJob, FOLLOWERS, isSecurityCheck, judgeReleases, RUNNER_ATTEMPTS, runnerFault, runnerReruns, securityJobs } from "./release-watch.mjs";
import { unreplaced } from "./replaced-runs.mjs";

export const run = promisify(execFile);
const RED = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);
const SUPERSEDED = /^Canceling since a higher priority waiting request for .+ exists/;
const EJECTED = new Set(["FAILED_CHECKS", "BRANCH_PROTECTION_FAILURE"]);

export function readPull(pull, { since, now, graceMs, home = HOME }) {
  const head = pull.headRefOid;
  if (!ownPull(pull, home)) return { state: "foreign", head };
  if (pull.state === "MERGED") return { state: "merged", head };
  if (pull.state === "CLOSED") return { state: "closed", head };
  const checks = unreplaced(pull.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts);
  const runOf = (check) => /\/actions\/runs\/(\d+)\//.exec(check.detailsUrl ?? "")?.[1];
  const superseded = new Set(checks.filter((check) => check.annotations?.nodes?.some((one) => SUPERSEDED.test(one?.message ?? ""))).map(runOf).filter(Boolean));
  const broke = new Set(checks.filter((check) => RED.has(check.conclusion) && check.conclusion !== "CANCELLED" && !FOLLOWERS.has(check.name)).map(runOf));
  const excused = (check) => superseded.has(runOf(check)) && (check.conclusion === "CANCELLED" || (FOLLOWERS.has(check.name) && !broke.has(runOf(check))));
  const failed = checks.filter((check) => RED.has(check.conclusion ?? check.state) && !excused(check));
  const why = failed.map((check) => `${check.name ?? check.context} failed`).join("; ");
  const logs = failed.map((check) => check.detailsUrl ?? check.targetUrl).filter(Boolean);
  const names = failed.map((check) => check.name ?? check.context).filter(Boolean);
  const runsOf = (checks) => {
    const ids = checks.map(runOf);
    return ids.length && ids.every(Boolean) ? { runs: [...new Set(ids.map(Number))] } : {};
  };
  const security = names.filter(isSecurityCheck);
  if (security.length) {
    const scans = failed.filter((check) => isSecurityCheck(check.name ?? check.context));
    const failedAt = scans.map((check) => check.completedAt).filter(Boolean).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1);
    return { state: "red", head, why: `${security.join(", ")} failed`, logs: [], checks: security, security,
      ...(failedAt ? { failedAt } : {}), ...runsOf(scans) };
  }
  if (pull.mergeable === "CONFLICTING") {
    return { state: "red", head, why: `it conflicts with main: merge origin/main and resolve the conflicts${why ? `; also ${why}` : ""}`, logs,
      checks: names, conflict: true, branch: pull.headRefName };
  }
  if (failed.length) return { state: "red", head, why, logs, checks: names, ...runsOf(failed) };
  const removals = pull.timelineItems?.nodes ?? [];
  const removal = removals.at(-1);
  const removedAt = Date.parse(removal?.createdAt);
  const finished = checks.every((check) => check.__typename === "StatusContext" ? check.state !== "PENDING" && check.state !== "EXPECTED" : check.status === "COMPLETED");
  const held = pull.isDraft || pull.labels?.nodes?.some((label) => label.name === "hold");
  if (!pull.mergeQueueEntry && EJECTED.has(removal?.reason?.toUpperCase()) && removedAt > Date.parse(since) && now - removedAt > graceMs) {
    const verify = checks.filter((check) => check.name === "verify" && check.completedAt).sort((a, b) => Date.parse(a.completedAt) - Date.parse(b.completedAt)).at(-1);
    const again = removals.slice(0, -1).some((one) => one.reason?.toUpperCase() === "FAILED_CHECKS" && Date.parse(one.createdAt) > Date.parse(verify?.completedAt));
    const rerunning = checks.some((check) => check.name === "verify" && check.status !== "COMPLETED");
    const mayPutBack = removal.reason.toUpperCase() === "FAILED_CHECKS" && !held && (rerunning || (verify?.conclusion === "SUCCESS" && !again)) && pull.id;
    if (mayPutBack && (!finished || pull.mergeable === "UNKNOWN")) return { state: "pending", head };
    return { state: "red", head, why: `the merge queue removed it (${removal.reason}) and did not take it back`, logs: [], checks: [], removedAt: removal.createdAt,
      ...(mayPutBack && pull.mergeable === "MERGEABLE" ? { requeue: pull.id } : {}) };
  }
  const verified = checks.some((check) => check.name === "verify" && check.conclusion === "SUCCESS");
  if (!pull.mergeQueueEntry && !held && finished && verified && pull.mergeable !== "UNKNOWN" && !(now - removedAt <= graceMs) && pull.id) {
    return { state: "pending", head, stranded: pull.id };
  }
  return { state: "pending", head };
}

export const SETUP_ATTEMPTS = 3;
const SETUP_STEP = /^(Set up job|Initialize CodeQL|Checkout|Run actions\/checkout|CodeQL analysed|Read the alerts)/i;
const isCodeScan = (name) => isSecurityCheck(name) && name !== "secret-check";

export function scanSetup(pull, runs, alerts) {
  if (!pull.security?.every(isCodeScan) || !runs.length || alerts > 0) return pull;
  const jobs = runs.flatMap((one) => one.jobs.filter((job) => job.steps > 0 && job.conclusion === "failure" && isCodeScan(job.name)));
  const steps = [...new Set(jobs.map((job) => job.failed))];
  const why = alerts === 0 ? "no open alert on its merge ref"
    : jobs.length && steps.every((step) => SETUP_STEP.test(step ?? "")) ? `it failed at ${steps.join(", ")}` : undefined;
  if (!why) return pull;
  if (runs.some((one) => one.status !== "completed")) return { state: "pending", head: pull.head };
  const said = `${pull.checks.join(", ")} failed before analysing (${why})`;
  const { security, ...plain } = pull;
  if (runs.every((one) => one.attempt < SETUP_ATTEMPTS)) return { ...plain, why: said, runner: { runs, why: said } };
  return { ...plain, why: `${said} on ${SETUP_ATTEMPTS} attempts: an infrastructure red`,
    logs: runs.map((one) => `https://github.com/${one.repo}/actions/runs/${one.id}`) };
}

export async function readScan(pull, pr, { json, jobs, api = REPO, home = HOME }) {
  if (!pull.runs || !pull.security.every(isCodeScan)) return pull;
  const runs = [];
  for (const id of pull.runs) {
    const one = await json(`${api}/actions/runs/${id}`);
    runs.push({ id, attempt: one.run_attempt, status: one.status, repo: one.repository?.full_name ?? home, jobs: await jobs(one) });
  }
  const alerts = await json(`${api}/code-scanning/alerts?ref=refs/pull/${pr}/merge&state=open&per_page=1`).then((open) => open.length, () => undefined);
  return scanSetup(pull, runs, alerts);
}

export const HOME = "storytree-ai/storytree";

export const ownPull = (pull, home = HOME) => pull?.isCrossRepository === false && pull.headRepository?.nameWithOwner === home;

const QUERY = `query($owner: String!, $name: String!, $pr: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $pr) {
  id state isDraft headRefOid headRefName isCrossRepository headRepository { nameWithOwner } mergeable mergeQueueEntry { state } labels(first: 100) { nodes { name } }
  commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { pageInfo { hasNextPage } nodes {
    __typename ... on CheckRun { name status conclusion completedAt detailsUrl checkSuite { workflowRun { event runNumber workflow { id } } } annotations(first: 5) { nodes { message } } } ... on StatusContext { context state targetUrl } } } } } } }
  timelineItems(itemTypes: [REMOVED_FROM_MERGE_QUEUE_EVENT], last: 20) { nodes { ... on RemovedFromMergeQueueEvent { createdAt reason
    beforeCommit { oid parents(first: 2) { nodes { oid } } } } } }
} } }`;

export const queueRemovals = (pull, seen = new Set()) => (pull?.timelineItems?.nodes ?? [])
  .filter((removal) => removal?.reason?.toUpperCase() === "FAILED_CHECKS" && removal.createdAt && removal.beforeCommit?.oid && !seen.has(removal.createdAt))
  .map((removal) => ({ at: removal.createdAt, commit: removal.beforeCommit.oid, parents: (removal.beforeCommit.parents?.nodes ?? []).map((one) => one.oid) }));

export function queueOutcome(red, { merged, head, reached }) {
  if (reached === false) return "ahead";
  if (!merged || reached !== true || !red.parents?.[1]) return "unknown";
  return red.parents[1] === head ? "flake" : "real";
}

export function failedOnQueue(checkRuns) {
  const failed = checkRuns.filter((check) => RED.has(check.conclusion?.toUpperCase()));
  return { checks: [...new Set(failed.map((check) => check.name))],
    runs: [...new Set(failed.map((check) => /\/actions\/runs\/(\d+)\//.exec(check.details_url ?? "")?.[1]).filter(Boolean).map(Number))] };
}

export function onMain(status) {
  if (status === "behind" || status === "identical") return true;
  if (status === "diverged" || status === "ahead") return false;
  throw new Error(`GitHub's compare with main read ${status || "nothing"}`);
}

async function queueFailures(repo, commit, home = HOME, gh = ghRun) {
  const api = `repos/${home}`;
  const { checks, runs: ids } = failedOnQueue((await ghJson(repo, `${api}/commits/${commit}/check-runs?per_page=100`, gh)).check_runs);
  const runs = [];
  for (const id of ids) {
    const one = await ghJson(repo, `${api}/actions/runs/${id}`, gh);
    const jobs = await Promise.all((await jobsOf(repo, one, api, gh)).map(async (job) => ({ ...job, log: redJob(job) ? await jobLog(repo, job.id, api, gh) : "" })));
    runs.push({ id, attempt: one.run_attempt, repo: home, jobs });
  }
  const unscanned = new Set(runs.flatMap((one) => one.jobs).filter((job) => isCodeScan(job.name) && SETUP_STEP.test(job.failed ?? "")).map((job) => job.name));
  return { checks, tests: readFailures(runs, new Set()).tests, security: checks.filter((name) => isSecurityCheck(name) && !unscanned.has(name)) };
}

export async function lookOnGitHub(pr, { repo, since, now = Date.now, graceMs = 10 * 60_000, home = HOME, seen = new Set(), gh = ghRun }) {
  const [owner, name] = home.split("/"), api = `repos/${home}`;
  const { stdout } = await gh(["api", "graphql", "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `pr=${pr}`, "-f", `query=${QUERY}`],
    { cwd: repo, maxBuffer: 16 * 1024 * 1024 });
  const found = JSON.parse(stdout).data.repository.pullRequest;
  const queueReds = [];
  for (const red of queueRemovals(found, seen)) {
    queueReds.push({ ...red, ...await queueFailures(repo, red.commit, home, gh).catch(() => ({ checks: [], tests: [] })) });
  }
  const pull = { ...readPull(found, { since, now: now(), graceMs, home }), ...(queueReds.length ? { queueReds } : {}) };
  if (pull.security) return readScan(pull, pr, { json: (path) => ghJson(repo, path, gh), jobs: (one) => jobsOf(repo, one, api, gh), api, home });
  if (pull.state !== "red" || pull.conflict || !pull.runs) return pull;
  const runs = [];
  for (const id of pull.runs) {
    const one = await ghJson(repo, `${api}/actions/runs/${id}`, gh);
    const jobs = await jobsOf(repo, one, api, gh);
    runs.push({ id, attempt: one.run_attempt, status: one.status, repo: one.repository?.full_name ?? home, jobs,
      log: one.run_attempt < RUNNER_ATTEMPTS ? await failedLog(repo, one, jobs, home, gh) : "" });
  }
  let failures;
  try {
    const reach = reachOf(await filesOf(repo, pr, pull.head, api, gh));
    for (const one of runs) one.jobs = await Promise.all(one.jobs.map(async (job) => ({ ...job, log: redJob(job) ? await jobLog(repo, job.id, api, gh) : "" })));
    failures = readFailures(runs, reach);
  } catch {}
  return { ...pull, runner: runnerReruns(runs), ...(failures ? { failures } : {}) };
}

const redJob = (job) => job.steps > 0 && (job.conclusion === "failure" || job.conclusion === "timed_out") && !FOLLOWERS.has(job.name);

export function reachOf(files) {
  return new Set(files.map((file) => PACKAGE.exec(file.slice(0, file.lastIndexOf("/")))?.[1]).filter(Boolean));
}

const PACKAGE = /^((?:packages|apps|factory\/plugins)\/[^/]+)/;

const KILLED = "killed mid-test: ";
const ENTRY_END = /^(?:$|; killed mid-test: |, \d+ skipped|; [^;]*: its exit was waited on|; timed out at the per-test limit)/;

function listedKilled(row, name) {
  for (let at = row.indexOf(KILLED); at >= 0; at = row.indexOf(KILLED, at + 1)) {
    const named = row.indexOf(" › ", at) + 3;
    if (row.startsWith(name, named) && ENTRY_END.test(row.slice(named + name.length))) return true;
  }
  return false;
}

export function readFailures(runs, reach) {
  const units = new Set(), tests = new Set(), where = {};
  let outside = true;
  for (const job of runs.flatMap((one) => one.jobs).filter(redJob)) {
    const failed = new Set(), killed = new Map(), midTest = new Map(), found = [];
    let heading, raw, listed;
    for (const line of (job.log ?? "").split("\n")) {
      const head = /\s=== (.+?) ===\s*$/.exec(line);
      if (head) [raw, heading] = [head[1], PACKAGE.exec(head[1])?.[1]];
      const repeat = /\brepeat: \d+ new tests?, \d+ times each: (.+)$/.exec(line)?.[1];
      if (repeat) {
        raw = heading = undefined;
        listed = repeat.split("; ").map((entry) => [PACKAGE.exec(entry)?.[1], entry]);
      }
      const unit = /\sFAIL {4}(\S+)/.exec(line)?.[1];
      if (unit) {
        failed.add(unit);
        units.add(unit);
        if (PACKAGE.exec(unit)?.[1] !== unit || reach.has(unit)) outside = false;
        const files = line.split("; ").filter((part) => part.includes(": its last reported test ended"))
          .map((part) => part.slice(0, part.indexOf(": its last reported test ended")).split(" ").pop());
        if (files.length) killed.set(unit, files);
        if (line.includes(KILLED)) midTest.set(unit, line.trimEnd());
      }
      const test = failedTest(line);
      if (test) found.push([test, listed ? listed.find(([, entry]) => entry.endsWith(` › ${test}`))?.[0] : heading, raw, !!listed]);
    }
    if (!failed.size) outside = false;
    const only = failed.size === 1 ? [...failed][0] : undefined;
    for (const [test, placed, file, repeated] of found) {
      const unit = placed ?? (repeated ? undefined : only);
      if ((killed.has(unit) || killed.has(file)) && !/\s/.test(test) && /[\\/]/.test(test)) continue;
      if (listedKilled(midTest.get(unit) ?? "", test)) continue;
      tests.add(test);
      if (unit) where[test] ??= unit;
    }
    for (const [unit, files] of killed) for (const file of files) {
      tests.add(file);
      where[file] ??= unit;
    }
  }
  if (!units.size) outside = false;
  return { outside, units: [...units], tests: [...tests], where, runs: runs.map(({ id, attempt, repo }) => ({ id, attempt, repo })),
    key: runs.map((one) => `${one.id}:${one.attempt}`).join(",") };
}

function failedTest(line) {
  const stamp = /^\d{4}-\d\d-\d\dT[\d:.]+Z /;
  const cells = line.split("\t");
  const printed = stamp.test(cells[2]?.trimStart()) ? cells.slice(2).join("\t") : line;
  const said = printed.trimStart().replace(stamp, "").trimStart();
  if (!said.startsWith("✖ ")) return undefined;
  const rest = said.slice(2).trimEnd();
  const open = rest.lastIndexOf(" (");
  if (open < 1 || !rest.endsWith("ms)") || !/^\d+(?:\.\d+)?$/.test(rest.slice(open + 2, -3))) return undefined;
  return rest.slice(0, open);
}

const filesSeen = new Map();
async function filesOf(repo, pr, head, api = REPO, gh = ghRun) {
  const key = `${api}:${pr}:${head}`;
  if (!filesSeen.has(key)) {
    const { stdout } = await gh(["api", "--paginate", `${api}/pulls/${pr}/files?per_page=100`, "--jq", ".[].filename"], { cwd: repo, maxBuffer: 16 * 1024 * 1024 });
    filesSeen.set(key, stdout.split("\n").filter(Boolean));
  }
  return filesSeen.get(key);
}
const jobLogs = new Map();
const GONE = /\bHTTP 4(?:04|10)\b/;
const goneAsEmpty = (error) => {
  if (GONE.test(`${error?.stderr ?? ""} ${error?.message ?? error}`)) return { stdout: "" };
  throw error;
};
async function jobLog(repo, id, api = REPO, gh = ghRun) {
  if (!jobLogs.has(id)) jobLogs.set(id, (await gh(["api", `${api}/actions/jobs/${id}/logs`], { cwd: repo, maxBuffer: 64 * 1024 * 1024 }).catch(goneAsEmpty)).stdout);
  return jobLogs.get(id);
}

const REPO = "repos/storytree-ai/storytree";
const ghRun = (args, options) => run("gh", args, options);
const ghJson = async (repo, path, gh = ghRun) => JSON.parse((await gh(["api", path], { cwd: repo, maxBuffer: 16 * 1024 * 1024 })).stdout);
export const jobFields = (job) => ({ id: job.id, name: job.name, conclusion: job.conclusion, steps: job.steps?.length ?? 0, runner: job.runner_name ?? "",
  failed: job.steps?.find((step) => step.conclusion === "failure")?.name });
const jobsSeen = new Map();
async function jobsOf(repo, run, api = REPO, gh = ghRun) {
  const key = `${run.id}:${run.run_attempt}`;
  if (jobsSeen.has(key)) return jobsSeen.get(key);
  const jobs = (await ghJson(repo, `${api}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`, gh)).jobs.map(jobFields);
  if (run.status === "completed") jobsSeen.set(key, jobs);
  return jobs;
}
const logsSeen = new Map();
async function failedLog(repo, one, jobs, home = HOME, gh = ghRun) {
  const key = `${one.id}:${one.run_attempt}`;
  if (logsSeen.has(key)) return logsSeen.get(key);
  if (one.status !== "completed" || !jobs.some((job) => job.steps > 0 && job.conclusion === "failure")) return "";
  const log = (await gh(["run", "view", String(one.id), "--log-failed", "-R", home], { cwd: repo, maxBuffer: 64 * 1024 * 1024 }).catch(() => ({ stdout: "" }))).stdout;
  logsSeen.set(key, log);
  return log;
}
export const asRun = (run, jobs) => ({ id: run.id, sha: run.head_sha, created: run.created_at, updated: run.updated_at, status: run.status,
  conclusion: run.conclusion, attempt: run.run_attempt, url: run.html_url, repo: run.repository?.full_name ?? REPO.replace(/^repos\//, ""), job: jobs && failedJob(jobs),
  ...(jobs && securityJobs(jobs).length ? { security: securityJobs(jobs) } : {}) });

export async function releasesOnGitHub({ repo, now = Date.now }) {
  const latest = await ghJson(repo, `${REPO}/releases/latest`);
  const release = { tag: latest.tag_name, sha: latest.target_commitish, at: latest.published_at };
  const attempts = [];
  for (const run of (await ghJson(repo, `${REPO}/actions/workflows/release.yml/runs?per_page=30`)).workflow_runs) {
    if (Date.parse(run.created_at) <= Date.parse(release.at) && run.head_sha !== release.sha) break;
    const jobs = await jobsOf(repo, run);
    if (attempted(jobs)) attempts.push(asRun(run, jobs));
  }
  const main = (await ghJson(repo, `${REPO}/actions/workflows/ci.yml/runs?branch=main&event=push&per_page=30`)).workflow_runs;
  const head = main[0] && main[0].status === "completed" && main[0].conclusion !== "success" ? await jobsOf(repo, main[0]) : undefined;
  const fault = head && main[0].run_attempt < RUNNER_ATTEMPTS ? runnerFault(head, await failedLog(repo, main[0], head)) : null;
  return { release, ...judgeReleases({ release, attempts, main: main.map((run, i) => i === 0 ? { ...asRun(run, head), fault } : asRun(run)), now: now() }) };
}
