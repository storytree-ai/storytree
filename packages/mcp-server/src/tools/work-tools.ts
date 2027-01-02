import type { Library, Storytree } from "@storytree/library";
import { inProject } from "@storytree/library/verbs";
import { placeFiles } from "@storytree/map/code-survey";
import { z } from "zod";

import { projectCheckout } from "@storytree/project-and-caller";
import { closed, currentBranch, increments, readClaims, releaseAsked } from "@storytree/session-management";
import { CLOUD_MACHINE, incrementMachine, MachineNameError } from "@storytree/session-management/machines";
import { claimClearingOwnerWait, claimContext as sessionClaimContext, closeRefusalText, refusalText } from "@storytree/session-management/tools";
import { workRecords } from "@storytree/work-records";
import { refuseOwnedFiles, refuseSharedCapability } from "@storytree/work-records/commands";
import { lineOf, type Answer, type Call, type Define } from "./server.js";
import { quoted } from "./text.js";

const id = (what: string) => z.string().min(1).describe(`The id of the ${what}, as the plan shows it`);
const disposition = z.enum(["landed", "failed", "withdrawn"]).describe("What the close meant: landed, failed, or withdrawn");
const pr = z.string().min(1).optional().describe("Its pull request, such as #12");
const note = z.string().min(1).optional().describe("Why it closed: needed when there is no pull request");
export const overtakesInput = z.array(z.object({
  increment: id("earlier increment it overtakes"),
  extent: z.enum(["whole", "part"]).describe("Whether all of it no longer holds, or part"),
  no_longer_holds: z.string().min(1).describe("What of it no longer holds, in a line"),
}));

export function overtakesGiven(given: z.output<typeof overtakesInput>) {
  return given.map(({ increment, extent, no_longer_holds }) => ({ increment, extent, noLongerHolds: no_longer_holds }));
}
const releasedBy = (releaser: "owner" | "event"): string => (releaser === "owner" ? "the owner" : "an outside event");

export function registerWorkTools(define: Define): void {
  queueIncrementTools(define);
  closeIncrementTool(define);
  moveIncrementTool(define);
  addRemediesTool(define);
  parkArcTool(define);
  setWaitTool(define);
  clearWaitTool(define);
  raiseQuestionTool(define);
  correctQuestionTool(define);
  settleQuestionTool(define);
  moveQuestionTool(define);
  retireQuestionTool(define);
}

const queueIncrementInput = z.object({
  arc: id("arc"),
  title: z.string().min(1).describe("What it is called: a short name"),
  objective: z.string().min(1).describe("What it delivers, in a sentence"),
  body: z.string().min(1).describe("The increment itself: how the work breaks down"),
  capabilities: z.array(z.string().min(1)).optional().describe("The ids of the capabilities the queueing session predicts it changes, and nothing else"),
  none_needed: z.string().min(1).optional().describe("Why the queueing session predicts no capabilities are needed"),
  links: z.array(z.string().min(1)).optional().describe("The ids of anything else it cites: its stories, notes or decisions, and the contracts it makes true"),
  remedies: z.array(z.string().min(1)).optional().describe("The ids of the live friction it remedies: it is born as the fix those friction can be routed to (route: tool), with no add_remedies call; friction that is not live is refused"),
  overtakes: overtakesInput.optional().describe("The earlier increments this work overtakes, each once: give it when this work reverses something an earlier increment landed"),
  held_on: z.array(z.string().min(1)).optional().describe("The ids of open questions it is born held on: it waits on the owner's answer until each is settled"),
  waits_on: z.array(z.object({ increment: id("increment to close as landed, or of the capability whose claim it waits on"), reason: z.string().min(1).describe("Why it waits") })).optional().describe("What it is born waiting on: it is not ready until each increment closes as landed and no other live session holds the claim on each capability"),
  wait_for_owner: z.string().min(1).optional().describe("What the owner must do before it can start, in a line: it is born waiting for him until the wait is cleared (clear_wait)"),
  wait_for_owner_why: z.string().min(1).optional().describe("With wait_for_owner, required: what his action protects or unblocks, in a line"),
  wait_for_owner_rank: z.number().int().min(1).optional().describe("With wait_for_owner: where it ranks among his actions, 1 first"),
  machine: z.string().min(1).optional().describe("The one machine that can take it, by the short name Machines knows it by, or \"cloud\" for work only a cloud container can prove (no dispatcher takes it); leave it out when any machine can"),
  estimate_hours: z.number().positive().optional().describe("The hours its claim should be held, a positive number, which the watcher's time limit uses instead of the default; leave it out to keep the default"),
  pool: z.literal("never").optional().describe("\"never\": the pool never dispatches it, as a drill's scratch increment; leave it out for ordinary work"),
  outcome: z.object({ disposition, pr, note }).optional().describe("Only for work that already landed without being queued: how it closed"),
});

