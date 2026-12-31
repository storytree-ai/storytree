import { z } from "zod";

import { restartOnLeaks } from "../graduation/graduation.js";
import { drillChange, openLedger, sliceChange } from "../ledger/ledger.js";
import { AGENT, AGENT_WRITES, type DefineTool } from "../tools.js";
import { grantText, panelBriefText, panelText, standingText, type PanelMember } from "./loop.js";
import { openReviews, standingOf } from "./review.js";

export function loopTools(define: DefineTool): void {
  define("quality_answer", "The implementer's answer to a review's hit: fixed, or rejected with a reason; a rejection of a weakened-test hit may claim it is no weakening at all (noWeakening), recorded only when the weakened-test report confirms it.", z.object({
    hit: z.number().int().describe("The hit, by its number"),
    answer: z.enum(["fixed", "rejected"]),
    reason: z.string().optional().describe("Why the hit is rejected; needed for a rejection"),
    noWeakening: z.boolean().optional().describe("With a rejection of a weakened-test hit: claims the hit is no weakening at all; refused unless the weakened-test report confirms it"),
  }), async ({ hit, answer, reason, noWeakening }, { storytree, library }) => {
    if (answer === "rejected" && reason === undefined) throw new Error("A rejected hit needs its reason.");
    const ledger = await openLedger(storytree);
    await ledger.answer(library.name, hit, answer === "fixed" ? { answer } : { answer, reason: reason!, ...(noWeakening === true ? { noWeakening: true as const } : {}) });
    const leaks = answer === "fixed" ? await restartOnLeaks(library, ledger, [hit]) : [];
    return { text: [`Answered hit ${hit}: ${answer}.`, ...leaks].join("\n"), data: { hit, answer } };
  }, AGENT_WRITES);
  define("quality_standing", "The findings that still stand on an increment's change, in every slice it is reviewed in, each with its slice and the agent that answers it, and each code or test slice with no review of the current change, or that it is ready for the gate.", z.object({
    increment: z.string().min(1).describe("The increment whose change is reviewed"),
    drill: z.boolean().optional().describe("The findings standing on the increment's red-team drill instead of its own change"),
    worktree: z.string().optional().describe("With drill, the scratch worktree whose drill's findings stand"),
  }), async ({ increment, drill, worktree }, { library, storytree, folder }) => {
    const factory = (await import("@storytree/project-and-caller")).factoryFolder().folder;
    const { standing, unmet, failed, inconclusive, onMain, unverified, unreviewed } = await standingOf(await openReviews(storytree), library, drill === true ? drillChange(increment, worktree) : increment, { folder: folder ?? process.cwd(), factory });
    return { text: standingText(standing, unmet, failed, inconclusive, onMain, unverified, unreviewed), data: { standing, unmet, failed, inconclusive, onMain, unverified, ...(unreviewed.length === 0 ? {} : { unreviewed }) } };
  }, AGENT);
  define("quality_grant", "Record the owner's settled answer granting a capped change one more review: the next brief runs once past the review bound, naming the grant (contract 17.13).", z.object({
    increment: z.string().min(1).describe("The increment whose change is capped"),
    question: z.string().min(1).describe("The question the owner settled granting one more review, linking or holding the increment"),
    slice: z.enum(["code", "test", "plan"]).optional().describe("The slice the grant is for, when the change is reviewed in slices: only its next brief runs (contract 17.15)"),
  }), async ({ increment, question, slice }, { library, storytree }) => {
    const change = slice === undefined ? increment : sliceChange(increment, slice);
    const grant = await (await openReviews(storytree)).grant(library, change, question);
    return { text: grantText(change, grant), data: { ...grant } };
  }, AGENT_WRITES);
  define("quality_panel", "The review panel past the bound (contract 17.20, ADR-1423): its brief, or, given its members' verdicts, record its verdict on the latest review: a unanimous grant lets the next brief run once; anything else escalates to the owner.", z.object({
    increment: z.string().min(1).describe("The increment whose change is capped"),
    slice: z.enum(["code", "test", "plan"]).optional().describe("The slice the panel judges, when the change is reviewed in slices (contract 17.15)"),
    members: z.array(z.object({
      role: z.string().min(1).describe("The member's role, as the panel's make-up names it"),
      verdict: z.enum(["grant", "escalate"]),
      reason: z.string().min(1).describe("Why it grants or escalates"),
      ground: z.object({ kind: z.string(), contract: z.string(), gap: z.string(), fix: z.string(), test: z.string() }).partial().optional().describe("To grant over the one contract not met: that contract's id as the findings list it, the test that failed before the fix, and either kind main-gap with what shows the gap on origin/main, or kind own-gap with the fix"),
    })).optional().describe("The panel's members, three or more; with none, the panel's brief"),
  }), async ({ increment, slice, members }, { library, storytree }) => {
    const change = slice === undefined ? increment : sliceChange(increment, slice);
    const reviews = await openReviews(storytree);
    if (members === undefined) return { text: panelBriefText(await reviews.panelBrief(library, change)) };
    const verdict = await reviews.panel(library, change, members as readonly PanelMember[]);
    return { text: panelText(change, verdict), data: { ...verdict } };
  }, AGENT_WRITES);
}
