import { verb, VerbRefusal } from "@storytree/library/verbs";
import { workRecords } from "@storytree/work-records";

import { boardView, type Bar, type Lane } from "../../board/board.js";
import { recentWindow } from "../../board/closed-range.js";
import { oversizedSaid } from "./arc-size.js";
import type { ArcVerbContext } from "./context.js";

const STATES = ["Working", "Landed", "Ready", "Waiting on you", "Blocked", "Idle"] as const;
type Status = (typeof STATES)[number];

const SPAN = /^(\d+)([mhd])$/;
const UNIT_MS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

export function sinceOf(given: string | undefined, now: number, fallback = 2 * UNIT_MS.h): number {
  if (given === undefined) return now - fallback;
  const span = SPAN.exec(given);
  if (span !== null) return now - Number(span[1]) * UNIT_MS[span[2] as keyof typeof UNIT_MS];
  const at = /^\d{4}-\d{2}-\d{2}/.test(given) ? Date.parse(given) : NaN;
  if (Number.isNaN(at)) throw new VerbRefusal(`--since is a time (2026-10-21T09:00Z) or a span back from now (30m, 2h, 1d); not "${given}"`);
  return at;
}

export const timeSaid = (at: string): string => `${at.slice(0, 16).replace("T", " ")} UTC`;

const named = (bar: Pick<Bar, "id" | "title">): string => `${bar.id} ${bar.title}`;

function waitsSaid(bar: Bar): string {
  const said = [
    ...(bar.reading.state === "waiting-on-you"
      ? [
          ...bar.questionsBehind.map((title) => `question "${title}" (through other work)`),
          ...bar.noteWaits.filter(({ releaser, holds }) => releaser === "owner" && holds).map(({ note }) => note),
        ]
      : []),
    ...bar.waits.map((wait) => `waits on ${wait.id} ${wait.title}${wait.reason ? ` (${wait.reason})` : ""}${wait.forGood ? ", which never releases" : ""}`),
    ...bar.noteWaits.filter(({ releaser, holds }) => releaser === "event" && holds).map(({ note, checkBack }) => `waits for ${note} until ${checkBack}`),
    ...(bar.blockedBy ? [`${named(bar.blockedBy)} holds a capability it lists`] : []),
  ];
  return said.length > 0 ? said.join(", ") : "waiting on you";
}

interface Names {
  readonly machines: ReadonlyMap<string, string>;
  readonly questionTitles: ReadonlyMap<string, string>;
  readonly heldOn: Readonly<Record<string, readonly string[]>>;
}

function statusOf(lane: Lane, since: number, { machines, questionTitles, heldOn }: Names): { state: Status; why: string } {
  const open = lane.bars.filter(({ reading }) => reading.state !== "landed" && reading.state !== "not-completed");
  const landed = lane.view.increments
    .filter((increment) => increment.fields.status === "closed" && increment.fields.outcome?.disposition === "landed" && Date.parse(increment.updatedAt) >= since)
    .map((increment) => `${increment.id} ${increment.fields.title} (${increment.fields.outcome?.pr ?? "no pull request"})`);
  const titleOf = (id: string) => lane.bars.find((bar) => bar.id === id)?.title ?? id;
  const holders = lane.agents.filter(({ increment }) => increment !== undefined);
  const working = (holders.length > 0 ? holders : lane.agents).map((agent) => {
    const id = agent.increment ?? agent.under!;
    const machine = machines.get(agent.session);
    const who = machine === undefined && agent.activity.startsWith("held for") ? agent.activity : `${agent.label} session ${agent.session}${machine === undefined ? "" : ` on ${machine}`}`;
    return `${id} ${titleOf(id)}: ${who} since ${timeSaid(agent.since)}${agent.holder === "idle" ? `, idle ${agent.quietMinutes} min` : ""}`;
  });
  const free = open.filter(({ reading }) => reading.state === "open");
  const owner = open.filter(({ reading }) => reading.state === "waiting-on-you");
  const rest = (): { state: Status; why: string } => {
    if (free.length > 0) return { state: "Ready", why: `nobody holds ${free.map(named).join(", ")}` };
    const waiting = open.filter(({ reading }) => reading.state !== "held");
    if (waiting.length > 0) {
      const why = waiting.map((bar) => `${named(bar)}: ${bar.reading.state === "waiting-on-you" && (bar.reading.behind ?? []).length === 0 ? ownerSaid(bar, heldOn[bar.id] ?? [], questionTitles) : waitsSaid(bar)}`).join("; ");
      return { state: owner.length === waiting.length ? "Waiting on you" : "Blocked", why };
    }
    const asked = lane.view.questions.filter(({ fields }) => fields.lifecycle === "open").map(({ fields }) => `question "${fields.title}"`);
    return asked.length > 0 ? { state: "Waiting on you", why: asked.join(", ") } : { state: "Idle", why: "nothing queued" };
  };
  if (working.length > 0) return { state: "Working", why: `${working.join("; ")}${landed.length > 0 ? `; also landed ${landed.join(", ")}` : ""}` };
  if (landed.length > 0) {
    const next = rest();
    return { state: "Landed", why: `${landed.join(", ")}; next: ${next.state.toLowerCase()}, ${next.why}` };
  }
  return rest();
}

