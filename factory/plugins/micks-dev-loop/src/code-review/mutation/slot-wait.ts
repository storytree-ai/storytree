import type { TestRun } from "./mutation.js";

export function slotWaitText(ms: number): string {
  if (ms < 1_000) return "";
  return `waited ${ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`} for a light slot`;
}

export class SlotWait {
  total = 0;

  timing(run: TestRun): TestRun {
    return (root, tests, limitMs, env, options) => run(root, tests, limitMs, env, { ...options, waited: (ms) => { this.total += ms; } });
  }

  since(before: number): { waitedMs?: number } {
    const waitedMs = this.total - before;
    return slotWaitText(waitedMs) === "" ? {} : { waitedMs };
  }

  reason(error: Error, before: number): string {
    return [error.message, slotWaitText(this.total - before)].filter(Boolean).join("; it ");
  }
}
