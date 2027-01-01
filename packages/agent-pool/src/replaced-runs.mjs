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