function ownerSaid(bar: Bar, held: readonly string[], questionTitles: ReadonlyMap<string, string>): string {
  const asked = held.map((id) => `question "${questionTitles.get(id) ?? id}"`);
  const notes = bar.noteWaits.filter(({ releaser, holds }) => releaser === "owner" && holds).map(({ note }) => note);
  return [...asked, ...notes].join(", ") || "waiting on you";
}

const sizeSaid = (count: number): string => {
  const oversized = oversizedSaid(count);
  return oversized === undefined ? "" : `. ${oversized}`;
};

export const status = verb({
  baseSet: "process_3d19996227c2 · Recent work by arc",
  command: {
    family: "arc",
    name: "status",
    summary: "one line per active arc, moving ones first: working, landed since a time, ready, waiting on you, blocked or idle, and why",
    usage: "arc status [--since <time|30m|2h|1d>]",
  },
  tool: { absent: "the MCP server's own show_plan shows the plan" },
  inputs: { since: { kind: "text", optional: true, describe: "count landings from this time, or this span back (30m, 2h, 1d); two hours by default" } },
  async act({ since: given }, context: ArcVerbContext) {
    const { library, sessions } = context;
    const now = Date.now();
    const since = sinceOf(given, now);
    const [arcs, { fold, lines }] = await Promise.all([workRecords(library).boardArcs(recentWindow(now)), sessions.reading(context, now)]);
    const machines = new Map(fold.sessions({ now: new Date(now) }).flatMap(({ session, machine }): [string, string][] => (machine === undefined ? [] : [[session, machine]])));
    const { waits, heldOn, waitsFor } = await workRecords(library).holds(new Date(now));
    const board = boardView({ arcs: [...arcs], waits: { ...waits }, heldOn: { ...heldOn }, waitsFor: { ...waitsFor } }, { fold, lines }, new Date(now), "active");
    const questionTitles = new Map(arcs.flatMap(({ questions }) => questions.map((question): [string, string] => [question.id, question.fields.title])));
    const said = board.lanes.map((lane) => ({ lane, ...statusOf(lane, since, { machines, questionTitles, heldOn }) }));
    said.sort((one, other) => STATES.indexOf(one.state) - STATES.indexOf(other.state));
    if (said.length === 0) return { text: "No active arcs in this project." };
    const width = Math.max(...STATES.map((state) => state.length));
    const moving = said.filter(({ state }) => state === "Working" || state === "Landed").length;
    return {
      text: [`${said.length} active ${said.length === 1 ? "arc" : "arcs"}, ${moving} moving:`, ...said.map(({ lane, state, why }) => `  ${state.padEnd(width)}  ${lane.id}  ${lane.title} — ${why}${sizeSaid(lane.view.increments.length)}`)].join("\n"),
      next: [{ command: "arc show <arc>", why: "see one whole" }],
    };
  },
});
