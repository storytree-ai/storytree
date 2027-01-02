import { inProject, verb, VerbRefusal, type VerbFamilies } from "@storytree/library/verbs";
import { beforeCutover, pullSaid } from "@storytree/library";

import { workRecords } from "@storytree/work-records";
import { overtakenSaid } from "@storytree/work-records/commands";

import { recentWindow, windowOf, type ClosedRange } from "../../board/closed-range.js";
import { questionsBehind } from "../../work-states/board-states.js";
import type { ArcMessage, ArcView, Holds, NoteWait } from "../../work-states/work-reads.js";
import { oversizedSaid } from "./arc-size.js";
import { holdsNow } from "./claimed.js";
import { labelOf, listOf, readsAcross, readsElsewhere, type ArcVerbContext } from "./context.js";
import { incrementWait, incrementUnwait } from "./increment-waits.js";
import { incrementAdd, incrementClose, incrementCorrectClosure, incrementDropPending, incrementEdit, incrementMove, incrementNew, incrementSettlePending, incrementUnstart } from "./increments.js";
import { recent } from "./recent.js";
import { status } from "./status.js";
import { NO_TOOL, fieldsOf, needed, rulesOf, wholeNumberOf } from "./verb-fields.js";

function priorityOf(value: string | undefined): { priority?: number | undefined } {
  if (value === undefined) return {};
  if (value === "none") return { priority: undefined };
  const priority = wholeNumberOf(value);
  if (priority === undefined) throw new VerbRefusal(`--priority is a whole number of 1 or more (1 first), or none to clear it; not "${value}"`);
  return { priority };
}

const rankOf = (view: Pick<ArcView, "arc">): number => view.arc.fields.priority ?? Infinity;

function pendingSaid(id: string, count: number): string {
  return `Pending changes (${count}), applied when its branch merges: storytree library read ${id} lists them`;
}

function holdsOn(holds: Holds, id: string): string[] {
  const lines: string[] = [];
  for (const hold of holds.waits[id] ?? []) {
    lines.push(`waits on ${hold.on}: ${hold.reason}${hold.forGood ? " (never releases: the blocker did not land, or is gone)" : ""}`);
  }
  for (const question of holds.heldOn[id] ?? []) lines.push(`waiting on you: question ${question}`);
  for (const question of questionsBehind(id, holds)) lines.push(`waiting on you: question ${question} (through other work)`);
  for (const wait of holds.waitsFor?.[id] ?? []) lines.push(waitSaid(wait));
  return lines;
}

function waitSaid({ releaser, note, checkBack, holds }: NoteWait): string {
  if (releaser === "owner") return `waiting on you: ${note}`;
  return holds ? `waits for an event: ${note} (check back ${checkBack})` : `check-back passed ${checkBack}: ${note}`;
}

function stateOf({ state, wakes }: Pick<ArcView, "state" | "wakes">): string {
  return state === "parked" && wakes !== undefined ? `parked until ${wakes} (UTC)` : state;
}

function messageText(message: ArcMessage): string {
  const fields = message.record.fields as Record<string, unknown>;
  if (message.record.type === "fyi") return `${String(fields["title"])}: ${String(fields["what"])}`;
  if (message.record.type === "question") {
    const answer = typeof fields["answer"] === "string" ? ` Answer: ${fields["answer"]}` : "";
    return `${String(fields["title"])} (${String(fields["lifecycle"])}): ${String(fields["statement"])}${answer}`;
  }
  const text = typeof fields["text"] === "string" ? fields["text"] : "";
  return typeof fields["question"] === "string" ? `Replies to ${fields["question"]}: ${text}` : text;
}

