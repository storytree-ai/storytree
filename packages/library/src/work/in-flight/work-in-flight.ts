import { byCreation, checkReference, checkReferences, type FieldsOf, inTurn, liveRecord, SchemaError, type SchemaRecord, type SchemaRecords, type WriteOptions } from "../../records/index.js";
import { Knowledge } from "../../knowledge/index.js";
import * as overlap from "./capability-overlap.js";
import { handedClosingSteps } from "./closing-steps.js";
import { checkArcRules, checkMovedListing, checkReadOnlyListing } from "./read-only-work.js";
import * as pending from "./pending-changes.js";
import type { AppliedPending, Pended, PlanChange, SettledPending, StalePending } from "./pending-changes.js";
import * as questions from "../questions/owner-questions.js";
import { askedSomething } from "../questions/message-links.js";
import { heldOnOpen, type Change, type NewQuestion, type Prep, type QuestionDeviation, type QuestionEdit, type QuestionLease, type Score, type Settlement, type WouldBeAnswer } from "../questions/owner-questions.js";
import * as ruleRetirements from "../questions/rule-retirements.js";
import type { QuestionRetiredByRule, RuleRetirement } from "../questions/rule-retirements.js";
import * as waits from "./waits.js";
import * as waitWrites from "./wait-writes.js";
import { WorkModel, type ProjectTree } from "../../map/index.js";
import { VerdictTelling, type FlakeSeen, type ToldTurn } from "../telling/verdict-telling.js";
import type { OpenIncrement, HealthEntry } from "../../map/index.js";
import { noteWaits, onClaim, type ClaimReading, type Hold, type Holds, type NoteWait, type WaitFor } from "./waits.js";
import { checkedWaitFor, INCREMENT_BLOCKER, type WaitWrite } from "./wait-writes.js";
import { BOARD_INCREMENT_FIELDS, escapeAnswer, LifecycleError, outcomeOf, rank, refuseUneditable, SURVEY_INCREMENT_FIELDS, type ArcEdit, type ArcView, type BoardArcView, type CloseInput, type DayWindow, type Escape, type IncrementEdit, type NewArc, type NewIncrement, type OpenListing, type Overtake, type ParkedOn, type ParkOptions, type SettledQuestion, type SurveyArc, type SurveyIncrement, type SurveyOptions, type WorkSurvey } from "./work-in-flight-types.js";
import { checkOvertakes, overtakingAtClose } from "./overtaking.js";
import { arcState, arcViewOf, asleepUntil, FACT_FIELDS, holdsIn, isParked, Snapshot, type IncrementField } from "./work-snapshot.js";

export { BOARD_INCREMENT_FIELDS, LifecycleError, listedNotice, listedSaid, SURVEY_INCREMENT_FIELDS } from "./work-in-flight-types.js";
export type { ArcEdit, ArcState, ArcView, BoardArcView, BoardIncrement, CloseInput, DayWindow, Disposition, Escape, IncrementEdit, IncrementStatus, NewArc, NewIncrement, OpenListing, Overtake, ParkedOn, ParkOptions, SettledQuestion, SurveyArc, SurveyIncrement, SurveyOptions, WorkSurvey } from "./work-in-flight-types.js";
export type { AppliedPending, NewRecord, Pended, PendingChange, PlanChange, SettledPending, StalePending, UnappliedPending } from "./pending-changes.js";

const VOICE_NOTE = /\bvoice\.note_[0-9a-f]{12}\b/g;
const QUESTION = /\bquestion_[0-9a-f]{12}\b/g;
const RESEARCH = /\bresearch_[0-9a-f]{12}\b/g;

export class WorkInFlight {
  readonly #records: SchemaRecords;
  readonly #work: WorkModel;
  readonly #project: string | undefined;
  readonly #serially = inTurn();
  readonly #knowledge: Knowledge;
  readonly #telling: VerdictTelling;

  constructor(records: SchemaRecords, work: WorkModel = new WorkModel(records), project?: string) {
    this.#records = records;
    this.#work = work;
    this.#project = project;
    this.#knowledge = new Knowledge(records);
    this.#telling = new VerdictTelling(records, this);
  }

  afterVerdict(contractId: string, earlier: "passing" | "failing" | undefined, entry: HealthEntry, write: WriteOptions, options?: { failedLast?: string }): Promise<ToldTurn | undefined> {
    return this.#telling.afterVerdict(contractId, earlier, entry, write, options);
  }

  openWork(owners: ReadonlyMap<string, string>): Promise<Map<string, OpenIncrement[]>> {
    return this.#telling.openWork(owners);
  }

  tellUntold(from: string, options?: WriteOptions): Promise<ToldTurn[]> {
    return this.#telling.tellUntold(from, options);
  }

  investigateFlake(flake: FlakeSeen, write?: WriteOptions): Promise<string | undefined> {
    return this.#telling.investigateFlake(flake, write);
  }

