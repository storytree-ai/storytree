import { verb } from "@storytree/library/verbs";

import { servedAs, type QualityVerbContext } from "../verb-parts.js";

const checksVerb = verb({
  consumers: ["agent"],
  command: { family: "quality", name: "checks", summary: "every live quality control check: its question and the notes it enforces" },
  tool: servedAs("quality_checks"),
  inputs: {},
  async act(_input, context: QualityVerbContext) {
    const { checks, checksText } = await import("../index.js");
    const reading = await checks(context.library);
    return {
      text: checksText(reading),
      ...(reading.length === 0 ? {} : { next: [{ command: "library read <check>", why: "read one check whole" }] }),
    };
  },
});

export const checksVerbs = [checksVerb];
