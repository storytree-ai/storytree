import type { Library } from "@storytree/library";
import { inProject } from "@storytree/library/verbs";

import { closeRefusal, increments, type Claim, type ClaimAnswer, type ClaimContext, type Held } from "./claims.js";

export async function refusalText(library: Library, id: string, answer: Exclude<ClaimAnswer, { ok: true }>): Promise<string> {
  switch (answer.refused) {
    case "held":
      return `${await titleOf(library, id)} is held by ${holderOf(answer.holder, answer.heldFor)}. Pick other work: nobody queues${
        id.startsWith("capability_") ? `. To have your increment wait for it, wait on its claim (set_wait with on: ${id}), which clears the moment its holder releases it (ADR-1228)`
          : answer.heldFor.length === 0 ? "" : `; this is free once ${answer.heldFor[0]} closes`}.`;
    case "closed":
      return `${await titleOf(library, id)} is closed: there is nothing left to claim. Pick other work.`;
    case "waiting": {
      const waits = answer.waits.map((wait) =>
        wait.onOwner === true ? `${wait.increment} is waiting on the owner: it is held on their open question ${wait.on}`
          : wait.waitsFor !== undefined ? `${wait.increment} waits for ${wait.on}: ${wait.reason}${wait.checkBack === undefined ? "" : ` (check back ${wait.checkBack})`}`
          : `${wait.increment} waits on ${wait.on} (${wait.reason})${wait.forGood ? ", which will never release" : ""}`,
      );
      return `${await titleOf(library, id)} is waiting work: ${waits.join("; ")}. Pick other work until it releases.`;
    }
    case "unknown-capability":
      return `There is no capability or increment ${id}${inProject(library.name)}; plan it first, or find its id with show_plan.`;
  }
}

export async function closeRefusalText(context: ClaimContext, increment: string): Promise<string | undefined> {
  const refused = await closeRefusal(context, increment);
  if (refused === undefined) return undefined;
  return `${await titleOf(context.library, increment)} is held by ${holderOf(refused.holder, refused.heldFor)}, and only its holder closes it. Release what you still hold and end: its holder, the watcher or the owner closes it.`;
}

export function holderOf(claim: Claim, heldFor: readonly string[] = []): string {
  return `${claim.label} session ${claim.session}${heldFor.length === 0 ? "" : ` for ${heldFor.join(", ")}`} (${claim.reason})${claim.binds === undefined ? "" : `; binds: ${claim.binds}`}`;
}

export function heldThrough({ holder, heldFor, through, listedOn }: Held): string {
  return `held by ${holderOf(holder, heldFor)}, through capability ${through}${listedOn === undefined ? "" : ` on the list of ${listedOn}`}`;
}

export async function capabilityNode(library: Library, id: string): Promise<{ readonly title: string; readonly status: string } | undefined> {
  for (const story of (await library.projectTree()).stories) {
    const found = story.capabilities.find((node) => node.id === id);
    if (found !== undefined) return found;
  }
  return undefined;
}

export async function titleOf(library: Library, id: string): Promise<string> {
  const found = await capabilityNode(library, id);
  if (found !== undefined) return `"${found.title}" (${id})`;
  const increment = (await increments(library)).find((one) => one.id === id);
  return increment === undefined ? id : `"${increment.fields.title}" (${id})`;
}
