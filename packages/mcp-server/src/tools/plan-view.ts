import { ANCHOR_ID, anchorGaps, CONTRACT_PROOFS, wordAndWhy, type AnnotatedTree, type DecisionView, type HealthState, type Library, type NodeHealth } from "@storytree/library";
import { oversizedSaid } from "@storytree/arc-surface/verbs";
import { holdsThrough, readClaims, readSessions } from "@storytree/session-management";
import { heldThrough } from "@storytree/session-management/tools";
import { inProject } from "@storytree/library/verbs";
import { workRecords } from "@storytree/work-records";
import type { Answer, Call } from "./server.js";
import { quoted } from "./text.js";

export type Proof = { by: (typeof CONTRACT_PROOFS)[number]; reason: string; freshness?: string | undefined; watcher?: string | undefined };

export const DAY = /^\d{4}-\d{2}-\d{2}$/;

function dayOf(at: number, offset = 0): string {
  const day = new Date(at);
  day.setDate(day.getDate() + offset);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}

function closedWindowOf(closed: "today" | "yesterday" | "week" | undefined, from: string | undefined, to: string | undefined, now: number): DayWindow | undefined | string {
  if (closed !== undefined && (from !== undefined || to !== undefined)) return "Give closed, or from and to, not both.";
  if (closed !== undefined) return { from: dayOf(now, { today: 0, yesterday: -1, week: -6 }[closed]), to: dayOf(now, closed === "yesterday" ? 0 : 1) };
  if (from === undefined && to === undefined) return undefined;
  if (from === undefined || to === undefined) return "from and to are given together: the first and last closing day, both included.";
  if (from > to) return `from ${from} is after to ${to}.`;
  return { from, to: dayOf(Date.parse(`${to}T12:00:00`), 1) };
}

export type PlanReading = Pick<Call, "library" | "log" | "project" | "quietMs">;

export async function planAnswer(
  reading: PlanReading,
  { closed, from, to, id }: { closed?: "today" | "yesterday" | "week" | undefined; from?: string | undefined; to?: string | undefined; id?: string | undefined },
  budget = PLAN_BUDGET,
): Promise<Answer> {
  if (id !== undefined && (closed !== undefined || from !== undefined || to !== undefined)) return { text: "Give an id, or a closing window (closed, or from and to), not both.", refused: true };
  const window = closedWindowOf(closed, from, to, Date.now());
  return typeof window === "string" ? { text: window, refused: true } : showPlan(reading, window, id, budget);
}

type Story = AnnotatedTree["stories"][number];
type Capability = Story["capabilities"][number];
type PlanArc = AnnotatedTree["arcs"][number];
type IncrementRow = { id: string; fields: { title: string; status: string } };
type Plan = Awaited<ReturnType<typeof readPlan>>;
type Door = ReturnType<typeof workRecords<Library>>;
type ArcMessage = Awaited<ReturnType<Door["arcMessages"]>>[number];
export type DayWindow = Parameters<Door["closedArcs"]>[0];

async function readPlan({ library, log, project, quietMs }: PlanReading, closed: DayWindow | undefined) {
  const now = Date.now();
  const arcRead = closed === undefined ? workRecords(library).boardArcs({ from: dayOf(now, -1), to: dayOf(now, 1) }) : workRecords(library).closedArcs(closed);
  const [tree, views, claims, inView, decisions] = await Promise.all([library.projectTree(), arcRead, readClaims(log, project, { quietMs }), readSessions(log, project, { quietMs, of: "in-view" }), library.decisions()]);
  const holds = await holdsThrough(library, claims, tree.stories.flatMap((story) => story.capabilities.map((capability) => capability.id)));
  const closedOn = new Map(views.map((view) => [view.arc.id, view.closed]));
  const arcs = tree.arcs.filter((arc) => closedOn.has(arc.id));
  const priorityOf = new Map(views.map((view) => [view.arc.id, view.arc.fields.priority]));
  const rank = (id: string) => priorityOf.get(id) ?? Infinity;
  return {
    tree,
    claims,
    holds,
    shelfOf: shelvesOf(decisions),
    closedOn,
    arcs,
    priorityOf,
    incrementsOf: new Map<string, readonly IncrementRow[]>(views.map((view) => [view.arc.id, view.increments])),
    sessions: inView.filter((session) => session.listing !== "hidden"),
    holderOf: new Map(claims.map((claim) => [claim.capability ?? claim.increment, claim])),
    ranked: [...arcs].sort((one, other) => rank(one.id) - rank(other.id) || 0),
  };
}