type QueueIncrementArgs = z.output<typeof queueIncrementInput>;

const PARK_INCREMENT_OLD_NAME = " park_increment is queue_increment's old name: call queue_increment.";

function queueIncrementTools(define: Define): void {
  define(
    "queue_increment",
    "Queue an increment of work on an arc, as a proposal: what it is, its objective, and its breakdown in the body. In storytree's own project, the queueing session gives the increment's text and contracts to the explorer subagent on Sonnet, then supplies the predicted capabilities list or an explicit none-needed reason; other projects keep the list optional. The list is a prediction: the taking session claims what it actually needs, including capabilities discovered mid-work. Cite its stories, notes or decisions as links. To queue work that must wait on the owner, raise the question first (raise_question, with no holds) and queue the increment held_on it, so it is held from the moment it exists: queuing first and holding it after leaves it open to be claimed in between. Likewise, queue a later step of a chain waits_on the step before it, so it is never ready for a moment before a wait is set. Work only the owner can do that is not a decision (a sign-in, a spend, an action on his machine) is queued with wait_for_owner, its note, so it is born waiting for him rather than set_wait after. To record work that landed without ever being queued, give its outcome, and it is born closed. Queuing work on a closed arc re-opens it.",
    queueIncrementInput,
    (args, call) => queueIncrement(args, call, ""),
    { writes: true },
  );
  define(
    "park_increment",
    "queue_increment's old name, kept working: it takes the same input and does the same act. Use queue_increment.",
    queueIncrementInput,
    (args, call) => queueIncrement(args, call, PARK_INCREMENT_OLD_NAME),
    { writes: true },
  );
}

