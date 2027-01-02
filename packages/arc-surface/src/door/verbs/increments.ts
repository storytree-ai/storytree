import { inProject, verb, VerbRefusal } from "@storytree/library/verbs";
import { MissingReferenceError, SchemaError } from "@storytree/library";
import { workRecords } from "@storytree/work-records";
import { listedNotice, mergedOvertakes, refuseHeldIncrementEdit, refuseHeldUnstart, refuseNoneNeededOverwrite, refuseOwnedFiles, refuseSharedCapability } from "@storytree/work-records/commands";

import { listOf, type ArcVerbContext } from "./context.js";
import { CLOSE_INPUTS, INCREMENT_USAGE, OVERTAKE_INPUTS, PLAN_INPUTS, closeOf, incrementOf, machineGiven, overtakesOf, poolOnlyOnNew, type Overtake } from "./increment-plan.js";
import { NO_TOOL, actionRankOf, fieldsOf } from "./verb-fields.js";

function refusing(error: unknown): never {
  if (error instanceof RangeError || error instanceof SchemaError || error instanceof MissingReferenceError) throw new VerbRefusal(error.message);
  throw error;
}

export const incrementNew = verb({
  baseSet: "process_49535f785dc6 · Routing feedback notes",
  command: { family: "arc increment", name: "new", summary: "queue an increment on an arc, as a proposal", usage: `arc increment new ${INCREMENT_USAGE} [--waits-on a,b --wait-reason <why>] [--wait-for owner --wait-note <text|@file> --wait-why <text|@file> [--wait-rank <n>]]` },
  tool: { absent: NO_TOOL },
  inputs: {
    ...PLAN_INPUTS,
    "waits-on": { kind: "text", optional: true, describe: "the increments, or capabilities whose claims, it is born waiting on, comma-separated" },
    "wait-reason": { kind: "text", optional: true, describe: "why it waits on them" },
    "wait-for": { kind: "text", optional: true, describe: "owner: it is born waiting for you" },
    "wait-note": { kind: "text", optional: true, describe: "with --wait-for owner: what you must do before it can start" },
    "wait-why": { kind: "text", optional: true, describe: "with --wait-for owner: what your action protects or unblocks, in a line" },
    "wait-rank": { kind: "text", optional: true, describe: "with --wait-for owner: where it ranks among your actions, a whole number, 1 first" },
  },
  writes: true,
  async act({ "waits-on": waitsOn, "wait-reason": reason, "wait-for": waitFor, "wait-note": waitNote, "wait-why": waitWhy, "wait-rank": waitRank, ...given }, context: ArcVerbContext) {
    const on = listOf(waitsOn, "waits-on");
    if ((on !== undefined || reason !== undefined) && (on === undefined || on.length === 0 || reason === undefined)) {
      throw new VerbRefusal("--waits-on and --wait-reason go together: the increments or capabilities it waits on, and why", { misuse: true });
    }
    const waits = on === undefined ? {} : { waits: on.map((id) => ({ on: id, reason: reason! })) };
    if ((waitFor !== undefined || waitNote !== undefined) && (waitFor !== "owner" || waitNote === undefined)) {
      throw new VerbRefusal("--wait-for owner and --wait-note go together: a new increment is born waiting only for you, with what you must do (an event wait is set after, with `arc increment wait`)", { misuse: true });
    }
    if (waitNote === undefined && (waitWhy !== undefined || waitRank !== undefined)) throw new VerbRefusal("--wait-why and --wait-rank go with --wait-for owner --wait-note", { misuse: true });
    const owner = { releaser: "owner" as const, note: waitNote!, ...fieldsOf({ why: waitWhy }), ...actionRankOf("wait-rank", waitRank) };
    const waitsFor = waitNote === undefined ? {} : { waitsFor: [owner] };
    const planned = incrementOf(given);
    const { library, placeFiles } = context;
    const owned = placeFiles === undefined ? undefined : await refuseOwnedFiles(library.name, planned, (paths) => placeFiles(paths, { from: "top" }), () => library.projectTree());
    if (owned !== undefined) throw new VerbRefusal(owned);
    const increment = await workRecords(library).addIncrement({ ...planned, ...waits, ...waitsFor, ...(await machineGiven(given.machine, context)) } as never, context.writer).catch(refusing);
    return { text: `Queued increment ${increment.id} on ${increment.fields.arc}.`, next: [{ command: `arc show ${increment.fields.arc}`, why: "see the arc whole" }] };
  },
});

