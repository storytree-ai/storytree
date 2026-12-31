import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { isoStamp, localBrief } from "./queue.mjs";
import { fixBrief, reviewBrief } from "./watch-briefs.mjs";
import { queueOutcome } from "./watch-github.mjs";
import { HELD_DAYS, HELD_MS, libraryOf, recordPath, records, repoOf, save } from "./watch-handoffs.mjs";

const UNREADABLE_MS = 60 * 60_000;
const ENQUEUE_TRIES = 3;
const ENQUEUE_RETRY_MS = 60 * 60_000;
const REQUEUE_WAIT_MS = 10 * 60_000;

function repeats(fixes, failures) {
  if (failures.tests.length) return failures.tests.some((test) => fixes.some((fix) => fix.tests?.includes(test)));
  return failures.units.some((unit) => fixes.some((fix) => !fix.tests?.length && fix.units?.includes(unit)));
}
const named = (failures) => (failures.tests.length ? failures.tests : failures.units).join("; ");
const retryCovers = (retried, pull) => !pull.failedAt || (Date.parse(pull.failedAt) <= Date.parse(retried.at)
  && (!retried.reran || Boolean(pull.runs?.every((id) => retried.reran.includes(id)))));

function context(options) {
  const { storytree, cutover = async () => undefined, startedAs = async () => undefined, cap = 6, backoff = 15 * 60_000, folders = {}, now = Date.now, say } = options;
  const dated = (message) => say(`${isoStamp(now())} ${message}`);
  const tell = (args, project) => storytree(args, project).catch((error) => { dated(`storytree ${args.slice(0, 3).join(" ")} refused: ${error.message.split("\n")[0]}`); return ""; });
  const running = new Map(), boards = new Map(), cutovers = new Map();
  return { ...options, cutover, startedAs, cap, backoff, folders, now, dated, tell, running,
    fixing: () => [...running.values()].some((one) => !one.review),
    letGo: (record, reason, merged = false) => tell(["workspace", "let-go", String(record.pr), "--reason", reason, ...(merged ? ["--merged"] : [])], libraryOf(record)),
    holds: async (session, at) => {
      if (!boards.has(at?.folder)) boards.set(at?.folder, await tell(["noticeboard"], at));
      return boards.get(at?.folder).split("\n").some((line) => /^\s*- (?:increment|capability) /.test(line) && line.includes(` ${session} `));
    },
    cutoverOf: async (project) => {
      if (!cutovers.has(project?.folder)) cutovers.set(project?.folder, Date.parse(await cutover(project).catch(() => undefined) ?? ""));
      return cutovers.get(project?.folder);
    } };
}

async function ended(c, record, pull) {
  const { dir, tell, reached } = c;
  for (const red of record.queueReds ?? []) {
    const base = red.parents?.[0];
    const onMain = pull && reached && base ? await reached(base, repoOf(record)).catch(() => undefined) : undefined;
    await tell(["workspace", "queue-red", String(record.pr), "--increment", record.increment, "--removed-at", red.at, "--commit", red.commit,
      ...(red.checks ?? []).flatMap((check) => ["--check", check]), ...(red.tests ?? []).flatMap((one) => ["--test", one]),
      "--outcome", queueOutcome(red, { merged: pull?.state === "merged", head: pull?.head, reached: onMain })], record.project);
  }
  await rm(recordPath(dir, record.pr), { force: true });
}