  addIncrement(increment: NewIncrement, options?: WriteOptions): Promise<SchemaRecord<"increment">> {
    return this.#serially(async () => {
      const { outcome, fixesTest: _marked, ...fields } = increment as NewIncrement & { fixesTest?: string };
      if (this.#project === "storytree" && outcome === undefined && (fields.capabilities ?? []).length === 0 && fields.noneNeeded === undefined) {
        throw new RangeError("queuing open work in storytree's own project needs a queue-time capability prediction: give capabilities, or none_needed (the command line's --none-needed) saying why none is needed");
      }
      await checkReference(this.#records, "arc", fields.arc, "arc");
      await this.#checkNames(fields);
      await checkOvertakes(this.#records, fields.overtakes);
      await this.#checkLeftOut(fields.leavesOut, fields.arc);
      await checkReadOnlyListing(this.#records, fields.arc, fields);
      for (const { on } of fields.waits ?? []) await checkReference(this.#records, "on", on, INCREMENT_BLOCKER);
      if (outcome === undefined) await overlap.checkCapabilityOverlap(this.#records, fields.waits ?? [], fields.capabilities ?? []);
      const waitsFor = fields.waitsFor?.map(checkedWaitFor);
      if (waitsFor !== undefined && outcome !== undefined) throw new RangeError("an increment born closed waits for nothing");
      if (new Set(waitsFor?.map(({ releaser }) => releaser)).size !== (waitsFor?.length ?? 0)) throw new RangeError("an increment waits with one note per releaser");
      const lifecycle = outcome === undefined
        ? { status: "proposal" as const, parked: new Date().toISOString() }
        : { status: "closed" as const, outcome: outcomeOf(outcome), ...escapeAnswer(fields.escape, outcome) };
      const added = await this.#records.create("increment", { ...fields, ...(waitsFor === undefined || waitsFor.length === 0 ? { waitsFor: undefined } : { waitsFor }), ...lifecycle }, options);
      if (outcome !== undefined) await this.#offerFindings(added, outcome, options, true);
      return added;
    });
  }

  openListing(capabilities: readonly string[], except?: string): Promise<OpenListing[]> {
    return overlap.openListing(this.#records, capabilities, except);
  }

  advanceIncrement(id: string, to: "active", options?: WriteOptions): Promise<SchemaRecord<"increment"> | null> {
    return this.#serially(async () => {
      const increment = await liveRecord(this.#records, id, ["increment"]);
      if (increment === null) return null;
      const from = increment.fields.status;
      if (to !== "active" || rank(to) <= rank(from)) throw new LifecycleError(id, from, to);
      return (await this.#records.edit(id, { status: to }, options)) as SchemaRecord<"increment"> | null;
    });
  }

  returnIncrement(id: string, options?: WriteOptions): Promise<SchemaRecord<"increment"> | null> {
    return this.#serially(async () => {
      const increment = await liveRecord(this.#records, id, ["increment"]);
      if (increment === null) return null;
      if (increment.fields.status !== "active") throw new LifecycleError(id, increment.fields.status, "proposal");
      const parked = increment.fields.parked ?? new Date().toISOString();
      return (await this.#records.edit(id, { status: "proposal", parked }, options)) as SchemaRecord<"increment"> | null;
    });
  }

  closeIncrement(id: string, close: CloseInput & { readonly overtakes?: Overtake[] }, options?: WriteOptions): Promise<SchemaRecord<"increment"> | null> {
    return this.#serially(async () => {
      const written = await this.#writeClosed(id, close, options);
      if (written === null) return null;
      const { increment, closed } = written;
      await this.#clearAfter(async () => {
        if (close.disposition === "landed") await waitWrites.clearWaitsOn(this.#records, "increment", id, `its blocker ${id} landed, so the wait on it is cleared`, options);
        await this.#clearIfClosed(increment.fields.arc, options);
      });
      await this.#runClosingSteps(increment, close, undefined, options);
      await this.#offerFindings(increment, close, options);
      return closed;
    });
  }

  async #writeClosed(id: string, close: CloseInput & { readonly overtakes?: Overtake[] }, options?: WriteOptions): Promise<{ increment: SchemaRecord<"increment">; closed: SchemaRecord<"increment"> | null } | null> {
    for (;;) {
      const step = await this.#records.inOneWrite<{ increment: SchemaRecord<"increment">; closed?: SchemaRecord<"increment"> | null } | null>(async () => {
        const increment = await liveRecord(this.#records, id, ["increment"]);
        if (increment === null) return null;
        if (increment.fields.status === "closed") throw new LifecycleError(id, "closed", "closed");
        const overtaking = await overtakingAtClose(this.#records, increment, close.overtakes);
        if (close.disposition === "landed" && (increment.fields.pending ?? []).length > 0) return { increment };
        const dropped = increment.fields.pending?.length ?? 0;
        const fields = { status: "closed" as const, outcome: outcomeOf(close), ...escapeAnswer(increment.fields.escape, close), ...overtaking, ...(dropped === 0 ? {} : { pending: undefined }) };
        const write = dropped === 0 ? options : { ...options, reason: pending.droppedReason(dropped, close.disposition) };
        return { increment, closed: (await this.#records.edit(id, fields, write)) as SchemaRecord<"increment"> | null };
      }, options?.signal);
      if (step === null) return null;
      if (step.closed !== undefined) return { increment: step.increment, closed: step.closed };
      await pending.applyPending(this.#records, this.#work, this.#retireOne, step.increment, close.pr, options);
    }
  }

  async #openedAt({ id, createdAt }: SchemaRecord<"increment">): Promise<number> {
    let opened = Date.parse(createdAt);
    let active = false;
    for (const change of await this.#records.history({ id })) {
      const now = (this.#records.current(change.record).fields as FieldsOf<"increment">).status === "active";
      if (now && !active) opened = Date.parse(change.at);
      active = now;
    }
    return opened;
  }

  async #askedSince(increment: SchemaRecord<"increment">): Promise<boolean> {
    const { id, fields } = increment;
    const opened = await this.#openedAt(increment);
    const own = new Set([id, ...[fields.body, ...(fields.links ?? [])].flatMap((text) => text.match(RESEARCH) ?? [])]);
    return (await this.#records.select("question", ["links"])).some((question) => Date.parse(question.createdAt) > opened && (question.fields.links ?? []).some((link) => own.has(link)));
  }

  async #firstAsked(ids: readonly string[]): Promise<string | undefined> {
    for (const id of ids) if (await askedSomething(this.#records, id)) return id;
    return undefined;
  }

  async #reported(text: string, made: string): Promise<boolean> {
    const reports = await Promise.all((text.match(RESEARCH) ?? []).map((id) => this.#records.get(id)));
    return reports.some((report) => report !== null && JSON.stringify(report.fields).includes(made));
  }

  async #offerFindings(increment: SchemaRecord<"increment">, close: CloseInput, options?: WriteOptions, bornClosed = false): Promise<void> {
    const { id, fields } = increment;
    if (close.disposition !== "landed" || close.pr !== undefined || close.note === undefined) return;
    if (fields.waitsFor?.some(({ releaser }) => releaser === "owner")) return;
    const from = [fields.body, ...(fields.links ?? [])].join("\n");
    if ((close.note.match(QUESTION) ?? []).some((question) => !from.includes(question))) return;
    if (!bornClosed && (await this.#askedSince(increment))) return;
    const answers = await this.#firstAsked(from.match(VOICE_NOTE) ?? []);
    if (answers === undefined || (await this.#reported(`${from}\n${close.note}`, bornClosed ? answers : id))) return;
    await this.#records.create("fyi", { title: `What your answer found: ${fields.title}`, what: close.note, about: id, by: options?.actor ?? "storytree", at: new Date().toISOString(), answers }, options);
  }

  correctIncrementClosure(id: string, close: CloseInput, reason: string, options?: WriteOptions): Promise<SchemaRecord<"increment"> | null> {
    return this.#serially(async () => {
      const increment = await liveRecord(this.#records, id, ["increment"]);
      if (increment === null) return null;
      if (increment.fields.status !== "closed") throw new RangeError(`increment ${JSON.stringify(id)} must be closed before its closure can be corrected`);
      if (typeof reason !== "string" || reason.trim() === "") throw new RangeError("correcting an increment's closure requires a nonblank reason");
      const outcome = outcomeOf({ ...close, date: close.date ?? increment.fields.outcome!.date });
      const escape = increment.fields.escape === "none" && close.disposition !== "landed" ? { escape: undefined } : escapeAnswer(increment.fields.escape, close);
      const corrected = (await this.#records.edit(id, { outcome, ...escape }, { ...options, reason })) as SchemaRecord<"increment"> | null;
      if (close.disposition === "landed") await this.#clearAfter(() => waitWrites.clearWaitsOn(this.#records, "increment", id, `its blocker ${id} landed, so the wait on it is cleared`, options));
      await this.#runClosingSteps(increment, close, increment.fields.outcome, options);
      return corrected;
    });
  }

  moveIncrement(id: string, arc: string, reason: string, options?: WriteOptions): Promise<SchemaRecord<"increment"> | null> {
    return this.#serially(async () => {
      const increment = await liveRecord(this.#records, id, ["increment"]);
      if (increment === null) return null;
      await checkReference(this.#records, "arc", arc, "arc");
      if (increment.fields.status !== "closed" && (await this.arcView(arc))?.state === "closed") {
        throw new RangeError(
          `arc ${JSON.stringify(arc)} is closed and takes nothing new: move ${JSON.stringify(id)} to a live arc, or, splitting an arc, ` +
            `move open increments before closed ones; to reopen this one for it, \`arc park ${arc}\`, move it, then \`arc unpark ${arc}\``,
        );
      }
      await checkMovedListing(this.#records, increment, arc);
      const moved = (await this.#records.edit(id, { arc }, { ...options, reason })) as SchemaRecord<"increment"> | null;
      await this.#clearAfter(() => this.#clearIfClosed(increment.fields.arc, options));
      return moved;
    });
  }

  editIncrement(id: string, change: Change<FieldsOf<"increment">, IncrementEdit>, options?: WriteOptions): Promise<SchemaRecord<"increment"> | null> {
    const reading = typeof change !== "function" && change.appendBody !== undefined ? () => change : change;
    return this.#serially(() => questions.changing(this.#records, reading, async (fieldsFrom) => {
      if (typeof change !== "function") refuseUneditable(change);
      const increment = await liveRecord(this.#records, id, ["increment"]);
      if (increment === null) return null;
      const fields = fieldsFrom(increment.fields);
      refuseUneditable(fields);
      const { appendBody, ...rest } = fields;
      if (appendBody !== undefined && appendBody.trim() === "") throw new RangeError("appendBody must not be blank: give the text to add after the increment's body");
      if (appendBody !== undefined && rest.body !== undefined) throw new RangeError("editIncrement takes body to replace it or appendBody to add to it, not both");
      const edit = appendBody === undefined ? rest : { ...rest, body: `${increment.fields.body}\n\n${appendBody}` };
      const recorded = increment.fields.escape === "none" ? undefined : increment.fields.escape?.story;
      await this.#checkNames(edit, recorded);
      await checkOvertakes(this.#records, edit.overtakes, id);
      await this.#checkLeftOut(edit.leavesOut, increment.fields.arc);
      await checkReadOnlyListing(this.#records, increment.fields.arc, { ...increment.fields, ...edit });
      return (await this.#records.edit(id, edit, options)) as SchemaRecord<"increment"> | null;
    }, options?.signal));
  }

  pendChange(id: string, change: PlanChange, options?: pending.PendOptions): Promise<Pended | null> {
    return this.#serially(() => pending.pendChange(this.#records, id, change, options));
  }

  pendChanges(id: string, changes: readonly PlanChange[], options?: pending.PendOptions): Promise<Pended[] | null> {
    return this.#serially(() => pending.pendChanges(this.#records, id, changes, options));
  }

  pendNew(id: string, change: pending.NewRecord, options?: pending.PendOptions): Promise<Pended | null> {
    return this.#serially(() => pending.pendNew(this.#records, id, change, options));
  }

  withPending(id: string, tree: ProjectTree): Promise<ProjectTree | null> {
    return pending.withPending(this.#records, id, tree);
  }

  stalePending(id: string): Promise<StalePending[] | null> {
    return pending.stalePending(this.#records, id);
  }

  applyPending(id: string, pr?: string, options?: WriteOptions): Promise<AppliedPending | null> {
    return this.#serially(async () => {
      const increment = await liveRecord(this.#records, id, ["increment"]);
      return increment === null ? null : pending.applyPending(this.#records, this.#work, this.#retireOne, increment, pr, options);
    });
  }

  dropPending(id: string, record: string, reason: string, options?: WriteOptions): Promise<SchemaRecord<"increment"> | null> {
    return this.#serially(() => pending.dropPending(this.#records, id, record, reason, options));
  }

  trimPending(id: string, record: string, fields: readonly string[], options?: WriteOptions): Promise<SchemaRecord<"increment"> | null> {
    return this.#serially(() => pending.trimPending(this.#records, id, record, fields, options));
  }

  settleClosedPending(options?: WriteOptions): Promise<SettledPending[]> {
    return this.#serially(() => pending.settleClosedPending(this.#records, this.#work, this.#retireOne, options));
  }

  addWait(waiter: string, blocker: string, reason: string, options?: WriteOptions): Promise<SchemaRecord<"arc" | "increment"> | null> {
    return this.#serially(() => waitWrites.addWait(this.#records, () => this.#snapshot(), waiter, blocker, reason, options));
  }

  removeWait(waiter: string, blocker: string, options?: waitWrites.ClearOptions): Promise<SchemaRecord<"arc" | "increment"> | null> {
    return this.#serially(() => waitWrites.removeWait(this.#records, waiter, blocker, options));
  }

  releaseOnVerdict(contract: string, capability: string | undefined, verdict: string, options?: WriteOptions, asOf?: number, failedLast?: string): Promise<string[]> {
    return this.#serially(() => waitWrites.releaseOnVerdict(this.#records, contract, capability, verdict, options, asOf, failedLast));
  }

  addWaitFor(id: string, wait: WaitWrite, options?: WriteOptions): Promise<SchemaRecord<"increment"> | null> {
    return this.#serially(() => waitWrites.addWaitFor(this.#records, id, wait, options));
  }

  removeWaitFor(id: string, releaser: WaitFor["releaser"], options?: waitWrites.ClearOptions, cleared?: { readonly merged?: number }): Promise<SchemaRecord<"increment"> | null> {
    return this.#serially(() => waitWrites.removeWaitFor(this.#records, id, releaser, options, cleared));
  }

  waitsFor(id: string, at: Date = new Date()): Promise<NoteWait[]> {
    return waits.waitsFor(this.#records, id, at);
  }

  async waitHolds(id: string, { claimed }: ClaimReading = {}): Promise<Hold[]> {
    const work = await this.#snapshot();
    const record = work.arcs.get(id) ?? work.increments.get(id);
    return record === undefined ? [] : work.waitHolds(record, claimed);
  }

  async holds(at: Date = new Date(), reading: ClaimReading = {}): Promise<Holds> {
    return holdsIn(await this.#snapshot(), at, reading);
  }

  raiseQuestion(question: NewQuestion, options?: WriteOptions): Promise<SchemaRecord<"question">> {
    return this.#serially(() => questions.raiseQuestion(this.#records, (arc) => isParked(arc), question, options));
  }

  checkQuestion(id: string, at: Date = new Date()): Promise<QuestionLease | null> {
    return questions.checkQuestion(this.#records, id, at);
  }

  renewQuestion(id: string, options?: WriteOptions): Promise<SchemaRecord<"question"> | null> {
    return this.#serially(() => questions.renewQuestion(this.#records, id, options));
  }

  editQuestion(id: string, change: Change<FieldsOf<"question">, QuestionEdit>, options?: WriteOptions): Promise<SchemaRecord<"question"> | null> {
    return this.#serially(() => questions.editQuestion(this.#records, id, change, options));
  }

  linkNamedEvidence(id: string, options?: WriteOptions): Promise<SchemaRecord<"question"> | null> {
    return this.#serially(() => questions.linkNamedEvidence(this.#records, id, options));
  }

  moveQuestion(id: string, arc: string, reason: string, options?: WriteOptions): Promise<SchemaRecord<"question"> | null> {
    return this.#serially(async () => {
      const question = await liveRecord(this.#records, id, ["question"]);
      const closed = async (to: string): Promise<boolean> => (await this.arcView(to))?.state === "closed";
      const moved = await questions.moveQuestion(this.#records, closed, id, arc, reason, options);
      if (question !== null && moved !== null) await this.#clearAfter(() => this.#clearIfClosed(question.fields.arc, options));
      return moved;
    });
  }

  predictQuestion(id: string, answer: WouldBeAnswer, options?: WriteOptions): Promise<SchemaRecord<"prediction"> | null> {
    return this.#serially(() => questions.predictQuestion(this.#records, id, answer, options));
  }

  questionPrediction(id: string): Promise<SchemaRecord<"prediction"> | null> {
    return questions.questionPrediction(this.#records, id);
  }

  scoreQuestion(id: string, score: Score, options?: WriteOptions): Promise<SchemaRecord<"question"> | null> {
    return this.#serially(() => questions.scoreQuestion(this.#records, id, score, options));
  }

  prepQuestion(id: string, prep: Prep, options?: WriteOptions): Promise<SchemaRecord<"question"> | null> {
    return this.#serially(() => questions.prepQuestion(this.#records, id, prep, options));
  }

  questionDeviation(since: Date): Promise<QuestionDeviation> {
    return questions.questionDeviation(this.#records, since);
  }

  lapsedQuestions(at: Date = new Date()): Promise<SchemaRecord<"question">[]> {
    return questions.lapsedQuestions(this.#records, at);
  }

  settleQuestion(id: string, settlement: Settlement, options?: WriteOptions): Promise<SettledQuestion | null> {
    return this.#serially(async () => {
      const settled = await questions.settleQuestion(this.#records, id, settlement, options);
      if (settled === null) return null;
      const heldBy = await waitWrites.releaseHolders(this.#records, id, options);
      await this.#clearAfter(() => this.#clearIfClosed(settled.fields.arc, options));
      const released = heldBy.filter((increment) => increment.fields.status !== "closed").map(({ id: held, fields }) => ({ id: held, title: fields.title }));
      return { ...settled, released };
    });
  }

  async questions(arcId: string): Promise<SchemaRecord<"question">[]> {
    return (await this.#records.list("question", { where: { arc: arcId } })).sort(byCreation);
  }

  heldOnQuestion(incrementId: string): Promise<string[]> {
    return questions.heldOnQuestion(this.#records, incrementId);
  }

  retireQuestion(id: string, reason: string, options?: WriteOptions): Promise<string[] | null> {
    return this.#serially(async () => {
      const question = await liveRecord(this.#records, id, ["question"]);
      if (question === null) return null;
      const heldBy = await waitWrites.releaseHolders(this.#records, id, options);
      await this.#records.retire(id, reason, options);
      await this.#clearAfter(() => this.#clearIfClosed(question.fields.arc, options));
      return heldBy.map((increment) => increment.id);
    });
  }

  retireQuestionByRule(id: string, retirement: RuleRetirement, options?: WriteOptions): Promise<string[]> {
    return this.#serially(async () => {
      const { arc, released } = await this.#records.inOneWrite(async () => {
        const question = await ruleRetirements.refuseUnlessRuleAnswers(this.#records, id, retirement);
        await this.#records.edit(id, { retiredByPrep: { ...retirement, at: new Date().toISOString() } }, options);
        const heldBy = await waitWrites.releaseHolders(this.#records, id, options);
        await this.#records.retire(id, retirement.why, options);
        return { arc: question.fields.arc, released: heldBy.map((increment) => increment.id) };
      }, options?.signal);
      await this.#clearAfter(() => this.#clearIfClosed(arc, options));
      return released;
    });
  }

  questionsRetiredByRule(): Promise<QuestionRetiredByRule[]> {
    return ruleRetirements.questionsRetiredByRule(this.#records);
  }

  retire(id: string, reason: string, options?: WriteOptions): Promise<void> {
    return this.#serially(() => this.#retire(id, reason, options));
  }

  readonly #retireOne: pending.Retire = (id, reason, options) => this.#retire(id, reason, options);

  async #retire(id: string, reason: string, options?: WriteOptions): Promise<void> {
    const record = await liveRecord(this.#records, id, ["question", "capability"]);
    if (record?.type === "question") await questions.refuseRetiringHeld(this.#records, id);
    if (record?.type === "capability") {
      const capabilities = await this.#records.select("capability", ["dependsOn"]);
      const live = new Set(capabilities.map((capability) => capability.id));
      const byEdge = (await this.#records.list("edge")).filter((edge) => edge.fields.to === id && live.has(edge.fields.from)).map((edge) => edge.fields.from);
      const dependents = [...new Set([...capabilities.filter((capability) => capability.fields.dependsOn?.includes(id) === true).map((capability) => capability.id), ...byEdge])];
      if (dependents.length > 0) throw new questions.RetireRefusedError(id, dependents, "dependsOn");
      const covers = await this.#knowledge.frontCovers(id);
      if (covers.length > 0) throw new questions.RetireRefusedError(id, covers.map((cover) => cover.id), "frontCoverOf");
      for (const edge of await this.#records.list("edge")) {
        if (edge.fields.from === id) await this.#records.retire(edge.id, reason, options);
      }
    }
    await this.#records.retire(id, reason, options);
  }


  createArc(arc: NewArc, options?: WriteOptions & { readonly id?: string; readonly onlyIfNew?: boolean }): Promise<SchemaRecord<"arc">> {
    return this.#serially(async () => {
      await checkReferences(this.#records, "stories", arc.stories, "story");
      await checkReferences(this.#records, "links", arc.links, "record");
      return this.#records.create("arc", arc, options);
    });
  }

  editArc(id: string, change: Change<FieldsOf<"arc">, ArcEdit>, options?: WriteOptions): Promise<SchemaRecord<"arc"> | null> {
    return this.#serially(() => questions.changing(this.#records, change, async (fieldsFrom) => {
      const arc = await liveRecord(this.#records, id, ["arc"]);
      if (arc === null) return null;
      const fields = fieldsFrom(arc.fields);
      await checkReferences(this.#records, "stories", fields.stories, "story");
      await checkReferences(this.#records, "links", fields.links, "record");
      if (fields.rules !== undefined && fields.rules !== arc.fields.rules) await checkArcRules(this.#records, id, fields.rules);
      return (await this.#records.edit(id, fields, options)) as SchemaRecord<"arc"> | null;
    }, options?.signal));
  }

  async arcsFor(storyId: string): Promise<SchemaRecord<"arc">[]> {
    const arcs = await this.#records.list("arc");
    return arcs.filter((arc) => arc.fields.stories?.includes(storyId) === true).sort(byCreation);
  }

  parkArc(id: string, options?: ParkOptions): Promise<SchemaRecord<"arc"> | null> {
    return this.#setParked(id, true, options);
  }

  unparkArc(id: string, options?: WriteOptions): Promise<SchemaRecord<"arc"> | null> {
    return this.#setParked(id, undefined, options);
  }

  async arcView(id: string, at: Date = new Date()): Promise<ArcView | null> {
    const arc = await liveRecord(this.#records, id, ["arc"]);
    if (arc === null) return null;
    const increments = (await this.#records.list("increment", { where: { arc: id } })).sort(byCreation);
    const questions = await this.questions(id);
    return arcViewOf(arc, increments, questions, at);
  }

  async arcViews(at: Date = new Date()): Promise<ArcView[]> {
    const [arcs, increments, questions] = await Promise.all([
      this.#records.list("arc"),
      this.#records.list("increment"),
      this.#records.list("question"),
    ]);
    const byArc = <T extends { fields: { arc: string } }>(records: readonly T[]): Map<string, T[]> => {
      const grouped = new Map<string, T[]>();
      for (const record of records) grouped.set(record.fields.arc, [...(grouped.get(record.fields.arc) ?? []), record]);
      return grouped;
    };
    const incrementsOf = byArc([...increments].sort(byCreation));
    const questionsOf = byArc([...questions].sort(byCreation));
    return [...arcs].sort(byCreation).map((arc) => {
      return arcViewOf(arc, incrementsOf.get(arc.id) ?? [], questionsOf.get(arc.id) ?? [], at);
    });
  }

  async workSurvey(at: Date = new Date(), { also = [], closedTitles = false, empty }: SurveyOptions = {}): Promise<WorkSurvey> {
    const work = await this.#snapshot(SURVEY_INCREMENT_FIELDS);
    const open = [...work.increments.values()] as unknown as SurveyIncrement[];
    const arcs = [...work.arcs.values()].sort(byCreation);
    const blockers = [...new Set(open.flatMap(({ fields }) => (fields.waits ?? []).map(({ on }) => on)))].filter((id) => !work.increments.has(id));
    const named = [...new Set(open.flatMap(({ fields }) => fields.heldOn ?? []))];
    const bare = arcs.filter((arc) => !isParked(arc, at) && work.openIncrementsOf(arc.id).length === 0 && work.questionsOf(arc.id).length === 0).map(({ id }) => id);
    const [closedBlockers, heldOnQuestions, followed, none] = await Promise.all([
      blockers.length === 0 ? [] : this.#records.select("increment", FACT_FIELDS, { ids: blockers, where: { status: "closed" } }),
      named.length === 0 ? [] : this.#records.select("question", ["arc", "lifecycle"], { ids: named }),
      also.length === 0 ? [] : this.#records.select("increment", SURVEY_INCREMENT_FIELDS, { ids: also, where: { status: "closed" } }),
      bare.length === 0 ? new Set<string>() : (empty ?? ((ids) => this.#empty(ids)))(bare),
    ]);
    const states = new Map(arcs.map((arc) => {
      const increments = [...work.openIncrementsOf(arc.id), ...closedBlockers.filter(({ fields }) => fields.arc === arc.id)].sort(byCreation);
      const asked = [...work.questionsOf(arc.id), ...heldOnQuestions.filter(({ fields }) => fields.arc === arc.id && fields.lifecycle !== "open")];
      const state = arcState(arc, increments, asked, at, !none.has(arc.id));
      const wakes = state !== "parked" ? undefined : isParked(arc, at) ? arc.fields.parkedUntil : asleepUntil(arc, increments, asked, at);
      return [arc.id, { state, wakes, openQuestions: work.questionsOf(arc.id).length }] as const;
    }));
    const titled = arcs.filter(({ id }) => closedTitles || states.get(id)?.state !== "closed").map(({ id }) => id);
    const titles = new Map((titled.length === 0 ? [] : await this.#records.select("arc", ["title", "priority"], { ids: titled })).map(({ id, fields }) => [id, fields]));
    return {
      arcs: arcs.map(({ id, createdAt }): SurveyArc => {
        const { state, wakes, openQuestions } = states.get(id)!;
        const { title, priority } = titles.get(id) ?? {};
        return { id, createdAt, state, ...(wakes === undefined ? {} : { wakes }), ...(title === undefined ? {} : { title }), ...(priority === undefined ? {} : { priority }), openQuestions };
      }),
      increments: [...open, ...followed].sort(byCreation),
      holds: (reading = {}) => holdsIn(work, at, reading),
    };
  }

  async #empty(arcs: readonly string[]): Promise<ReadonlySet<string>> {
    const held = await Promise.all(arcs.map(async (arc) => [arc, (await this.#records.select("increment", [], { where: { arc }, limit: 1 })).length > 0] as const));
    return new Set(held.filter(([, any]) => !any).map(([arc]) => arc));
  }

  boardArcs(closed: DayWindow, at: Date = new Date()): Promise<BoardArcView[]> {
    return this.#boardArcs(closed, true, at);
  }

  closedArcs(window: DayWindow, at: Date = new Date()): Promise<BoardArcView[]> {
    return this.#boardArcs(window, false, at);
  }

  async #boardArcs(window: DayWindow, live: boolean, at: Date): Promise<BoardArcView[]> {
    const [arcFacts, incrementFacts, questionFacts] = await Promise.all([
      this.#records.select("arc", ["waits", "parked", "parkedUntil"]),
      this.#records.select("increment", ["arc", "status", "waits", "waitsFor", "heldOn", "outcome"]),
      this.#records.select("question", ["arc", "lifecycle"]),
    ]);
    const group = <T extends { fields: { arc: string } }>(records: readonly T[]): Map<string, T[]> => {
      const grouped = new Map<string, T[]>();
      for (const record of records) grouped.set(record.fields.arc, [...(grouped.get(record.fields.arc) ?? []), record]);
      return grouped;
    };
    const incrementsOf = group([...incrementFacts].sort(byCreation));
    const questionsOf = group(questionFacts);
    const kept = new Map<string, string | undefined>();
    for (const arc of arcFacts) {
      const increments = incrementsOf.get(arc.id) ?? [];
      if (arcState(arc, increments, questionsOf.get(arc.id) ?? [], at) !== "closed") {
        if (live) kept.set(arc.id, undefined);
        continue;
      }
      const day = increments.map(({ fields }) => fields.outcome?.date ?? "").sort().at(-1) ?? "";
      if (day >= window.from && day < window.to) kept.set(arc.id, day);
    }
    const ids = [...kept.keys()];
    if (ids.length === 0) return [];
    const [arcs, increments, questionRecords] = await Promise.all([
      this.#records.list("arc", { ids }),
      this.#records.select("increment", BOARD_INCREMENT_FIELDS, { ids: ids.flatMap((id) => (incrementsOf.get(id) ?? []).map((increment) => increment.id)) }),
      this.#records.list("question", { ids: ids.flatMap((id) => (questionsOf.get(id) ?? []).map((question) => question.id)) }),
    ]);
    const drawnOf = group([...increments].sort(byCreation));
    const askedOf = group([...questionRecords].sort(byCreation));
    return [...arcs].sort(byCreation).map((arc): BoardArcView => {
      const facts = incrementsOf.get(arc.id) ?? [];
      const questions = askedOf.get(arc.id) ?? [];
      const state = arcState(arc, facts, questions, at);
      const wakes = state !== "parked" ? undefined : isParked(arc, at) ? arc.fields.parkedUntil : asleepUntil(arc, facts, questions, at);
      const closed = kept.get(arc.id);
      return { arc, state, ...(wakes === undefined ? {} : { wakes }), ...(closed === undefined ? {} : { closed }), increments: drawnOf.get(arc.id) ?? [], questions };
    });
  }

  async parkedCapabilities(at: Date = new Date()): Promise<Map<string, ParkedOn[]>> {
    const [arcs, increments, questions] = await Promise.all([
      this.#records.select("arc", ["title", "waits", "parked", "parkedUntil"]),
      this.#records.select("increment", ["arc", "status", "waits", "waitsFor", "heldOn", "outcome", "capabilities"]),
      this.#records.select("question", ["arc", "lifecycle"]),
    ]);
    const of = <T extends { fields: { arc: string } }>(records: readonly T[], arc: string): T[] => records.filter((record) => record.fields.arc === arc);
    const parked = new Map(arcs.filter((arc) => arcState(arc, of(increments, arc.id).sort(byCreation), of(questions, arc.id), at) === "parked").map((arc) => [arc.id, arc.fields.title]));
    const named = new Map<string, { arcs: ParkedOn[]; asks: boolean }>();
    for (const increment of [...increments].sort(byCreation)) {
      if (increment.fields.status === "closed") continue;
      const title = parked.get(increment.fields.arc);
      const asks = title === undefined || noteWaits(increment.fields.waitsFor, at).some(({ releaser, holds }) => holds && releaser === "owner") || heldOnOpen(increment, questions).length > 0;
      for (const capability of increment.fields.capabilities ?? []) {
        const seen = named.get(capability) ?? { arcs: [], asks: false };
        if (title !== undefined && !seen.arcs.some(({ arc }) => arc === increment.fields.arc)) seen.arcs.push({ arc: increment.fields.arc, title });
        named.set(capability, { arcs: seen.arcs, asks: seen.asks || asks });
      }
    }
    return new Map([...named].flatMap(([capability, { arcs, asks }]) => (asks ? [] : [[capability, arcs] as const])));
  }

  async #snapshot(fields: readonly IncrementField[] = FACT_FIELDS): Promise<Snapshot> {
    const [arcs, increments, questions] = await Promise.all([
      this.#records.select("arc", ["waits", "parked", "parkedUntil"]),
      this.#records.select("increment", fields, { not: { status: "closed" } }),
      this.#records.select("question", ["arc", "lifecycle"], { where: { lifecycle: "open" } }),
    ]);
    const hasIncrements = new Set(increments.map(({ fields }) => fields.arc));
    const arcIds = new Set(arcs.map(({ id }) => id));
    const namedArcs = new Set(arcs.flatMap(({ fields }) => (fields.waits ?? []).map(({ on }) => on)));
    const needsExistence = [...namedArcs].filter((id) => arcIds.has(id) && !hasIncrements.has(id));
    const blockerIds = [...new Set(increments.flatMap(({ fields }) => (fields.waits ?? []).map(({ on }) => on)))];
    const claimIds = blockerIds.filter((on) => onClaim({ on, reason: "" }));
    const [landed, capabilities] = await Promise.all([
      blockerIds.length === 0 ? [] : this.#records.select("increment", [], { ids: blockerIds, where: { status: "closed", "outcome.disposition": "landed" } }),
      claimIds.length === 0 ? [] : this.#records.select("capability", ["title"], { ids: claimIds }),
      ...needsExistence.map(async (arc) => {
        if ((await this.#records.select("increment", [], { where: { arc }, limit: 1 })).length > 0) hasIncrements.add(arc);
      }),
    ]);
    const titles = new Map(capabilities.map(({ id, fields }) => [id, fields.title]));
    return new Snapshot(arcs, increments, questions, hasIncrements, new Set(landed.map(({ id }) => id)), titles);
  }


  async #clearIfClosed(id: string, options?: WriteOptions): Promise<void> {
    if ((await this.arcView(id))?.state === "closed") await waitWrites.clearWaitsOn(this.#records, "arc", id, `its blocker ${id} closed, so the wait on it is cleared`, options);
  }

  async #runClosingSteps(increment: SchemaRecord<"increment">, close: CloseInput, previous: FieldsOf<"increment">["outcome"], options?: WriteOptions): Promise<void> {
    for (const step of handedClosingSteps()) {
      const { onIncrementClosed } = step;
      if (onIncrementClosed !== undefined) await this.#clearAfter(() => onIncrementClosed.call(step, { increment, close, previous, records: this.#records, options }));
    }
  }

  async #clearAfter(clear: () => Promise<unknown>): Promise<void> {
    try {
      await clear();
    } catch {
    }
  }

  #setParked(id: string, parked: true | undefined, options?: ParkOptions): Promise<SchemaRecord<"arc"> | null> {
    return this.#serially(async () => {
      if ((await liveRecord(this.#records, id, ["arc"])) === null) return null;
      const parkedUntil = parked === undefined ? undefined : options?.until;
      return (await this.#records.edit(id, { parked, parkedUntil }, options)) as SchemaRecord<"arc"> | null;
    });
  }

  async #checkNames(fields: { readonly capabilities?: unknown; readonly links?: unknown; readonly remedies?: unknown; readonly heldOn?: unknown; readonly escape?: Escape | undefined }, recordedStory?: string): Promise<void> {
    await checkReferences(this.#records, "capabilities", fields.capabilities, "capability");
    await checkReferences(this.#records, "links", fields.links, "record");
    await checkReferences(this.#records, "remedies", fields.remedies, handedClosingSteps().find((step) => step.remedies !== undefined)?.remedies ?? "record");
    await checkReferences(this.#records, "heldOn", fields.heldOn, "question");
    const escape = fields.escape === "none" ? undefined : fields.escape;
    if (escape?.causedBy.startsWith("increment_") === true) await checkReference(this.#records, "escape.causedBy", escape.causedBy, "increment");
    else if (escape !== undefined && escape.commit === undefined) {
      throw new SchemaError("increment", [{ field: "escape", problem: `field "escape" names pull request ${escape.causedBy} without its merge commit: give the commit too, since pull-request numbers restarted at #2 on 2026-10-26` }]);
    }
    if (escape?.story !== recordedStory) await checkReference(this.#records, "escape.story", escape?.story, "story");
  }

  async #checkLeftOut(leavesOut: readonly string[] | undefined, arc: string): Promise<void> {
    if (leavesOut === undefined || leavesOut.length === 0) return;
    const roles = await this.#records.select("agent", ["rules"]);
    const named = new Set(roles.flatMap(({ fields }) => fields.rules ?? []));
    const unnamed = leavesOut.find((id) => id !== arc && !named.has(id));
    if (unnamed !== undefined) {
      throw new SchemaError("increment", [{ field: "leavesOut", problem: `field "leavesOut" names ${unnamed}, which no agent role's rules name: an increment leaves out only a default rule some agent role carries` }]);
    }
  }
}
