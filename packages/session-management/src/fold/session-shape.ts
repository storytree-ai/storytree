import type { Tier } from "@storytree/project-and-caller/caller";
import type { Beat } from "../activity/session-beats.js";

export type SessionState = "working" | "waiting" | "ended" | "gone";
export type Listing = "listed" | "done" | "hidden";

export interface CloseOut {
  safe: boolean;
  why: string;
  at: string;
  verified: boolean;
  needsYou?: string;
}

export type SessionApp = "claude-desktop" | "codex";

export interface RunningCommand {
  command: string;
  since: string;
}

export interface Session {
  session: string;
  harness?: string;
  label: string;
  folder?: string;
  machine?: string;
  model?: string;
  worktrees: string[];
  startedAt: string;
  lastSeenAt: string;
  state: SessionState;
  hooksRunning: boolean;
  tier: Tier;
  branches: string[];
  openWork: string[];
  branchesByFolder: BranchInFolder[];
  running: RunningCommand[];
  app?: SessionApp;
  archived: boolean;
  title?: string;
  name?: string;
  status?: string;
  closeOut?: CloseOut;
  listing: Listing;
}

export interface BranchInFolder {
  folder?: string;
  branch: string;
  open: boolean;
  pr?: PullState;
}

export interface PullState {
  number: number;
  draft: boolean;
  checks?: "pending" | "passing" | "failing";
  queued: boolean;
  checksSince?: string;
  queuedSince?: string;
  queueWaiting?: true;
}

export interface SessionOptions {
  readonly now?: Date;
  readonly quietMs?: number;
  readonly leaveMs?: number;
  readonly beats?: ReadonlyMap<string, Beat>;
}
