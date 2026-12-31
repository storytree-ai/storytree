import type { Holds } from "../../work-states/work-reads.js";
import { agentsOnBoard, type ArcWork } from "../../agents/agents.js";
import { claimedNow, claimWaitsNow } from "../../board/board.js";
import type { ArcVerbContext } from "./context.js";

export async function holdsNow(context: ArcVerbContext, unread: Holds): Promise<Holds> {
  if (!Object.values(unread.waits).some((holds) => holds.some(({ claim }) => claim === true))) return unread;
  const now = Date.now();
  const agents = agentsOnBoard(await context.sessions.reading(context, now), new Date(now)).all;
  const held = [...new Set(agents.flatMap(({ holder, increment }) => (holder === "live" && increment !== undefined ? [increment] : [])))];
  const increments = (await Promise.all(held.map((id) => context.library.get(id)))).flatMap((record) => (record === null ? [] : [record as unknown as ArcWork]));
  return { ...unread, waits: claimWaitsNow(unread.waits, claimedNow(agents, increments)) };
}
