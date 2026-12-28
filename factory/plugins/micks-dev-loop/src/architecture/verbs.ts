import type { Verb, VerbFamily, VerbPlace } from "@storytree/library/verbs";

const check: Verb<{}, VerbPlace> = {
  command: { family: "check", name: "check", summary: "run storytree's package and allocation rules and the graduated checks (self-equal assertions, unkinded skips) over this checkout; exits 1 when any is broken", usage: "check" },
  tool: { absent: "a user's CI runs the check from a terminal" },
  inputs: {},
  callerless: true,
  async act(_input, { folder }) {
    const { check, checkoutOf } = await import("./check.js");
    const { VerbRefusal } = await import("@storytree/library/verbs");
    const report = await check(checkoutOf(folder));
    if (!report.passed) throw new VerbRefusal(report.text);
    return { text: report.text };
  },
};

export const CHECK_FAMILIES: readonly VerbFamily<VerbPlace>[] = [
  { name: "check", summary: "storytree's package and allocation rules and the graduated checks (self-equal assertions, unkinded skips), run over this checkout", order: 9, verbs: [], bare: check },
];
