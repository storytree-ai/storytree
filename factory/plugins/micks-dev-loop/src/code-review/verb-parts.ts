import { VerbRefusal, type VerbContext } from "@storytree/library/verbs";

import type { Slice } from "./checks/checks.js";

export interface QualityVerbContext extends VerbContext {
  readonly log: unknown;
  readonly claims?: () => Promise<readonly { readonly increment: string; readonly branch?: string }[]>;
}

export const NO_TOOL = { absent: "this package's tool parts serve the same work on the MCP server (quality_checks and the rest)" };

export function servedAs(twin: string): typeof NO_TOOL & { readonly twin: string } {
  return { ...NO_TOOL, twin };
}

export function server(context: VerbContext): NonNullable<VerbContext["server"]> {
  if (context.server === undefined) throw new VerbRefusal("the QA ledger is kept on the library server, which this door has not opened");
  return context.server;
}

export const SLICE_INPUT = { kind: "text", optional: true, describe: "review one slice of the change: test, its test code alone, by the test reviewer; code, every other path, by the code reviewer; plan, the increment's plan alone, by the plan reviewer, with no checkout; with none, the whole change" } as const;

export function sliceOfWord(word: string | undefined): Slice | undefined {
  if (word === undefined || word === "code" || word === "test" || word === "plan") return word;
  throw new VerbRefusal(`--slice is code or test, not ${word}`, { misuse: true });
}

export function refusePlanInputs({ diff, checkout, also, drill }: { diff?: string | undefined; checkout?: string | undefined; also?: readonly string[] | undefined; drill?: boolean | undefined }): void {
  if (diff === undefined && checkout === undefined && (also ?? []).length === 0 && drill !== true) return;
  throw new VerbRefusal("the plan slice is reviewed from its increment alone: give no diff, no checkout, no other half (also) and no drill", { misuse: true });
}
