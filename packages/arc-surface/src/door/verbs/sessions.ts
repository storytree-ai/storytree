import type { SchemaRecord } from "@storytree/library";
import type { VerbContext } from "@storytree/library/verbs";

import type { BoardClaim, BoardLog } from "../../agents/board-log.js";

export type PresentAnswer =
  | { ok: true; since: string }
  | { ok: false; refused: "presenting"; presenter: { readonly session: string; readonly label: string; readonly since: string } }
  | { ok: false; refused: "settled" | "unprepared" | "unknown-question"; question: string };

export type SessionsContext = VerbContext;

export interface ArcSessions {
  claimClearingOwnerWait(context: SessionsContext, increment: string, reason: string): Promise<{ ok: true } | { ok: false; refused: string }>;
  readonly cloudMachine: string;
  incrementMachine(context: SessionsContext, name: string): Promise<{ machine: string | undefined } | { refused: string }>;
  closeRefusal(context: SessionsContext, increment: string): Promise<string | undefined>;
  closed(context: SessionsContext, increment: string, disposition: "landed" | "failed" | "withdrawn"): Promise<void>;
  claims(context: SessionsContext): Promise<readonly BoardClaim[]>;
  releaseAsked(context: SessionsContext, increment: string): Promise<readonly string[]>;
  present(context: SessionsContext, question: string): Promise<PresentAnswer>;
  stopPresenting(context: SessionsContext, question: string): Promise<boolean>;
  presenters(context: SessionsContext, questions: readonly SchemaRecord<"question">[]): Promise<ReadonlyMap<string, { readonly session: string; readonly label: string }>>;
  reading(context: SessionsContext, now: number): Promise<BoardLog>;
}
