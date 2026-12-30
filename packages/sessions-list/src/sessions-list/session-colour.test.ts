import assert from "node:assert/strict";
import { test } from "node:test";

import { claimTints, sessionWisps } from "@storytree/forest";
import type { AnnotatedTree, Line, NewLine } from "@storytree/library";
import { sessionColour } from "@storytree/session-management/readings";

import { sessionRows } from "./sessions-list.js";

const START = Date.UTC(2026, 8, 27, 12);
const MINUTE = 60_000;
const health = { reported: { state: "not-checked" }, verified: { state: "not-checked" } } as const;
const tree: AnnotatedTree = { arcs: [], stories: [
  { id: "signup", title: "Sign-up", health, capabilities: ["email_form", "password"].map(id => ({ id, title: id, dependsOn: [], proposed: true, status: "proposed" as const, contracts: [], health })) },
  { id: "billing", title: "Billing", health, capabilities: [{ id: "invoice", title: "invoice", dependsOn: [], proposed: true, status: "proposed" as const, contracts: [], health }] },
] };

class Log {
  readonly lines: Line[] = [];

  add(minutes: number, line: NewLine): this {
    this.lines.push({ ...line, seq: this.lines.length + 1, project: "shop", at: new Date(START + minutes * MINUTE).toISOString() });
    return this;
  }
}

const a = { session: "A", harness: "claude-code" } as const;
const hook = (minutes: number, log: Log) => log.add(minutes, { kind: "session-started", ...a, source: "hook" });
const at = (minutes: number) => new Date(START + minutes * MINUTE);
const claim = (capability: string): NewLine => ({ kind: "claimed", ...a, source: "tool", capability, reason: "building sign-up" });
const wisps = (log: Log, minutes: number) => sessionWisps(sessionRows(tree, log.lines, [], at(minutes)), log.lines, at(minutes));
const flagged = (log: Log, minutes: number) => [...claimTints(wisps(log, minutes))].map(([capability, { colour, faded }]) => [capability, colour, faded]);

test("7.37 a session keeps one colour, never green or the needs-you amber; a folded subagent flags in its parent's colour", () => {
  const sessions = Array.from({ length: 40 }, (_, index) => `session-${index}`);
  const first = sessions.map(sessionColour);
  for (const [index, session] of sessions.entries()) {
    assert.equal(sessionColour(session), first[index], `${session} keeps its colour`);
    const hue = Number(/^hsl\((\d+)/.exec(sessionColour(session))?.[1]);
    assert.ok(!(hue >= 30 && hue < 170), `${session}'s hue ${hue} is outside amber and green`);
  }
  assert.ok(new Set(sessions.map(sessionColour)).size > 30, "sessions are told apart by colour");
  const log = hook(0, new Log()).add(1, claim("email_form"))
    .add(2, { kind: "subagent-started", ...a, source: "hook", subagent: "C", task: "billing" })
    .add(3, { kind: "claimed", session: "C", harness: "claude-code", source: "tool", capability: "invoice", reason: "billing" })
    .add(3, { kind: "file-edited", session: "D", harness: "codex", source: "hook", files: ["a.ts"] });
  assert.deepEqual(flagged(log, 4), [["email_form", sessionColour("A"), false], ["invoice", sessionColour("A"), false]],
    "a folded child's claim is flagged in its parent's colour; D has no row and claims nothing");
});
