import { inProject, verb, VerbRefusal } from "@storytree/library/verbs";
import { isQuestion, leaveReplaced, prepCurrent, workRecords } from "@storytree/work-records";
import { fyiLine, refuseHoldOffArc } from "@storytree/work-records/commands";

import type { Question } from "../../work-states/work-reads.js";
import { labelOf, listOf, readsAcross, readsElsewhere, releasedAsking, valueOf, WRITE_PROJECT_INPUT, type ArcVerbContext } from "./context.js";
import { wholeNumberOf } from "./verb-fields.js";

const NO_TOOL = "the MCP server's own question tools do this";
const PREP_FAILED = "Question prep failed";

const raise = verb({
  baseSet: "process_19b0741af17c · Open questions",
  command: {
    family: "question",
    name: "new",
    summary: "raise a question for the owner on an arc, optionally holding increments on it",
    usage: "question new --arc <arc> --title <t> --stakes … --statement … --context … --options … [--analogy …] [--diagram …] [--recommendation …] [--links a,b] [--replaces a,b] [--answers <note>] [--hold <increment>]…",
  },
  tool: { absent: NO_TOOL },
  inputs: {
    arc: { kind: "text", optional: true, describe: "the arc it is on" },
    title: { kind: "text", optional: true, describe: "its title" },
    stakes: { kind: "text", optional: true, describe: "what rides on it" },
    statement: { kind: "text", optional: true, describe: "the question" },
    context: { kind: "text", optional: true, describe: "what he needs to answer it cold" },
    options: { kind: "text", optional: true, describe: "the options, each with both sides" },
    analogy: { kind: "text", optional: true, describe: "an analogy, saying where it breaks" },
    diagram: { kind: "text", optional: true, describe: "a diagram" },
    recommendation: { kind: "text", optional: true, describe: "a recommendation, marked non-binding" },
    links: { kind: "text", optional: true, describe: "the records it cites as evidence, comma-separated; those its words name are linked too" },
    replaces: { kind: "text", optional: true, describe: "the earlier messages (FYIs, questions, voice or feedback notes) it replaces, comma-separated" },
    answers: { kind: "text", optional: true, describe: "the voice or feedback note it answers" },
    hold: { kind: "text", many: true, optional: true, describe: "an increment on its arc to hold on it" },
  },
  writes: true,
  async act({ hold: holds, links, replaces, ...given }, context: ArcVerbContext) {
    const fields: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(given)) if (value !== undefined) fields[name] = valueOf(value);
    if (links !== undefined) fields.links = listOf(links, "links");
    if (replaces !== undefined) fields.replaces = listOf(replaces, "replaces");
    const { library } = context;
    const arc = typeof fields.arc === "string" ? fields.arc : undefined;
    const increments = holds.length === 0 || arc === undefined ? [] : ((await workRecords(library).arcView(arc))?.increments ?? []);
    for (const id of holds) {
      if (!increments.some((one) => one.id === id) && (await library.get(id))?.type !== "increment") throw new VerbRefusal(`no increment "${id}"${inProject(library.name)}`);
    }
    const off = refuseHoldOffArc(holds, increments.map((one) => one.id), arc);
    if (off !== undefined) throw new VerbRefusal(off);
    const held = holds.map((id) => increments.find((one) => one.id === id)!);
    const question = await workRecords(library).raiseQuestion(fields as never, context.writer).catch(refused);
    let released = "";
    for (const increment of held) {
      await workRecords(library).editIncrement(increment.id, (stored) => ({ heldOn: [...new Set([...(stored.heldOn ?? []), question.id])] }), context.writer);
      released += await releasedAsking(context, increment.id);
    }
    return {
      text: `Raised question ${question.id} on ${question.fields.arc}${held.length === 0 ? "" : `, holding ${held.map((one) => one.id).join(", ")}`}.${released}`,
      next: [{ command: `arc show ${question.fields.arc}`, why: "see what waits on him" }],
    };
  },
});