async function queueIncrement({ arc, title, objective, body, capabilities, none_needed, links, remedies, overtakes, held_on, waits_on, wait_for_owner, wait_for_owner_why, wait_for_owner_rank, machine, estimate_hours, pool, outcome }: QueueIncrementArgs, { library, storytree, writer, folder, home }: Call, oldName: string): Promise<Answer> {
  if (wait_for_owner === undefined && (wait_for_owner_why !== undefined || wait_for_owner_rank !== undefined)) return { text: "wait_for_owner_why and wait_for_owner_rank go with wait_for_owner.", refused: true };
  const named = machine === undefined ? { machine: undefined } : await machineChecked(storytree, machine);
  if ("refused" in named) return named.refused;
  if (outcome === undefined) {
    const owned = await refuseOwnedFiles(library.name, { title, objective, body, capabilities }, async (paths) => placeFiles(await projectCheckout(storytree, library.name, folder, home), paths, await library.projectTree(), { from: "top" }), () => library.projectTree());
    if (owned !== undefined) return { text: owned, refused: true };
  }
  const before = (await workRecords(library).arcView(arc))?.state;
  const increment = await workRecords(library).addIncrement({
    arc,
    title,
    objective,
    body,
    ...(capabilities === undefined ? {} : { capabilities }),
    ...(none_needed === undefined ? {} : { noneNeeded: none_needed }),
    ...(links === undefined ? {} : { links }),
    ...(remedies === undefined ? {} : { remedies }),
    ...(overtakes === undefined ? {} : { overtakes: overtakesGiven(overtakes) }),
    ...(held_on === undefined ? {} : { heldOn: held_on }),
    ...(named.machine === undefined ? {} : { machine: named.machine }),
    ...(estimate_hours === undefined ? {} : { estimateHours: estimate_hours }),
    ...(pool === undefined ? {} : { pool }),
    ...(waits_on === undefined ? {} : { waits: waits_on.map(({ increment: on, reason }) => ({ on, reason })) }),
    ...(wait_for_owner === undefined ? {} : { waitsFor: [{ releaser: "owner" as const, note: wait_for_owner, ...(wait_for_owner_why === undefined ? {} : { why: wait_for_owner_why }), ...(wait_for_owner_rank === undefined ? {} : { rank: wait_for_owner_rank }) }] }),
    ...(outcome === undefined ? {} : { outcome: defined(outcome) }),
  }, writer);
  const said = outcome === undefined ? `Queued ${quoted(title)} (${increment.id}) as a proposal. ${wait_for_owner === undefined ? "Claim it to start it." : `It waits for the owner: ${wait_for_owner}.`}${oldName}` : `Recorded ${quoted(title)} (${increment.id}), ${outcome.disposition}.${oldName}`;
  const saved = { text: said, data: { id: increment.id } };
  return afterWrite(saved, async () => {
    const reopened = before === "closed" && (await workRecords(library).arcView(arc))?.state === "active" ? ` Its arc ${await arcName(library, arc)} re-opens.` : "";
    return { ...saved, text: `${said}${reopened}` };
  });
}

function closeIncrementTool(define: Define): void {
  define(
    "close_increment",
    "Close an increment with its outcome: landed, failed or withdrawn, with its pull request, or a note when there is none. Any claim on it ends; while another session holds it live, only that holder (or the owner, or the watcher) closes it.",
    z.object({ increment: id("increment"), disposition, pr, note, overtakes: overtakesInput.optional().describe("The earlier increments this work overtakes: give it when this work reverses something an earlier increment landed; those already named are kept, and an entry for one of them replaces it") }),
    async ({ increment, disposition: meant, pr: pull, note: why, overtakes }, call) => {
      const refused = await closeRefusalText(claimContext(call), increment);
      if (refused !== undefined) return { text: refused, refused: true };
      const done = await workRecords(call.library).closeIncrement(increment, { ...defined({ disposition: meant, pr: pull, note: why }), ...(overtakes === undefined ? {} : { overtakes: overtakesGiven(overtakes) }) }, call.writer);
      if (done === null) return noIncrement(increment, call.library.name);
      const correction = `storytree arc increment correct-closure ${increment} --disposition ${meant}${pull === undefined ? "" : ` --pr ${JSON.stringify(pull)}`} --note … --reason "adds its note"`;
      const ask = why === undefined ? ` ${quoted(done.fields.title)} (${increment}) closed with no note, and its note is what its arc's history shows under it: say what changed in behaviour, in a sentence, with \`${correction}\` in your shell.` : "";
      const saved = { text: `Closed ${quoted(done.fields.title)} (${increment}), ${meant}.${ask}`, data: { id: increment, disposition: meant } };
      await closed(claimContext(call), increment, meant);
      try { call.journey?.incrementClosed?.(done.fields.outcome?.disposition); } catch {}
      return afterWrite(saved, async () => {
        const view = await workRecords(call.library).arcView(done.fields.arc);
        const arc = view?.state === "closed" ? ` Its arc ${await arcName(call.library, done.fields.arc)} now reads closed: that was its last open increment.` : "";
        return { ...saved, text: `${saved.text}${arc}` };
      });
    },
    { writes: true },
  );
}

