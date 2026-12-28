import type { Storytree } from "@storytree/library";

import { ledgerDatabase } from "../ledger/ledger.js";
import { BRIEF_BUDGET_MS, briefWithReport, type MutationReport, type OutsideReport, type TestRun } from "../mutation/mutation.js";
import { SlotWait } from "../mutation/slot-wait.js";
import { outsideCheckouts, reportedOf, type Brief } from "../review/review.js";
import { libraryAmendments } from "./amendments.js";
import { weakeningReport, weakeningText, type KeptWeakenings, type WeakeningReport } from "./weakening.js";

async function runWeakening(root: string, base: string | undefined, options: NonNullable<Parameters<typeof weakeningReport>[2]> & { slotWait: SlotWait }): Promise<WeakeningReport> {
  if (base === undefined) return { ran: false, reason: "the checkout has no default branch to compare its tests with" };
  const waitedBefore = options.slotWait.total;
  try {
    return await weakeningReport(root, base, options);
  } catch (error) {
    return { ran: false, reason: options.slotWait.reason(error as Error, waitedBefore) };
  }
}

export async function briefWithReports(server: Pick<Storytree, "ownDatabase">, brief: Brief, root: string | undefined, options: { run?: TestRun; now?: () => number; deadline?: number } = {}): Promise<{ text: string; mutation?: MutationReport; outside?: readonly OutsideReport[]; weakenings?: KeptWeakenings }> {
  const now = options.now ?? Date.now;
  const deadline = options.deadline ?? now() + BRIEF_BUDGET_MS;
  const timed = { ...options, now, deadline, slotWait: new SlotWait() };
  const judged = { ...timed, amended: libraryAmendments(brief) };
  const checkouts = outsideCheckouts(reportedOf(brief));
  if ((root === undefined && checkouts.length === 0) || brief.slice === "code") return briefWithReport(server, brief, root, timed);
  const weakenings: KeptWeakenings = {
    ...(root === undefined ? {} : { own: await runWeakening(root, brief.mark?.from, judged) }),
    outside: [],
  };
  for (const { folder, mark } of checkouts) (weakenings.outside as { folder: string; report: WeakeningReport }[]).push({ folder, report: await runWeakening(folder, mark?.from, judged) });
  const shown = await briefWithReport(server, brief, root, timed);
  const pool = await ledgerDatabase(server);
  await pool.query(
    "UPDATE quality_mutations SET report = report || jsonb_build_object('weakenings', $4::jsonb) WHERE project = $1 AND change = $2 AND iteration = $3",
    [brief.project, brief.change, brief.iteration, JSON.stringify(weakenings)],
  );
  const shownOf = (report: WeakeningReport): boolean => !report.ran || report.weakenings.length > 0 || report.edited > 0;
  const texts = [
    ...(weakenings.own !== undefined && shownOf(weakenings.own) ? [weakeningText(weakenings.own)] : []),
    ...weakenings.outside.filter(({ report }) => shownOf(report)).map(({ folder, report }) => weakeningText(report, folder)),
  ];
  return { ...shown, text: [shown.text, ...texts].join("\n\n"), weakenings };
}