const settle = verb({
  baseSet: "process_19b0741af17c · Open questions",
  command: { family: "question", name: "settle", summary: "settle a question with the owner's answer, and the decision that carried it", usage: "question settle <question> --answer <the owner's words|@file> [--decision <decision>]" },
  tool: { absent: NO_TOOL },
  inputs: {
    question: { kind: "text", word: 0, describe: "the question's id" },
    answer: { kind: "text", optional: true, describe: "the owner's answer, in his words" },
    decision: { kind: "text", optional: true, describe: "the decision that carried it" },
  },
  writes: true,
  async act({ question: id, answer, decision }, context: ArcVerbContext) {
    const settled = await workRecords(context.library).settleQuestion(id, { answer: answer as string, ...(decision === undefined ? {} : { decision }) }, context.writer);
    if (settled === null) throw new VerbRefusal(`no question "${id}"${inProject(context.library.name)}`);
    const released = settled.released.map(({ id: held, title }) => `${held} (${title})`);
    const said = released.length === 0 ? "" : ` Released ${released.join(", ")}, which no longer ${released.length === 1 ? "waits" : "wait"} on it.`;
    return { text: `Settled question ${id}.${said}`, next: [{ command: `arc show ${settled.fields.arc}`, why: "see what it released" }] };
  },
});

const retire = verb({
  baseSet: "process_19b0741af17c · Open questions",
  command: { family: "question", name: "retire", summary: "retire a question that was wrong, releasing the increments held on it; other records use library retire" },
  tool: { absent: NO_TOOL },
  inputs: {
    question: { kind: "text", word: 0, describe: "the question's id" },
    reason: { kind: "text", describe: "why" },
  },
  writes: true,
  async act({ question: id, reason }, context: ArcVerbContext) {
    const { library } = context;
    const record = await library.get(id);
    if (record === null) throw new VerbRefusal(`no question "${id}"${inProject(context.library.name)}`);
    if (record.type !== "question") {
      throw new VerbRefusal(`${id} is a ${record.type}, not a question`, { next: [{ command: `library retire ${id} --reason <why>`, why: "retire another kind of record" }] });
    }
    const released = (await workRecords(library).retireQuestion(id, reason, context.writer)) ?? [];
    return { text: `Retired ${id}.${releasedSaid(released)}` };
  },
});

const releasedSaid = (released: readonly string[]): string =>
  released.length === 0 ? "" : ` Released ${released.join(", ")}, which no longer ${released.length === 1 ? "holds" : "hold"} on it.`;

const PREP_COMMAND = "the prep and the voice door use the command line";

const retireByRule = verb({
  command: {
    family: "question",
    name: "retire-by-rule",
    summary: "the prep's: retire an open question a standing rule of the owner's already answers, citing it and releasing the increments held on it",
    usage: "question retire-by-rule <question> --rule <decision> --why <why>",
  },
  tool: { absent: PREP_COMMAND },
  inputs: {
    question: { kind: "text", word: 0, describe: "the question's id" },
    rule: { kind: "text", describe: "the decision of the owner's that answers it" },
    why: { kind: "text", describe: "why that decision answers it" },
  },
  writes: true,
  async act({ question: id, rule, why }, context: ArcVerbContext) {
    const asked = await context.library.get(id);
    if (isQuestion(asked)) {
      const by = (await context.sessions.presenters(context, [asked])).get(id);
      if (by !== undefined && by.session !== context.session) throw new VerbRefusal(`${id} is being put to the owner by ${by.label} session ${by.session}: leave it with him.`);
    }
    const released = await workRecords(context.library).retireQuestionByRule(id, { rule, why }, context.writer).catch(refused);
    return { text: `Retired ${id} under ${rule}.${releasedSaid(released)}` };
  },
});

const retiredByRule = verb({
  command: { family: "question", name: "retired-by-rule", summary: "the questions the prep retired under a standing rule, counted, newest first", usage: "question retired-by-rule" },
  tool: { absent: PREP_COMMAND },
  inputs: {},
  async act(_given, { library }: ArcVerbContext) {
    const listed = await workRecords(library).questionsRetiredByRule();
    const lines = await Promise.all(
      listed.map(async ({ id, title, arc, at, rule, why }) => {
        const cited = (await library.get(rule))?.fields as { readonly title: string; readonly number?: number } | undefined;
        const number = cited?.number === undefined ? "" : `ADR-${String(cited.number).padStart(4, "0")} `;
        const named = cited === undefined ? rule : `${number}${labelOf(cited)} [${rule}]`;
        return `  - ${id}  [${arc}]  ${labelOf({ title })}\n      retired ${at} under ${named}: ${why}`;
      }),
    );
    return { text: [`${listed.length} ${listed.length === 1 ? "question" : "questions"} retired by the prep${listed.length === 0 ? "." : ":"}`, ...lines].join("\n") };
  },
});

