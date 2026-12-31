export async function ownerVerdictEnds(record, pull, { tell, letGo, ended, dated, at }) {
  const asked = record.fixes.at(-1)?.verdict;
  if (asked?.kind !== "owner") return false;
  const { pr, increment } = record;
  if (!record.closed) await tell(["arc", "increment", "unwait", increment, "--for", "event", "--reason", `PR #${pr} waits on the owner's answer to ${asked.question}`], at);
  await letGo(record, `PR #${pr} waits on the owner's answer to ${asked.question}; released by the watcher`);
  await ended(record, pull);
  dated(`PR #${pr} ${pull.stranded ? "green" : pull.state}: its review put it to the owner in ${asked.question} (${asked.summary})`);
  return true;
}
