import { verb, VerbRefusal } from "@storytree/library/verbs";

import { servedAs, server, type QualityVerbContext } from "../verb-parts.js";

const ledgerVerb = verb({
  consumers: ["agent"],
  command: { family: "quality", name: "ledger", summary: "the QA ledger's counts: per check and package, the reviews that ran it and its hits by answer, and each graduated part's trial; given --since, --verdict or --check, the hits and drive readings they keep", usage: "quality ledger [--since <date>] [--verdict <verdict>] [--check <check>] [--drill]" },
  tool: servedAs("quality_ledger"),
  inputs: {
    since: { kind: "text", optional: true, describe: "only rows recorded on or after this date, as 2026-11-01" },
    verdict: { kind: "text", optional: true, describe: "only drive readings of this verdict (passed, failed, inconclusive), or only hits of this answer (fixed, rejected, unanswered)" },
    check: { kind: "text", optional: true, describe: "only hits of this check and drive readings of this guardrail" },
    drill: { kind: "switch", describe: "only red-team drills' reviews, which every other reading leaves out" },
  },
  async act({ since, verdict, check, drill }, context: QualityVerbContext) {
    const { ledgerText, listedText, openLedger, trials, trialsText } = await import("../index.js");
    const ledger = await openLedger(server(context));
    if (since !== undefined || verdict !== undefined || check !== undefined) {
      const filter = { since, verdict, check, drill };
      try {
        return { text: listedText(filter, await ledger.listed(context.library.name, filter)) };
      } catch (error) {
        if (/^(since|verdict) is/.test((error as Error).message)) throw new VerbRefusal((error as Error).message, { misuse: true });
        throw error;
      }
    }
    if (drill) return { text: ledgerText(await ledger.reading(context.library.name, { drill }), { drill }) };
    return { text: [ledgerText(await ledger.reading(context.library.name)), ...trialsText(await trials(context.library, ledger))].join("\n") };
  },
});

const loadVerb = verb({
  consumers: ["agent"],
  command: { family: "quality", name: "load", summary: "the QA ledger's load per review slice: the reviews taken, their briefs' mean size, the hits they made and the mean minutes from brief to take", usage: "quality load [--since <date>]" },
  tool: servedAs("quality_load"),
  inputs: {
    since: { kind: "text", optional: true, describe: "only reviews taken on or after this date, as 2026-11-01" },
  },
  async act({ since }, context: QualityVerbContext) {
    const { loadText, openLedger } = await import("../index.js");
    try {
      return { text: loadText(await (await openLedger(server(context))).load(context.library.name, { since }), since) };
    } catch (error) {
      if (/^since is/.test((error as Error).message)) throw new VerbRefusal((error as Error).message, { misuse: true });
      throw error;
    }
  },
});

export const ledgerVerbs = [ledgerVerb, loadVerb];