export const incrementAdd = verb({
  command: {
    family: "arc increment",
    name: "add",
    summary: "record a landing that was never queued: an increment born closed",
    usage: `arc increment add ${INCREMENT_USAGE} --disposition <landed|failed|withdrawn> [--pr <ref>] [--note <why>]`,
  },
  tool: { absent: NO_TOOL },
  inputs: { ...PLAN_INPUTS, ...CLOSE_INPUTS },
  writes: true,
  async act({ disposition, pr, note, date, ...given }, context: ArcVerbContext) {
    poolOnlyOnNew(given.pool);
    const increment = await workRecords(context.library).addIncrement({ ...incrementOf(given), ...(await machineGiven(given.machine, context)), outcome: closeOf({ disposition, pr, note, date }) } as never, context.writer).catch(refusing);
    return { text: `Recorded increment ${increment.id} on ${increment.fields.arc}, closed.`, next: [{ command: `arc show ${increment.fields.arc}`, why: "see its log" }] };
  },
});

export const incrementClose = verb({
  baseSet: "process_0967b1a1d3cb · Merge ceremony",
  command: {
    family: "arc increment",
    name: "close",
    summary: "close an increment with its outcome and end any claim on it",
    usage: "arc increment close <increment> --disposition <landed|failed|withdrawn> [--pr <ref>] [--note <why>] [--overtakes <increment> --extent <whole|part> --no-longer-holds <text|@file>]",
  },
  tool: { absent: "the MCP server's own close_increment closes an increment" },
  inputs: { increment: { kind: "text", word: 0, describe: "the increment's id" }, ...CLOSE_INPUTS, ...OVERTAKE_INPUTS },
  writes: true,
  async act({ increment: id, overtakes, extent, "no-longer-holds": noLongerHolds, ...given }, context: ArcVerbContext) {
    const outcome = closeOf(given);
    const overtaking = overtakesOf({ overtakes, extent, "no-longer-holds": noLongerHolds });
    const refused = await context.sessions.closeRefusal(context, id);
    if (refused !== undefined) throw new VerbRefusal(refused);
    const done = await workRecords(context.library).closeIncrement(id, { ...outcome, ...(overtaking === undefined ? {} : { overtakes: overtaking }) }, context.writer).catch(refusing);
    if (done === null) throw new VerbRefusal(`no increment "${id}"${inProject(context.library.name)}`);
    await context.sessions.closed(context, id, outcome.disposition);
    await context.journey?.().then((journey) => journey.incrementClosed(done.fields.outcome?.disposition)).catch(() => {});
    return { text: `Closed increment ${id}: ${done.fields.outcome?.disposition ?? ""}. Any claim on it has ended.`, next: [{ command: `arc show ${done.fields.arc}`, why: "see the arc" }] };
  },
});

export const incrementUnstart = verb({
  command: { family: "arc increment", name: "unstart", summary: "return an active increment nobody holds to proposal, keeping the date it was queued" },
  tool: { absent: NO_TOOL },
  inputs: { increment: { kind: "text", word: 0, describe: "the increment's id" } },
  writes: true,
  async act({ increment: id }, context: ArcVerbContext) {
    const { library } = context;
    const increment = await library.get(id);
    if (increment?.type !== "increment") throw new VerbRefusal(`no increment "${id}"${inProject(context.library.name)}`);
    const status = (increment.fields as { status: string }).status;
    if (status !== "active") throw new VerbRefusal(`${id} is ${status}, not active: only active work returns to proposal.`);
    const holder = refuseHeldUnstart(await context.sessions.claims(context), id);
    if (holder !== undefined) throw new VerbRefusal(holder);
    await workRecords(library).returnIncrement(id, context.writer);
    return { text: `${id} is a proposal again: nobody holds it.`, next: [{ command: `arc show ${(increment.fields as { arc: string }).arc}`, why: "see the arc" }] };
  },
});

