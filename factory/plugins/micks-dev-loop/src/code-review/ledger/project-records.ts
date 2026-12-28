import type { Storytree } from "@storytree/library";

import { storyMutation } from "../mutation/mutation.js";
import { forgetProjectQuality } from "./ledger.js";
import { reviewRounds, reviewSlices } from "./rounds.js";

export interface ProjectRecords {
  readonly name: string;
  forget(server: Storytree, project: string): Promise<void>;
  reviewRounds?(server: Storytree, project: string, increments: readonly string[]): Promise<ReadonlyMap<string, number>>;
  reviewSlices?(server: Storytree, project: string, increments: readonly string[]): Promise<ReadonlyMap<string, { code: number; test: number; plan: number }>>;
  storyMutation?(root: string, packages: readonly string[], options: { cap: number; budgetMs: number }): Promise<{ planted: number; caught: number; judged: number; ms: number }>;
}

export const projectRecords: readonly ProjectRecords[] = [{ name: "QA ledger", forget: forgetProjectQuality, reviewRounds, reviewSlices, storyMutation }];