function moveIncrementTool(define: Define): void {
  define(
    "move_increment",
    "Move an increment to another arc, with the reason: it keeps its id, lifecycle, waits and claims, and its history records the move. Completed history may move into a closed arc; open work may not.",
    z.object({ increment: id("increment"), to: id("arc it moves to"), reason: z.string().min(1).describe("Why it moves, in a line") }),
    async ({ increment, to, reason }, { library, writer }) => {
      const moved = await workRecords(library).moveIncrement(increment, to, reason, writer);
      if (moved === null) return noIncrement(increment, library.name);
      const said = `Moved ${quoted(moved.fields.title)} (${increment}) to arc`;
      const saved = { text: `${said} ${to}.`, data: { id: increment } };
      return afterWrite(saved, async () => ({ ...saved, text: `${said} ${await arcName(library, to)}.` }));
    },
    { writes: true },
  );
}

function addRemediesTool(define: Define): void {
  define(
    "add_remedies",
    "Add friction to what an already-queued increment remedies, keeping those it had: the increment is then the fix the friction can be routed to (route: tool). Each friction must be live.",
    z.object({ increment: id("increment"), frictions: z.array(z.string().min(1)).min(1).describe("The ids of the friction it remedies") }),
    async ({ increment, frictions }, { library, writer }) => {
      const edited = await workRecords(library).editIncrement(increment, (stored) => ({ remedies: [...new Set([...(stored.remedies ?? []), ...frictions])] }), writer);
      if (edited === null) return noIncrement(increment, library.name);
      return { text: `${quoted(edited.fields.title)} (${increment}) now remedies ${edited.fields.remedies?.join(", ")}.`, data: { id: increment } };
    },
    { writes: true },
  );
}

function parkArcTool(define: Define): void {
  define(
    "park_arc",
    "Park an arc, so that it reads parked whatever its work, or unpark it (parked: false). Give until (a day) and it wakes by itself at UTC midnight of that day.",
    z.object({
      arc: id("arc"),
      parked: z.boolean().describe("true to park it, false to unpark it"),
      until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Only when parking: the day it wakes, YYYY-MM-DD (UTC midnight)"),
    }),
    async ({ arc, parked, until }, { library, writer }) => {
      const done = parked ? await workRecords(library).parkArc(arc, { ...writer, ...(until === undefined ? {} : { until }) }) : await workRecords(library).unparkArc(arc, writer);
      if (done === null) return { text: `There is no arc ${arc}${inProject(library.name)}.`, refused: true };
      const day = until === undefined ? "" : ` until ${until}: it wakes by itself at UTC midnight`;
      return { text: parked ? `Parked arc ${quoted(done.fields.title)} (${arc})${day}.` : `Unparked arc ${quoted(done.fields.title)} (${arc}).`, data: { id: arc } };
    },
    { writes: true },
  );
}

