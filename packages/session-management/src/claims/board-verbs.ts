import { verb, VerbRefusal, type Verb, type VerbInputs } from "@storytree/library/verbs";

import type { SessionVerbContext } from "../activity/verb-context.js";
import type { Claim } from "./claims.js";

function partOf(claim: Claim): string {
  return claim.increment !== undefined ? `increment ${claim.increment}` : `capability ${claim.capability}`;
}

function holderOf(claim: Claim): string {
  return `${claim.label} ${claim.session} (${claim.holder}${claim.branch === undefined ? "" : `, on ${claim.branch}`}), since ${claim.since}`;
}

const board = verb({
  command: { family: "noticeboard", name: "noticeboard", summary: "every claim now, or who holds one piece of work", usage: "noticeboard [<increment|capability>]" },
  tool: { absent: "an agent reads who holds what from show_plan" },
  inputs: { id: { kind: "text", word: 0, optional: true, describe: "an increment or a capability: who holds it" } },
  async act({ id }, context: SessionVerbContext) {
    const { log, library, project, folder, session, harness } = context;
    const { boardClaims } = await import("./merges.js");
    const claims = await boardClaims({ log, project, folder, session, ...(harness === undefined ? {} : { harness }), source: "tool", library });
    if (id !== undefined) {
      const held = claims.find((claim) => claim.increment === id || claim.capability === id);
      if (held?.holder !== "live") {
        const { claimRefusal } = await import("./claims.js");
        const refusal = await claimRefusal(context, id, undefined, undefined, claims);
        if (refusal?.refused === "held") {
          const { holderOf: holderWithBinding } = await import("./refusals.js");
          const list = refusal.listedOn === undefined ? "" : ` on the list of ${refusal.listedOn}`;
          return { text: `${id}: held by ${holderWithBinding(refusal.holder, refusal.heldFor)}, through capability ${refusal.through}${list}.` };
        }
      }
      return { text: held === undefined ? `${id}: nobody holds it.` : `${id}: held by ${holderOf(held)}: ${held.reason}` };
    }
    if (claims.length === 0) return { text: "Nobody holds anything right now." };
    const lines = claims.map((claim) => `  - ${partOf(claim)}  ${holderOf(claim)}: ${claim.reason}`);
    return { text: [`${claims.length} claim${claims.length === 1 ? "" : "s"} now:`, ...lines].join("\n") };
  },
});

const LOG_LINES = 20;

function instant(flag: string, given: string | undefined): string | undefined {
  if (given === undefined) return undefined;
  const at = Date.parse(given);
  if (Number.isNaN(at)) throw new VerbRefusal(`${flag} takes a time, such as 2026-11-05T19:21:53Z`, { misuse: true });
  return new Date(at).toISOString();
}

const log = verb({
  command: {
    family: "noticeboard",
    name: "log",
    summary: "the activity log's latest lines and their causes, for a session or holder over a window; --full keeps complete commands",
    usage: "noticeboard log [--session <id>] [--holder <session>] [--since <time>] [--until <time>] [--limit <n>] [--full]",
  },
  tool: { absent: "the activity log's lines are read from a terminal" },
  inputs: {
    session: { kind: "text", optional: true, describe: "only this session's lines" },
    holder: { kind: "text", optional: true, describe: "only lines naming this session as a claim's holder: what ended its claims" },
    since: { kind: "text", optional: true, describe: "only lines written at this time or later" },
    until: { kind: "text", optional: true, describe: "only lines written at this time or earlier" },
    limit: { kind: "text", optional: true, describe: `how many of the latest lines, ${LOG_LINES} unless told` },
    full: { kind: "switch", describe: "complete commands, not clipped" },
  },
  async act({ session, holder, since: from, until: to, limit: given, full }, { log: activity, project }: SessionVerbContext) {
    const limit = Number(given ?? LOG_LINES);
    if (!Number.isSafeInteger(limit) || limit < 1) throw new VerbRefusal("--limit takes a whole number, 1 or more", { misuse: true });
    const since = instant("--since", from);
    const until = instant("--until", to);
    const lines = await activity.lines(project, {
      ...(session === undefined ? {} : { sessions: [session] }),
      ...(holder === undefined ? {} : { where: { holder } }),
      ...(since === undefined ? {} : { since }),
      ...(until === undefined ? {} : { until }),
      newest: limit,
    });
    if (lines.length === 0) {
      if (session !== undefined) return { text: `The activity log has no lines for ${session}.` };
      return { text: holder === undefined && since === undefined && until === undefined ? "The activity log has no lines yet." : "The activity log has no lines that match." };
    }
    const { fullLineText, lineText } = await import("../activity/text.js");
    return { text: lines.map(full ? fullLineText : lineText).join("\n") };
  },
});

export const NOTICEBOARD_VERBS: readonly Verb<VerbInputs, SessionVerbContext>[] = [log];
export const NOTICEBOARD_BOARD: Verb<VerbInputs, SessionVerbContext> = board;