async function backOnArc(c, record, pull, why) {
  const { dir, tell, letGo, now } = c;
  const { pr, increment } = record, at = libraryOf(record);
  if (!record.closed) {
    const body = (await tell(["library", "read", increment, "--field", "body"], at)).trimEnd();
    const residue = join(dir, `${pr}-residue.md`);
    await writeFile(residue, `${body ? `${body}\n\n` : ""}**Back from the watcher, ${new Date(now()).toISOString().slice(0, 10)}.** PR #${pr}`
      + ` (branch \`${pull.branch ?? "unknown"}\`) ${why}${record.fixes.length ? ` (fix sessions' logs: ${record.fixes.map((fix) => fix.log).join(", ")})` : ""}.`
      + ` Take that branch, merge origin/main, resolve what is in the way,`
      + ` see \`pnpm gate\` green, push, and hand PR #${pr} to the watcher again.\n`);
    await tell(["arc", "increment", "edit", increment, "--body", `@${residue}`], at);
    await rm(residue, { force: true });
    await tell(["arc", "increment", "unwait", increment, "--for", "event", "--reason", `PR #${pr} went back on its arc: it ${why}`], at);
  }
  await letGo(record, `PR #${pr} ${why}; released by the watcher`);
  await ended(c, record, pull);
}

async function retry(c, record, pull) {
  const { dir, tell, dated, now, refresh, rerun } = c;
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
  await save(dir, record);
  return true;
}

async function settleStarting(c, all) {
  const { dir, dated, startedAs } = c;
  for (const record of all) {
    if (!record.starting) continue;
    const { kind, n, entry } = record.starting;
    const found = await startedAs({ name: `${kind}-${record.pr}-${n}`, since: entry.at });
    if (found) {
      record.fixing = found.pid ? { pid: found.pid } : null;
      record.fixes.push({ ...entry, ...(found.pid ? { pid: found.pid } : {}), log: found.log });
    }
    delete record.starting;
    await save(dir, record);
    dated(`PR #${record.pr}: ${kind} session ${n} ${found ? `had started before the watcher stopped, and is counted${found.pid ? " and watched" : ""}` : "never started before the watcher stopped"}`);
  }
}

async function findRunning(c, all) {
  for (const record of all) if (record.fixing && await c.alive(record.fixing.pid)) c.running.set(record.pr, { conflict: record.fixes.at(-1)?.conflict ?? false, review: record.fixes.at(-1)?.review ?? false });
}

async function cutOver(c, record) {
  const { dated, tell, letGo } = c;
  const { pr, increment } = record;
  if (Date.parse(record.handedAt) < await c.cutoverOf(record.project)) {
    if (!record.closed) await tell(["arc", "increment", "unwait", increment, "--for", "event", "--reason", `PR #${pr} was handed over before the repository cut-over`], record.project);
    await letGo(record, `PR #${pr} was handed over before the repository cut-over; released by the watcher`);
    await ended(c, record);
    dated(`PR #${pr}: handed over before the repository cut-over, so its number is the old repository's: no longer watched, and ${increment} no longer waits on it`);
    return true;
  }
  return false;
}

async function unreadable(c, record, error) {
  const { dir, dated, storytree, now } = c;
  const { pr, increment } = record, at = libraryOf(record);
  const why = error.message.split("\n")[0];
  dated(`PR #${pr}: could not read it (${why}); looking again next time`);
  record.unreadable = { since: record.unreadable?.since ?? new Date(now()).toISOString(), why, ...(record.unreadable?.waited ? { waited: true } : {}) };
  if (!record.closed && !record.unreadable.waited && now() - Date.parse(record.unreadable.since) >= UNREADABLE_MS) {
    const args = ["arc", "increment", "wait", increment, "--for", "owner",
      "--note", `The watcher could not read PR #${pr} on ${repoOf(record)} for an hour (${why}). Give the box's gh read access to ${repoOf(record)}, or close ${increment} by hand if its pull request merged.`,
      "--why", `until the watcher can read PR #${pr}, ${increment} stays held from the pool`];
    try {
      await storytree(args, at);
      record.unreadable.waited = true;
      dated(`PR #${pr}: unreadable for an hour: ${increment} waits on the owner`);
    } catch (refused) { dated(`storytree ${args.slice(0, 3).join(" ")} refused: ${refused.message.split("\n")[0]}; trying again next time`); }
  }
  await save(dir, record);
}

async function lookAt(c, record) {
  try { return await c.look(record.pr, record); }
  catch (error) {
    await unreadable(c, record, error);
    return null;
  }
}

async function clearUnreadable(c, record) {
  const { dir, dated, storytree } = c;
  const { pr, increment } = record, at = libraryOf(record);
  if (!record.unreadable) return;
  let cleared = true;
  if (record.unreadable.waited) {
    const args = ["arc", "increment", "unwait", increment, "--for", "owner", "--reason", `the watcher reads PR #${pr} on ${repoOf(record)} again`];
    try {
      await storytree(args, at);
      dated(`PR #${pr}: readable again: ${increment} no longer waits on the owner`);
    } catch (refused) {
      cleared = false;
      dated(`storytree ${args.slice(0, 3).join(" ")} refused: ${refused.message.split("\n")[0]}; trying again next time`);
    }
  }
  if (cleared) {
    delete record.unreadable;
    await save(dir, record);
  }
}

async function keepQueueReds(c, record, pull) {
  const fresh = (pull.queueReds ?? []).filter((red) => !(record.queueReds ?? []).some((kept) => kept.at === red.at));
  if (fresh.length) {
    record.queueReds = [...(record.queueReds ?? []), ...fresh];
    await save(c.dir, record);
  }
}

async function foreign(c, record, pull) {
  const { dated, tell, letGo } = c;
  const { pr, increment } = record, at = libraryOf(record);
  if (pull.state !== "foreign") return false;
  if (!record.closed) await tell(["arc", "increment", "unwait", increment, "--for", "event", "--reason", `PR #${pr}'s head is not on ${repoOf(record)}`], at);
  await letGo(record, `PR #${pr}'s head is not on ${repoOf(record)}; released by the watcher`);
  await ended(c, record, pull);
  dated(`PR #${pr}: its head is not on ${repoOf(record)}, or GitHub did not say where it is: no longer watched, and ${increment} no longer waits on it`);
  return true;
}

async function finished(c, record, pull) {
  const { dated, tell, letGo } = c;
  const { pr, increment } = record, at = libraryOf(record);
  if (pull.state !== "merged" && pull.state !== "closed") return false;
  const marked = pull.state === "merged" && record.keepOpen ? ["--merged", String(pr)]
    : ["--reason", pull.state === "merged" ? `PR #${pr} merged` : `PR #${pr} closed without merging`];
  if (!record.closed) await tell(["arc", "increment", "unwait", increment, "--for", "event", ...marked], at);
  if (pull.state === "merged") {
    if (!record.keepOpen && !record.closed) await tell(["arc", "increment", "close", increment, "--disposition", "landed", "--pr", String(pr)], at);
    await letGo(record, `PR #${pr} merged; released by the watcher`, true);
    dated(record.closed ? `PR #${pr} merged: ${increment} had already closed`
      : record.keepOpen ? `PR #${pr} merged: ${increment} stays open for its next pull request` : `PR #${pr} merged: closed ${increment}`);
  } else {
    await letGo(record, `PR #${pr} closed without merging; released by the watcher`);
    dated(`PR #${pr} closed without merging: ${increment} no longer waits on it`);
  }
  await ended(c, record, pull);
  return true;
}

async function withdrawn(c, record, pull) {
  const { dated, letGo, disposition, withhold } = c;
  const { pr, increment } = record;
  if (record.closed || await disposition?.(increment, libraryOf(record)) !== "withdrawn") return false;
  try { await withhold(pr, repoOf(record)); } catch (error) {
    dated(`PR #${pr}: ${increment} closed withdrawn, but the pull request could not be held (${error.message.split("\n")[0]}); looking again next time`);
    return true;
  }
  await letGo(record, `PR #${pr} is not watched: ${increment} closed withdrawn; released by the watcher`);
  await ended(c, record, pull);
  dated(`PR #${pr}: ${increment} closed withdrawn, so no fix session and no landing: it is held with the hold label and left to the owner`);
  return true;
}

async function idle(c, record) {
  if (c.running.has(record.pr)) return true;
  if (record.fixing) { record.fixing = null; await save(c.dir, record); }
  return false;
}

async function overHeld(c, record, pull) {
  const { pr, increment } = record;
  if (!(c.now() - Date.parse(record.handedAt) > HELD_MS)) return false;
  await backOnArc(c, record, pull, `has been open for ${HELD_DAYS} days since it was handed over`);
  c.dated(`PR #${pr} open past ${HELD_DAYS} days: its claims are released and ${increment} is back on its arc as ready work`);
  return true;
}

async function stranded(c, record, pull) {
  const { dir, dated, enqueue } = c;
  const { pr } = record;
  const last = record.enqueueRefused?.head === pull.head ? record.enqueueRefused : undefined;
  const waiting = last?.tries >= ENQUEUE_TRIES && c.now() - Date.parse(last.at) < ENQUEUE_RETRY_MS;
  if (!(pull.stranded && enqueue && !waiting && (record.enqueued?.head !== pull.head || record.enqueued.refused))) return false;
  try {
    await enqueue(pull.stranded, pull.head);
    record.enqueued = { head: pull.head };
    dated(`PR #${pr} green and unheld but outside the merge queue: enqueued at ${pull.head}`);
  } catch (error) {
    const tries = (last?.tries ?? 0) + 1;
    record.enqueueRefused = { head: pull.head, tries, at: new Date(c.now()).toISOString() };
    if (tries <= ENQUEUE_TRIES) dated(`PR #${pr} green and unheld but outside the merge queue: the enqueue was refused (${error.message.split("\n")[0]})`
      + (tries === ENQUEUE_TRIES ? `, ${tries} times on this head: trying once an hour from now` : "; trying again next time"));
  }
  await save(dir, record);
  return true;
}

const notRed = async (c, record, pull) => pull.state !== "red";

async function runnerOnly(c, record, pull) {
  const { dir, dated, tell, rerun } = c;
  const { pr } = record;
  if (!(pull.runner && rerun)) return false;
  const key = pull.runner.runs.map((one) => `${one.id}:${one.attempt}`).join(",");
  if (record.rerunRefused === key) return false;
  try {
    for (const one of pull.runner.runs) {
      await rerun(one);
      await tell(["workspace", "rerun", String(one.id), "--repo", one.repo, "--attempt", String(one.attempt + 1), "--what", "pr"], record.project);
    }
    dated(`PR #${pr} red on the runner only (${pull.runner.why}): rerun, with no fix session`);
  } catch (error) {
    record.rerunRefused = key;
    await save(dir, record);
    dated(`PR #${pr} red on the runner only (${pull.runner.why}): the rerun was refused (${error.message.split("\n")[0]}); looking again next time`);
  }
  return true;
}

async function putBack(c, record, pull) {
  const { dir, dated, enqueue } = c;
  const { pr } = record;
  const last = record.requeued?.head === pull.head ? record.requeued : undefined;
  if (last?.at) return Boolean(pull.removedAt) && c.now() - Date.parse(last.at) < REQUEUE_WAIT_MS;
  if (!(pull.requeue && enqueue) || last?.tries >= ENQUEUE_TRIES) return false;
  const what = `PR #${pr} green but removed from the merge queue for failed checks`;
  try {
    await enqueue(pull.requeue, pull.head);
    record.requeued = { head: pull.head, at: new Date(c.now()).toISOString() };
    dated(`${what}: put back at ${pull.head}`);
  } catch (error) {
    record.requeued = { head: pull.head, tries: (last?.tries ?? 0) + 1 };
    dated(`${what}: the put-back was refused (${error.message.split("\n")[0]})`
      + (record.requeued.tries < ENQUEUE_TRIES ? "; trying again next time" : `, ${ENQUEUE_TRIES} times on this head: giving up on putting it back`));
  }
  await save(dir, record);
  return !(record.requeued.tries >= ENQUEUE_TRIES);
}

async function flaked(c, record, pull) {
  const { pr } = record;
  const last = record.fixes.at(-1);
  const failures = pull.failures;
  if (last?.flake && (failures ? last.runs === failures.key : last.head === pull.head && !pull.conflict && !(Date.parse(pull.removedAt) > Date.parse(last.at)) && retryCovers(last, pull))) return true;
  const flake = failures?.outside && !repeats(record.fixes, failures);
  if (!(flake && record.fixes.length < c.cap && (c.refresh || c.rerun))) return false;
  if (await retry(c, record, pull)) c.dated(`PR #${pr} red only on tests outside what it changes (${named(failures)}): ${record.fixes.at(-1).by}, not counted against its fix limit`);
  return true;
}

async function tally(c, record, pull) {
  const last = record.fixes.at(-1);
  const allowed = pull.conflict ? c.limit + 1 : c.limit;
  if (pull.conflict && last && !last.refused && !last.moved && last.head && last.head !== pull.head) {
    last.moved = true;
    await save(c.dir, record);
  }
  const counted = record.fixes.filter((fix) => !fix.refused && !fix.moved && !fix.flake && !fix.review).length;
  const spent = counted >= allowed || record.fixes.length >= c.cap;
  const verdict = (spent && last?.review) || last?.security ? last.verdict : undefined;
  return { last, failures: pull.failures, allowed, counted, spent, verdict, reviewing: spent && verdict?.kind !== "fix" };
}

async function spentClosed(c, record, pull, { spent }) {
  const { pr, increment } = record;
  if (!(spent && record.closed)) return false;
  await c.letGo(record, `PR #${pr} still red after ${record.fixes.length} sessions; released by the watcher`);
  await ended(c, record, pull);
  c.dated(`PR #${pr} still red after ${record.fixes.length} sessions, and ${increment} had already closed, so nothing can wait on the owner: ${pull.why}`);
  return true;
}

async function spentConflict(c, record, pull, { spent }) {
  const { pr, increment } = record;
  if (!(spent && pull.conflict)) return false;
  await backOnArc(c, record, pull, `still conflicts with main after ${record.fixes.length} fix sessions`);
  c.dated(`PR #${pr} still conflicts with main after ${record.fixes.length} fix sessions: ${increment} is back on its arc as ready work`);
  return true;
}

async function flakyOf(c, record) {
  const { cap, tell } = c;
  const { pr, increment } = record, at = libraryOf(record);
  const flakes = new Map();
  for (const fix of record.fixes.filter((one) => one.flake)) {
    for (const test of fix.tests?.length ? fix.tests : fix.units ?? []) {
      const unit = fix.tests?.length ? fix.where?.[test] ?? (fix.units?.length === 1 ? fix.units[0] : undefined) : test;
      const seen = flakes.get(test) ?? { unit, heads: [] };
      seen.unit ??= unit;
      seen.heads.push(fix.head);
      flakes.set(test, seen);
    }
  }
  const flaky = [];
  for (const [test, { unit, heads }] of flakes) {
    const said = await tell(["health", "investigate", "--test", test, ...(unit ? ["--unit", unit] : []), "--seen", `PR #${pr} at ${heads.at(-1)}`,
      "--evidence", `PR #${pr} at ${heads.at(-1)} (${increment}): the watcher retried it ${heads.length} ${heads.length === 1 ? "time" : "times"} for a red only on tests outside what it changes, failing on this one${unit && unit !== test ? ` in ${unit}` : ""}, and gave it to the owner at its cap of ${cap} sessions.`,
      "--found", `The Mint box's watcher retried pull request #${pr} for it, a red only on tests outside what the pull request changes`,
      "--by", "the Mint box's watcher", "--increment", increment], at);
    const investigation = /investigated by (increment_[0-9a-f]{12})/.exec(said)?.[1];
    flaky.push(investigation ? `${test} (investigated by ${investigation})` : test);
  }
  return flaky;
}

async function atCap(c, record, pull, { counted }) {
  const { tell, letGo, storytree } = c;
  const { pr, increment } = record, at = libraryOf(record);
  if (!(record.fixes.length >= c.cap)) return false;
  const review = record.fixes.findLast((fix) => fix.review && fix.verdict)?.verdict;
  const flaky = await flakyOf(c, record);
  await tell(["arc", "increment", "unwait", increment, "--for", "event", "--reason", `PR #${pr} is still red after ${record.fixes.length} sessions: it goes to the owner`], at);
  await letGo(record, `PR #${pr} still red after ${record.fixes.length} sessions; released by the watcher`);
  await storytree(["arc", "increment", "wait", increment, "--for", "owner", "--note",
    `PR #${pr} is still red after ${record.fixes.length} sessions, the most the watcher starts for one pull request (${counted} fix sessions counted): ${pull.why}.`
    + `${pull.logs.length ? ` Failing runs: ${pull.logs.join(", ")}.` : ""}`
    + ` Sessions' logs: ${record.fixes.filter((fix) => fix.log).map((fix) => fix.log).join(", ") || "none"}.`
    + (review ? ` The last review judged it "${review.kind}": ${review.summary}` : " No review ran.")
    + `${flaky.length ? ` Flaky outside it: ${flaky.join("; ")}.` : ""} Retry it (hand PR #${pr} to the watcher again), fix it yourself, or withdraw it.`], at);
  await ended(c, record, pull);
  c.dated(`PR #${pr} still red after ${record.fixes.length} sessions: ${increment} waits on the owner`);
  return true;
}

async function ownerVerdict(c, record, pull) {
  const { pr, increment } = record, at = libraryOf(record);
  const verdict = record.fixes.at(-1)?.verdict;
  if (verdict?.kind !== "owner") return false;
  if (!record.closed) await c.tell(["arc", "increment", "unwait", increment, "--for", "event", "--reason", `PR #${pr} waits on the owner's answer to ${verdict.question}`], at);
  await c.letGo(record, `PR #${pr} waits on the owner's answer to ${verdict.question}; released by the watcher`);
  await ended(c, record, pull);
  c.dated(`PR #${pr} ${pull.stranded ? "green" : pull.state}: its review put it to the owner in ${verdict.question} (${verdict.summary})`);
  return true;
}

async function flakeVerdict(c, record, pull, { verdict }) {
  const { pr } = record;
  if (!(verdict?.kind === "flake" || verdict?.kind === "elsewhere")) return false;
  if (await retry(c, record, pull)) c.dated(`PR #${pr} red, which its review judged ${verdict.kind === "flake" ? "random" : `a test elsewhere${verdict.queued ?? verdict.parked ? ` (queued as ${verdict.queued ?? verdict.parked})` : ""}`}: ${record.fixes.at(-1).by}`);
  return true;
}

async function heldBack(c, record, pull, { last }) {
  if (last?.refused && (last.holder ? await c.holds(last.holder, libraryOf(record))
    : c.fixing() || c.now() < Date.parse(last.refusedAt ?? last.at) + c.backoff)) return true;
  if (pull.conflict && [...c.running.values()].some((one) => one.conflict)) return true;
  return !(await c.room());
}

async function notOpen(c, record, pull, { reviewing }) {
  if (!c.stateOf) return false;
  const state = await c.stateOf(record.pr, record).catch((error) => `unread (${error.message.split("\n")[0]})`);
  if (state === "OPEN") return false;
  c.dated(`PR #${record.pr} red (${pull.why}), but it reads ${state} now: no ${reviewing ? "review" : "fix"} session, looking again next time`);
  return true;
}

async function launch(c, record, pull, { failures, allowed, counted, verdict, reviewing }) {
  const { dir, dated, tell, now, behind, folders, cap, startFix, startReview } = c;
  const { pr, increment } = record, at = libraryOf(record);
  const n = record.fixes.length + 1;
  await tell(["workspace", "red", String(pr), "--increment", increment, ...(pull.conflict ? ["--conflict"] : []),
    ...(pull.checks ?? []).flatMap((check) => ["--check", check]), ...(reviewing ? [] : ["--fix", `fix-${pr}-${n}`])], record.project);
  if (!record.closed) await tell(["arc", "increment", "unwait", increment, "--for", "event", "--reason", `PR #${pr} went red: ${reviewing ? "a review" : "a fix"} session starts on it`], at);
  const fixLogs = record.fixes.filter((one) => one.log && !one.review).map((one) => one.log);
  const lag = !reviewing && behind ? await behind(pull.head, repoOf(record)).catch(() => undefined) : undefined;
  const where = at ? { ...folders, checkout: at.folder, pool: folders.checkout } : folders;
  const queued = record.queueReds?.find((red) => red.at === pull.removedAt)?.security;
  const security = pull.security ?? (queued?.length ? queued : undefined);
  const entry = { at: new Date(now()).toISOString(), head: pull.head, ...(reviewing ? { review: true } : security ? { security: true } : {}),
    ...(pull.conflict ? { conflict: true } : {}), ...(failures && !reviewing ? { units: failures.units, tests: failures.tests } : {}) };
  record.starting = { kind: reviewing ? "review" : "fix", n, entry };
  await save(dir, record);
  const session = reviewing
    ? await startReview({ pr, increment, n, ...(at ? { project: at } : {}), brief: localBrief(reviewBrief({ pr, increment, why: pull.why, logs: pull.logs, fixLogs, n, cap, closed: record.closed, project: at }), where) })
    : await startFix({ pr, increment, n, ...(at ? { project: at } : {}), brief: localBrief(fixBrief({ pr, increment, why: pull.why, logs: pull.logs, n: counted + 1, limit: allowed, keepOpen: record.keepOpen, closed: record.closed,
      review: verdict?.summary, lag, project: at, security }), where) });
  record.fixing = { pid: session.pid };
  record.fixes.push({ ...entry, pid: session.pid, log: session.log });
  delete record.starting;
  c.running.set(pr, { conflict: Boolean(pull.conflict), review: reviewing });
  await save(dir, record);
  dated(reviewing ? `PR #${pr} red (${pull.why}) past its ${allowed} fix sessions: review session started, log ${session.log}`
    : `PR #${pr} red (${pull.why}): fix session ${counted + 1}${verdict ? ", after its review," : ` of ${allowed}`} started, log ${session.log}`);
}

const BEFORE_TALLY = [foreign, finished, withdrawn, idle, ownerVerdict, overHeld, stranded, notRed, runnerOnly, putBack, flaked];
const AFTER_TALLY = [spentClosed, spentConflict, atCap, flakeVerdict, heldBack, notOpen];

async function watchRecord(c, record) {
  if (await cutOver(c, record)) return;
  const pull = await lookAt(c, record);
  if (pull === null) return;
  await clearUnreadable(c, record);
  await keepQueueReds(c, record, pull);
  for (const step of BEFORE_TALLY) if (await step(c, record, pull)) return;
  const standing = await tally(c, record, pull);
  for (const step of AFTER_TALLY) if (await step(c, record, pull, standing)) return;
  await launch(c, record, pull, standing);
}

export async function watchOnce(options) {
  const c = context(options);
  const all = await records(c.dir);
  await settleStarting(c, all);
  await findRunning(c, all);
  for (const record of all) await watchRecord(c, record);
}
