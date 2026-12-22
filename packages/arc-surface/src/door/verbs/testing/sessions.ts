import type { BoardClaim, BoardSession } from "../../../agents/board-log.js";
import { boardLog } from "../../../testing/board-log.js";
import type { ArcSessions } from "../sessions.js";

export interface Holding {
  readonly session: string;
  readonly label: string;
  readonly reason: string;
  readonly increment?: string;
  readonly capability?: string;
  readonly harness?: string;
  readonly machine?: string;
  readonly since?: string;
  readonly holder?: "live" | "idle";
  readonly under?: string;
}

const SINCE = "2026-12-01T08:30:00.000Z";

export interface Held {
  readonly claim: BoardClaim;
  readonly session: BoardSession & { readonly machine?: string };
}

export function holding({ session, label, reason, increment, capability, harness, machine, since = SINCE, holder = "live", under }: Holding): Held {
  const claim = { session, label, reason, since, holder, ...(harness === undefined ? {} : { harness }), ...(under === undefined ? {} : { under }), ...(increment === undefined ? { capability } : { increment }) } as BoardClaim;
  return { claim, session: { session, label, startedAt: since, lastSeenAt: since, hooksRunning: true, ...(machine === undefined ? {} : { machine }) } };
}

export interface SessionCalls {
  readonly closed: { increment: string; disposition: string }[];
  readonly releaseAsked: string[];
  readonly claimClearingOwnerWait: { increment: string; reason: string }[];
  readonly stopPresenting: string[];
}

export interface StubSessions extends ArcSessions {
  readonly calls: SessionCalls;
  hold(...held: readonly Held[]): void;
  free(id: string): void;
}

export function stubSessions(overrides: Partial<ArcSessions> = {}): StubSessions {
  let standing: Held[] = [];
  const calls: SessionCalls = { closed: [], releaseAsked: [], claimClearingOwnerWait: [], stopPresenting: [] };
  const partOf = ({ claim }: Held) => claim.increment ?? claim.capability;
  return {
    calls,
    hold: (...held) => void (standing = [...standing, ...held]),
    free: (id) => void (standing = standing.filter((one) => partOf(one) !== id)),
    async claimClearingOwnerWait(_context, increment, reason) {
      calls.claimClearingOwnerWait.push({ increment, reason });
      return { ok: true };
    },
    cloudMachine: "cloud",
    async incrementMachine(_context, name) {
      return { machine: name === "none" ? undefined : name };
    },
    async closeRefusal() {
      return undefined;
    },
    async closed(_context, increment, disposition) {
      calls.closed.push({ increment, disposition });
    },
    async claims() {
      return standing.map(({ claim }) => claim);
    },
    async releaseAsked(_context, increment) {
      calls.releaseAsked.push(increment);
      return [];
    },
    async present() {
      return { ok: true, since: SINCE };
    },
    async stopPresenting(_context, question) {
      calls.stopPresenting.push(question);
      return false;
    },
    async presenters() {
      return new Map();
    },
    async reading() {
      return boardLog({ claims: standing.map(({ claim }) => claim), sessions: standing.map(({ session }) => session) });
    },
    ...overrides,
  };
}
