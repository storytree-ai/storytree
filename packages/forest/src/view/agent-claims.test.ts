import assert from "node:assert/strict";
import { test } from "node:test";

import type { AnnotatedStory, AnnotatedTree, ArcView, Line, NewLine } from "@storytree/library";
import { workStates } from "@storytree/arc-surface";
import { logReading } from "@storytree/session-management/readings";

import { grove } from "../capability-tree/capability-tree.js";
import { sessionWisps, type ClaimRow } from "../agent-claims/agent-claims.js";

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

test("5.4 none of this changes how a capability's state is drawn", () => {
  const story: AnnotatedStory = tree.stories[0]!;
  const log = hook(0, new Log()).add(1, claim("email_form"));
  const forms = () => grove(story, workStates(log.lines)).map(({ form, state }) => [form, state]);
  const live = forms();
  assert.equal(brief(log, 60)[0]?.faded, true, "the holder has gone idle");
  assert.deepEqual(forms(), live, "an idle holder draws the same tree as a live one");
  assert.deepEqual(Object.keys(wisps(log, 2)[0] ?? {}).filter((key) => /health|report|form|state/i.test(key)), [], "a wisp carries no health or state");
});
