import { FOLLOWERS } from "./release-watch.mjs";

const SUPERSEDED = /^Canceling since a higher priority waiting request for .+ exists/;

export const runOf = (check) => /\/actions\/runs\/(\d+)\//.exec(check.detailsUrl ?? "")?.[1];

export function excusedBySuperseding(checks, red) {
  const superseded = new Set(checks.filter((check) => check.annotations?.nodes?.some((one) => SUPERSEDED.test(one?.message ?? ""))).map(runOf).filter(Boolean));
  const broke = new Set(checks.filter((check) => red.has(check.conclusion) && check.conclusion !== "CANCELLED" && !FOLLOWERS.has(check.name)).map(runOf));
  return (check) => superseded.has(runOf(check)) && (check.conclusion === "CANCELLED" || (FOLLOWERS.has(check.name) && !broke.has(runOf(check))));
}

export function unreplaced(contexts) {
  const checks = contexts?.nodes ?? [];
  if (contexts?.pageInfo?.hasNextPage !== false) return checks;
  const runOf = (check) => check.checkSuite?.workflowRun;
  const workflowOf = (run) => JSON.stringify([run.workflow?.id, run.event]);
  const newest = new Map();
  for (const check of checks) {
    const run = runOf(check);
    if (run && check.conclusion !== "SKIPPED") newest.set(workflowOf(run), Math.max(run.runNumber, newest.get(workflowOf(run)) ?? 0));
  }
  return checks.filter((check) => {
    const run = runOf(check);
    return !run || run.runNumber >= (newest.get(workflowOf(run)) ?? 0);
  });
}