const SHOWN_FIELDS = ["stakes", "statement", "context", "options", "analogy", "diagram", "recommendation", "answer"] as const;

const show = verb({
  command: { family: "question", name: "show", summary: "read one question whole: what it asks, its options, its answer, and the open work held on it" },
  tool: { absent: "the MCP server's own open tool reads a question whole" },
  inputs: { question: { kind: "text", word: 0, describe: "the question's id" } },
  async act({ question: id }, { library }: ArcVerbContext) {
    const record = await library.get(id);
    if (record === null) throw new VerbRefusal(`no question "${id}"${inProject(library.name)}`);
    if (!isQuestion(record)) {
      throw new VerbRefusal(`${id} is a ${record.type}, not a question`, { next: [{ command: `library read ${id}`, why: "read another kind of record" }] });
    }
    const fields = record.fields as Readonly<Record<string, unknown>>;
    const settled = typeof fields.settledAt === "string" ? `, settled ${fields.settledAt}${typeof fields.settledBy === "string" ? ` by ${fields.settledBy}` : ""}` : "";
    const held = Object.entries((await workRecords(library).holds()).heldOn).flatMap(([increment, on]) => (on.includes(id) ? [increment] : []));
    const lines = [`${labelOf(fields)}  [${id}]`, `On ${String(fields.arc)}, ${String(fields.lifecycle)}${settled}.`];
    for (const name of SHOWN_FIELDS) {
      if (typeof fields[name] === "string") lines.push("", `${name[0]?.toUpperCase()}${name.slice(1)}:`, fields[name]);
    }
    if (held.length > 0) lines.push("", `Holding: ${held.join(", ")}`);
    const fyis = await workRecords(library).fyisWith(id);
    if (fyis.length > 0) lines.push("", `FYIs with it, not yet heard (${fyis.length}):`, ...fyis.map((fyi) => fyiLine(fyi, false)));
    const evidence = await evidenceLine(library, record);
    if (evidence !== undefined) lines.push("", evidence);
    return { text: lines.join("\n"), next: [{ command: `arc show ${String(fields.arc)}`, why: "see its arc" }] };
  },
});

const present = verb({
  baseSet: "process_19b0741af17c · Open questions",
  command: { family: "question", name: "present", summary: "mark a question as being put to the owner by this session, so no other asks him at once; --done when you move on" },
  tool: { absent: NO_TOOL },
  inputs: {
    question: { kind: "text", word: 0, describe: "the question's id" },
    done: { kind: "switch", describe: "this session has moved on without his answer" },
  },
  async act({ question: id, done }, context: ArcVerbContext) {
    if (context.session.startsWith("person:")) throw new VerbRefusal("Run workspace from the agent's shell: a claim belongs to the agent session that will work there.");
    if (done) {
      return { text: (await context.sessions.stopPresenting(context, id)) ? `${id} is no longer being put to the owner by this session.` : `This session was not putting ${id} to the owner.` };
    }
    const answer = await context.sessions.present(context, id);
    if (answer.ok) {
      return {
        text: `${id} is being put to the owner by this session. Settling it with his answer clears that.`,
        next: [{ command: `question present ${id} --done`, why: "if you move on without his answer" }],
      };
    }
    switch (answer.refused) {
      case "presenting":
        throw new VerbRefusal(`${id} is being put to the owner by ${answer.presenter.label} session ${answer.presenter.session} since ${answer.presenter.since}: skip it, and do not ask him again.`);
      case "settled":
        throw new VerbRefusal(`${id} is settled: its answer stands.`, { next: [{ command: `question show ${id}`, why: "read his answer" }] });
      case "unprepared":
        throw new VerbRefusal(`${id} waits for its assistant prep: it is put to the owner once its prep mark is current.`, { next: [{ command: `question list --ready`, why: "the questions that are ready to put to him" }] });
      case "unknown-question":
        throw new VerbRefusal(`no question "${id}"${inProject(context.library.name)}`);
    }
  },
});

async function prepFailures(library: ArcVerbContext["library"], waiting: ReadonlySet<string>): Promise<string[]> {
  return (await workRecords(library).unheardFyis()).filter(({ fields }) => fields.title === PREP_FAILED && waiting.has(fields.about)).map(({ id }) => id);
}

