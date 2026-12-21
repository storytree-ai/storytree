import assert from "node:assert/strict";
import { test } from "node:test";
import { boardLog } from "../testing/board-log.js";
import type { BoardClaim, BoardSession } from "../agents/board-log.js";
import { agentsOnBoard } from "./agents.js";

const start = Date.parse("2026-09-27T00:00:00Z");
const at = (minute: number) => new Date(start + minute * 60_000);
const iso = (minute: number) => at(minute).toISOString();
const window = (session: string, label: string, started: number, lastSeen: number, hooksRunning = true): BoardSession => ({ session, label, startedAt: iso(started), lastSeenAt: iso(lastSeen), hooksRunning });
const held = (session: string, label: string, target: { increment: string } | { capability: string; under?: string }, reason: string, since: number, holder: "live" | "idle" = "live"): BoardClaim =>
  ({ session, label, reason, since: iso(since), holder, ...target });

const sessions = [window("s1", "Claude Code", 0, 1), window("s2", "Claude Code", 2, 3), window("s3", "Codex", 4, 4, false)];
const claims = [
  held("s1", "Claude Code", { increment: "i" }, "finish the board", 1),
  held("s2", "Claude Code", { capability: "part" }, "draw it", 3),
  held("s3", "Codex", { capability: "elsewhere" }, "other work", 4),
];

test("2.4 an arc's holders come only from its open increments: their own claims and capability claims taken under them (ADR-0949 D1)", () => {
  const under = (session: string, capability: string, increment: string) => held(session, "Claude Code", { capability, under: increment }, "build", 6);
  const log = (...more: BoardClaim[]) => boardLog({ claims: [...claims, ...more], sessions: [...sessions, window("s4", "Claude Code", 6, 6)] });
  const board = agentsOnBoard(log(under("s1", "mine", "i"), under("s4", "shared", "other-arc-work")), at(8));
  const open = { id: "i", fields: { status: "active" as const, capabilities: ["shared"] } };
  assert.deepEqual(board.onArc([open]).map((agent) => agent.capability ?? agent.increment), ["i", "mine"], "a capability counts toward the increment it was taken under, not toward a list naming it");
  const landed = { id: "done", fields: { status: "closed" as const, capabilities: ["shared", "part"] } };
  assert.deepEqual(board.onArc([landed]), [], "a closed increment contributes nothing");
  assert.deepEqual(agentsOnBoard(log(under("s1", "mine", "done")), at(8)).onArc([landed]), [], "not even a claim taken under it");
});

test("2.1–2.4 the board names each window, reason, quiet age and missing hooks, only on the work its arc names", () => {
  const board = agentsOnBoard(boardLog({ claims, sessions }), at(5));
  assert.equal(board.on("i")?.label, "Claude Code");
  assert.equal(board.on("i")?.startedAt, at(0).toISOString());
  assert.equal(board.on("part")?.startedAt, at(2).toISOString());
  assert.equal(board.on("i")?.reason, "finish the board");
  assert.equal(board.on("i")?.activity, "live");
  assert.equal(board.on("elsewhere")?.label, "Codex");
  assert.equal(board.on("elsewhere")?.activity, "hooks not running");
  assert.deepEqual(board.onArc([{ id: "i", fields: { status: "active", capabilities: ["part"] } }]).map((agent) => agent.session), ["s1"]);
  assert.deepEqual(board.onArc([]), []);
  const quiet = boardLog({ claims: [{ ...claims[0]!, holder: "idle" }, ...claims.slice(1)], sessions });
  const idle = agentsOnBoard(quiet, at(42)).on("i")!;
  assert.equal(idle.holder, "idle");
  assert.equal(idle.activity, "idle for 41 min");
  assert.equal(idle.quietMinutes, 41);
});

test("2.2 a claim the reading no longer holds shows no holder, an idle one stays on its work idle at once, and a live one stays live whatever its window's last line says", () => {
  const without = (id: string) => boardLog({ claims: claims.filter(({ increment, capability }) => (increment ?? capability) !== id), sessions });
  assert.equal(agentsOnBoard(without("i"), at(42)).on("i"), undefined, "released, closed or merged: Session management's reading no longer holds it");
  assert.equal(agentsOnBoard(without("part"), at(42)).on("part"), undefined, "landed: the same");
  const closed = agentsOnBoard(boardLog({ claims: [{ ...claims[0]!, holder: "idle" }, ...claims.slice(1)], sessions: [window("s1", "Claude Code", 0, 6), ...sessions.slice(1)] }), at(7)).on("i");
  assert.deepEqual([closed?.session, closed?.holder], ["s1", "idle"], "its process stopped: it still holds the work, idle at once (ADR-1311 D1)");
  assert.equal(agentsOnBoard(boardLog({ claims, sessions: [window("s1", "Claude Code", 0, 6), ...sessions.slice(1)] }), at(90)).on("i")?.activity, "live", "a running command: Session management reads the holder live, and the board follows it");
});

test("2.2 a handed-over pull request's claims show on the board, held for it, though its holder is no session (ADR-1037)", () => {
  const handedOver: BoardClaim = { session: "pull-request-12", label: "Watcher", increment: "held", reason: "handed over", since: iso(6), holder: "live" };
  const agent = agentsOnBoard(boardLog({ claims: [...claims, handedOver], sessions }), at(50)).on("held");
  assert.equal(agent?.holder, "live");
  assert.equal(agent?.label, "Pull request #12");
  assert.equal(agent?.activity, "held for pull request #12 until it merges or closes");
  assert.equal(agent?.quietMinutes, 44);
});