function setWaitTool(define: Define): void {
  define(
    "set_wait",
    "Make an increment wait on another increment, on any arc, or an arc on another arc, with the reason (`on`, `reason`). An increment refused a capability another live session holds waits on that capability's claim (`on` the capability): the wait holds only while a live session holds it, and clears the moment its holder releases it (ADR-1228). Or make an increment wait for something outside the plan, with a note (`for`, `note`): the owner, for an action only they can take that is not a decision (a decision is a question), with its `why` and any `rank`; or an outside event, with the day to check back, from which it reads ready again. Set again for the owner, a wait keeps the note, why and rank you leave out, and reads as read again today. Waiting work cannot be claimed or started until the wait releases; a wait for the owner releases your claims on the increment and the capabilities you took for it.",
    z.object({
      waiter: z.string().min(1).describe("The id of the increment or arc that waits"),
      on: z.string().min(1).optional().describe("The id of the increment or arc it waits on, or of the capability whose claim it waits on; or give `for` instead"),
      reason: z.string().min(1).optional().describe("With `on`: why it waits, in a line"),
      for: z.enum(["owner", "event"]).optional().describe("Instead of `on`, for an increment: what outside the plan it waits for: the owner, or an outside event"),
      note: z.string().min(1).optional().describe("With `for`: what the owner must do, or what must happen, in a line; set again for the owner, left out it keeps the one it has"),
      why: z.string().min(1).optional().describe("With `for: owner`, required the first time: what the action protects or unblocks, in a line"),
      rank: z.number().int().min(1).optional().describe("With `for: owner`: where it ranks among the owner's actions, 1 first"),
      check_back: z.string().min(1).optional().describe("With `for: event`, required: the day to check back (YYYY-MM-DD), from which it reads ready again"),
    }),
    async ({ waiter, on, reason, for: releaser, note, why, rank, check_back }, call) => {
      const { library, writer } = call;
      if (releaser !== undefined && on === undefined) {
        if (note === undefined && releaser === "event") return { text: "A wait for an outside event needs a `note` saying what.", refused: true };
        const given = { ...(note === undefined ? {} : { note }), ...(why === undefined ? {} : { why }), ...(rank === undefined ? {} : { rank }), ...(check_back === undefined ? {} : { checkBack: check_back }) };
        const done = await workRecords(library).addWaitFor(waiter, { releaser, ...given }, writer);
        if (done === null) return { text: `There is no increment ${waiter}${inProject(library.name)}.`, refused: true };
        const said = done.fields.waitsFor?.find((one) => one.releaser === releaser)?.note ?? note;
        const released = releaser === "owner" ? await releaseAsked(claimContext(call), waiter) : [];
        return { text: `${waiter} now waits for ${releasedBy(releaser)}: ${said}${check_back === undefined ? "" : ` (check back ${check_back})`}.${releasedSaid(released)}`, data: { id: waiter, released } };
      }
      if (on === undefined || releaser !== undefined || reason === undefined) return { text: "Give either `on` and `reason` (work it waits on) or `for` and `note` (the owner or an outside event it waits for).", refused: true };
      const done = await workRecords(library).addWait(waiter, on, reason, writer);
      if (done === null) return { text: `There is no increment or arc ${waiter}${inProject(library.name)}.`, refused: true };
      return { text: `${waiter} now waits on ${on}: ${reason}.`, data: { id: waiter } };
    },
    { writes: true },
  );
}

function clearWaitTool(define: Define): void {
  define(
    "clear_wait",
    "Stop an increment or arc waiting on another (`on`), or an increment waiting for the owner or an outside event (`for`), saying why in `reason`, which its history keeps. Clearing a wait for the owner so you can finish the increment yourself, give `claim` instead: it is claimed for you before the wait clears, so the pool never starts a lane on it in between.",
    z.object({
      waiter: z.string().min(1).describe("The id of the increment or arc that waits"),
      on: z.string().min(1).optional().describe("The id of what it waits on; or give `for` instead"),
      for: z.enum(["owner", "event"]).optional().describe("Instead of `on`: stop it waiting for the owner, or for an outside event"),
      claim: z.string().min(1).optional().describe("With `for: owner`, when you will finish it yourself: your claim's reason, taken before the wait clears"),
      reason: z.string().min(1).optional().describe("Why it is cleared (what was done, or why it no longer must wait), kept in its history; with `claim`, the claim's reason is kept instead"),
    }),
    async ({ waiter, on, for: releaser, claim, reason }, call) => {
      const { library, writer } = call;
      if ((on === undefined) === (releaser === undefined)) return { text: "Give either `on` (work it waits on) or `for` (the owner or an outside event).", refused: true };
      if (reason === undefined && claim === undefined) return { text: "Give a `reason`: why the wait is cleared, which its history keeps. Nothing was cleared.", refused: true };
      if (claim !== undefined) {
        if (releaser !== "owner") return { text: "`claim` goes with `for: owner`: claim the work another way.", refused: true };
        const answer = await claimClearingOwnerWait(sessionClaimContext(call), waiter, claim);
        if (!answer.ok) return { text: `${await refusalText(library, waiter, answer)} Its wait for the owner stands.`, refused: true };
        return { text: `${waiter} no longer waits for the owner, and you hold it: ${claim}.`, data: { id: waiter } };
      }
      const clearing = { ...writer, reason: reason! };
      const done = on !== undefined ? await workRecords(library).removeWait(waiter, on, clearing) : await workRecords(library).removeWaitFor(waiter, releaser!, clearing);
      if (done === null) return { text: `There is no increment or arc ${waiter}${inProject(library.name)}.`, refused: true };
      const cloud = (done.fields as { machine?: string }).machine === CLOUD_MACHINE;
      const ready = releaser !== "owner" ? "" : cloud
        ? ` Nobody holds it, and only a cloud container takes it (its machine is ${CLOUD_MACHINE}), so the pool never starts it: start a cloud session on it.`
        : " Nobody holds it, so the pool may start it now: to finish it yourself, claim it at once.";
      return { text: `${waiter} no longer waits ${on !== undefined ? `on ${on}` : `for ${releasedBy(releaser!)}`}.${ready}`, data: { id: waiter } };
    },
    { writes: true },
  );
}

