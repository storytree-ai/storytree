import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";

import { VerbRefusal, type DoorWords, type Verb, type VerbInputs } from "@storytree/library/verbs";

import { sessionTools, type ToolCall } from "../index.js";
import type { SessionVerbContext } from "../sessions/verbs.js";
import { withWorld } from "../testing/claims-world.js";
import { arcSessions } from "./arc-sessions.js";
import { WORKSPACE_FAMILIES } from "./verbs.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

test("5.138 · Claiming, landing or making a workspace for an id the plan does not hold is refused naming the project searched", async () => {
  await withWorld(async ({ log, library, project }) => {
    const [capability, increment] = ["capability_000000000000", "increment_000000000000"];
    const folder = tmpdir();
    const context = { log, library, project, session: "claude-1", harness: "claude-code", folder, writer: { actor: "session:claude-1" } } as unknown as SessionVerbContext;
    const [{ verbs, bare }] = WORKSPACE_FAMILIES as [(typeof WORKSPACE_FAMILIES)[number]];
    const command = (name: string, input: Record<string, unknown>) =>
      ([...verbs, bare!].find((one) => "name" in one.command && one.command.name === name) as Verb<VerbInputs, SessionVerbContext>).act(input as never, context, WORDS).then(
        (answer) => `answered: ${answer.text}`,
        (error: unknown) => (error instanceof VerbRefusal ? error.message : `failed: ${String(error)}`),
      );
    const acts = new Map<string, (args: Record<string, unknown>, call: ToolCall) => Promise<{ text: string; refused?: boolean }>>();
    sessionTools().registerTools?.((name, _description, _input, act) => { acts.set(name, act as never); });
    const call = { library, log, project, caller: { session: "claude-1", harness: "claude-code" }, folder, quietMs: 60_000, writer: {} } as unknown as ToolCall;
    const tool = async (name: string, input: Record<string, unknown>) => {
      const answer = await acts.get(name)!(input, call).catch((error: unknown) => ({ refused: false, text: `failed: ${String(error)}` }));
      return answer.refused === true ? answer.text : `answered: ${answer.text}`;
    };
    const reason = "building it";

    const byCommand = (id: string) => `There is no capability or increment ${id} in project "${project}". Find its id with storytree tree.`;
    const byTool = (id: string) => `There is no capability or increment ${id} in project "${project}"; plan it first, or find its id with show_plan.`;
    const cleared = await arcSessions(log).claimClearingOwnerWait(context, increment, reason);

    assert.deepEqual(
      {
        claim: await command("claim", { work: [capability], reason }),
        claimSeveral: await command("claim", { work: [capability, increment], reason }),
        workspace: await command("workspace", { work: increment, reason }),
        attach: await command("attach", { work: increment, reason }),
        claimClearingOwnerWait: cleared.ok ? "cleared" : cleared.refused,
        claimTool: await tool("claim", { capability, reason }),
        claimToolIncrement: await tool("claim", { increment, reason }),
        claimToolSeveral: await tool("claim", { capabilities: [capability], reason }),
        makeWorkspaceTool: await tool("make_workspace", { increment, reason }),
        attachWorkspaceTool: await tool("attach_workspace", { capability, reason }),
        landTool: await tool("land", { capability }),
      },
      {
        claim: byCommand(capability),
        claimSeveral: `${byCommand(capability)}\nNone of ${capability}, ${increment} is held by this call.`,
        workspace: byCommand(increment),
        attach: `${byCommand(increment)} The app's worktree is kept.`,
        claimClearingOwnerWait: byCommand(increment),
        claimTool: byTool(capability),
        claimToolIncrement: byTool(increment),
        claimToolSeveral: `${byTool(capability)} You hold none of the 1 you asked for.`,
        makeWorkspaceTool: byTool(increment),
        attachWorkspaceTool: `${byTool(capability)} The worktree is kept.`,
        landTool: `There is no capability ${capability} in project "${project}".`,
      },
    );
  });
});