async function showPlan(reading: PlanReading, closed: DayWindow | undefined, id: string | undefined, budget: number): Promise<Answer> {
  const plan = await readPlan(reading, closed);
  if (id !== undefined) return partAnswer(plan, reading.library, id, budget);
  const head = headOf(plan.tree, reading.project);
  const full = fullAnswer(plan, head);
  return sizeOf(full) <= budget ? full : overviewAnswer(plan, head, budget);
}

function heldBy({ holderOf, holds }: Plan, id: string): string {
  const through = holds.get(id);
  if (through !== undefined) return heldThrough(through);
  const claim = holderOf.get(id);
  return claim === undefined ? "nobody holds it" : `held by ${claim.label} ${claim.session}${claim.holder === "idle" ? " (idle)" : ""}: ${claim.reason}`;
}

function storyLine(story: Story): string {
  return `Story ${quoted(story.title)} (${story.id}): ${story.mapped === undefined ? healthOf(story.health) : "imported: here before storytree, and assumed to be working"}`;
}

function capabilityLine(plan: Plan, capability: Capability, depth = 0): string {
  return `${"  ".repeat(depth)}  Capability ${quoted(capability.title)} (${capability.id}): ${healthOf(capability.health)}; ${wordAndWhy(capability)}; ${heldBy(plan, capability.id)}`;
}

function capabilityLines(plan: Plan, capability: Capability, depth = 0): string[] {
  return [
    capabilityLine(plan, capability, depth),
    ...[
      capability.description === undefined ? "    No description yet: say what it is for with edit_plan." : `    About: ${capability.description.replace(/\s+/g, " ").trim()}`,
      `    ${shelfSaid(capability.id, plan.shelfOf.get(capability.id) ?? [])}`,
      ...capability.contracts.map((contract) => `    Contract ${quoted(contract.title)} (${contract.id}): ${healthOf(contract.health)}; ${proofSaid(contract)}`),
    ].map((line) => `${"  ".repeat(depth)}${line}`),
  ];
}

function edgeLines(story: Story, edges: Story["edges"]): string[] {
  const titleOf = new Map(story.capabilities.map((capability) => [capability.id, capability.title]));
  return (edges ?? []).flatMap((edge) => [
    `  Edge (${edge.id}): ${quoted(titleOf.get(edge.from) ?? edge.from)} depends on ${quoted(titleOf.get(edge.to) ?? edge.to)}${edge.description === undefined ? "" : `: ${edge.description}`}`,
    ...edge.contracts.map((contract) => `    Contract ${quoted(contract.title)} (${contract.id}): ${proofSaid(contract)}`),
  ]);
}

function storyLines(plan: Plan, story: Story): string[] {
  return [storyLine(story), ...nestedOrder(story.capabilities).flatMap(([capability, depth]) => capabilityLines(plan, capability, depth)), ...edgeLines(story, story.edges)];
}

function shelved({ shelfOf }: Plan, story: Story, capabilities = story.capabilities) {
  return { ...story, capabilities: capabilities.map((capability) => ({ ...capability, decisions: shelfOf.get(capability.id) ?? [] })) };
}

function arcLine({ priorityOf, closedOn }: Plan, arc: PlanArc): string {
  const priority = priorityOf.get(arc.id);
  const day = closedOn.get(arc.id);
  return `Arc ${quoted(arc.title)} (${arc.id})${priority === undefined ? "" : `, priority ${priority},`}${day === undefined ? "" : `, closed ${day},`} grows ${arc.stories.length === 0 ? "no stories yet" : arc.stories.join(", ")}`;
}

