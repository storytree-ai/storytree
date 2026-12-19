import { z } from "zod";

import { route } from "@storytree/project-and-caller";

import { recordHookEvent, type ReachLog } from "./hooks.js";

interface HarnessCall {
  readonly reach: ReachLog;
  readonly locate: Parameters<typeof recordHookEvent>[3];
}

interface ToolAnswer {
  readonly text: string;
  readonly data?: Record<string, unknown>;
}

type DefineForHarness = <S extends z.ZodObject>(name: string, description: string, input: S, act: (args: z.output<S>, call: HarnessCall) => Promise<ToolAnswer>) => void;

export interface ToolExtension {
  readonly registerHarnessTools?: (define: DefineForHarness) => void;
}

export const hookToolParts = [(): ToolExtension => hookTools()];

export function hookTools(): ToolExtension {
  return {
    registerHarnessTools(define) {
      define("hook_event", "For harnesses, not the model: never call this yourself. A harness hands storytree one hook event here, its hook input as the command hook reads it, and storytree records it once, whichever way it came.", z.object({
        harness: z.string().min(1).describe("The harness the event is from, as its command hook names it: claude-code, codex, cursor, pi, antigravity or its own name"),
        input: z.record(z.string(), z.unknown()).describe("The hook's input, as the harness gives its command hook"),
      }), async ({ harness, input }, { reach, locate }) => {
        const { recorded, waiting } = await recordHookEvent(harness, input, reach, locate);
        return { text: "", data: { recorded, waiting } };
      });
      define("heartbeat", "For harnesses, not the model: never call this yourself. A harness's own timer says here that its session is alive, or with ended that it ended, so storytree reads a session whose beats stopped as gone within about a minute.", z.object({
        session: z.string().min(1).describe("The harness's id for the session"),
        cwd: z.string().min(1).describe("The session's folder, which names its project"),
        ended: z.boolean().optional().describe("The session ended: its last word"),
        lane: z.boolean().optional().describe("The session is a pool lane's engine, which messages may be sent to"),
        increment: z.string().min(1).optional().describe("The increment the session's fire named, kept by later beats that name none"),
        started: z.object({
          head: z.string().min(1).optional(),
          hook: z.object({ ok: z.boolean(), error: z.string().optional() }).optional(),
          library: z.object({ reachable: z.boolean(), error: z.string().optional() }).optional(),
        }).optional().describe("What the harness found as the session started: the head commit, the SessionStart hook's outcome and whether the library was reachable; the first a session sends is kept"),
      }), async ({ session, cwd, ended, lane, increment, started }, { reach, locate }) => {
        const where = route(cwd, locate);
        if (where.status !== "routed") return { text: "", data: { recorded: false } };
        try {
          await (await reach(where)).beats.beat(where.project, session, { ended: ended === true, lane: lane === true, ...(increment === undefined ? {} : { increment }), ...(started === undefined ? {} : { started }) });
          return { text: "", data: { recorded: true } };
        } catch {
          return { text: "", data: { recorded: false } };
        }
      });
      define("lane_messages", "For harnesses, not the model: never call this yourself. A pool lane's mod takes the messages sent it while it runs: after a tool call (at: tool) the steers, and at its turn's end (at: stop) the follow-ups too, each once, answered as the one text to hand its model, or none.", z.object({
        session: z.string().min(1).describe("The harness's id for the lane's session"),
        cwd: z.string().min(1).describe("The session's folder, which names its project"),
        at: z.enum(["tool", "stop"]).describe("Where the lane is: at a tool call's end, or at its turn's end"),
        before: z.number().optional().describe("When the harness stops waiting for the answer, in ms since the epoch: nothing is taken that cannot be answered by then"),
      }), async ({ session, cwd, at, before }, { reach, locate }) => {
        const where = route(cwd, locate);
        if (where.status !== "routed") return { text: "" };
        try {
          const taken = await (await reach(where)).messages.take(where.project, session, at, before);
          const { deliveryText } = await import("../sessions/message-lane.js");
          return { text: deliveryText(taken) };
        } catch {
          return { text: "" };
        }
      });
    },
  };
}