function raiseQuestionTool(define: Define): void {
  define(
    "raise_question",
    "Raise a question for the owner on an arc, instead of only asking in chat: what is at stake, the question, the context they need to answer it cold, and the options. Link the research and records it cites, so its reader reaches them from the question. Name the increments that cannot go on until they answer: those wait on the owner until it is settled, and your claims on those on this arc, with the capabilities you took for them, are released. For work not yet queued, raise the question first and then queue the increment held_on it (queue_increment), never queue it first and hold it after.",
    z.object({
      arc: id("arc"),
      title: z.string().min(1).describe("A short name for it"),
      stakes: z.string().min(1).describe("What hangs on the answer"),
      statement: z.string().min(1).describe("The question itself"),
      context: z.string().min(1).describe("What the owner needs to know to answer it"),
      options: z.string().min(1).describe("The options the owner has"),
      recommendation: z.string().min(1).optional().describe("Which option you recommend, and why"),
      links: z.array(z.string().min(1)).optional().describe("The ids of the records it cites as evidence (research, decisions, notes, increments, other questions); those its words name are linked too"),
      replaces: z.array(z.string().min(1)).optional().describe("The ids of the earlier messages (FYIs, questions, voice or feedback notes) this one replaces: they leave the live lists"),
      answers: z.string().min(1).optional().describe("The id of the voice or feedback note this one answers"),
      holds: z.array(z.string().min(1)).optional().describe("The ids of the increments held until the owner answers"),
    }),
    async ({ holds, ...asked }, call) => {
      const { library, writer } = call;
      const holding = new Map<string, string>();
      for (const increment of holds ?? []) {
        const arc = await arcOfIncrement(library, increment);
        if (arc === undefined) return { text: `There is no increment ${increment}${inProject(library.name)} to hold on the question. Nothing was written.`, refused: true };
        holding.set(increment, arc);
      }
      const question = await workRecords(library).raiseQuestion(defined(asked), writer);
      const released: string[] = [];
      for (const [increment, arc] of holding) {
        await workRecords(library).editIncrement(increment, (stored) => ({ heldOn: [...new Set([...(stored.heldOn ?? []), question.id])] }), writer);
        if (arc === asked.arc) released.push(...(await releaseAsked(claimContext(call), increment)));
      }
      const waiting = holding.size === 0 ? "" : ` ${[...holding.keys()].join(", ")} ${holding.size === 1 ? "waits" : "wait"} on the answer.`;
      return { text: `Raised ${quoted(asked.title)} (${question.id}) on the arc for the owner.${waiting}${releasedSaid(released)}`, data: { id: question.id, released } };
    },
    { writes: true },
  );
}