function arcLines(plan: Plan, arc: PlanArc, increments: readonly IncrementRow[]): string[] {
  const oversized = oversizedSaid(increments.length);
  return [arcLine(plan, arc), ...(oversized === undefined ? [] : [`  ${oversized}`]), ...increments.map((increment) => `  Increment ${quoted(increment.fields.title)} (${increment.id}): ${increment.fields.status}; ${heldBy(plan, increment.id)}`)];
}

function storyAnswer(plan: Plan, story: Story, budget: number): Answer {
  const whole: Answer = { text: storyLines(plan, story).join("\n"), data: { stories: [shelved(plan, story)] } };
  if (sizeOf(whole) <= budget) return whole;
  const counted = nestedOrder(story.capabilities).map(([capability, depth]) => `${capabilityLine(plan, capability, depth)}; ${countSaid(capability.contracts.length, "contract")}`);
  return {
    text: [storyLine(story), ...counted, `The story runs past ${budget.toLocaleString("en")} characters whole: give show_plan a capability's id to read that capability whole.`].join("\n"),
    data: { stories: [{ id: story.id, title: story.title, health: story.health, capabilities: story.capabilities.map((capability) => ({ id: capability.id, title: capability.title, health: capability.health, contracts: capability.contracts.length, ...(capability.parent === undefined ? {} : { parent: capability.parent }) })) }] },
  };
}

function capabilityAnswer(plan: Plan, story: Story, capability: Capability): Answer {
  const edges = (story.edges ?? []).filter((edge) => edge.from === capability.id || edge.to === capability.id);
  return { text: [storyLine(story), ...capabilityLines(plan, capability), ...edgeLines(story, edges)].join("\n"), data: { stories: [{ ...shelved(plan, story, [capability]), edges }] } };
}

function messageText({ record }: ArcMessage): string {
  const fields = record.fields as Record<string, unknown>;
  if (record.type === "fyi") return `${String(fields["title"])}: ${String(fields["what"])}`;
  if (record.type === "question") {
    const answer = typeof fields["answer"] === "string" ? ` Answer: ${fields["answer"]}` : "";
    return `${String(fields["title"])} (${String(fields["lifecycle"])}): ${String(fields["statement"])}${answer}`;
  }
  const text = typeof fields["text"] === "string" ? fields["text"] : "";
  return typeof fields["question"] === "string" ? `Replies to ${fields["question"]}: ${text}` : text;
}

function messageLines(messages: readonly ArcMessage[]): string[] {
  return messages.flatMap((message) => {
    const kind = typeof (message.record.fields as Record<string, unknown>)["kind"] === "string" ? `/${(message.record.fields as Record<string, unknown>)["kind"]}` : "";
    return [`  - ${message.record.id}  ${message.record.type}${kind}  ${message.project}`, `      ${messageText(message)}`, ...(message.with ?? []).map((carried) => `      With: ${carried.record.id}  ${messageText(carried)}`)];
  });
}

interface MessageDatum {
  readonly id: string;
  readonly type: string;
  readonly kind?: string;
  readonly project: string;
  readonly text: string;
  readonly with?: readonly MessageDatum[];
}

function messageData(messages: readonly ArcMessage[]): MessageDatum[] {
  return messages.map((message) => {
    const kind = (message.record.fields as Record<string, unknown>)["kind"];
    return { id: message.record.id, type: message.record.type, ...(typeof kind === "string" ? { kind } : {}), project: message.project, text: messageText(message), ...(message.with === undefined ? {} : { with: messageData(message.with) }) };
  });
}

async function partAnswer(plan: Plan, library: Library, id: string, budget: number): Promise<Answer> {
  for (const story of plan.tree.stories) {
    if (story.id === id) return storyAnswer(plan, story, budget);
    const capability = story.capabilities.find((one) => one.id === id);
    if (capability !== undefined) return capabilityAnswer(plan, story, capability);
  }
  const arc = plan.tree.arcs.find((one) => one.id === id);
  if (arc === undefined) return { text: `Nothing${inProject(library.name)} has the id ${id}: give show_plan a story's, a capability's or an arc's id, or none for the whole plan.`, refused: true };
  const listed = plan.incrementsOf.get(id);
  const [messages, view] = await Promise.all([workRecords(library).arcMessages(id), listed === undefined ? workRecords(library).arcView(id) : Promise.resolve(null)]);
  const increments = listed ?? view?.increments ?? [];
  return {
    text: [...arcLines(plan, arc, increments), "", `Messages (${messages.length})`, ...messageLines(messages)].join("\n"),
    data: { arcs: [arc], increments: increments.map((increment) => ({ id: increment.id, title: increment.fields.title, status: increment.fields.status })), messages: messageData(messages) },
  };
}