function routedMessages(messages: readonly ArcMessage[], project: string): ReadonlyMap<string, ArcMessage[]> {
  const routed = new Map<string, ArcMessage[]>();
  for (const message of messages) {
    const fields = message.record.fields as Record<string, unknown>;
    const links = Array.isArray(fields["links"]) ? fields["links"].filter((id): id is string => typeof id === "string") : [];
    const routedTo = typeof fields["routedTo"] === "string" ? [fields["routedTo"]] : [];
    const elsewhere = fields["elsewhere"];
    const external = typeof elsewhere === "object" && elsewhere !== null && !Array.isArray(elsewhere)
      ? Object.entries(elsewhere).filter(([, targetProject]) => targetProject === project).map(([id]) => id)
      : [];
    for (const target of new Set([...links, ...routedTo, ...external])) routed.set(target, [...(routed.get(target) ?? []), message]);
  }
  return routed;
}

function fromNotes(routed: ReadonlyMap<string, ArcMessage[]>, target: string, project: string, indent: string): string[] {
  return (routed.get(target) ?? []).map((message) => `${indent}From note: ${message.record.id}${message.project === project ? "" : ` (${message.project})`}`);
}

function messageLines(messages: readonly ArcMessage[], project: string): string[] {
  return messages.flatMap((message) => {
    const fields = message.record.fields as Record<string, unknown>;
    const kind = typeof fields["kind"] === "string" ? `/${fields["kind"]}` : "";
    return [
      `  - ${message.record.id}  ${message.record.type}${kind}${message.project === project ? "" : `  ${message.project}`}`,
      `      ${messageText(message)}`,
      ...(message.with ?? []).map((carried) => `      With: ${carried.record.id}  ${messageText(carried)}`),
    ];
  });
}

const show = verb({
  baseSet: "process_2fba4f97e275 · Keeping owner actions current",
  command: { family: "arc", name: "show", summary: "one arc whole: intent, end state, increments, what each waits for, and your questions" },
  tool: { absent: "the MCP server's own show_plan shows the plan" },
  inputs: { arc: { kind: "text", word: 0, describe: "the arc's id" } },
  async act({ arc: id }, context: ArcVerbContext) {
    const { library } = context;
    const [view, unread, cutover, messages] = await Promise.all([workRecords(library).arcView(id), workRecords(library).holds(), library.prCutover(), workRecords(library).arcMessages(id)]);
    const holds = await holdsNow(context, unread);
    if (view === null) throw new VerbRefusal(`no arc "${id}"${inProject(context.library.name)}`);
    const { arc, state, increments, questions } = view;
    const routed = routedMessages(messages, context.project);
    const overtaken = await workRecords(library).overtakenBy(increments.map((increment) => increment.id));
    const overtakenLines = (increment: string): string[] => (overtaken.get(increment) ?? []).map((by) => `      ${overtakenSaid(by)}`);
    const lines = [`${arc.fields.title}  [${arc.id}]  ${stateOf(view)}`, "", `Intent: ${arc.fields.intent}`, `End state: ${arc.fields.endState}`, ...fromNotes(routed, arc.id, context.project, "  ")];
    if (arc.fields.rules !== undefined) lines.push(`Rules: ${arc.fields.rules}`);
    if (arc.fields.priority !== undefined) lines.push(`Priority: ${arc.fields.priority}`);
    const oversized = oversizedSaid(increments.length);
    if (oversized !== undefined) lines.push(oversized);
    for (const line of holdsOn(holds, arc.id)) lines.push(`This arc ${line}`);
    const open = increments.filter((increment) => increment.fields.status !== "closed");
    const closed = increments.filter((increment) => increment.fields.status === "closed");
    lines.push("", `Work (${open.length} open)`);
    if (open.length === 0) lines.push("  (none)");
    for (const increment of open) {
      lines.push(`  - ${increment.id}  [${increment.fields.status}]  ${increment.fields.title}`, ...overtakenLines(increment.id));
      lines.push(...fromNotes(routed, increment.id, context.project, "      "));
      for (const line of holdsOn(holds, increment.id)) lines.push(`      ${line}`);
      const capabilities = increment.fields.capabilities ?? [];
      if (increment.fields.noneNeeded !== undefined) {
        lines.push("      Queue-time capability prediction: none needed", `      None-needed reason: ${increment.fields.noneNeeded}`);
      } else {
        lines.push(`      Queue-time capability prediction: ${capabilities.length > 0 ? capabilities.join(", ") : "not checked"}`);
      }
      const pending = increment.fields.pending?.length ?? 0;
      if (pending > 0) lines.push(`      ${pendingSaid(increment.id, pending)}`);
    }
    if (open.length > 0) lines.push("  The taking session claims what it actually needs, including capabilities discovered mid-work.");
    const waiting = questions.filter((question) => question.fields.lifecycle === "open");
    lines.push("", state === "parked" ? `Questions parked with the arc, waiting for it to be unparked (${waiting.length})` : `Questions waiting on you (${waiting.length})`);
    for (const question of waiting) {
      lines.push(`  - ${question.id}  ${labelOf(question.fields)}`, ...fromNotes(routed, question.id, context.project, "      "));
    }
    const settled = questions.filter((question) => question.fields.lifecycle === "settled");
    if (settled.length > 0) {
      lines.push("", `Settled questions (${settled.length})`);
      for (const question of settled) {
        lines.push(`  - ${question.id}  ${labelOf(question.fields)}: ${question.fields.answer ?? ""}`, ...fromNotes(routed, question.id, context.project, "      "));
      }
    }
    lines.push("", `Increment log (${closed.length} closed)`);
    for (const increment of closed) {
      const outcome = increment.fields.outcome;
      const pr = outcome?.pr !== undefined && beforeCutover(cutover, outcome.date) ? pullSaid(cutover, outcome.pr, outcome.date) : outcome?.pr;
      const how = [outcome?.date, outcome?.disposition, pr].filter((part) => part !== undefined).join("  ");
      lines.push(`  - ${how}  ${increment.id}  ${increment.fields.title}`, ...overtakenLines(increment.id));
      lines.push(...fromNotes(routed, increment.id, context.project, "      "));
      if (outcome?.note !== undefined) lines.push(`      ${outcome.note}`);
    }
    lines.push("", `Messages (${messages.length})`, ...messageLines(messages, context.project));
    return { text: lines.join("\n") };
  },
});