const list = verb({
  baseSet: "process_19b0741af17c · Open questions",
  command: { family: "question", name: "list", summary: "the open questions across arcs, or on one arc; a parked arc's wait until it is unparked, named by its own listing", usage: "question list [--arc <arc>] [--ready]" },
  tool: { absent: "the MCP server's own show_plan names the open questions" },
  inputs: {
    arc: { kind: "text", optional: true, describe: "one arc" },
    ready: { kind: "switch", describe: "only the questions whose prep mark is current, then how many more wait for their assistant prep" },
  },
  async act({ arc, ready }, context: ArcVerbContext) {
    const { library } = context;
    const everyOpen = leaveReplaced(await (arc === undefined ? workRecords(library).listQuestions() : workRecords(library).questions(arc))).filter((question) => question.fields.lifecycle === "open");
    const open = ready ? everyOpen.filter(prepCurrent) : everyOpen;
    const views = arc === undefined ? await workRecords(library).arcViews() : [await workRecords(library).arcView(arc)];
    const parkedArcs = new Set(views.flatMap((view) => (view?.state === "parked" ? [view.arc.id] : [])));
    const waiting = open.filter((question) => !parkedArcs.has(question.fields.arc));
    const parked = open.filter((question) => parkedArcs.has(question.fields.arc));
    const presenters = await context.sessions.presenters(context, open);
    const flag = (id: string) => {
      const by = presenters.get(id);
      return by === undefined ? "" : `  (being put to the owner by ${by.label} session ${by.session})`;
    };
    const prepFlag = ({ fields: { prep } }: (typeof open)[number]) =>
      prep === undefined ? "" : prep.editedAt !== undefined ? "  (unprepared: edited since its prep)" : `  (prepped: ${prep.stance === "retire" ? "proposes retire" : prep.stance})`;
    const linked = ({ fields: { links } }: (typeof open)[number]) => (links === undefined || links.length === 0 ? "" : `  (${links.length} linked)`);
    const line = (question: (typeof open)[number]) => `  - ${question.id}  [${question.fields.arc}]  ${labelOf(question.fields)}${linked(question)}${prepFlag(question)}${flag(question.id)}`;
    const where = arc === undefined ? "across arcs" : `on ${arc}`;
    const holding = [...new Set(parked.map((question) => question.fields.arc))];
    const aside =
      parked.length === 0
        ? []
        : arc === undefined
          ? [`${parked.length} more ${parked.length === 1 ? "waits" : "wait"} on a parked arc until it is unparked: ${holding.join(", ")} (storytree question list --arc <arc> names them).`]
          : [`${parked.length} parked with the arc until it is unparked:`, ...parked.map(line)];
    const unprepped = ready ? everyOpen.filter((question) => !prepCurrent(question) && !parkedArcs.has(question.fields.arc)) : [];
    const failures = unprepped.length === 0 ? [] : await prepFailures(library, new Set(unprepped.map(({ id }) => id)));
    const pending =
      unprepped.length === 0
        ? []
        : [
            `${unprepped.length} more ${unprepped.length === 1 ? "waits" : "wait"} for their assistant prep.`,
            ...(failures.length === 0 ? [] : [`Prep failed, unheard: ${failures.join(", ")} (storytree question show <question> names them).`]),
          ];
    if (waiting.length === 0) return { text: [`No question ${where} waits on the owner.`, ...pending, ...aside].join("\n") };
    return { text: [`${waiting.length} open ${where}:`, ...waiting.map(line), ...pending, ...aside].join("\n") };
  },
});

const check = verb({
  command: { family: "question", name: "check", summary: "whether a question's review is still fresh, or its lease has lapsed" },
  tool: { absent: NO_TOOL },
  inputs: { question: { kind: "text", word: 0, describe: "the question's id" } },
  async act({ question: id }, { library }: ArcVerbContext) {
    const lease = await workRecords(library).checkQuestion(id);
    if (lease === null) throw new VerbRefusal(`no question "${id}"${inProject(library.name)}`);
    const checked = lease.verifiedAt === undefined ? "never checked" : `last checked ${lease.verifiedAt}`;
    if (lease.state === "settled") return { text: `${id} is settled: its answer stands, and its lease no longer applies.` };
    const runs = lease.lapsesAt === undefined ? "" : `, ${lease.state === "fresh" ? "runs out" : "ran out"} ${lease.lapsesAt}`;
    const line = `${id} is ${lease.state}: ${checked}, ${lease.leaseDays}-day lease${runs}.`;
    if (lease.state === "fresh") return { text: line };
    return {
      text: `${line}\nRe-read it: renew it if it still holds as asked, retire it if it no longer does.`,
      next: [{ command: `question show ${id}`, why: "re-read it" }],
    };
  },
});