function headOf(tree: Plan["tree"], project: string): string[] {
  const gaps = anchorGaps(tree);
  const head = [tree.anchor === undefined ? `The project has no anchor yet (${ANCHOR_ID}): say what it is and who it is for with edit_plan.` : `Anchor (${ANCHOR_ID}): ${anchorLine(tree.anchor)}`];
  if (gaps.anchor.length === 1) head.push(`Plan health (it fails nothing): the anchor does not yet say ${gaps.anchor[0] === "what" ? "what the project is" : "who it is for"}.`);
  if (tree.stories.length === 0) head.push(`The plan of ${quoted(project)} is empty: plan a story with plan_story.`);
  return head;
}

function anchorData(tree: Plan["tree"]) {
  return { ...(tree.anchor === undefined ? {} : { anchor: tree.anchor }), gaps: anchorGaps(tree) };
}

function fullAnswer(plan: Plan, head: string[]): Answer {
  const { tree, ranked, sessions, claims, incrementsOf, arcs } = plan;
  const sessionsLine =
    sessions.length === 0
      ? "No sessions yet."
      : `Sessions: ${sessions.map((session) => `${session.label} ${session.session}, ${session.state}${session.tier === "connected" ? ", connected" : session.hooksRunning ? "" : ", hooks not running"}`).join("; ")}`;
  return {
    text: [...head, ...tree.stories.flatMap((story) => storyLines(plan, story)), ...ranked.flatMap((arc) => arcLines(plan, arc, incrementsOf.get(arc.id) ?? [])), sessionsLine].join("\n"),
    data: { ...anchorData(tree), stories: tree.stories.map((story) => shelved(plan, story)), arcs, claims, sessions },
  };
}

function contractsIn(story: Story): number {
  return story.capabilities.reduce((sum, capability) => sum + capability.contracts.length, 0) + (story.edges ?? []).reduce((sum, edge) => sum + edge.contracts.length, 0);
}

function statusesOf({ incrementsOf }: Plan, arc: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const increment of incrementsOf.get(arc) ?? []) counts[increment.fields.status] = (counts[increment.fields.status] ?? 0) + 1;
  return counts;
}

function statusesSaid(counts: Record<string, number>): string {
  return Object.entries(counts).map(([status, count]) => `${count} ${status}`).join(", ");
}

function arcOverview(plan: Plan, arc: PlanArc): string {
  const counts = statusesOf(plan, arc.id);
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  return `${arcLine(plan, arc)}; ${countSaid(total, "increment")}${total === 0 ? "" : `: ${statusesSaid(counts)}`}`;
}

function overviewAnswer(plan: Plan, head: string[], budget: number): Answer {
  const { tree, ranked, sessions, claims, priorityOf, closedOn } = plan;
  const sessionStates: Record<string, number> = {};
  for (const session of sessions) sessionStates[session.state] = (sessionStates[session.state] ?? 0) + 1;
  return {
    text: [
      ...head,
      `The whole plan runs past ${budget.toLocaleString("en")} characters, so this is its overview, each story and arc counted: give show_plan a story's, a capability's or an arc's id to read that part whole.`,
      ...tree.stories.map((story) => `${storyLine(story)}; ${countSaid(story.capabilities.length, "capability", "capabilities")}, ${countSaid(contractsIn(story), "contract")}`),
      ...ranked.map((arc) => arcOverview(plan, arc)),
      sessions.length === 0 ? "No sessions yet." : `Sessions: ${countSaid(sessions.length, "session")}, ${statusesSaid(sessionStates)}; the sessions list names each.`,
    ].join("\n"),
    data: {
      ...anchorData(tree),
      overview: true,
      stories: tree.stories.map((story) => ({ id: story.id, title: story.title, health: story.health, ...(story.mapped === undefined ? {} : { mapped: story.mapped }), capabilities: story.capabilities.length, contracts: contractsIn(story) })),
      arcs: ranked.map((arc) => ({ id: arc.id, title: arc.title, ...(priorityOf.get(arc.id) === undefined ? {} : { priority: priorityOf.get(arc.id) }), ...(closedOn.get(arc.id) === undefined ? {} : { closed: closedOn.get(arc.id) }), increments: statusesOf(plan, arc.id) })),
      claims,
      sessions: sessionStates,
    },
  };
}