const ARC_INPUTS = {
  title: { kind: "text", optional: true, describe: "its title" },
  intent: { kind: "text", optional: true, describe: "what it exists to deliver" },
  "end-state": { kind: "text", optional: true, describe: "what closed looks like" },
  description: { kind: "text", optional: true, describe: "more about it" },
  stories: { kind: "text", optional: true, describe: "the stories it serves, comma-separated" },
  rules: { kind: "text", optional: true, describe: "the rules every agent on its work keeps, or none to clear them" },
} as const;

const create = verb({
  baseSet: "process_19b0741af17c · Open questions",
  command: { family: "arc", name: "new", summary: "a new arc, whole: its intent and end state", usage: "arc new --title <t> --intent <text|@file> --end-state <text|@file> [--stories a,b] [--rules <text|@file>]" },
  tool: { absent: NO_TOOL },
  inputs: ARC_INPUTS,
  writes: true,
  async act({ stories: given, rules, ...rest }, context: ArcVerbContext) {
    const stories = listOf(given, "stories");
    const arc = await workRecords(context.library).createArc({ ...fieldsOf(rest), ...(stories === undefined ? {} : { stories }), ...rulesOf(rules) } as never, context.writer);
    return { text: `Created arc ${arc.id}.`, next: [{ command: `arc show ${arc.id}`, why: "see it whole" }] };
  },
});

