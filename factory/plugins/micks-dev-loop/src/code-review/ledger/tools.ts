import { z } from "zod";

import { AGENT, type DefineTool } from "../tools.js";
import { trials, trialsText } from "../graduation/graduation.js";
import { ledgerText, listedText, loadText, openLedger } from "./ledger.js";

export function ledgerTools(define: DefineTool): void {
  define("quality_ledger", "Read the QA ledger's counts for this project: for each quality control check and each package, how many reviews ran it and how many hits it made, by the implementer's answer (fixed, rejected, unanswered); and each graduated part's trial beside the reviewer: agreed catches, leaks, false alarms and days, with the strike proposed at the bar. Given since, verdict or check, it lists the hits and drive readings they keep instead (contract 16.7).", z.object({
    since: z.string().optional().describe("Only rows recorded on or after this date, as 2026-11-01"),
    verdict: z.string().optional().describe("Only drive readings of this verdict (passed, failed, inconclusive), or only hits of this answer (fixed, rejected, unanswered)"),
    check: z.string().optional().describe("Only hits of this check and drive readings of this guardrail"),
    drill: z.boolean().optional().describe("Only red-team drills' reviews, which every other reading leaves out"),
  }), async ({ since, verdict, check, drill }, { library, storytree, project }) => {
    const ledger = await openLedger(storytree);
    if (since !== undefined || verdict !== undefined || check !== undefined) {
      const filter = { since, verdict, check, drill };
      const listed = await ledger.listed(project, filter);
      return { text: listedText(filter, listed), data: { listed } };
    }
    if (drill === true) {
      const drills = await ledger.reading(project, { drill });
      return { text: ledgerText(drills, { drill }), data: { ledger: drills } };
    }
    const reading = await ledger.reading(project);
    const trial = library === undefined ? [] : await trials(library, ledger);
    return { text: [ledgerText(reading), ...trialsText(trial)].join("\n"), data: { ledger: reading, ...(trial.length === 0 ? {} : { trials: trial }) } };
  }, AGENT);
  define("quality_load", "Read the QA ledger's load per review slice (code, test, or whole) over the reviews taken since a date: how many, their briefs' mean size in characters, the hits they made, and the mean minutes from brief to take. Drills are left out.", z.object({
    since: z.string().optional().describe("Only reviews taken on or after this date, as 2026-11-01"),
  }), async ({ since }, { storytree, project }) => {
    const load = await (await openLedger(storytree)).load(project, { since });
    return { text: loadText(load, since), data: { load } };
  }, AGENT);
}