const renew = verb({
  baseSet: "process_04f988e3237f · Preparing the owner's open questions",
  command: { family: "question", name: "renew", summary: "stamp an open question as checked to still hold, starting its lease again" },
  tool: { absent: NO_TOOL },
  inputs: { question: { kind: "text", word: 0, describe: "the question's id" } },
  writes: true,
  async act({ question: id }, context: ArcVerbContext) {
    const renewed = await workRecords(context.library).renewQuestion(id, context.writer);
    if (renewed === null) throw new VerbRefusal(`no question "${id}"${inProject(context.library.name)}`);
    return { text: `Renewed ${id}: checked ${renewed.fields.verifiedAt ?? "now"}, for ${renewed.fields.leaseDays ?? 7} days.` };
  },
});

const move = verb({
  command: { family: "question", name: "move", summary: "re-home an open question on another arc, keeping its id, wording and the increments held on it", usage: "question move <question> --to <arc> --reason <text>" },
  tool: { absent: "the MCP server's own move_question moves a question" },
  inputs: {
    question: { kind: "text", word: 0, describe: "the question's id" },
    to: { kind: "text", describe: "the arc" },
    reason: { kind: "text", describe: "why" },
  },
  writes: true,
  async act({ question: id, to, reason }, context: ArcVerbContext) {
    const moved = await workRecords(context.library).moveQuestion(id, to, reason, context.writer);
    if (moved === null) throw new VerbRefusal(`no question "${id}"${inProject(context.library.name)}`);
    return { text: `Moved question ${id} to ${to}.`, next: [{ command: `question list --arc ${to}`, why: "see the arc's questions" }] };
  },
});

function refused(error: unknown): never {
  throw error instanceof RangeError ? new VerbRefusal(error.message) : error;
}

function oneOf<T extends string>(given: string, allowed: readonly T[], name: string): T {
  if ((allowed as readonly string[]).includes(given)) return given as T;
  throw new VerbRefusal(`${name} is ${allowed.slice(0, -1).join(", ")} or ${allowed.at(-1)}, not "${given}"`);
}

const CONFIDENCES = ["high", "medium", "low"] as const;
const VERDICTS = ["match", "match-with-changes", "different", "rejected"] as const;
const STANCES = ["agrees", "differs", "retire"] as const;

const pickWords = (pick: number | string): string => (typeof pick === "number" ? `option ${pick}` : pick);

const predict = verb({
  baseSet: "process_04f988e3237f · Preparing the owner's open questions",
  command: {
    family: "question",
    name: "predict",
    summary: "record the assistant pass's would-be answer to an open question, sealed from every read of it the owner hears; a later one replaces it",
    usage: "question predict <question> --pick <option number|retire|defer> --confidence high|medium|low --why <one line>",
  },
  tool: { absent: NO_TOOL },
  inputs: {
    question: { kind: "text", word: 0, describe: "the question's id" },
    pick: { kind: "text", describe: "the option it would pick, by number, or retire or defer" },
    confidence: { kind: "text", describe: "high, medium or low" },
    why: { kind: "text", describe: "why, in one line" },
  },
  writes: true,
  async act({ question: id, pick: given, confidence, why }, context: ArcVerbContext) {
    const word = given.trim();
    const pick: number | "retire" | "defer" | undefined = wholeNumberOf(word) ?? (word === "retire" ? "retire" : word === "defer" ? "defer" : undefined);
    if (pick === undefined) throw new VerbRefusal(`--pick is an option's number, retire or defer, not "${given}"`);
    const answer = { pick, confidence: oneOf(confidence, CONFIDENCES, "--confidence"), why };
    const recorded = await workRecords(context.library).predictQuestion(id, answer, context.writer).catch(refused);
    if (recorded === null) throw new VerbRefusal(`no question "${id}"${inProject(context.library.name)}`);
    return {
      text: `Recorded a would-be answer for ${id}: ${pickWords(recorded.fields.pick)}, ${recorded.fields.confidence} confidence, at ${recorded.fields.at}. No read of the question shows it while it is open.`,
      next: [{ command: `question prep ${id} --stance agrees|differs|retire`, why: "mark it prepped" }],
    };
  },
});

