import type { Library, Storytree } from "@storytree/library";
import { verb, VerbRefusal, type VerbContext } from "@storytree/library/verbs";

import { ghProtection, SYSTEMS, wirePipeline, type PipelineJob, type System } from "./pipeline.js";

export interface PipelineVerbContext extends VerbContext {
  readonly library: Library;
  readonly server: Storytree;
  pipelineJobs?(): Promise<readonly PipelineJob[]>;
}

const NO_TOOL = { absent: "its tool is wire_pipeline" };

export const WIRE_PIPELINE = verb({
  consumers: ["user"],
  command: {
    family: "pipeline", name: "wire", usage: "pipeline wire <folder> --test <command> [--install <command>] [--systems linux,macos,windows]",
    summary: "write a checkout's CI workflow: its tests and the checks storytree's parts contribute; branch protection is only proposed, never turned on",
  },
  tool: NO_TOOL,
  inputs: {
    folder: { kind: "text", word: 0, describe: "the checkout to wire" },
    test: { kind: "text", describe: "the command that runs its tests, as its CI should run it" },
    install: { kind: "text", optional: true, describe: "the command that installs its dependencies first" },
    systems: { kind: "text", optional: true, describe: "the systems to test on, comma separated: linux, macos, windows; linux when not given" },
  },
  async act({ folder, test, install, systems }, context: PipelineVerbContext) {
    const chosen = (systems ?? "linux").split(",").map((system) => system.trim());
    const unknown = chosen.filter((system) => !Object.hasOwn(SYSTEMS, system));
    if (unknown.length > 0) throw new VerbRefusal(`${unknown.join(", ")} is not a system: choose from ${Object.keys(SYSTEMS).join(", ")}.`, { misuse: true });
    const jobs = (await context.pipelineJobs?.()) ?? [];
    const wired = await wirePipeline({ here: context.folder, folder, storytree: context.server, project: context.project, test, install, systems: chosen as System[], readProtection: ghProtection, jobs });
    return { text: wired.text, data: wired.data };
  },
});