export const incrementEdit = verb({
  baseSet: "process_19b0741af17c · Open questions",
  command: {
    family: "arc increment",
    name: "edit",
    summary: "change only the named fields; --append-body adds to the stored body, --capabilities and --links replace the lists, --remedies adds friction to those it already remedies, or none to clear, --machine names the one machine that can take it, --estimate-hours the hours its claim should be held (or none to clear), --escape-of, --escape-commit and --escape-story the escape it fixes, --overtakes with --extent and --no-longer-holds adds or replaces one earlier increment it overtakes (or none to clear them all)",
    usage: "arc increment edit <increment> [--title …] [--objective …] [--body …] [--append-body <text|@file>] [--rules <text|@file>, or none to clear] [--leaves-out a,b, or none to clear] [--capabilities a,b, or none to empty] [--none-needed <reason>, or none to clear] [--links a,b] [--remedies f,g, or none to clear] [--held-on q, or none to clear] [--machine <name>, or none to clear] [--estimate-hours <n>, or none to clear] [--escape-of <pr|increment> [--escape-commit <sha>] --escape-story <story>, or --escape-of none to clear] [--overtakes <increment> --extent <whole|part> --no-longer-holds <text|@file>, or --overtakes none to clear]",
  },
  tool: { absent: "the MCP server's own edit_plan edits an increment" },
  inputs: { increment: { kind: "text", word: 0, describe: "the increment's id" }, ...PLAN_INPUTS, "append-body": { kind: "text", optional: true, describe: "text added after its stored body" } },
  writes: true,
  async act({ increment: id, "append-body": appendBody, ...given }, context: ArcVerbContext) {
    poolOnlyOnNew(given.pool);
    const { library } = context;
    const fields: Record<string, unknown> = { ...incrementOf(given, true), ...(await machineGiven(given.machine, context)), ...(appendBody === undefined ? {} : { appendBody }) };
    const remedies = (fields.remedies as string[] | undefined) ?? [];
    const stored = fields.capabilities === undefined ? undefined : ((await library.get(id))?.fields as { capabilities?: string[]; noneNeeded?: string } | undefined);
    const kept = refuseNoneNeededOverwrite(id, stored?.noneNeeded, fields.capabilities as string[] | undefined, given["none-needed"] !== undefined);
    if (kept !== undefined) throw new VerbRefusal(kept);
    const had = stored?.capabilities ?? [];
    const claims = await context.sessions.claims(context);
    const held = refuseHeldIncrementEdit(claims, context.session, id, { body: fields.body, capabilities: fields.capabilities as string[] | undefined }, had);
    if (held !== undefined) throw new VerbRefusal(held);
    const added =((fields.capabilities as string[] | undefined) ?? []).filter((capability) => !had.includes(capability));
    const shared = await refuseSharedCapability(library, claims, context.session, id, added);
    if (shared !== undefined) throw new VerbRefusal(shared);
    const cited = fields.links === undefined ? [] : ((await library.get(id))?.fields as { links?: string[] } | undefined)?.links ?? [];
    const overtakes = (fields.overtakes as Overtake[] | undefined) ?? [];
    const change = remedies.length === 0 && overtakes.length === 0 ? fields : (stored: { readonly remedies?: string[] | undefined; readonly overtakes?: Overtake[] | undefined }) => ({
      ...fields,
      ...(remedies.length === 0 ? {} : { remedies: [...new Set([...(stored.remedies ?? []), ...remedies])] }),
      ...(overtakes.length === 0 ? {} : { overtakes: mergedOvertakes(stored.overtakes, overtakes) }),
    });
    const read = typeof change === "function" ? undefined : (await library.get(id))?.fields;
    const edited = await workRecords(library).editIncrement(id, change as never, { ...context.writer, ...(read === undefined ? {} : { read }) }).catch(refusing);
    if (edited === null) throw new VerbRefusal(`no increment "${id}"${inProject(context.library.name)}`);
    const listing = await workRecords(library).openListing(added, id);
    const dropped = cited.filter((link) => !(edited.fields as { links?: string[] }).links?.includes(link));
    const told = dropped.length === 0 ? [] : [`--links replaced the list and dropped ${dropped.join(", ")}.`];
    return { text: [`Edited increment ${id}.`, ...told, ...listing.map((other) => `${listedNotice(other)}.`)].join("\n") };
  },
});