function correctQuestionTool(define: Define): void {
  define(
    "correct_question",
    "Correct an open question's wording in place: change only the fields you give. It keeps its id and its arc. A settled question keeps its words, since its answer was given to them, but records the capabilities the owner's answer leaves unbuilt, which the health worklist then reads as routed.",
    z.object({
      question: id("question"),
      title: z.string().min(1).optional().describe("A short name for it"),
      stakes: z.string().min(1).optional().describe("What hangs on the answer"),
      statement: z.string().min(1).optional().describe("The question itself"),
      context: z.string().min(1).optional().describe("What the owner needs to know to answer it"),
      options: z.string().min(1).optional().describe("The options the owner has"),
      analogy: z.string().min(1).optional().describe("An analogy, saying where it breaks"),
      diagram: z.string().min(1).optional().describe("A diagram of the structure or flow it is about"),
      recommendation: z.string().min(1).optional().describe("Which option you recommend, and why"),
      unbuilt: z.array(id("capability")).min(1).optional().describe("A settled question only: the capabilities the owner's answer leaves unbuilt"),
    }),
    async ({ question, ...wording }, { library, writer }) => {
      const fields = defined(wording);
      if (Object.keys(fields).length === 0) return { text: "Give the words to change: title, stakes, statement, context, options, analogy, diagram or recommendation, or a settled question's unbuilt capabilities.", refused: true };
      const had = await library.get(question);
      const corrected = await workRecords(library).editQuestion(question, fields, { ...writer, ...(had === null ? {} : { read: had.fields }) });
      if (corrected === null) return { text: `There is no question ${question}${inProject(library.name)}.`, refused: true };
      return { text: `Corrected ${quoted(corrected.fields.title)} (${question}).`, data: { id: question } };
    },
    { writes: true },
  );
}

function settleQuestionTool(define: Define): void {
  define(
    "settle_question",
    "Settle a question with the owner's answer, in their own words, and the decision that carried it if one did. Work held on it goes on, and the answer names that work.",
    z.object({
      question: id("question"),
      answer: z.string().min(1).describe("The owner's answer, in their own words"),
      decision: z.string().min(1).optional().describe("The id of the decision that carried it"),
    }),
    async ({ question, answer, decision }, { library, writer }) => {
      const settled = await workRecords(library).settleQuestion(question, defined({ answer, decision }), writer);
      if (settled === null) return { text: `There is no question ${question}${inProject(library.name)}.`, refused: true };
      const freed = settled.released.map(({ id: held, title }) => `${quoted(title)} (${held})`);
      const goesOn = freed.length === 0 ? "" : ` Released ${freed.join(", ")}, which no longer ${freed.length === 1 ? "waits" : "wait"} on it.`;
      return { text: `Settled ${quoted(settled.fields.title)} (${question}).${goesOn}`, data: { id: question, released: settled.released } };
    },
    { writes: true },
  );
}

function moveQuestionTool(define: Define): void {
  define(
    "move_question",
    "Move an open question to another arc, with the reason: it keeps its id, wording and the work held on it, and its history records the move. A parked arc takes it, and it waits there with the arc; a closed arc, its own arc and a settled question are refused.",
    z.object({ question: id("question"), to: id("arc it moves to"), reason: z.string().min(1).describe("Why it moves, in a line") }),
    async ({ question, to, reason }, { library, writer }) => {
      const moved = await workRecords(library).moveQuestion(question, to, reason, writer);
      if (moved === null) return { text: `There is no question ${question}${inProject(library.name)}.`, refused: true };
      const said = `Moved ${quoted(moved.fields.title)} (${question}) to arc`;
      const saved = { text: `${said} ${to}.`, data: { id: question } };
      return afterWrite(saved, async () => ({ ...saved, text: `${said} ${await arcName(library, to)}.` }));
    },
    { writes: true },
  );
}

