const WORKFLOWLESS_MS = 10 * 60_000;

const NO_WORKFLOW_REREAD_MS = 60 * 60_000;

export async function jobStarted(record, pull, { tell, dated, at }) {
  if (pull.jobless || !record.noWorkflow) return;
  const { pr, increment } = record;
  await tell(["arc", "increment", "unwait", increment, "--for", "owner", "--reason", `a CI job started on PR #${pr}`], at);
  delete record.noWorkflow;
  delete record.workflowsNeverRan;
  dated(`PR #${pr}: a CI job started: ${increment} no longer waits on the owner to wire CI`);
}

export async function noWorkflowHolds(record, { tell, storytree, workflows, dated, now, save, at, on }) {
  if (record.noWorkflowRead && now() - Date.parse(record.noWorkflowRead) < NO_WORKFLOW_REREAD_MS) return true;
  record.noWorkflowRead = new Date(now()).toISOString();
  await save();
  const { pr, increment } = record;
  let waits;
  try { waits = JSON.parse(await storytree(["library", "read", increment, "--field", "waitsFor"], at)); }
  catch (error) {
    if (!(error instanceof SyntaxError) && !/has no field "waitsFor"/.test(error.message)) {
      dated(`PR #${pr}: ${increment}'s waits could not be read (${error.message.split("\n")[0]}): still held, tried again in an hour`);
      return true;
    }
    waits = [];
  }
  if (!Array.isArray(waits) || !waits.some((wait) => wait?.releaser === "owner")) return false;
  if (record.workflowsNeverRan) return true;
  const count = workflows ? await workflows(on).catch(() => null) : 0;
  if (!(count > 0)) return true;
  await tell(["arc", "increment", "unwait", increment, "--for", "owner", "--reason", `${on} now has a workflow: PR #${pr} goes back on its arc`], at);
  dated(`PR #${pr}: ${on} now has a workflow: ${increment} no longer waits on the owner to wire CI`);
  return false;
}

export async function workflowsRead(record, pull, { workflows, storytree, dated, now, at, on }) {
  if (!pull.jobless || !workflows || !record.jobless?.retriggered || "workflows" in record.jobless || record.noWorkflow
    || now() - Date.parse(record.jobless.retriggered) <= WORKFLOWLESS_MS) return false;
  const { pr, increment } = record;
  record.jobless.workflows = await workflows(on).catch(() => null);
  const count = record.jobless.workflows;
  if (typeof count !== "number" || record.closed) return true;
  const never = count > 0;
  const args = ["arc", "increment", "wait", increment, "--for", "owner",
    "--note", never
      ? `PR #${pr} has had no CI job since the watcher flipped it to draft and back, and ${on} has workflows that started no run on the pull request. Check that Actions is enabled and allowed in ${on}'s settings, or merge PR #${pr} yourself.`
      : `PR #${pr} has had no CI job since the watcher flipped it to draft and back, and ${on} has no workflow in .github/workflows. Wire CI into ${on}, or merge PR #${pr} yourself.`,
    "--why", `until a CI job runs on PR #${pr} or it merges, ${increment} stays held from the pool and its hand-off watched`];
  try {
    await storytree(args, at);
    record.noWorkflow = true;
    if (never) record.workflowsNeverRan = true;
    dated(never
      ? `PR #${pr}: still no CI job, though ${on} has workflows: ${increment} waits on the owner to check Actions or merge it`
      : `PR #${pr}: still no CI job, and ${on} has no workflow: ${increment} waits on the owner to wire CI or merge it`);
  } catch (refused) { dated(`storytree ${args.slice(0, 3).join(" ")} refused: ${refused.message.split("\n")[0]}`); }
  return true;
}

export async function workflowCount(on, { gh }) {
  try {
    const { stdout } = await gh(["api", `repos/${on}/contents/.github/workflows`]);
    return JSON.parse(stdout).filter((entry) => /\.ya?ml$/.test(entry.name)).length;
  } catch (error) {
    if (/HTTP 404/.test(`${error.stderr}`)) return 0;
    throw error;
  }
}
