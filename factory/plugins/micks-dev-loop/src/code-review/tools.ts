import type { Library, Storytree } from "@storytree/library";
import type { z } from "zod";

import { checksTools } from "./checks/tools.js";
import { graduationTools } from "./graduation/tools.js";
import { ledgerTools } from "./ledger/tools.js";
import { loopTools } from "./review/loop-tools.js";
import { reviewTools } from "./review/tools.js";

export interface ToolCall {
  readonly library: Library;
  readonly storytree: Storytree;
  readonly project: string;
  readonly log?: unknown;
  readonly folder?: string;
}

export interface ToolAnswer {
  readonly text: string;
  readonly data?: Record<string, unknown>;
}

export type DefineTool = <S extends z.ZodObject>(name: string, description: string, input: S, act: (args: z.output<S>, call: ToolCall) => Promise<ToolAnswer>, options?: { readonly consumers?: readonly ("agent" | "user")[]; readonly writes?: true }) => void;

export const AGENT = { consumers: ["agent"] } as const;

export const AGENT_WRITES = { ...AGENT, writes: true } as const;

export interface ToolExtension {
  readonly registerTools?: (define: DefineTool) => void;
  readonly instructions?: string;
}

export const qualityToolParts = [(): ToolExtension => qualityTools()];

export function qualityTools(): ToolExtension {
  return {
    registerTools(define) {
      for (const register of [checksTools, ledgerTools, reviewTools, loopTools, graduationTools]) register(define);
    },
  };
}
