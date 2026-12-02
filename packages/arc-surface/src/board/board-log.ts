import type { Line } from "@storytree/library";

interface ClaimOn {
  session: string;
  harness?: string;
  label: string;
  reason: string;
  since: string;
  branch?: string;
  holder: "live" | "idle";
  quiet?: { since: string; because: string };
  binds?: string;
  under?: string;
}

export type BoardClaim = ClaimOn & ({ capability: string; increment?: undefined } | { increment: string; capability?: undefined });

export interface BoardSession {
  session: string;
  label: string;
  startedAt: string;
  lastSeenAt: string;
  hooksRunning: boolean;
  machine?: string;
}

export interface BoardPull {
  number: number;
  draft: boolean;
  checks?: "pending" | "passing" | "failing";
  queued: boolean;
  checksSince?: string;
  queuedSince?: string;
  queueWaiting?: true;
  at: string;
}

export interface BoardJudged {
  readonly now: Date;
  readonly quietMs?: number;
}

export interface BoardFold {
  sessions(judged: BoardJudged): readonly BoardSession[];
  claims(judged: BoardJudged): readonly BoardClaim[];
  openPull(pr: number): BoardPull | undefined;
}

export interface BoardLog {
  readonly fold: BoardFold;
  readonly lines: readonly Line[];
}

export function pullOf(session: string): number | undefined {
  const pr = /^pull-request-(\d+)$/.exec(session)?.[1];
  return pr === undefined ? undefined : Number(pr);
}

export function inCi(pull: { readonly checks?: BoardPull["checks"] | undefined; readonly queued: boolean }): boolean {
  return pull.queued || pull.checks === "pending";
}
