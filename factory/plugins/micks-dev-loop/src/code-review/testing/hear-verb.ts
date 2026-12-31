import assert from "node:assert/strict";

import type { DoorWords } from "@storytree/library/verbs";
import type { SessionVerbContext } from "@storytree/session-management/verbs";

import { QUALITY_FAMILIES } from "../verbs.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

export interface Hear {
  readonly increment: string;
  readonly ask: string;
  readonly factory?: string;
}

export async function hear(input: Hear, folder: string): Promise<string> {
  const verb = QUALITY_FAMILIES[0]!.verbs.find((one) => (one.command as { name: string }).name === "hear");
  assert.ok(verb, "quality hear is a command");
  const context = { folder, project: "storytree", session: "person:test" } as unknown as SessionVerbContext;
  return (await verb.act(input as never, context, WORDS)).text;
}