const edit = verb({
  command: {
    family: "arc",
    name: "edit",
    summary: "change only the named fields; --priority ranks the arc, 1 first, and none clears it",
    usage: "arc edit <arc> [--title …] [--intent …] [--end-state …] [--stories a,b] [--rules <text|@file|none>] [--priority <n|none>]",
  },
  tool: { absent: NO_TOOL },
  inputs: { arc: { kind: "text", word: 0, describe: "the arc's id" }, ...ARC_INPUTS, priority: { kind: "text", optional: true, blank: true, describe: "its rank, 1 first, or none to clear it" } },
  writes: true,
  async act({ arc: id, stories: given, priority, rules, ...rest }, context: ArcVerbContext) {
    const stories = listOf(given, "stories");
    const had = await context.library.get(id);
    const writer = { ...context.writer, ...(had === null ? {} : { read: had.fields }) };
    const edited = await workRecords(context.library).editArc(id, { ...fieldsOf(rest), ...(stories === undefined ? {} : { stories }), ...priorityOf(priority), ...rulesOf(rules) } as never, writer);
    if (edited === null) throw new VerbRefusal(`no arc "${id}"${inProject(context.library.name)}`);
    return { text: `Edited arc ${id}.`, next: [{ command: `arc show ${id}`, why: "see it whole" }] };
  },
});

const park = verb({
  baseSet: "process_19b0741af17c · Open questions",
  command: { family: "arc", name: "park", summary: "hold an arc: it reads parked until unparked, or until the day given (UTC midnight)", usage: "arc park <arc> [--until YYYY-MM-DD]" },
  tool: { absent: NO_TOOL },
  inputs: { arc: { kind: "text", word: 0, describe: "the arc's id" }, until: { kind: "text", optional: true, describe: "the day it wakes" } },
  writes: true,
  async act({ arc: id, until }, context: ArcVerbContext) {
    const done = await workRecords(context.library).parkArc(id, { ...context.writer, ...(until === undefined ? {} : { until }) });
    if (done === null) throw new VerbRefusal(`no arc "${id}"${inProject(context.library.name)}`);
    return { text: `Parked arc ${id}${until === undefined ? "" : ` until ${until} (it wakes at UTC midnight)`}.` };
  },
});

const unpark = verb({
  command: { family: "arc", name: "unpark", summary: "take an arc off hold" },
  tool: { absent: NO_TOOL },
  inputs: { arc: { kind: "text", word: 0, describe: "the arc's id" } },
  writes: true,
  async act({ arc: id }, context: ArcVerbContext) {
    const done = await workRecords(context.library).unparkArc(id, context.writer);
    if (done === null) throw new VerbRefusal(`no arc "${id}"${inProject(context.library.name)}`);
    return { text: `Unparked arc ${id}.` };
  },
});

const arcWait = verb({
  command: { family: "arc", name: "wait", summary: "make an arc wait on another arc or an increment, with a reason", usage: "arc wait <arc> --on <arc|increment> --reason <why>" },
  tool: { absent: NO_TOOL },
  inputs: { arc: { kind: "text", word: 0, describe: "the arc's id" }, on: { kind: "text", optional: true, describe: "the arc or increment it waits on" }, reason: { kind: "text", optional: true, describe: "why" } },
  writes: true,
  async act({ arc: id, on, reason }, context: ArcVerbContext) {
    const blocker = needed(on, "on");
    const done = await workRecords(context.library).addWait(id, blocker, needed(reason, "reason"), context.writer);
    if (done === null) throw new VerbRefusal(`no arc "${id}"${inProject(context.library.name)}`);
    return { text: `${id} now waits on ${blocker}.` };
  },
});

const arcUnwait = verb({
  command: { family: "arc", name: "unwait", summary: "clear a wait, saying why", usage: "arc unwait <arc> --on <arc|increment> --reason <why>" },
  tool: { absent: NO_TOOL },
  inputs: {
    arc: { kind: "text", word: 0, describe: "the arc's id" },
    on: { kind: "text", optional: true, describe: "the arc or increment it waits on" },
    reason: { kind: "text", optional: true, describe: "why it is cleared, kept in the arc's history" },
  },
  writes: true,
  async act({ arc: id, on, reason }, context: ArcVerbContext) {
    const blocker = needed(on, "on");
    const done = await workRecords(context.library).removeWait(id, blocker, { ...context.writer, reason: needed(reason, "reason") });
    if (done === null) throw new VerbRefusal(`no arc "${id}"${inProject(context.library.name)}`);
    return { text: `${id} no longer waits on ${blocker}.` };
  },
});

