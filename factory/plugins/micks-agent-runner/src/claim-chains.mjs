import { heldBack } from "./feed.mjs";

const projectOf = (survey, record) => survey.increments.find((one) => one.id === record.increment)?.project;

function chainsOf(record, survey, watched) {
  const project = projectOf(survey, record);
  const inProject = (one) => project === undefined || one.project === project;
  const found = { ...survey, claims: (survey.claims ?? []).filter(inProject), increments: survey.increments.filter(inProject) };
  const back = heldBack(found);
  const increments = watched.filter((one) => projectOf(survey, one) === project);
  const session = `pull-request-${record.pr}`;
  const tests = record.red?.tests ?? [];
  const held = (found.claims ?? []).filter((claim) => claim.holder === "live" && claim.session === session && claim.capability).map((claim) => claim.capability);
  const incrementsOf = (holder) => [...new Set([
    ...(found.claims ?? []).filter((claim) => claim.holder === "live" && claim.session === holder && claim.increment).map((claim) => claim.increment),
    ...increments.filter((one) => `pull-request-${one.pr}` === holder).map((one) => one.increment),
  ])];
  const cycles = (holder, seen = new Set()) => !seen.has(holder) && (seen.add(holder), incrementsOf(holder).some((id) => (back.get(id) ?? [])
    .some((hold) => hold.holder === session || cycles(hold.holder, seen))));
  return [...new Set(held)].map((capability) => {
    const fixes = found.increments.filter((one) => one.fixesTest && tests.includes(one.fixesTest)
      && (back.get(one.id) ?? []).some((hold) => hold.capability === capability && hold.holder === session));
    const looped = fixes.some((fix) => back.get(fix.id).some((hold) => hold.capability !== capability && hold.holder !== session && cycles(hold.holder)));
    return { capability, fixes, looped };
  }).filter((one) => one.fixes.length);
}

export function noteRed(record, pull, now) {
  const failing = pull.state === "red" ? pull.failures?.tests : undefined;
  if (failing?.length) {
    if (JSON.stringify(record.red?.tests) === JSON.stringify(failing)) return false;
    record.red = { tests: failing, at: new Date(now()).toISOString() };
    return true;
  }
  if (!record.red || pull.state === "red") return false;
  delete record.red;
  return true;
}

export const hopVia = (storytree, libraryOf) => ({ pr, capability, fix, test, reason }, record) => storytree(
  ["workspace", "hop", String(pr), "--capability", capability, "--fix", fix, "--test", test, "--reason", reason], libraryOf(record));

export async function watchHops({ watched, survey, hop, wake, save, dated, now }) {
  if (!watched.some((record) => record.red || record.contention)) return;
  let found;
  try { found = await survey(); } catch (error) { dated(`the plan survey failed (${error.message.split("\n")[0]}): no claim hops this look`); return; }
  const at = new Date(now()).toISOString();
  for (const record of watched) {
    const contended = {};
    for (const { capability, fixes, looped } of chainsOf(record, found, watched)) {
      if (fixes.length === 1 && !looped) {
        const [fix] = fixes;
        const reason = `PR #${record.pr} is red on ${fix.fixesTest} and holds ${capability}, which holds back ${fix.id}, the investigation marked for that test`;
        try {
          await hop({ pr: record.pr, capability, fix: fix.id, test: fix.fixesTest, reason }, record);
          dated(`PR #${record.pr}: ${capability} hopped to ${fix.id}`);
        } catch (error) { dated(`PR #${record.pr}: the hop of ${capability} to ${fix.id} was refused (${error.message.split("\n")[0]})`); }
        continue;
      }
      contended[capability] = fixes.map((fix) => fix.id);
    }
    const spell = {};
    for (const [capability, ids] of Object.entries(contended)) {
      if (record.contention?.[capability]) { spell[capability] = record.contention[capability]; continue; }
      const reason = `PR #${record.pr} holds ${capability} and is red; ${ids.join(", ")} each wait on it as the investigation for a test it is red on, and cannot be hopped one at a time`;
      try {
        const result = await wake({ pr: record.pr, increment: record.increment, capability, fixes: ids, reason, at });
        spell[capability] = { since: at };
        dated(`PR #${record.pr}'s claim chain is contended, the session manager is woken (${result ?? "woken"}): ${reason}`);
      } catch (error) { dated(`PR #${record.pr}'s claim chain is contended, but the manager could not be woken (${error.message.split("\n")[0]}); trying again next look`); }
    }
    if (JSON.stringify(spell) !== JSON.stringify(record.contention ?? {})) {
      if (Object.keys(spell).length) record.contention = spell; else delete record.contention;
      await save(record);
    }
  }
}
