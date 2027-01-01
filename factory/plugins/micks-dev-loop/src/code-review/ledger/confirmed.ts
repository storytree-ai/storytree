import { ownChange, type FoundBy, type Answer, type LedgerClient } from "./ledger.js";
import { weakeningHead, weakeningIdentity } from "../weakening/found.js";
import type { KeptWeakenings } from "../weakening/weakening.js";

const CONFIRMED = {
  kept: "each assertion it names gone is made word for word across the change's test files as often as on the default branch",
  replayed: "the test file's origin/main version passes on the change's code",
} as const;

async function confirmedNoWeakening(client: LedgerClient, project: string, id: number): Promise<string> {
  const refusal = `Hit ${id} cannot be rejected as no weakening: the weakened-test report does not confirm it: restore the test, reject it with your real reason for the reviewer to judge, or raise a question to the owner.`;
  const { rows: hits } = await client.query<{ file: string; found: string | null; change: string | null; found_by: FoundBy }>(
    "SELECT file, found, change, found_by FROM quality_hits WHERE project = $1 AND id = $2", [project, id],
  );
  const hit = hits[0];
  if (hit === undefined) throw new Error(`The ledger holds no hit ${id} in project "${project}".`);
  if (hit.found_by !== "weakening" || hit.found === null || hit.change === null) throw new Error(refusal);
  const { rows } = await client.query<{ weakenings: KeptWeakenings | null }>(
    "SELECT report->'weakenings' AS weakenings FROM quality_mutations WHERE project = $1 AND change = $2 ORDER BY iteration DESC", [project, ownChange(hit.change)],
  );
  const identity = weakeningIdentity(hit.found);
  const reportsIn = (weakenings: KeptWeakenings | null) => [...(weakenings?.own === undefined ? [] : [weakenings.own]), ...(weakenings?.outside.map(({ report }) => report) ?? [])];
  if (identity.startsWith(weakeningHead({ kind: "fails-on-change", what: "" }))) {
    const newest = rows.find(({ weakenings }) => weakenings !== null)?.weakenings ?? null;
    const passes = reportsIn(newest).flatMap((report) => (report.ran && report.tests.includes(hit.file) ? [report.passed?.includes(hit.file) === true] : []));
    if (passes.length > 0 && passes.every(Boolean)) return CONFIRMED.replayed;
    throw new Error(refusal);
  }
  for (const { weakenings } of rows) {
    const reports = reportsIn(weakenings);
    const listed = reports.flatMap((report) => (report.ran ? report.weakenings.filter((one) => one.file === hit.file && weakeningHead(one) === identity) : []));
    if (listed.length === 0) continue;
    const confirms = listed.every((one) => one.confirms !== undefined) ? listed[0]!.confirms : undefined;
    if (confirms !== undefined) return CONFIRMED[confirms];
    break;
  }
  throw new Error(refusal);
}


export async function noWeakeningClaim(client: LedgerClient, project: string, id: number, answer: Answer, reason: string | null): Promise<{ said: string | null; claim: "no-weakening" | null }> {
  if (answer.answer !== "rejected" || answer.noWeakening !== true) return { said: reason, claim: null };
  const confirmation = await confirmedNoWeakening(client, project, id);
  return { said: `${reason}. The weakened-test report confirms it: ${confirmation}`, claim: "no-weakening" };
}
