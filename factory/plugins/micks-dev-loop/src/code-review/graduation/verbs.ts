import { verb, VerbRefusal } from "@storytree/library/verbs";

import { servedAs, type QualityVerbContext } from "../verb-parts.js";

const graduateVerb = verb({
  baseSet: "process_149fd1d4a889 · Graduate a check into the linter",
  consumers: ["agent"],
  command: { family: "quality", name: "graduate", summary: "record that a part of a check, or with --whole all of it, is now enforced by a deterministic check in Architecture checks, on trial beside the reviewer; or, with --strike, the owner's strike of a part on trial off the review brief", usage: "quality graduate <check> --part … (--enforced-by <guardrails check> [--whole] [--arc <arc>] | --strike)" },
  tool: servedAs("graduate_check"),
  writes: true,
  inputs: {
    check: { kind: "text", word: 0, describe: "the check that graduates" },
    part: { kind: "text", describe: "the part of the check Architecture checks now enforces" },
    "enforced-by": { kind: "text", optional: true, describe: "the graduated check in Architecture checks that enforces it" },
    whole: { kind: "switch", describe: "the part is all of the check, so it leaves the review brief once struck" },
    arc: { kind: "text", optional: true, describe: "the arc an increment is parked on when the part leaks past its check on trial" },
    strike: { kind: "switch", describe: "the owner's strike: the part, on trial, leaves the review brief" },
  },
  async act({ check, part, "enforced-by": enforcedBy, whole, arc, strike: striking }, context: QualityVerbContext) {
    const { checks, checksText, graduate, strike } = await import("../index.js");
    const reading = async () => checksText((await checks(context.library)).filter(({ id }) => id === check));
    if (striking) {
      if (enforcedBy !== undefined || whole || arc !== undefined) throw new VerbRefusal("a strike names only the check and its part on trial", { misuse: true });
      await strike(context.library, check, part);
      return { text: `Struck "${part}" of ${check} off the review brief.\n${await reading()}` };
    }
    if (enforcedBy === undefined) throw new VerbRefusal("name the graduated check in Architecture checks that enforces the part, with --enforced-by", { misuse: true });
    await graduate(context.library, check, { part, enforcedBy, ...(whole ? { whole: true as const } : {}), ...(arc === undefined ? {} : { arc }) });
    return { text: `Graduated ${whole ? "all" : "part"} of ${check}, on trial beside the reviewer.\n${await reading()}` };
  },
});

export const graduationVerbs = [graduateVerb];
