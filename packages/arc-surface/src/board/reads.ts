import type { Changes, LinesSince, PrCutover } from "@storytree/library";
import type { BoardArcView, DayWindow, Holds } from "../work-states/work-reads.js";
import type { BoardSnapshot } from "./board.js";
import { recentWindow } from "./closed-range.js";

export interface BoardReads {
  changesSince(project: string, cursor: number): Promise<Changes>;
  linesSince(project: string, cursor: number): Promise<LinesSince>;
  boardArcs(project: string, closed: DayWindow): Promise<readonly BoardArcView[]>;
  closedArcs(project: string, window: DayWindow): Promise<readonly BoardArcView[]>;
  holds(project: string): Promise<Holds>;
  idleAfterMs?(): Promise<number>;
  prCutover?(project: string): Promise<PrCutover | undefined>;
}
export async function readBoard(project: string, reads: BoardReads, now: number = Date.now()): Promise<BoardSnapshot> {
  const [arcs, { waits, heldOn, waitsFor }, cutover] = await Promise.all([reads.boardArcs(project, recentWindow(now)), reads.holds(project), reads.prCutover?.(project)]);
  return { arcs: [...arcs], waits: { ...waits }, heldOn: { ...heldOn }, waitsFor: { ...waitsFor }, ...(cutover ? { cutover } : {}) };
}