const prediction = verb({
  command: { family: "question", name: "prediction", summary: "read a question's would-be answer: the one read that shows it while the question is open" },
  tool: { absent: NO_TOOL },
  inputs: { question: { kind: "text", word: 0, describe: "the question's id" } },
  async act({ question: id }, { library }: ArcVerbContext) {
    const record = await library.get(id);
    if (record?.type !== "question") throw new VerbRefusal(`no question "${id}"${inProject(library.name)}`);
    const recorded = await workRecords(library).questionPrediction(id);
    if (recorded === null) return { text: `${id} has no would-be answer.` };
    const { pick, confidence, why, at } = recorded.fields;
    return { text: `${id}'s would-be answer, recorded ${at}: ${pickWords(pick)}, ${confidence} confidence: ${why}` };
  },
});

const score = verb({
  baseSet: "process_04f988e3237f · Preparing the owner's open questions",
  command: {
    family: "question",
    name: "score",
    summary: "score a settled question once: its would-be answer and its raiser's recommendation against the owner's answer",
    usage: "question score <question> [--prediction <verdict>] [--recommendation <verdict>] [--by <who>], each verdict match, match-with-changes, different or rejected",
  },
  tool: { absent: NO_TOOL },
  inputs: {
    question: { kind: "text", word: 0, describe: "the question's id" },
    prediction: { kind: "text", optional: true, describe: "how its would-be answer compares with his" },
    recommendation: { kind: "text", optional: true, describe: "how its raiser's recommendation compares with his" },
    by: { kind: "text", optional: true, describe: "who scored it, the caller unless given" },
  },
  writes: true,
  async act({ question: id, prediction: forPrediction, recommendation: forRecommendation, by }, context: ArcVerbContext) {
    const given = {
      ...(forPrediction === undefined ? {} : { prediction: oneOf(forPrediction, VERDICTS, "--prediction") }),
      ...(forRecommendation === undefined ? {} : { recommendation: oneOf(forRecommendation, VERDICTS, "--recommendation") }),
      by: by ?? context.writer?.actor ?? context.session,
    };
    const scored = await workRecords(context.library).scoreQuestion(id, given, context.writer).catch(refused);
    if (scored === null) throw new VerbRefusal(`no question "${id}"${inProject(context.library.name)}`);
    const sides = [
      ...(given.prediction === undefined ? [] : [`would-be answer ${given.prediction}`]),
      ...(given.recommendation === undefined ? [] : [`raiser's recommendation ${given.recommendation}`]),
    ];
    return { text: `Scored ${id} by ${given.by}: ${sides.join(", ")}.`, next: [{ command: "question deviation", why: "see the match rate per confidence band" }] };
  },
});

const prep = verb({
  baseSet: "process_04f988e3237f · Preparing the owner's open questions",
  command: {
    family: "question",
    name: "prep",
    summary: "mark an open question prepped, with the pass's stance on the raiser's recommendation; editing its wording afterwards makes it unprepared",
    usage: "question prep <question> --stance agrees|differs|retire [--reason <why>]",
  },
  tool: { absent: NO_TOOL },
  inputs: {
    question: { kind: "text", word: 0, describe: "the question's id" },
    stance: { kind: "text", describe: "agrees, differs or retire" },
    reason: { kind: "text", optional: true, describe: "why, needed when it differs or proposes retire" },
  },
  writes: true,
  async act({ question: id, stance, reason }, context: ArcVerbContext) {
    const mark = { stance: oneOf(stance, STANCES, "--stance"), ...(reason === undefined ? {} : { reason }) };
    if (mark.stance !== "agrees" && reason === undefined) throw new VerbRefusal(`a prep mark that ${mark.stance === "differs" ? "differs" : "proposes retire"} needs --reason`);
    const prepped = await workRecords(context.library).prepQuestion(id, mark, context.writer).catch(refused);
    if (prepped === null) throw new VerbRefusal(`no question "${id}"${inProject(context.library.name)}`);
    return { text: `Prepped ${id}: ${STANCE_WORDS[mark.stance]}${reason === undefined ? "" : `, because ${reason}`}.` };
  },
});

const STANCE_WORDS: Readonly<Record<(typeof STANCES)[number], string>> = { agrees: "agrees with the raiser", differs: "differs from the raiser", retire: "proposes retire" };