function retireQuestionTool(define: Define): void {
  define(
    "retire_question",
    "Retire a question that was wrong to ask, with the reason. One that was answered is settled instead. Work held on it is released from it, and the answer names that work.",
    z.object({ question: id("question"), reason: z.string().min(1).describe("Why it was wrong to ask") }),
    async ({ question, reason }, { library, writer }) => {
      const record = await library.get(question);
      if (record === null) return { text: `There is no question ${question}${inProject(library.name)}.`, refused: true };
      if (record.type !== "question") return { text: `${question} is a ${record.type}, not a question: use retire for other records.`, refused: true };
      const released = (await workRecords(library).retireQuestion(question, reason, writer)) ?? [];
      const freed = released.length === 0 ? "" : ` Released ${released.join(", ")}, which no longer ${released.length === 1 ? "holds" : "hold"} on it.`;
      return { text: `Retired question ${question}.${freed}`, data: { id: question, released } };
    },
    { writes: true },
  );
}


async function arcOfIncrement(library: Library, id: string): Promise<string | undefined> {
  return (await increments(library)).find((one) => one.id === id)?.fields.arc;
}

function releasedSaid(released: readonly string[]): string {
  return released.length === 0 ? "" : ` Released your claims on ${released.join(", ")}: the owner holds it now.`;
}

function noIncrement(increment: string, project: string): Answer {
  return { text: `There is no increment ${increment}${inProject(project)}.`, refused: true };
}

async function arcName(library: Library, arc: string): Promise<string> {
  const view = await workRecords(library).arcView(arc);
  return view === null ? arc : `${quoted(view.arc.fields.title)} (${arc})`;
}

async function afterWrite(saved: Answer, followUp: () => Promise<Answer>): Promise<Answer> {
  try {
    return await followUp();
  } catch (error) {
    return { ...saved, text: `${saved.text} The follow-up arc read failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function claimContext({ log, library, project, caller, folder, quietMs }: Call) {
  return { log, library, project, ...lineOf(caller), folder, quietMs };
}

function defined<T extends Record<string, unknown>>(fields: T): { [K in keyof T]: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as { [K in keyof T]: Exclude<T[K], undefined> };
}

export async function machineChecked(storytree: Storytree, name: string): Promise<{ machine: string | undefined } | { refused: Answer }> {
  try {
    return { machine: await incrementMachine(storytree, name) };
  } catch (error) {
    if (error instanceof MachineNameError) return { refused: { text: `${error.message}.`, refused: true } };
    throw error;
  }
}

export interface IncrementChanges {
  capabilities?: string[] | undefined;
  none_needed?: string | undefined;
  machine?: string | undefined;
  estimate_hours?: number | "none" | undefined;
  escape?: { caused_by: string; commit?: string | undefined; story: string } | "none" | undefined;
}

export async function incrementFields(target: string, { capabilities, none_needed, machine, estimate_hours, escape }: IncrementChanges, call: Call): Promise<{ fields: Record<string, unknown> } | { refused: Answer }> {
  if (capabilities !== undefined) {
    const had = ((await call.library.get(target))?.fields as { capabilities?: string[] } | undefined)?.capabilities ?? [];
    const added = capabilities.filter((capability) => !had.includes(capability));
    const shared = await refuseSharedCapability(call.library, await readClaims(call.log, call.library.name, { quietMs: call.quietMs }), call.caller.session, target, added);
    if (shared !== undefined) return { refused: { text: shared, refused: true } };
  }
  const named = machine === undefined ? undefined : await machineChecked(call.storytree, machine);
  if (named !== undefined && "refused" in named) return named;
  return {
    fields: {
      ...(capabilities === undefined ? {} : { capabilities }),
      ...(none_needed === undefined ? {} : { noneNeeded: none_needed === "none" ? undefined : none_needed }),
      ...(named ?? {}),
      ...(estimate_hours === undefined ? {} : { estimateHours: estimate_hours === "none" ? undefined : estimate_hours }),
      ...(escape === undefined ? {} : { escape: escape === "none" ? undefined : { causedBy: escape.caused_by, ...(escape.commit === undefined ? {} : { commit: escape.commit }), story: escape.story } }),
    },
  };
}
