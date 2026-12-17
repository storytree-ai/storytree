import { sessionColour } from "@storytree/session-management/claim-mark";
import { logReading, type LogReading } from "@storytree/session-management/readings";
import type { Line } from "@storytree/library";

export { sessionColour };

export interface ClaimRow {
  id: string;
  stories: string[];
  children: ClaimRow[];
}

export interface SessionWisp {
  session: string;
  story: string;
  colour: string;
  faded: boolean;
  capabilities: string[];
}

export function sessionWisps(rows: readonly ClaimRow[], log: readonly Line[] | LogReading, now: Date, quietMs?: number): SessionWisp[] {
  const judged = quietMs === undefined ? { now } : { now, quietMs };
  const { fold } = logReading(log);
  const sessions = fold.sessions(judged);
  const hooked = new Set(sessions.filter(session => session.hooksRunning).map(session => session.session));
  const claims = fold.claims(judged);
  const quiet = new Set(claims.filter(claim => claim.holder === "idle" && hooked.has(claim.session)).map(claim => claim.session));
  const held = (session: string) => claims.flatMap(claim => (claim.session === session && claim.capability !== undefined ? [claim.capability] : []));
  const heldUnder = (row: ClaimRow): string[] => [...held(row.id), ...row.children.flatMap(heldUnder)];
  return rows.flatMap(row => {
    const capabilities = [...new Set(heldUnder(row))];
    return row.stories.map(story => ({ session: row.id, story, colour: sessionColour(row.id), faded: quiet.has(row.id), capabilities }));
  });
}

export function replayWisps(stages: readonly { at: number; wisps: readonly SessionWisp[] }[], now: number): readonly SessionWisp[] {
  let shown: readonly SessionWisp[] = [];
  for (const stage of stages) if (stage.at <= now) shown = stage.wisps;
  return shown;
}

export interface ClaimTint {
  colour: string;
  faded: boolean;
}

export function claimTints(wisps: readonly SessionWisp[]): Map<string, ClaimTint> {
  const tints = new Map<string, ClaimTint>();
  for (const wisp of wisps) for (const capability of wisp.capabilities) if (!tints.has(capability)) tints.set(capability, { colour: wisp.colour, faded: wisp.faded });
  return tints;
}
