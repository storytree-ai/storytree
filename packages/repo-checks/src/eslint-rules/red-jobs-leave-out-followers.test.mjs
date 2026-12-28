import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";

const RULE = "storytree/red-jobs-leave-out-followers";
const MESSAGE = "This excuses cancelled or timed-out CI jobs but still counts a job that only reports on the others, so a run whose other jobs were only cancelled reads as red (escape_f4f637f6a978): leave out the jobs FOLLOWERS names (packages/agent-pool/src/release-watch.mjs)";

const code = (...lines) => `${lines.join("\n")}\n`;
const lineOf = (text, needle) => {
  const at = text.split("\n").findIndex((line) => line.includes(needle));
  assert.notEqual(at, -1, `no line holds ${needle}:\n${text}`);
  return at + 1;
};
const inFile = (text, file = "packages/x/src/case.ts") => ({ text, file, calls: [] });
const refused = (text, needle, file) => ({ ...inFile(text, file), calls: [needle] });

const sortRun = (...reds) => code(
  `export function sortRun(run: FailedRun, facts: RunFacts, watcher: WatcherReading): RunSort {`,
  `  const byWorkflow = sortByWorkflow(run);`,
  `  if (byWorkflow !== undefined) return byWorkflow;`,
  ...reds,
  `  if (red.length > 0 && red.every((job) => job.conclusion === "timed_out" || job.conclusion === "cancelled")) {`,
  `    return { kind: "infra", why: "its red jobs only timed out or were cancelled" };`,
  `  }`,
  `  return { kind: "no-test", units: [] };`,
  `}`,
);

const SORT_RUN = sortRun(`  const red = facts.jobs.filter((job) => job.conclusion !== "success" && job.conclusion !== "skipped" && job.conclusion !== null);`);
const SORT_RUN_FIXED = sortRun(`  const red = facts.jobs.filter((job) => !watcher.FOLLOWERS.has(job.name) && job.conclusion !== "success" && job.conclusion !== "skipped" && job.conclusion !== null);`);

const readPull = (...failing) => [
  `export function readPull(pull, { since, now, graceMs, home = HOME }) {`,
  `  const head = pull.headRefOid;`,
  `  const checks = pull.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? [];`,
  `  const runOf = (check) => /\\/actions\\/runs\\/(\\d+)\\//.exec(check.detailsUrl ?? "")?.[1];`,
  `  const superseded = new Set(checks.filter((check) => check.annotations?.nodes?.some((one) => SUPERSEDED.test(one?.message ?? ""))).map(runOf).filter(Boolean));`,
  ...failing,
  `  const why = failed.map((check) => \`\${check.name ?? check.context} failed\`).join("; ");`,
  `  if (failed.length) return { state: "red", head, why };`,
  `  const finished = checks.every((check) => check.__typename === "StatusContext" ? check.state !== "PENDING" && check.state !== "EXPECTED" : check.status === "COMPLETED");`,
  `  const verified = checks.some((check) => check.name === "verify" && check.conclusion === "SUCCESS");`,
  `  return { state: "pending", head, finished, verified };`,
  `}`,
];

const READ_PULL_BEFORE = readPull(`  const failed = checks.filter((check) => RED.has(check.conclusion ?? check.state) && !(check.conclusion === "CANCELLED" && superseded.has(runOf(check))));`);

const READ_PULL = readPull(
  `  const broke = new Set(checks.filter((check) => RED.has(check.conclusion) && check.conclusion !== "CANCELLED" && !FOLLOWERS.has(check.name)).map(runOf));`,
  `  const excused = (check) => superseded.has(runOf(check)) && (check.conclusion === "CANCELLED" || (FOLLOWERS.has(check.name) && !broke.has(runOf(check))));`,
  `  const failed = checks.filter((check) => RED.has(check.conclusion ?? check.state) && !excused(check));`,
);

const RUNNER_FAULT = code(
  `export function runnerFault(jobs, log = "") {`,
  `  const red = jobs.filter((job) => RED.has(job.conclusion) && !FOLLOWERS.has(job.name));`,
  `  const unrun = (job) => job.conclusion === "cancelled" && !job.steps && !job.runner;`,
  `  const noRunner = red.some(unrun);`,
  `  for (const job of red) {`,
  `    if (job.conclusion === "cancelled" && !job.steps) continue;`,
  `  }`,
  `  return red.every((job) => unrun(job)) && noRunner;`,
  `}`,
);

const RED_JOB = code(`const redJob = (job) => job.steps > 0 && (job.conclusion === "failure" || job.conclusion === "timed_out") && !FOLLOWERS.has(job.name);`);

const READ_CI = code(
  `export async function readProjectCi({ library, github }: { library: Library; github: GitHub }): Promise<CiReading> {`,
  `  for (const run of candidates.filter(({ conclusion }) => conclusion !== "cancelled")) {`,
  `    const jobs = await jobResults(github, repository, run.id);`,
  `    if (jobs.some(({ conclusion }) => conclusion === "cancelled") && !jobs.some(({ conclusion, results }) => conclusion !== "cancelled" && results.length > 0)) continue;`,
  `    const platformsSeen = new Set(jobs.flatMap(({ conclusion, platform }) => (conclusion === "cancelled" || platform === undefined ? [] : [platform])));`,
  `  }`,
  `}`,
);