export const incrementCorrectClosure = verb({
  command: {
    family: "arc increment",
    name: "correct-closure",
    summary: "replace a closed outcome with a reason in history; keep its date unless supplied; omitted PR and note are removed",
    usage: "arc increment correct-closure <increment> --disposition <landed|failed|withdrawn> --reason <why|@file> [--pr <ref>] [--note <text|@file>] [--date YYYY-MM-DD]",
  },
  tool: { absent: NO_TOOL },
  inputs: { increment: { kind: "text", word: 0, describe: "the increment's id" }, ...CLOSE_INPUTS, reason: { kind: "text", describe: "why it is corrected" } },
  writes: true,
  async act({ increment: id, reason, ...given }, context: ArcVerbContext) {
    const done = await workRecords(context.library).correctIncrementClosure(id, closeOf(given), reason, context.writer);
    if (done === null) throw new VerbRefusal(`no increment "${id}"${inProject(context.library.name)}`);
    return {
      text: `Corrected closure of increment ${id}: ${done.fields.outcome?.disposition ?? ""}. Its history keeps the correction and reason.`,
      next: [{ command: `library history ${id} --fields`, why: "see the original closure and its correction" }],
    };
  },
});

export const incrementMove = verb({
  command: { family: "arc increment", name: "move", summary: "re-home an increment on another live arc, keeping its identity and lifecycle; splitting an arc, move its open increments before its closed ones, or a destination closed meanwhile refuses them until `arc park`, move, `arc unpark`" },
  tool: { absent: "the MCP server's own move_increment moves an increment" },
  inputs: {
    increment: { kind: "text", word: 0, describe: "the increment's id" },
    to: { kind: "text", describe: "the arc" },
    reason: { kind: "text", describe: "why" },
  },
  writes: true,
  async act({ increment: id, to, reason }, context: ArcVerbContext) {
    const moved = await workRecords(context.library).moveIncrement(id, to, reason, context.writer);
    if (moved === null) throw new VerbRefusal(`no increment "${id}"${inProject(context.library.name)}`);
    return { text: `Moved increment ${id} to ${to}.`, next: [{ command: `arc show ${to}`, why: "see the arc whole" }] };
  },
});

export const incrementSettlePending = verb({
  command: { family: "arc increment", name: "settle-pending", summary: "apply the leftover pending plan changes of closed increments that landed, and drop those of ones that did not (ADR-0966)" },
  tool: { absent: NO_TOOL },
  inputs: {},
  writes: true,
  async act(_input, context: ArcVerbContext) {
    const settled = await workRecords(context.library).settleClosedPending(context.writer);
    if (settled.length === 0) return { text: "No closed increment has pending plan changes left." };
    const lines = settled.map(({ increment, applied, residue, dropped }) =>
      dropped > 0
        ? `  ${increment}: dropped ${dropped}, since it did not land`
        : `  ${increment}: applied ${applied.length}${applied.length === 0 ? "" : ` (${applied.join(", ")})`}${residue === undefined ? "" : `; ${residue.changes.length} not applied, queued as ${residue.increment}`}`);
    return { text: [`Settled ${settled.length} closed ${settled.length === 1 ? "increment's" : "increments'"} pending plan changes:`, ...lines].join("\n") };
  },
});

export const incrementDropPending = verb({
  command: {
    family: "arc increment",
    name: "drop-pending",
    summary: "drop one pending plan change, one something else overtook, from an open increment, with the reason (ADR-0966)",
    usage: "arc increment drop-pending <increment> <record> --reason <why>",
  },
  tool: { absent: "an overtaken pending change is rare housekeeping, done from a terminal" },
  inputs: {
    increment: { kind: "text", word: 0, describe: "the increment's id" },
    record: { kind: "text", word: 1, describe: "the story, capability or contract its pending change is to" },
    reason: { kind: "text", describe: "why it is dropped" },
  },
  writes: true,
  async act({ increment: id, record, reason }, context: ArcVerbContext) {
    const dropped = await workRecords(context.library).dropPending(id, record, reason, context.writer).catch((error: unknown) => {
      throw error instanceof RangeError ? new VerbRefusal(error.message) : error;
    });
    if (dropped === null) throw new VerbRefusal(`no increment "${id}"${inProject(context.library.name)}`);
    const left = dropped.fields.pending?.length ?? 0;
    return { text: `Dropped the pending change to ${record} from increment ${id}; ${left} left.`, next: [{ command: `library read ${id}`, why: "see the pending changes it still holds" }] };
  },
});
