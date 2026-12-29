const EJECTED = new Set(["FAILED_CHECKS", "BRANCH_PROTECTION_FAILURE"]);
const ENQUEUE_TRIES = 3;
const ENQUEUE_RETRY_MS = 60 * 60_000;
const REQUEUE_WAIT_MS = 10 * 60_000;

export const isHeld = (pull) => pull.isDraft || pull.labels?.nodes?.some((label) => label.name === "hold");

export function readQueue(pull, checks, { since, now, graceMs }) {
  const head = pull.headRefOid;
  const removals = pull.timelineItems?.nodes ?? [];
  const removal = removals.at(-1);
  const removedAt = Date.parse(removal?.createdAt);
  const finished = checks.every((check) => check.__typename === "StatusContext" ? check.state !== "PENDING" && check.state !== "EXPECTED" : check.status === "COMPLETED");
  const held = isHeld(pull);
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
}

export async function enqueueStranded(record, pull, { enqueue, dated, now, save }) {
  const { pr } = record;
  const refusal = record.enqueueRefused?.head === pull.head ? record.enqueueRefused : undefined;
  const waiting = refusal?.tries >= ENQUEUE_TRIES && now() - Date.parse(refusal.at) < ENQUEUE_RETRY_MS;
  if (!(pull.stranded && enqueue && !waiting && (record.enqueued?.head !== pull.head || record.enqueued.refused))) return false;
  try {
    await enqueue(pull.stranded, pull.head);
    record.enqueued = { head: pull.head };
    dated(`PR #${pr} green and unheld but outside the merge queue: enqueued at ${pull.head}`);
  } catch (error) {
    const tries = (refusal?.tries ?? 0) + 1;
    record.enqueueRefused = { head: pull.head, tries, at: new Date(now()).toISOString() };
    if (tries <= ENQUEUE_TRIES) dated(`PR #${pr} green and unheld but outside the merge queue: the enqueue was refused (${error.message.split("\n")[0]})`
      + (tries === ENQUEUE_TRIES ? `, ${tries} times on this head: trying once an hour from now` : "; trying again next time"));
  }
  await save(record);
  return true;
}

export async function putBack(record, pull, { enqueue, dated, now, save }) {
  const { pr } = record;
  const last = record.requeued?.head === pull.head ? record.requeued : undefined;
  if (last?.at) return Boolean(pull.removedAt) && now() - Date.parse(last.at) < REQUEUE_WAIT_MS;
  if (!(pull.requeue && enqueue) || last?.tries >= ENQUEUE_TRIES) return false;
  const what = `PR #${pr} green but removed from the merge queue for failed checks`;
  try {
    await enqueue(pull.requeue, pull.head);
    record.requeued = { head: pull.head, at: new Date(now()).toISOString() };
    dated(`${what}: put back at ${pull.head}`);
  } catch (error) {
    record.requeued = { head: pull.head, tries: (last?.tries ?? 0) + 1 };
    dated(`${what}: the put-back was refused (${error.message.split("\n")[0]})`
      + (record.requeued.tries < ENQUEUE_TRIES ? "; trying again next time" : `, ${ENQUEUE_TRIES} times on this head: giving up on putting it back`));
  }
  await save(record);
  return !(record.requeued.tries >= ENQUEUE_TRIES);
}
