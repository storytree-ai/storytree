import { isSecurityCheck } from "./release-watch.mjs";

const SETUP_ATTEMPTS = 3;
const SETUP_STEP = /^(Set up job|Initialize CodeQL|Checkout|Run actions\/checkout|CodeQL analysed|Read the alerts)/i;
export const isCodeScan = (name) => isSecurityCheck(name) && name !== "secret-check";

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

export function queueSecurity(checks, jobs) {
  const unscanned = new Set(jobs.filter((job) => isCodeScan(job.name) && SETUP_STEP.test(job.failed ?? "")).map((job) => job.name));
  return checks.filter((name) => isSecurityCheck(name) && !unscanned.has(name));
}

export function redSecurity(pull, queueReds) {
  const queued = queueReds?.find((red) => red.at === pull.removedAt)?.security;
  return pull.security ?? (queued?.length ? queued : undefined);
}