export const PLAN_BUDGET = 40_000;

function sizeOf(answer: Answer): number {
  return answer.text.length + (answer.data === undefined ? 0 : JSON.stringify(answer.data).length);
}

function countSaid(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

interface Spine {
  id: string;
  title: string;
  number?: number;
}

function shelvesOf(decisions: readonly DecisionView[]): Map<string, Spine[]> {
  const shelves = new Map<string, Spine[]>();
  for (const { record, status } of decisions) {
    if (status === "superseded") continue;
    const { title, number } = record.fields;
    for (const node of record.fields.frontCoverOf ?? []) shelves.set(node, [...(shelves.get(node) ?? []), { id: record.id, title, ...(number === undefined ? {} : { number }) }]);
  }
  return shelves;
}

const SHELF_SHOWN = 4;

function shelfSaid(id: string, shelf: readonly Spine[]): string {
  if (shelf.length === 0) return "No decision on its shelf yet: record its founding decision with write_note.";
  const spine = ({ id: decision, title, number }: Spine) => `${quoted(title)} (${decision}${number === undefined ? "" : `, ADR-${String(number).padStart(4, "0")}`})`;
  const [founding, ...rest] = shelf.slice(0, SHELF_SHOWN);
  const more = shelf.length - SHELF_SHOWN;
  return `Decisions: founded on ${spine(founding!)}${rest.length === 0 ? "" : `; also ${rest.map(spine).join(", ")}`}${more > 0 ? `, and ${more} more (open ${id} lists them)` : ""}.`;
}

export function anchorLine(anchor: { what?: string | undefined; audience?: string | undefined }): string {
  return `${anchor.what ?? "(what it is, not yet said)"}, for ${anchor.audience ?? "(who it is for, not yet said)"}`;
}

function healthOf(health: NodeHealth): string {
  return `reported ${said(health.reported.state)}, verified ${said(health.verified.state)}`;
}

function said(state: HealthState): string {
  return state === "not-checked" ? "not checked" : state;
}

function nestedOrder<C extends { readonly id: string; readonly parent?: string }>(capabilities: readonly C[]): [C, number][] {
  const ids = new Set(capabilities.map(({ id }) => id));
  const placed = new Set<string>();
  const below = (capability: C, depth: number): [C, number][] => {
    if (placed.has(capability.id)) return [];
    placed.add(capability.id);
    return [[capability, depth], ...capabilities.filter((child) => child.parent === capability.id).flatMap((child) => below(child, depth + 1))];
  };
  const tops = capabilities.filter(({ parent }) => parent === undefined || !ids.has(parent));
  const ordered = tops.flatMap((capability) => below(capability, 0));
  return [...ordered, ...capabilities.filter(({ id }) => !placed.has(id)).map((capability): [C, number] => [capability, 0])];
}

function proofSaid(contract: { proof?: Proof }): string {
  const { proof } = contract;
  if (proof === undefined) return "how it is proved is not chosen yet";
  if (proof.by === "observability-as-proof") return `proved by observability as proof, a live reading no older than ${freshnessSaid(proof.freshness)} recorded by ${proof.watcher}: ${proof.reason}`;
  return `proved by ${proof.by === "test-criterion" ? "a test criterion" : "agentic user acceptance testing"}: ${proof.reason}`;
}

function freshnessSaid(freshness: string | undefined): string {
  const [, count = "0", unit] = /^(\d+)([hd])$/.exec(freshness ?? "") ?? [];
  return `${count} ${unit === "d" ? "day" : "hour"}${count === "1" ? "" : "s"}`;
}
