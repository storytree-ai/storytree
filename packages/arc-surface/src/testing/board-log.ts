import type { Line } from "@storytree/library";
import type { BoardClaim, BoardLog, BoardPull, BoardSession } from "../agents/board-log.js";

export interface BoardData {
  readonly claims?: readonly BoardClaim[];
  readonly sessions?: readonly BoardSession[];
  readonly pulls?: readonly BoardPull[];
  readonly lines?: readonly Line[];
}

export function boardLog({ claims = [], sessions = [], pulls = [], lines = [] }: BoardData = {}): BoardLog {
  return { lines, fold: { sessions: () => sessions, claims: () => claims, openPull: (pr) => pulls.find(({ number }) => number === pr) } };
}
