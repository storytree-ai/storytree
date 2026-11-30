// Capability 3 · Data schema
import { z } from "zod";

const HEAD = { session: z.string(), harness: z.string().optional(), source: z.enum(["tool", "hook"]), folder: z.string().optional() };

const TAIL = { transcript: z.string().optional(), causedBy: z.number().optional(), experiment: z.string().optional(), arm: z.string().optional() };

const BY = { ...HEAD, branch: z.string().optional(), machine: z.string().optional(), ...TAIL };

const AGENT = z.union([z.literal("orchestrator"), z.literal("unknown"), z.object({ subagent: z.string(), type: z.string().optional(), task: z.string().optional() }).strict()]);

export const NEW_LINE = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("session-started"), how: z.string().optional(), ...BY }).strict(),
  z.object({ kind: z.literal("session-ended"), reason: z.string().optional(), ...BY }).strict(),
  z.object({ kind: z.literal("subagent-started"), subagent: z.string(), type: z.string().optional(), task: z.string().optional(), ...BY }).strict(),
  z.object({ kind: z.literal("subagent-ended"), subagent: z.string(), ...BY }).strict(),
  z.object({ kind: z.literal("file-edited"), files: z.array(z.string()), ...BY }).strict(),
  z.object({ kind: z.literal("command-started"), command: z.string(), call: z.string(), limitMs: z.number().optional(), ...BY }).strict(),
  z.object({ kind: z.literal("command-run"), command: z.string(), call: z.string().optional(), ...BY }).strict(),
  z.object({ kind: z.literal("prompt-submitted"), ...BY }).strict(),
  z.object({ kind: z.literal("turn-ended"), background: z.number().optional(), exits: z.literal(true).optional(), ...BY }).strict(),
  z.object({ kind: z.literal("closed-out"), safe: z.boolean(), why: z.string(), running: z.number().optional(), ...BY }).strict(),
  z.object({ kind: z.literal("session-named"), title: z.string(), ...BY }).strict(),
  z.object({ kind: z.literal("pointed"), capability: z.string().optional(), gate: z.string().optional(), why: z.string().optional(), question: z.string().optional(), ...BY }).strict(),
  z.object({ kind: z.literal("tool-requested"), tool: z.string(), call: z.string(), agent: AGENT, ...BY }).strict(),
  z.object({ kind: z.literal("tool-called"), tool: z.string(), ...BY }).strict(),
  z.object({ kind: z.literal("door-answered"), door: z.enum(["tool", "command"]), verb: z.string(), outcome: z.enum(["refused", "unknown", "failed", "answered", "denied-by-arm"]), word: z.string().optional(), named: z.string().optional(), class: z.string().optional(), next: z.array(z.string()), pointedFrom: z.string().optional(), ...BY }).strict(),
  z.object({ kind: z.literal("door-pointer"), where: z.string(), word: z.string(), to: z.string().optional(), others: z.array(z.string()), evidence: z.string(), ...BY }).strict(),
  z.object({ kind: z.literal("door-checked"), since: z.string(), until: z.string(), filed: z.array(z.string()), ...BY }).strict(),
  z.object({ kind: z.literal("door-mounted"), verbs: z.array(z.string()), ...BY }).strict(),
  z.object({ kind: z.literal("process-ran"), process: z.string(), outcome: z.enum(["missed", "failed", "ok", "concern", "skipped"]), note: z.string().optional(), ...BY }).strict(),
  z.object({ note: z.string(), found: z.enum(["search", "link", "id", "shelf"]), read: z.enum(["whole", "peek"]), agent: AGENT.optional(), kind: z.literal("note-read"), ...BY }).strict(),
  z.object({ kind: z.literal("outside-text-read"), what: z.string(), ...BY }).strict(),
  z.object({ reason: z.string(), takenOverFrom: z.string().optional(), quietSince: z.string().optional(), takenBecause: z.enum(["idle", "gone", "restart", "closed-out", "stopped"]).optional(), file: z.string().optional(), under: z.string().optional(), capability: z.string().optional(), increment: z.string().optional(), kind: z.literal("claimed"), ...BY }).strict(),
  z.object({ holder: z.string(), reason: z.string(), file: z.string().optional(), under: z.string().optional(), capability: z.string().optional(), increment: z.string().optional(), kind: z.literal("claim-refused"), ...BY }).strict(),
  z.object({ holder: z.string().optional(), reason: z.string().optional(), capability: z.string().optional(), increment: z.string().optional(), kind: z.literal("released"), ...BY }).strict(),
  z.object({ kind: z.literal("user-allowed"), increment: z.string(), how: z.enum(["command", "prompt", "said"]), capabilities: z.array(z.object({ capability: z.string(), covers: z.array(z.string()) }).strict()), ...BY }).strict(),
  z.object({ kind: z.literal("landed"), capability: z.string(), ...BY }).strict(),
  z.object({ kind: z.literal("closed"), increment: z.string(), disposition: z.enum(["landed", "failed", "withdrawn"]), ...BY }).strict(),
  z.object({ holder: z.string(), branch: z.string(), pr: z.number(), capability: z.string().optional(), increment: z.string().optional(), kind: z.literal("merged"), ...HEAD, machine: z.string().optional(), ...TAIL }).strict(),
  z.object({ kind: z.literal("pr-red"), pr: z.number(), increment: z.string(), conflict: z.boolean(), checks: z.array(z.string()), ...BY }).strict(),
  z.object({ kind: z.literal("queue-red"), pr: z.number(), increment: z.string(), removedAt: z.string(), commit: z.string(), checks: z.array(z.string()), tests: z.array(z.string()), outcome: z.enum(["unknown", "real", "flake", "ahead"]), ...BY }).strict(),
  z.object({ kind: z.literal("ci-rerun"), repo: z.string(), run: z.number(), attempt: z.number(), what: z.enum(["release", "pr", "main"]), ...BY }).strict(),
  z.object({ kind: z.literal("lane-failed"), increment: z.string(), why: z.string(), logs: z.array(z.string()), lane: z.string().optional(), ...BY }).strict(),
  z.object({ kind: z.literal("lane-reoffered"), increment: z.string(), why: z.string(), by: z.string().optional(), ...BY }).strict(),
  z.object({ kind: z.literal("branch-state"), of: z.string(), open: z.boolean(), how: z.enum(["merged", "ahead", "not-ahead", "deleted"]), pr: z.number().optional(), draft: z.literal(true).optional(), checks: z.enum(["passing", "failing", "pending"]).optional(), queued: z.literal(true).optional(), checksSince: z.string().optional(), queuedSince: z.string().optional(), queueWaiting: z.literal(true).optional(), ...BY }).strict(),
  z.object({ kind: z.literal("main-state"), of: z.string(), dirty: z.boolean(), unborn: z.literal(true).optional(), ...BY }).strict(),
  z.object({ kind: z.literal("session-archived"), of: z.string(), app: z.enum(["claude-desktop", "codex"]), ...BY }).strict(),
  z.object({ kind: z.literal("session-unarchived"), of: z.string(), app: z.enum(["claude-desktop", "codex"]), ...BY }).strict(),
  z.object({ kind: z.literal("machine-started"), machine: z.string(), startedAt: z.string(), ...HEAD, branch: z.string().optional(), ...TAIL }).strict(),
  z.object({ kind: z.literal("session-described"), of: z.string(), app: z.enum(["claude-desktop", "codex"]), title: z.string().optional(), status: z.string().optional(), ...BY }).strict(),
  z.object({ kind: z.literal("hook-times"), readings: z.array(z.object({ at: z.string(), harness: z.string(), event: z.string(), total: z.number(), parts: z.object({ startup: z.number().optional(), connect: z.number().optional(), write: z.number().optional(), handoff: z.number().optional() }).strict() }).strict()), ...BY }).strict(),
  z.object({ kind: z.literal("usage-measured"), context: z.object({ tokens: z.number().optional(), window: z.number(), percent: z.number().optional() }).strict(), rateLimits: z.array(z.object({ kind: z.string(), percentUsed: z.number(), resetsAt: z.string().optional() }).strict()), cost: z.object({ usd: z.number() }).strict().optional(), ...BY }).strict(),
  z.object({ kind: z.literal("turn-failed"), reason: z.enum(["error", "refusal"]), limits: z.array(z.string()).optional(), ...BY }).strict(),
]);

export type NewLine = z.infer<typeof NEW_LINE>;

export type LineKind = NewLine["kind"];

export type Line = NewLine & { seq: number; project: string; at: string };

export interface LinesSince {
  lines: Line[];
  cursor: number;
}