const counted = (tally: Readonly<Record<string, number>>): string => VERDICTS.map((verdict) => `${tally[verdict] ?? 0} ${verdict.replaceAll("-", " ")}`).join(", ");

const deviation = verb({
  baseSet: "process_04f988e3237f · Preparing the owner's open questions",
  command: {
    family: "question",
    name: "deviation",
    summary: "for questions settled in a window, how the would-be answers scored per confidence band, beside the raisers' recommendations",
    usage: "question deviation [--days <n>, 14 unless given]",
  },
  tool: { absent: NO_TOOL },
  inputs: { days: { kind: "text", optional: true, describe: "how many days back the window reaches, 14 unless given" } },
  async act({ days: given }, { library }: ArcVerbContext) {
    const days = given === undefined ? 14 : wholeNumberOf(given.trim());
    if (days === undefined) throw new VerbRefusal(`--days is a whole number of days, not "${given}"`);
    const window = `the last ${days} day${days === 1 ? "" : "s"}`;
    const report = await workRecords(library).questionDeviation(new Date(Date.now() - days * 86_400_000));
    if (report.bands.length === 0) {
      return { text: `No question settled in ${window} has been scored.${report.settled === 0 ? "" : ` ${report.settled} settled unscored.`}` };
    }
    const lines = [`Questions settled in ${window}: ${report.settled}, ${report.unscored} of them unscored.`];
    for (const band of report.bands) {
      const name = band.band === "none" ? "no would-be answer" : band.band;
      const predicted = band.prediction === undefined ? "" : `would-be answer ${counted(band.prediction)}; `;
      lines.push(`  ${name} (${band.questions}): ${predicted}raiser's recommendation ${counted(band.recommendation)}`);
    }
    return { text: lines.join("\n") };
  },
});

const linkNamed = verb({
  baseSet: "process_04f988e3237f · Preparing the owner's open questions",
  command: {
    family: "question",
    name: "link-named",
    summary: "link the live records a question's words name that it does not link yet, open or settled: the backfill, and the prep pass's catch",
    usage: "question link-named <question>… | --all",
  },
  tool: { absent: NO_TOOL },
  inputs: {
    questions: { kind: "text", word: 0, many: true, optional: true, describe: "the questions' ids" },
    all: { kind: "switch", describe: "every question, open or settled" },
  },
  writes: true,
  async act({ questions: given = [], all }, context: ArcVerbContext) {
    const { library } = context;
    if (given.length === 0 && all !== true) throw new VerbRefusal("name the questions to link, or give --all", { misuse: true });
    const ids = all === true ? (await workRecords(library).listQuestions()).map(({ id }) => id) : given;
    let added = 0;
    for (const id of ids) {
      const record = await library.get(id);
      const before = record?.type === "question" ? ((record.fields as { links?: readonly string[] }).links?.length ?? 0) : 0;
      const linked = await workRecords(library).linkNamedEvidence(id, context.writer);
      if (linked === null) throw new VerbRefusal(`no question "${id}"${inProject(context.library.name)}`);
      added += (linked.fields.links?.length ?? 0) - before;
    }
    const records = `${added} ${added === 1 ? "record" : "records"}`;
    return { text: ids.length === 1 && all !== true ? `Linked ${records} ${ids[0]} names.` : `Linked ${records} across ${ids.length} questions.` };
  },
});

async function evidenceLine(library: ArcVerbContext["library"], question: Question): Promise<string | undefined> {
  const links = question.fields.links ?? [];
  if (links.length === 0) return undefined;
  const named = await Promise.all(links.map(async (id) => {
    const record = await library.get(id);
    return record === null ? `${id} (no longer live)` : `${labelOf(record.fields as Readonly<Record<string, unknown>>)} [${id}]`;
  }));
  return `Evidence: ${named.join(", ")}`;
}

export const QUESTION_VERBS = [raise, readsElsewhere(show), present, readsElsewhere(settle, WRITE_PROJECT_INPUT), retire, retireByRule, readsAcross(retiredByRule), move, readsAcross(list), check, renew, predict, readsElsewhere(prediction), score, prep, readsElsewhere(deviation), linkNamed];

export const QUESTION_GUESSES: Readonly<Record<string, string>> = { read: "question show <id>", get: "question show <id>", open: "question show <id>" };
