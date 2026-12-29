import { resolve } from "node:path";

import { verb, VerbRefusal } from "@storytree/library/verbs";

import { servedAs, server, sliceOfWord, SLICE_INPUT, type QualityVerbContext } from "../verb-parts.js";

const answerVerb = verb({
  consumers: ["agent"],
  command: { family: "quality", name: "answer", summary: "the implementer's answer to a hit: fixed, or rejected with a reason, marked --no-weakening when the weakened-test report confirms the hit is none", usage: "quality answer <hit> fixed|rejected [--reason …] [--no-weakening]" },
  tool: servedAs("quality_answer"),
  writes: true,
  inputs: {
    hit: { kind: "text", word: 0, describe: "the hit, by its number" },
    how: { kind: "text", word: 1, describe: "fixed or rejected" },
    reason: { kind: "text", optional: true, describe: "why the hit is rejected; needed for a rejection" },
    "no-weakening": { kind: "switch", describe: "with a rejection of a weakened-test hit: it claims the hit is no weakening at all, recorded only when the weakened-test report confirms it" },
  },
  async act({ hit: word, how, reason, "no-weakening": noWeakening }, context: QualityVerbContext) {
    const hit = Number(word);
    if (!Number.isInteger(hit)) throw new VerbRefusal("a hit is named by its number", { misuse: true });
    if (how !== "fixed" && how !== "rejected") throw new VerbRefusal(`a hit is answered fixed or rejected, not ${how}`, { misuse: true });
    if (how === "rejected" && reason === undefined) throw new VerbRefusal("this needs --reason: why the hit is rejected", { misuse: true });
    const { openLedger, restartOnLeaks } = await import("../index.js");
    const ledger = await openLedger(server(context));
    await ledger.answer(context.library.name, hit, how === "fixed" ? { answer: "fixed" } : { answer: "rejected", reason: reason!, ...(noWeakening ? { noWeakening: true as const } : {}) });
    const leaks = how === "fixed" ? await restartOnLeaks(context.library, ledger, [hit]) : [];
    return { text: [`Answered hit ${hit}: ${how}.`, ...leaks].join("\n") };
  },
});
const standingVerb = verb({
  consumers: ["agent"],
  command: { family: "quality", name: "standing", summary: "the findings that still stand on an increment's change, in every slice, each with its slice and the agent that answers it, or that it is ready for the gate" },
  tool: servedAs("quality_standing"),
  inputs: {
    increment: { kind: "text", word: 0, describe: "the increment whose change is reviewed" },
    drill: { kind: "switch", describe: "the findings standing on the increment's red-team drill instead of its own change" },
    checkout: { kind: "text", optional: true, describe: "with --drill, the scratch checkout whose drill's findings stand" },
  },
  async act({ increment, drill, checkout }, context: QualityVerbContext) {
    const { changeFolder, drillChange, openReviews, standingOf, standingText, worktreeChange } = await import("../index.js");
    const change = drill ? drillChange(increment, checkout === undefined ? undefined : resolve(context.folder, checkout)) : increment;
    const claims = context.claims === undefined ? [] : await context.claims();
    const read = drill ? undefined : worktreeChange(changeFolder(context.folder, claims.find((claim) => claim.increment === increment)?.branch, increment));
    const { standing, unmet, failed, inconclusive, onMain, unverified, unreviewed } = await standingOf(await openReviews(server(context)), context.library, change, read);
    return { text: standingText(standing, unmet, failed, inconclusive, onMain, unverified, unreviewed) };
  },
});

const grantVerb = verb({
  consumers: ["agent"],
  command: { family: "quality", name: "grant", summary: "record the owner's settled answer granting a capped change, or one slice of it, one more review", usage: "quality grant <increment> <question> [--slice code|test|plan]" },
  tool: servedAs("quality_grant"),
  writes: true,
  inputs: {
    increment: { kind: "text", word: 0, describe: "the increment whose change is capped" },
    question: { kind: "text", word: 1, describe: "the question the owner settled granting one more review, linking or holding the increment" },
    slice: SLICE_INPUT,
  },
  async act({ increment, question, slice: word }, context: QualityVerbContext) {
    const slice = sliceOfWord(word);
    const { grantText, openReviews, sliceChange } = await import("../index.js");
    const change = slice === undefined ? increment : sliceChange(increment, slice);
    const grant = await (await openReviews(server(context))).grant(context.library, change, question);
    return { text: grantText(change, grant), next: [{ command: `quality brief ${increment}${slice === undefined ? "" : ` --slice ${slice}`}`, why: "the granted review" }] };
  },
});

const panelVerb = verb({
  consumers: ["agent"],
  command: { family: "quality", name: "panel", summary: "the review panel past the bound: its brief, or, given its members' verdicts, record its verdict, granting one more review or escalating to the owner", usage: "quality panel <increment> [--slice code|test|plan] [--members '<JSON array of {role, verdict, reason, ground?}>']" },
  tool: servedAs("quality_panel"),
  writes: true,
  inputs: {
    increment: { kind: "text", word: 0, describe: "the increment whose change is capped" },
    slice: SLICE_INPUT,
    members: { kind: "text", optional: true, describe: "the panel's members, a JSON array of {role, verdict: grant or escalate, reason, ground?: {kind: main-gap, contract, gap, test} or {kind: own-gap, contract, fix, test}}, the ground for granting over a contract not met; with none, the panel's brief" },
  },
  async act({ increment, slice: word, members }, context: QualityVerbContext) {
    const slice = sliceOfWord(word);
    const { openReviews, panelBriefText, panelText, sliceChange } = await import("../index.js");
    const change = slice === undefined ? increment : sliceChange(increment, slice);
    const reviews = await openReviews(server(context));
    if (members === undefined) return { text: panelBriefText(await reviews.panelBrief(context.library, change)) };
    let parsed: unknown;
    try {
      parsed = JSON.parse(members);
    } catch {
      throw new VerbRefusal("--members is a JSON array of {role, verdict, reason, ground?}", { misuse: true });
    }
    const verdict = await reviews.panel(context.library, change, parsed as never);
    return { text: panelText(change, verdict), ...(verdict.verdict === "grant" ? { next: [{ command: `quality brief ${increment}${slice === undefined ? "" : ` --slice ${slice}`}`, why: "the granted review" }] } : {}) };
  },
});

export const loopVerbs = [answerVerb, standingVerb, grantVerb, panelVerb];