const GH_TIMEOUT_MS = 10_000;

async function mergedPull(folder: string, pr: string): Promise<number> {
  const number = wholeNumberOf(pr.replace(/^#/, ""));
  if (number === undefined) throw new VerbRefusal(`--pr is a pull request's number, such as #151; not "${pr}"`, { misuse: true });
  const { execFile } = await import("node:child_process");
  const out = await new Promise<string>((resolve, reject) => {
    execFile("gh", ["pr", "view", String(number), "--json", "number,state,mergedAt,isCrossRepository"], { cwd: folder, timeout: GH_TIMEOUT_MS, windowsHide: true }, (error, stdout, stderr) => {
      if (error === null) resolve(stdout);
      else reject(new VerbRefusal(`could not ask GitHub whether #${number} merged, so nothing was applied: ${(stderr.trim().split(/\r?\n/, 1)[0] || error.message)}`));
    });
  });
  let pull: { state?: unknown; mergedAt?: unknown; isCrossRepository?: unknown };
  try {
    pull = JSON.parse(out) as typeof pull;
  } catch {
    throw new VerbRefusal(`GitHub's answer about #${number} could not be read, so nothing was applied`);
  }
  if (pull.isCrossRepository !== false) throw new VerbRefusal(`#${number} is from a fork, or GitHub did not say whose it is: only this repository's own pull requests mark a landing, so nothing was applied`);
  if (pull.state !== "MERGED" || typeof pull.mergedAt !== "string") throw new VerbRefusal(`#${number} has not merged (GitHub says ${String(pull.state).toLowerCase()}), so nothing was applied: its pending changes apply when it merges`);
  return number;
}

const incrementApplyPending = verb({
  command: {
    family: "arc increment",
    name: "apply-pending",
    summary: "apply an open increment's leftover pending plan changes under a merged pull request's mark, saying what was applied and what was stale (ADR-0966)",
    usage: "arc increment apply-pending <increment> --pr <n>",
  },
  tool: {
    name: "apply_pending",
    description: "Apply an open increment's leftover pending plan changes under the mark of a pull request that has merged: the ones its merge made true but nothing applied (a hook's apply cut short, or the watcher letting its claims go first). Refused, applying nothing, for a pull request that has not merged or is a fork's. It says which changes it applied, and which were stale or refused, queuing those as one increment to redo by hand. A closed increment's leftovers are settle-pending's, from a terminal.",
  },
  inputs: {
    increment: { kind: "text", word: 0, describe: "the open increment's id" },
    pr: { kind: "text", describe: "the merged pull request whose mark they carry, such as #151" },
  },
  writes: true,
  async act({ increment: id, pr }, context: ArcVerbContext) {
    const increment = await context.library.get(id);
    if (increment === null || increment.type !== "increment") throw new VerbRefusal(`no increment "${id}"${inProject(context.library.name)}`);
    const fields = increment.fields as { status?: string; pending?: readonly unknown[] };
    if (fields.status === "closed") throw new VerbRefusal(`increment ${id} is closed: \`storytree arc increment settle-pending\` settles a closed increment's leftover pending changes`);
    if ((fields.pending ?? []).length === 0) return { text: `Increment ${id} holds no pending plan changes; nothing to apply.` };
    const number = await mergedPull(context.folder, pr);
    const done = await workRecords(context.library).applyPending(id, `#${number}`, context.writer);
    if (done === null) throw new VerbRefusal(`no increment "${id}"${inProject(context.library.name)}`);
    const left = done.residue?.changes ?? [];
    const lines = left.map((change) => change.why === "stale"
      ? `  ${change.record}: stale, its ${change.type} moved since the change was made (history entry ${change.moved.seq}, ${change.moved.action}${change.moved.at === "" ? "" : ` ${change.moved.at}`})`
      : `  ${change.record}: refused by its editor: ${change.refusal}`);
    const head = `Applied ${done.applied.length} of increment ${id}'s pending plan changes at the merge of PR #${number}${done.applied.length === 0 ? "" : `: ${done.applied.join(", ")}`}.`;
    return {
      text: left.length === 0 ? head : [head, `Not applied (${left.length}), queued as ${done.residue!.increment} to redo by hand:`, ...lines].join("\n"),
      next: done.residue === undefined ? [] : [{ command: `library read ${done.residue.increment}`, why: "redo or let go of each change it could not apply" }],
    };
  },
});

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function closedRangeOf(closed: string | undefined, from: string | undefined, to: string | undefined): ClosedRange | undefined {
  if (closed !== undefined && (from !== undefined || to !== undefined)) throw new VerbRefusal("give --closed or --from and --to, not both");
  if (closed !== undefined) {
    if (closed !== "today" && closed !== "yesterday" && closed !== "week") throw new VerbRefusal(`--closed is today, yesterday or week; not "${closed}"`);
    return { preset: closed };
  }
  if (from === undefined && to === undefined) return undefined;
  if (from === undefined || to === undefined) throw new VerbRefusal("--from and --to are given together: the first and last closing day, both included");
  for (const [flag, day] of [["--from", from], ["--to", to]] as const) {
    if (!DAY.test(day) || Number.isNaN(Date.parse(`${day}T12:00:00`))) throw new VerbRefusal(`${flag} is a day as YYYY-MM-DD; not "${day}"`);
  }
  if (from > to) throw new VerbRefusal(`--from ${from} is after --to ${to}`);
  return { from, to };
}

const list = verb({
  baseSet: "process_0967b1a1d3cb · Merge ceremony",
  command: {
    family: "arc",
    name: "list",
    summary: "every live arc and those closed yesterday or today, by priority (1 first, unranked last); --closed or --from and --to list older closed arcs",
    usage: "arc list [--closed today|yesterday|week | --from <YYYY-MM-DD> --to <YYYY-MM-DD>]",
  },
  tool: { absent: "the MCP server's own show_plan shows the plan" },
  inputs: {
    closed: { kind: "text", optional: true, describe: "only the arcs closed today, yesterday or this week (the last seven days)" },
    from: { kind: "text", optional: true, describe: "only the arcs closed from this day (YYYY-MM-DD), with --to" },
    to: { kind: "text", optional: true, describe: "only the arcs closed up to this day (YYYY-MM-DD), included, with --from" },
  },
  async act({ closed, from, to }, { library }: ArcVerbContext) {
    const range = closedRangeOf(closed, from, to);
    const now = Date.now();
    const read = range === undefined ? await workRecords(library).boardArcs(recentWindow(now)) : await workRecords(library).closedArcs(windowOf(range, now));
    const views = [...read].sort((one, other) => rankOf(one) - rankOf(other) || 0);
    const lines = views.map((view) => {
      const priority = view.arc.fields.priority === undefined ? "" : `  priority ${view.arc.fields.priority}`;
      const state = view.closed === undefined ? stateOf(view) : `closed ${view.closed}`;
      return `  ${view.arc.id}  [${state}]${priority}  ${view.arc.fields.title}`;
    });
    const empty = range === undefined ? "No live or recently closed arcs in this project." : "No arcs closed in that window.";
    return {
      text: lines.length === 0 ? empty : [`${lines.length} arcs:`, ...lines].join("\n"),
      next: [
        { command: "arc show <arc>", why: "see one whole" },
        ...(range === undefined ? [{ command: "arc list --from <YYYY-MM-DD> --to <YYYY-MM-DD>", why: "older closed arcs" }] : []),
      ],
    };
  },
});

const actionRank = (wait: NoteWait): number => wait.rank ?? Infinity;

const REVIEW_DAYS = 7;

const waits = verb({
  baseSet: "process_19b0741af17c · Open questions",
  command: {
    family: "arc",
    name: "waits",
    summary: "every open increment's waits for you or an outside event, across arcs: yours first by rank, each with its why, then events by check-back day; --audit lists your actions that need attention",
    usage: "arc waits [--audit]",
  },
  tool: { absent: "the MCP server's own show_plan names what waits" },
  inputs: { audit: { kind: "switch", describe: "list instead the actions of yours that need attention, oldest first, each with why" } },
  async act({ audit }, context: ArcVerbContext) {
    const { library } = context;
    const [views, unread] = await Promise.all([workRecords(library).arcViews(), workRecords(library).holds()]);
    const holds = await holdsNow(context, unread);
    if (audit) return auditOf(views, holds, new Date());
    const found = views.flatMap(({ arc, increments }) =>
      increments.flatMap((increment) => (holds.waitsFor?.[increment.id] ?? [])
        .filter((wait) => wait.releaser !== "owner" || !(holds.waits[increment.id] ?? []).length)
        .map((wait) => ({ wait, increment, arc }))));
    const parkedArcs = new Set(views.flatMap((view) => (view.state === "parked" ? [view.arc.id] : [])));
    const shelved = found.filter(({ wait, arc }) => wait.releaser === "owner" && parkedArcs.has(arc.id));
    const holding = [...new Set(shelved.map(({ arc }) => arc.id))];
    const aside = shelved.length === 0
      ? []
      : [`${shelved.length} more for you ${shelved.length === 1 ? "waits" : "wait"} on a parked arc until it is unparked: ${holding.join(", ")} (storytree arc show <arc> names them).`];
    const listed = found.filter((one) => !shelved.includes(one));
    if (listed.length === 0) return { text: ["No waits for you or an outside event.", ...aside].join("\n") };
    listed.sort((one, other) => (one.wait.releaser === other.wait.releaser
      ? actionRank(one.wait) - actionRank(other.wait) || (one.wait.checkBack ?? "").localeCompare(other.wait.checkBack ?? "")
      : one.wait.releaser === "owner" ? -1 : 1));
    const lines = listed.map(({ wait, increment, arc }) => {
      const day = wait.releaser === "event" ? `; check back ${wait.checkBack}${wait.holds ? "" : ", overdue"}` : "";
      const rank = wait.rank === undefined ? "" : `#${wait.rank}  `;
      const why = wait.why === undefined ? "" : ` (why: ${wait.why})`;
      return `  - ${wait.releaser === "owner" ? "you  " : "event"}  ${rank}${wait.note}${why} — ${increment.id}  ${increment.fields.title}, on ${arc.id}  ${arc.fields.title}${day}`;
    });
    return {
      text: [`${listed.length} ${listed.length === 1 ? "wait" : "waits"} for you or an outside event:`, ...lines, ...aside].join("\n"),
      next: [{ command: "arc show <arc>", why: "see a wait's arc whole" }],
    };
  },
});

function auditOf(views: readonly ArcView[], holds: Holds, at: Date): { text: string; next?: { command: string; why: string }[] } {
  const shut = views.flatMap(({ increments }) => increments.filter((one) => one.fields.status === "closed"));
  const closedAt = (one: (typeof shut)[number]): string => {
    const date = one.fields.outcome?.date ?? "";
    const written = String(one.updatedAt ?? "");
    return date.length === 10 && written.startsWith(date) ? written : date;
  };
  const closedOn = new Map(shut.map((one) => [one.id, closedAt(one)]));
  const due = new Date(at.getTime() - REVIEW_DAYS * 86_400_000).toISOString().slice(0, 10);
  const found = views.flatMap((view) => view.increments.flatMap((increment) => (holds.waitsFor?.[increment.id] ?? [])
    .filter((wait) => wait.releaser === "owner")
    .map((wait) => {
      const held = (holds.waits[increment.id] ?? []).length > 0 || (holds.heldOn[increment.id] ?? []).length > 0;
      const since = (id: string): boolean => closedOn.has(id) && (wait.reviewed === undefined || (closedOn.get(id) ?? "") >= wait.reviewed);
      const named = [...new Set(wait.note.match(/increment_[0-9a-f]{12}/g) ?? [])].filter(since);
      const awaited = [...new Set((increment.fields.waits ?? []).map((one) => one.on))].filter(since);
      const naming = shut.filter((one) => one.fields.outcome?.disposition === "landed" && since(one.id)
        && `${one.fields.body ?? ""}\n${one.fields.outcome.note ?? ""}`.includes(increment.id)).map((one) => one.id);
      const which = (ids: readonly string[]): string => `${ids.join(", ")}, which ${ids.length === 1 ? "has" : "have"} closed since it was last read`;
      const reasons = [
        ...(/\bnot yet\b/i.test(wait.note) && !held ? ["its note says \"not yet\", but nothing holds it"] : []),
        ...(named.length === 0 ? [] : [`its note names ${which(named)}`]),
        ...(awaited.length === 0 ? [] : [`it waits on ${which(awaited)}`]),
        ...(naming.length === 0 ? [] : [`${naming.join(", ")}, which ${naming.length === 1 ? "names" : "name"} it, ${naming.length === 1 ? "has" : "have"} landed since it was last read`]),
        ...(wait.why === undefined ? ["it has no why"] : []),
        ...(wait.rank === undefined ? ["it has no rank"] : []),
        ...(view.state === "parked" || view.state === "closed" ? [`its arc is ${view.state}`] : []),
        ...(wait.merged === undefined ? [] : [`PR #${wait.merged}, which it was handed over with, has merged since it was last read`]),
        ...(wait.reviewed === undefined ? ["it has never been read again"] : wait.reviewed.slice(0, 10) < due ? [`it was last read again on ${wait.reviewed.slice(0, 10)}`] : []),
      ];
      return { wait, increment, arc: view.arc, reasons };
    })
    .filter(({ reasons }) => reasons.length > 0)));
  if (found.length === 0) return { text: "No action of yours needs attention." };
  found.sort((one, other) => (one.wait.reviewed ?? "").localeCompare(other.wait.reviewed ?? ""));
  const lines = found.flatMap(({ wait, increment, arc, reasons }) => [
    `  - ${increment.id}  ${increment.fields.title}, on ${arc.id}  ${arc.fields.title}: ${reasons.join("; ")}`,
    `      ${wait.rank === undefined ? "" : `#${wait.rank}  `}${wait.note}${wait.why === undefined ? "" : ` (why: ${wait.why})`}`,
  ]);
  return {
    text: [
      `${found.length} ${found.length === 1 ? "action" : "actions"} of yours ${found.length === 1 ? "needs" : "need"} attention, oldest read first:`,
      ...lines,
      "arc increment wait <increment> --for owner [--note …] [--why …] [--rank <n>] rewrites one's note, why or rank; written again, it reads as read again today.",
    ].join("\n"),
  };
}

const increment: VerbFamilies<ArcVerbContext> = {
  name: "increment",
  summary: "the increments of an arc's work",
  verbs: [incrementNew, incrementAdd, incrementClose, incrementCorrectClosure, incrementEdit, incrementUnstart, incrementMove, incrementSettlePending, incrementApplyPending, incrementDropPending, incrementWait, incrementUnwait],
  guesses: { show: "library read <id>", read: "library read <id>", get: "library read <id>", open: "library read <id>" },
  retired: {
    ready: { why: "ADR-0909 retired the increment's ready step, and claiming a proposal starts it.", instead: "workspace <increment> --reason …" },
  },
};

export const ARC_VERBS = [readsElsewhere(show), readsElsewhere(list), readsAcross(waits), status, recent, create, edit, park, unpark, arcWait, arcUnwait];
export const ARC_INNER = [increment];

export const ARC_GUESSES: Readonly<Record<string, string>> = { read: "arc show <arc>", get: "arc show <arc>", open: "arc show <arc>" };
