import assert from "node:assert/strict";
import { test } from "node:test";

import type { AnnotatedStory, AnnotatedTree, ArcView, Line, NewLine } from "@storytree/library";
import { workStates } from "@storytree/arc-surface";
import { logReading } from "@storytree/session-management/readings";

import { grove } from "../capability-tree/capability-tree.js";
import { claimTints, replayWisps, sessionColour, sessionWisps, type ClaimRow, type SessionWisp } from "./agent-claims.js";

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
const storyOf = new Map(tree.stories.flatMap(story => story.capabilities.map(capability => [capability.id, story.id] as const)));
const arcs = [{ arc: { id: "arc", fields: { title: "Billing" } }, state: "active", questions: [],
  increments: [{ id: "inc", fields: { title: "Invoices", status: "active", capabilities: ["invoice"] } }] }] as unknown as ArcView[];
const rowsAt = (log: Log, minutes: number): ClaimRow[] => {
  const { fold } = logReading(log.lines);
  const claims = fold.claims({ now: at(minutes) });
  const listed = (increment: string | undefined) => arcs.flatMap(arc => arc.increments).filter(inc => inc.id === increment).flatMap(inc => inc.fields.capabilities as string[]);
  return fold.sessions({ now: at(minutes) }).filter(session => session.listing !== "hidden").map(session => ({ id: session.session,
    stories: [...new Set(claims.filter(claim => claim.session === session.session).flatMap(claim => [claim.capability, ...listed(claim.increment)]).flatMap(id => (id !== undefined && storyOf.has(id) ? [storyOf.get(id)!] : [])))], children: [] }));
};
const wisps = (log: Log, minutes: number) => sessionWisps(rowsAt(log, minutes), log.lines, at(minutes));
const brief = (log: Log, minutes: number) => wisps(log, minutes).map(({ session, story, faded }) => ({ session, story, faded }));
const flagged = (log: Log, minutes: number) => [...claimTints(wisps(log, minutes))].map(([capability, { colour, faded }]) => [capability, colour, faded]);

test("5.1 a claim flags that capability's territory in its session's colour, on any island; an increment claim flags nothing (ADR-0968, ADR-0923)", () => {
  const log = hook(0, new Log()).add(1, claim("email_form")).add(1, claim("password"));
  assert.deepEqual(flagged(log, 2), [["email_form", sessionColour("A"), false], ["password", sessionColour("A"), false]]);
  log.add(2, claim("invoice"));
  assert.deepEqual(flagged(log, 3).map(([capability]) => capability), ["email_form", "password", "invoice"], "a second island's claim is flagged too");
  assert.deepEqual(Object.keys(claimTints(wisps(log, 3)).get("invoice")!).filter(key => /label|reason|agent|name/i.test(key)), [], "no agent name or reason text");
  const driving = new Log().add(0, { kind: "session-started", session: "E", harness: "codex", source: "hook" })
    .add(1, { kind: "claimed", session: "E", harness: "codex", source: "tool", increment: "inc", reason: "invoices" })
    .add(1, { kind: "file-edited", session: "E", harness: "codex", source: "hook", files: ["invoice.ts"] });
  const drivingRows = rowsAt(driving, 2);
  assert.deepEqual(drivingRows.map(({ id, stories }) => [id, stories]), [["E", ["billing"]]], "the session's row sits on the increment's island");
  assert.deepEqual(sessionWisps(drivingRows, driving.lines, at(2)).map(({ session, story, capabilities }) => [session, story, capabilities]), [["E", "billing", []]]);
  assert.deepEqual([...claimTints(sessionWisps(drivingRows, driving.lines, at(2)))], [], "touching is not claiming");
});

test("5.2 after the quiet time with no new line the flag furls, and when its capability lands it goes", () => {
  const log = hook(0, new Log()).add(1, claim("email_form"));
  assert.deepEqual(flagged(log, 30), [["email_form", sessionColour("A"), false]]);
  assert.deepEqual(flagged(log, 32), [["email_form", sessionColour("A"), true]]);
  log.add(40, { kind: "landed", ...a, source: "tool", capability: "email_form" });
  assert.deepEqual(flagged(log, 41), []);
});

test("5.3 a hookless holder's flag stays unfurled even past the quiet time", () => {
  const log = new Log().add(1, { kind: "claimed", session: "B", harness: "codex", source: "tool", capability: "email_form", reason: "fixing the form" });
  for (const minutes of [2, 60]) {
    assert.deepEqual(flagged(log, minutes), [["email_form", sessionColour("B"), false]],
      "missing hooks are diagnosed by setup, never drawn as idle or a warning on the map");
  }
});

test("5.4 none of this changes how a capability's state is drawn", () => {
  const story: AnnotatedStory = tree.stories[0]!;
  const log = hook(0, new Log()).add(1, claim("email_form"));
  const forms = () => grove(story, workStates(log.lines)).map(({ form, state }) => [form, state]);
  const live = forms();
  assert.equal(brief(log, 60)[0]?.faded, true, "the holder has gone idle");
  assert.deepEqual(forms(), live, "an idle holder draws the same tree as a live one");
  assert.deepEqual(Object.keys(wisps(log, 2)[0] ?? {}).filter((key) => /health|report|form|state/i.test(key)), [], "a wisp carries no health or state");
});

test("5.7 replaying a growth, the sessions recorded with the latest stage reached flag the territories they held, none before the first", () => {
  const wisp = (session: string, story: string): SessionWisp => ({ session, story, colour: sessionColour(session), faded: false, capabilities: [] });
  const stages = [
    { at: 1, wisps: [] },
    { at: 2, wisps: [wisp("A", "shop")] },
    { at: 4, wisps: [wisp("A", "shop"), wisp("B", "till")] },
    { at: 4, wisps: [wisp("B", "till")] },
    { at: 7, wisps: [] },
  ];
  const at = (now: number) => replayWisps(stages, now).map(w => `${w.session}@${w.story}`);
  assert.deepEqual(at(0), [], "nothing before the recording's first stage");
  assert.deepEqual(at(1.5), []);
  assert.deepEqual(at(2), ["A@shop"]);
  assert.deepEqual(at(3.9), ["A@shop"]);
  assert.deepEqual(at(4), ["B@till"], "two stages at one moment: the later recorded wins");
  assert.deepEqual(at(6), ["B@till"]);
  assert.deepEqual(at(Infinity), [], "the end shows what the recording ends with");
  assert.deepEqual(replayWisps([], 3), []);
});
