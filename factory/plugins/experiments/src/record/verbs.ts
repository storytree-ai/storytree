import { verb, VerbRefusal, type VerbFamily } from "@storytree/library/verbs";

import { ARM_FAMILY } from "../arm-verbs.js";
import { BENCH_FAMILY } from "../bench-verbs.js";

const freezeVerb = verb({
  consumers: ["agent"],
  range: { days: 180, why: "it is called once per experiment and experiments are months apart; 180 days is as far back as the activity log is kept" },
  command: { family: "experiment", name: "freeze", summary: "freeze an experiment before it runs: stamp the time, after which only its outcome may be added (ADR-1064 D5)", usage: "experiment freeze <experiment>" },
  tool: { absent: "an experiment is frozen once, by whoever pre-registers it, at the command line" },
  writes: true,
  inputs: { experiment: { kind: "text", word: 0, describe: "the experiment record to freeze" } },
  async act({ experiment }, context) {
    const { ExperimentRefusal, freeze } = await import("./record.js");
    try {
      const stamp = await freeze(context.library, experiment, context.writer!);
      return { text: `Froze experiment ${experiment} at ${stamp}: from now on only its outcome may be added.`, next: [{ command: `library read ${experiment}`, why: "read the frozen record" }] };
    } catch (error) {
      if (error instanceof ExperimentRefusal) throw new VerbRefusal(error.message);
      throw error;
    }
  },
});

export const EXPERIMENT_FAMILIES: readonly VerbFamily[] = [{
  name: "experiment",
  summary: "write an experiment down before it runs and give its arms throwaway libraries (ADR-1064)",
  order: 27,
  verbs: [freezeVerb],
  families: [ARM_FAMILY, BENCH_FAMILY],
}];
