function repeats(fixes, failures) {
  if (failures.tests.length) return failures.tests.some((test) => fixes.some((fix) => fix.tests?.includes(test)));
  return failures.units.some((unit) => fixes.some((fix) => !fix.tests?.length && fix.units?.includes(unit)));
}
const named = (failures) => (failures.tests.length ? failures.tests : failures.units).join("; ");
const retryCovers = (retried, pull) => !pull.failedAt || (Date.parse(pull.failedAt) <= Date.parse(retried.at)
  && (!retried.reran || Boolean(pull.runs?.every((id) => retried.reran.includes(id)))));

export async function retry(record, pull, { refresh, rerun, tell, dated, now, repoOf, save }) {
  const { pr } = record, failures = pull.failures;
  let by, reran;
  try {
    if (!refresh) throw new Error("no refresh");
    await refresh(pr, pull.head, repoOf(record));
    by = "main merged into its branch";
  } catch {
    try {
      if (!rerun || !failures) throw new Error("no rerun");
      for (const one of failures.runs) {
        await rerun(one);
        await tell(["workspace", "rerun", String(one.id), "--repo", one.repo, "--attempt", String(one.attempt + 1), "--what", "pr"], record.project);
      }
      by = "its failed runs rerun";
      reran = failures.runs.map((one) => one.id);
    } catch (error) {
      dated(`PR #${pr} red, to be retried, but neither a merge of main nor a rerun was taken (${error.message.split("\n")[0]}); looking again next time`);
      return false;
    }
  }
  record.fixes.push({ at: new Date(now()).toISOString(), head: pull.head, flake: true, by, units: failures?.units ?? [], tests: failures?.tests ?? [], where: failures?.where ?? {}, runs: failures?.key, ...(reran ? { reran } : {}) });
  await save(record);
  return true;
}

export async function flaked(record, pull, { cap, ...retries }) {
  const { refresh, rerun, dated } = retries;
  const last = record.fixes.at(-1);
  const failures = pull.failures;
  if (last?.flake && (failures ? last.runs === failures.key : last.head === pull.head && !pull.conflict && !(Date.parse(pull.removedAt) > Date.parse(last.at)) && retryCovers(last, pull))) return true;
  const flake = failures?.outside && !repeats(record.fixes, failures);
  if (!(flake && record.fixes.length < cap && (refresh || rerun))) return false;
  if (await retry(record, pull, retries)) dated(`PR #${record.pr} red only on tests outside what it changes (${named(failures)}): ${record.fixes.at(-1).by}, not counted against its fix limit`);
  return true;
}