const INVALID = {
  "the harvest's sortRun, as it was": refused(SORT_RUN, "red.every(", "packages/ci-harvest/src/harvest.ts"),
  "every job CANCELLED, in upper case, at a module's top level, the callback on its own line": refused(code(
    `export const excused = jobs.every(`,
    `  (job) =>`,
    `    job.conclusion === "CANCELLED",`,
    `);`,
  ), "(job) =>", "factory/plugins/voice/src/case.mjs"),
  "every run timed_out": refused(code(`export const late = (runs) => runs.every((run) => run.conclusion === "timed_out");`), "runs.every(", "apps/desktop/src/case.ts"),
  "the watcher's readPull, as it was": refused(code(...READ_PULL_BEFORE), "const failed = checks.filter(", "packages/agent-pool/src/watch-github.mjs"),
  "the watcher's readPull as it was, FOLLOWERS named elsewhere in its file": refused(code(
    `import { FOLLOWERS } from "./release-watch.mjs";`,
    ...READ_PULL_BEFORE,
    `const redJob = (job) => job.steps > 0 && job.conclusion === "failure" && !FOLLOWERS.has(job.name);`,
  ), "const failed = checks.filter(", "packages/agent-pool/src/watch-github.mjs"),
  "RED.has beside an inequality to CANCELLED": refused(code(`export const broke = (checks) => checks.filter((check) => RED.has(check.conclusion) && check.conclusion !== "CANCELLED");`), "checks.filter("),
  "an inequality to SUCCESS beside one to CANCELLED": refused(code(`export const broke = (checks) => checks.some((check) => check.conclusion !== "SUCCESS" && check.conclusion !== "CANCELLED");`), "checks.some("),
  "a destructured conclusion, in lower case": refused(code(`export function redOf(jobs) {`, `  return jobs.find(({ conclusion }) => conclusion !== "success" && conclusion !== "cancelled");`, `}`), "jobs.find("),
  "an every nested in another list callback, reported on its own line alone": refused(code(
    `export const excused = runs.every(`,
    `  (run) => run.jobs.every(`,
    `    (job) => job.conclusion === "cancelled",`,
    `  ),`,
    `);`,
  ), "(job) =>"),
};

const VALID = {
  "the harvest's sortRun, leaving out the watcher's FOLLOWERS": inFile(SORT_RUN_FIXED, "packages/ci-harvest/src/harvest.ts"),
  "the watcher's readPull, as it is": inFile(code(...READ_PULL), "packages/agent-pool/src/watch-github.mjs"),
  "the runner's runnerFault": inFile(RUNNER_FAULT, "packages/agent-pool/src/release-watch.mjs"),
  "the runner's redJob": inFile(RED_JOB, "packages/agent-pool/src/watch-github.mjs"),
  "CI health's reading, which only skips cancelled runs and jobs": inFile(READ_CI, "packages/ci-health/src/read-ci/read-ci.ts"),
  "a nested helper, FOLLOWERS named by the function around it": inFile(code(
    `export function redOf(checks) {`,
    `  const own = checks.filter((check) => !FOLLOWERS.has(check.name));`,
    `  const failedOf = (some) => some.filter((check) => RED.has(check.conclusion) && check.conclusion !== "CANCELLED");`,
    `  return failedOf(own);`,
    `}`,
  ), "packages/agent-pool/src/case.mjs"),
  "every job a success": inFile(code(`export const green = (checks) => checks.every((check) => check.conclusion === "SUCCESS");`)),
  "cancelled or timed-out jobs picked out, not every one": inFile(code(`export const stopped = (jobs) => jobs.filter((job) => job.conclusion === "cancelled" || job.conclusion === "timed_out");`)),
  "a red test alone": inFile(code(`export const red = (jobs) => jobs.filter((job) => RED.has(job.conclusion));`, `export const unclean = (jobs) => jobs.filter((job) => job.conclusion !== "success");`)),
  "a red test beside a cancelled test it does not negate": inFile(code(`export const unrun = (jobs) => jobs.filter((job) => RED.has(job.conclusion) && job.conclusion === "cancelled" && !job.steps);`)),
  "a has call given no conclusion": inFile(code(`export const kept = (jobs, wanted) => jobs.filter((job) => wanted.has(job.name) && job.conclusion !== "cancelled");`)),
  "a test file": inFile(SORT_RUN, "packages/ci-harvest/src/harvest.test.ts"),
  "a file outside packages/, apps/ and factory/": inFile(SORT_RUN, "tools/case.ts"),
};

test("8.70 · in a non-test source file under packages/, apps/ or factory/, storytree/red-jobs-leave-out-followers reports, on the callback's line, an every callback testing that conclusion equals cancelled or timed_out, and a list callback pairing a red test on conclusion with a cancelled test it negates, where the outermost function around it never names FOLLOWERS, naming escape_f4f637f6a978 and FOLLOWERS, and judges each callback by its own tests, not a nested callback's; a function that names FOLLOWERS, a callback that only skips cancelled jobs, half a shape, a test file and a file outside those folders pass", () => {
  const cases = Object.entries({ ...VALID, ...INVALID });
  const results = oxlint.ruleHits(cases.map(([, { file, text }]) => ({ file, text })));
  assert.equal(results.length, cases.length);
  const reported = cases.map(([name], at) => [name, results[at]
    .filter(({ rule }) => rule === RULE)
    .map(({ line, message }) => ({ line, message }))
    .sort((a, b) => a.line - b.line)]);
  const expected = cases.map(([name, { text, calls }]) => [name, calls.map((needle) => ({ line: lineOf(text, needle), message: MESSAGE }))]);
  assert.deepEqual(Object.fromEntries(reported), Object.fromEntries(expected));
});
