import { handedNoteKind, inProject, isPluginKind, type NewLine, type SchemaRecord, type SchemaRecords, type WriteOptions } from "../../records/index.js";
import type { KnowledgeKind } from "../schema.js";
import { artifactName, capturedOf, knowledgeKinds, stateOf, WRITTEN_KINDS, writtenKinds } from "../kinds.js";
import { KNOWLEDGE_KINDS, noteTypes, type Knowledge, type Note, type NoteEdit, type PhraseKind } from "./knowledge.js";
import { heldCapabilities, justificationSaid, supersededLines, type DecisionLibrary } from "../decisions/index.js";
import { verb, VerbRefusal, type VerbAnswer, type VerbContext, type Verb, type VerbInputs } from "../../verbs/verb.js";
import { narrowedSaid } from "./ranked.js";
import { treeLines, treeSearch, type TreeHit } from "./tree.js";
import { refuseStaleEdit } from "./stale-edit.js";
import { libraryNamed, PROJECT_INPUT } from "../named-library.js";
import { librariesNamed, PROJECTS_INPUT, unopenedSaid, type EveryReachable } from "./elsewhere.js";

export type Found = Extract<NewLine, { kind: "note-read" }>["found"];

export interface NoteRead {
  readonly note: string;
  readonly found: Found;
  readonly read: "peek" | "whole";
}

export interface Presenter {
  readonly session: string;
  readonly label: string;
  readonly since: string;
}

export interface HeldClaim {
  readonly session: string;
  readonly increment?: string | undefined;
  readonly capability?: string | undefined;
  readonly since: string;
  readonly branch?: string | undefined;
  readonly holder?: string | undefined;
}

interface ContractNode {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
}

interface CapabilityNode extends ContractNode {
  readonly dependsOn: readonly string[];
  readonly contracts: readonly ContractNode[];
}

interface EdgeContractNode extends ContractNode {
  readonly health: { readonly verified: { readonly state: string }; readonly reported: { readonly state: string } };
}

interface EdgeNode {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly contracts: readonly EdgeContractNode[];
}

export interface NotesTree {
  readonly stories: readonly (ContractNode & { readonly capabilities: readonly CapabilityNode[]; readonly edges?: readonly EdgeNode[] })[];
  readonly arcs: readonly { readonly id: string }[];
}

export interface NotesLibrary
  extends Pick<Knowledge, "search" | "frontCovers" | "editNote" | "recordDecision" | "defineTerm" | "writeKnowledge" | "rankAll" | "findPhrase">,
    Pick<DecisionLibrary, "decision" | "get" | "list" | "linkingIn">,
    Pick<SchemaRecords, "history">,
    EveryReachable<NotesLibrary> {
  naming(id: string): Promise<SchemaRecord[]>;
  holds(): Promise<{ readonly heldOn: Readonly<Record<string, readonly string[]>> }>;
  projectTree(): Promise<NotesTree>;
}

export interface NoteToolContext<L extends NotesLibrary = NotesLibrary, S = unknown> extends VerbContext<L, S> {
  claims(): Promise<readonly HeldClaim[]>;
  notesRead(): Promise<readonly NoteRead[]>;
  recordReads(reads: readonly NoteRead[]): Promise<void>;
  presenterOf(question: SchemaRecord<"question">): Promise<Presenter | undefined>;
}

type Findable = Note | SchemaRecord<"story" | "capability" | "contract" | "arc" | "increment">;
type Linking = Findable | SchemaRecord<"question">;

const NO_COMMAND = (instead: string) => ({ absent: `a person does this with \`storytree library ${instead}\`, which records no reads` });

const searchNotes = verb({
  command: NO_COMMAND("search"),
  tool: {
    name: "search_notes",
    description: "Search the project's artifacts (decisions, definitions and other artifact kinds), its stories, capabilities and contracts, and its arcs and increments: the ones closest in meaning to your question, best first, with closed arcs and increments after the open ones; you see each one's spine, and a decision narrowed in place says which decisions narrow it. Ask in plain words. Results are grouped story > capability > records: each story, capability and the branch of records on no story or capability says how many records it shows, how many times your words occur in them (hits N, and on each record) and +M more, the other ranked records in it that hold two of your words. Give under, a story or capability id, to keep only that one's records, the limit and counts applying inside it. Open one to read it whole. It gives current state: superseded decisions and records of a kind that keeps history come back with history, or such a kind when kinds names it. Give projects to search the factory's library or a project it builds instead (all for every one), each result under its project.",
  },
  inputs: {
    query: { kind: "text", verbatim: true, blank: true, describe: "What you want to know, in plain words" },
    limit: { kind: "count", optional: true, describe: "How many to give back; 10 unless given" },
    under: { kind: "text", optional: true, describe: "Only the records on this story or capability (its id), the limit and counts applying inside it" },
    history: { kind: "switch", describe: "Rank superseded decisions and records of a kind that keeps history too" },
    kinds: { kind: "text", many: true, optional: true, describe: "Only these kinds (decision, contract, ...); every current kind unless given" },
    projects: PROJECTS_INPUT,
  },
  async act({ query, limit, under, history, kinds, projects }, context: NoteToolContext) {
    const named = projects === undefined || projects.length === 0 ? undefined : projects;
    const sections: string[] = [];
    const found: Record<string, unknown>[] = [];
    let by: string | undefined;
    for (const reached of await librariesNamed(context.library, named)) {
      if (reached.opened === undefined) {
        sections.push(unopenedSaid(reached.project, reached.unopened));
        found.push({ project: reached.project, unopened: reached.unopened });
        continue;
      }
      const tree = await treeSearch(reached.opened, query, { ...(limit === undefined ? {} : { limit }), ...(under === undefined ? {} : { under }), history, kinds });
      by ??= tree.by;
      const own = reached.opened === context.library;
      if (own) await context.recordReads(tree.shown.map(({ note }) => ({ note: note.id, found: "search", read: "peek" })));
      const scope = under === undefined ? "" : ` under ${under}`;
      const heading = tree.by === "meaning"
        ? `closest in meaning to ${quoted(query)}${scope}:`
        : `ranked by words: ${tree.why}; the records holding every word of ${quoted(query)}${scope}:`;
      const lines = tree.shown.length === 0 ? ["(none)"] : treeLines(tree, "free", ({ note, narrowedBy }: TreeHit) => `${spineText(note)}${narrowedSaid(narrowedBy)}`);
      sections.push([...(named === undefined ? [] : [`project ${reached.project}:`]), heading, ...lines].join("\n"));
      found.push(...tree.shown.map(({ note, narrowedBy, hits, story, capability, alsoOn }) => ({ ...spineData(note), hits, ...(story === undefined ? {} : { story }), ...(capability === undefined ? {} : { capability }), ...(alsoOn === undefined ? {} : { alsoOn }), ...(narrowedBy === undefined ? {} : { narrowedBy }), ...(named === undefined ? {} : { project: reached.project }) })));
    }
    return { text: sections.join("\n\n"), data: { by: by ?? "meaning", notes: found } };
  },
});

const findText = verb({
  command: NO_COMMAND("exact"),
  tool: {
    name: "find_text",
    description: "Find every live record (artifacts, stories, capabilities, contracts, arcs, increments and questions) whose stored text holds a phrase exactly: case-sensitive, contiguous, no wildcards, every page. Each comes with its id, kind, title and the fields that hold it. Use it for a link sweep, when every literal occurrence matters; search_notes finds by meaning instead.",
  },
  inputs: {
    phrase: { kind: "text", verbatim: true, describe: "The exact text to find, its spaces kept" },
    kinds: { kind: "text", many: true, optional: true, describe: "Only these kinds; every kind unless given" },
    fields: { kind: "text", many: true, optional: true, describe: "Only these stored top-level fields; every text field unless given" },
  },
  async act({ phrase, kinds, fields }, context: NoteToolContext) {
    const hits = await everyHolding(context.library, phrase, {
      ...(kinds.length > 0 ? { kinds: kinds as PhraseKind[] } : {}),
      ...(fields.length > 0 ? { fields: [...fields] } : {}),
    });
    await context.recordReads(hits.map(({ record }) => ({ note: record.id, found: "search", read: "peek" })));
    return {
      text: holdingLines(phrase, hits),
      data: { records: hits.map(({ record, title, fields: held }) => ({ id: record.id, kind: record.type, title, fields: held })) },
    };
  },
});

const open = verb({
  command: NO_COMMAND("read"),
  tool: {
    name: "open",
    description: "Open a story or a capability to see its shelf of front-cover decisions as spines, founding book first; open a contract to read what it guarantees and the capability it belongs to; open a question to read it whole with the work held on it; or open an artifact to read it whole, with the titles of what it links to and what links to it. Start at the shelf, open what matches your task, and stop when you can act. Give a field to get only that field's stored value, exactly, to edit and write back. Give project to open a record in the factory's library or a project it builds.",
  },
  inputs: {
    id: { kind: "text", describe: "The id of a story, a capability, a contract, a question or an artifact" },
    field: { kind: "text", optional: true, describe: "One field to give exactly as stored, and nothing else" },
    project: PROJECT_INPUT,
  },
  async act({ id, field, project }, context: NoteToolContext) {
    const library = await libraryNamed(context.library, project);
    if (library === context.library) return field === undefined ? openRecord(id, context) : openField(id, field, context);
    const elsewhere: NoteToolContext = { ...context, library, project: library.name, notesRead: async () => [], recordReads: async () => undefined };
    const data = { project: library.name };
    if (field !== undefined) return { ...(await openField(id, field, elsewhere)), data };
    const answer = await openRecord(id, elsewhere, ` --project ${library.name}`);
    return { ...answer, text: `project ${library.name}:\n${answer.text}`, data: { ...answer.data, ...data } };
  },
});

function listed(words: readonly string[], last: string): string {
  return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} ${last} ${words.at(-1)}`;
}

const writeNote = verb({
  command: NO_COMMAND("new"),
  tool: {
    name: "write_note",
    description: `Write an artifact: a decision (title and text), definition (term and meaning), or ${listed(WRITTEN_KINDS, "or")} or a story's own kind (required fields in fields). A kind a story captures under its own evidence rules is refused, naming the tool that writes it. With no place named, it goes onto the shelf of the capability you hold; holding more than one, name which.`,
  },
  writes: true,
  inputs: {
    kind: { kind: "text", describe: `${listed(["decision", "definition", ...WRITTEN_KINDS], "or")}, or a kind a story hands; a kind a story captures has its own capture tool` },
    fields: { kind: "fields", json: true, describe: `Required fields of a ${listed(WRITTEN_KINDS, "or")}` },
    text: { kind: "text", optional: true, verbatim: true, blank: true, describe: "A decision's text" },
    title: { kind: "text", optional: true, verbatim: true, blank: true, describe: "A decision's title" },
    term: { kind: "text", optional: true, verbatim: true, blank: true, describe: "A definition's term" },
    meaning: { kind: "text", optional: true, verbatim: true, blank: true, describe: "A definition's meaning" },
    links: { kind: "text", many: true, optional: true, describe: "The ids of artifacts this one links to" },
    justifications: { kind: "fields", json: true, describe: "A decision only: each decision it links to, by id, to why: at most two lines, why an agent would follow it and why it was linked" },
    front_cover_of: { kind: "text", optional: true, describe: "A decision only: each story or capability it is a front cover of, comma-separated" },
    whole_project: { kind: "switch", describe: "A decision only: it is about the whole project and sits on no shelf, never with front_cover_of" },
  },
  async act(input, context: NoteToolContext) {
    return writeArtifact(input, context);
  },
});

const correctNote = verb({
  command: NO_COMMAND("edit"),
  tool: {
    name: "correct_note",
    description: "Correct an artifact's wording in place: change only the fields you give (a decision's text, a decision's title, a definition's term or meaning). It keeps its id, and its old wording stays in its history.",
  },
  writes: true,
  inputs: {
    id: { kind: "text", describe: "The id of the artifact to correct" },
    text: { kind: "text", optional: true, verbatim: true, blank: true, describe: "A decision's text" },
    title: { kind: "text", optional: true, verbatim: true, blank: true, describe: "A decision's title" },
    term: { kind: "text", optional: true, verbatim: true, blank: true, describe: "A definition's term" },
    meaning: { kind: "text", optional: true, verbatim: true, blank: true, describe: "A definition's meaning" },
    read: { kind: "text", optional: true, describe: "The seq of the artifact's newest history entry when you read it: the correction is refused if it has changed since" },
  },
  async act({ id, read, ...wording }, { library, writer }: NoteToolContext) {
    const fields = Object.fromEntries(Object.entries(wording).filter(([, value]) => value !== undefined));
    if (Object.keys(fields).length === 0) throw new VerbRefusal("Give the words to change: text, title, term or meaning.");
    await refuseStaleEdit(library, id, writer!, read);
    const note = await library.editNote(id, fields as NoteEdit, writer!);
    if (note === null) throw new VerbRefusal(`There is no artifact ${id}${inProject(library.name)}.`);
    return { text: `Corrected ${quoted(spineOf(note))} (${id}).`, data: { id } };
  },
});

export const NOTE_TOOLS: readonly Verb<VerbInputs, NoteToolContext>[] = [searchNotes, findText, open, writeNote, correctNote];

async function openRecord(id: string, context: NoteToolContext, projectFlag = ""): Promise<VerbAnswer> {
  const { library } = context;
  const tree = await library.projectTree();
  for (const story of tree.stories) {
    if (story.id === id) return openShelf("Story", story.title, id, context);
    for (const capability of story.capabilities) {
      if (capability.id === id) return openShelf("Capability", capability.title, id, context);
      const contract = capability.contracts.find((node) => node.id === id);
      if (contract !== undefined) return openContract(contract, capability);
    }
    for (const edge of story.edges ?? []) {
      const contract = edge.contracts.find((node) => node.id === id);
      if (contract !== undefined) return openEdgeContract(contract, edge, story.capabilities);
    }
  }
  const record = await library.get(id);
  if (record?.type === "question") return openQuestion(record as SchemaRecord<"question">, context);
  if (record !== null && (record.dormant === true || isPluginKind(record.type))) return { text: recordLines(record) };
  const notes = await library.search("");
  const note = notes.find((candidate) => candidate.id === id) ?? (record !== null && knowledgeKinds().includes(record.type) ? (record as Note) : undefined);
  if (note === undefined) {
    if (record?.type === "increment") throw new VerbRefusal(`${id} is an increment: read it with \`storytree library read ${id}${projectFlag}\`.`);
    const arc = tree.arcs.some((node) => node.id === id);
    throw new VerbRefusal(arc ? `${id} is an arc: open a story, a capability, a contract, a question or an artifact.` : `Nothing${inProject(library.name)} has the id ${id}.`);
  }
  const found = await howFound(context, id);
  const linksTo = (note.fields.links ?? []).flatMap((target) => notes.filter((candidate) => candidate.id === target));
  const linkedFrom = (await library.linkingIn(id)) as Linking[];
  await context.recordReads([
    { note: id, found, read: "whole" },
    ...[...linksTo, ...linkedFrom.filter((shown) => noteTypes().includes(shown.type as never))].map((shown) => ({ note: shown.id, found: "link" as const, read: "peek" as const })),
  ]);
  const out = [wholeOf(note), ...(await supersededLines(library, note))];
  const justified = (target: Findable): string => (note.type === "decision" ? justificationSaid(note.fields, target.id, " — ") : "");
  if (linksTo.length > 0) out.push("It links to:", ...linksTo.map((target) => `${spineLine(target)}${justified(target)}`));
  if (linkedFrom.length > 0) out.push("Linked from:", ...linkedFrom.map(spineLine));
  return { text: out.join("\n"), data: { note: { id, kind: note.type, ...note.fields }, linksTo: linksTo.map((target) => ({ ...spineData(target), ...(justified(target) === "" ? {} : { justification: (note.fields as { justifications: Record<string, string> }).justifications[target.id] }) })), linkedFrom: linkedFrom.map(spineData) } };
}

async function openField(id: string, field: string, context: NoteToolContext): Promise<VerbAnswer> {
  const record = await context.library.get(id);
  if (record === null) throw new VerbRefusal(`Nothing${inProject(context.library.name)} has the id ${id}.`);
  const fields = record.fields as Readonly<Record<string, unknown>>;
  const value = Object.hasOwn(fields, field) ? fields[field] : undefined;
  if (value === undefined) throw new VerbRefusal(`${id} has no field "${field}"; its fields are ${Object.keys(fields).join(", ")}`);
  if (noteTypes().includes(record.type as never)) await context.recordReads([{ note: id, found: await howFound(context, id), read: "whole" }]);
  return { text: typeof value === "string" ? value : JSON.stringify(value, null, 2) };
}

const QUESTION_WORDS = ["stakes", "statement", "context", "options", "analogy", "diagram", "recommendation", "answer"] as const;

async function openQuestion(question: SchemaRecord<"question">, { library, presenterOf }: NoteToolContext): Promise<VerbAnswer> {
  const fields = question.fields as Readonly<Record<string, unknown>>;
  const presenter = await presenterOf(question);
  const settled = typeof fields.settledAt === "string" ? `, settled ${fields.settledAt}${typeof fields.settledBy === "string" ? ` by ${fields.settledBy}` : ""}` : "";
  const holding = Object.entries((await library.holds()).heldOn).flatMap(([increment, on]) => (on.includes(question.id) ? [increment] : []));
  const out = [`Question ${quoted(String(fields.title))} (${question.id}):`, `On ${String(fields.arc)}, ${String(fields.lifecycle)}${settled}.`];
  for (const name of QUESTION_WORDS) {
    if (typeof fields[name] === "string") out.push(`${name[0]?.toUpperCase()}${name.slice(1)}: ${fields[name]}`);
  }
  if (holding.length > 0) out.push(`Holding: ${holding.join(", ")}`);
  const links = question.fields.links ?? [];
  if (links.length > 0) {
    const named = await Promise.all(links.map(async (id) => {
      const fields = (await library.get(id))?.fields as Readonly<Record<string, unknown>> | undefined;
      return fields === undefined ? `${id} (no longer live)` : `${String(fields.title ?? fields.term)} [${id}]`;
    }));
    out.push(`Evidence: ${named.join(", ")}`);
  }
  if (presenter !== undefined) out.push(`Being put to the owner by ${presenter.label} session ${presenter.session} since ${presenter.since}: do not ask him again.`);
  return { text: out.join("\n"), data: { question: { id: question.id, ...fields, holding, ...(presenter === undefined ? {} : { presenter }) } } };
}

function openContract(contract: ContractNode, capability: CapabilityNode): VerbAnswer {
  const out = [`Contract ${quoted(contract.title)} (${contract.id}):`];
  if (contract.description !== undefined) out.push(contract.description);
  out.push(`It belongs to Capability ${quoted(capability.title)} (${capability.id}).`);
  return {
    text: out.join("\n"),
    data: { contract: { id: contract.id, title: contract.title, ...(contract.description === undefined ? {} : { description: contract.description }), capability: { id: capability.id, title: capability.title } } },
  };
}

function openEdgeContract(contract: EdgeContractNode, edge: EdgeNode, capabilities: readonly CapabilityNode[]): VerbAnswer {
  const [from, to] = [edge.from, edge.to].map((cap) => ({ id: cap, title: capabilities.find((node) => node.id === cap)?.title ?? cap }));
  const out = [`Contract ${quoted(contract.title)} (${contract.id}):`];
  if (contract.description !== undefined) out.push(contract.description);
  out.push(`It sits on the edge ${edge.id}: Capability ${quoted(from!.title)} (${from!.id}) depends on Capability ${quoted(to!.title)} (${to!.id}).`);
  out.push(`Health: verified ${contract.health.verified.state}, reported ${contract.health.reported.state}.`);
  return {
    text: out.join("\n"),
    data: { contract: { id: contract.id, title: contract.title, ...(contract.description === undefined ? {} : { description: contract.description }), edge: { id: edge.id, from, to }, health: contract.health } },
  };
}

async function openShelf(kind: "Story" | "Capability", title: string, id: string, context: NoteToolContext): Promise<VerbAnswer> {
  const { covers, attached, lines } = await attachedTo(context.library, id, kind === "Story");
  await context.recordReads(covers.map((cover) => ({ note: cover.id, found: "shelf", read: "peek" })));
  const head = covers.length === 0
    ? `${kind} ${quoted(title)} (${id}) has no front covers yet. Record its founding decision with write_note.`
    : `${kind} ${quoted(title)} (${id}). Its shelf, founding book first:`;
  return { text: [head, ...lines].join("\n"), data: { shelf: attached.shelf, attached } };
}

export async function attachedTo(library: NotesLibrary, id: string, story: boolean) {
  const covers = await library.frontCovers(id);
  const naming = await library.naming(id);
  const parts = story ? naming.filter((record) => record.type === "capability" && (record.fields as { story?: unknown }).story === id) : [];
  const capabilities = await Promise.all(parts.map(async (part) => ({ id: part.id, title: String((part.fields as { title?: unknown }).title), shelf: (await library.frontCovers(part.id)).map(spineData) })));
  const named = new Set([id, ...parts.map((part) => part.id)]);
  const { heldOn } = await library.holds();
  const increments = (await library.list("increment"))
    .filter((increment) => increment.fields.status !== "closed" && (increment.fields.capabilities ?? []).some((capability) => named.has(capability)))
    .map((increment) => ({ id: increment.id, title: increment.fields.title, heldOn: heldOn[increment.id] ?? [] }));
  const listed = new Set([...covers, ...parts, ...increments].map((record) => record.id));
  const namedBy = naming
    .filter((record) => !listed.has(record.id) && !(record.type === "increment" && (record.fields as { status?: unknown }).status === "closed"))
    .map((record) => {
      const fields = record.fields as { title?: unknown; term?: unknown };
      return { id: record.id, kind: record.type, label: String(fields.title ?? fields.term ?? record.id) };
    });
  const attached = { shelf: covers.map(spineData), capabilities, increments, namedBy };
  const lines = [
    ...covers.map(spineLine),
    ...(capabilities.length === 0 ? [] : ["Its capabilities:", ...capabilities.flatMap((part) => [`- ${quoted(part.title)} (${part.id})`, ...part.shelf.map((cover) => `  - ${quoted(cover.spine)} (${cover.id})`)])]),
    ...(increments.length === 0 ? [] : ["Open increments naming it:", ...increments.map((increment) => `- ${quoted(increment.title)} (${increment.id})${increment.heldOn.length === 0 ? "" : `, held on ${increment.heldOn.join(", ")}`}`)]),
    ...(namedBy.length === 0 ? [] : ["Named by:", ...namedBy.map((record) => `- ${record.kind} ${quoted(record.label)} (${record.id})`)]),
  ];
  return { covers, attached, lines };
}

interface NoteArgs {
  readonly kind: string;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly text?: string | undefined;
  readonly title?: string | undefined;
  readonly term?: string | undefined;
  readonly meaning?: string | undefined;
  readonly links: readonly string[];
  readonly justifications?: Readonly<Record<string, unknown>> | undefined;
  readonly front_cover_of?: string | readonly string[] | undefined;
  readonly whole_project?: boolean | undefined;
}

interface Place {
  links?: string[];
  frontCoverOf?: string[];
  wholeProject?: true;
}

const FIELDS = { decision: ["title", "text"], definition: ["term", "meaning"] } as const;

async function writeArtifact(args: NoteArgs, context: NoteToolContext): Promise<VerbAnswer> {
  const fields = Object.keys(args.fields).length === 0 ? undefined : args.fields;
  const links = args.links.length === 0 ? undefined : [...args.links];
  if (args.kind === "memory") throw new VerbRefusal("memory belongs to the agent harness, not the library (ADR-0650); write a proper artifact kind such as decision, definition or principle.");
  const captured = capturedOf(args.kind);
  if (captured !== undefined) throw new VerbRefusal(`Use ${captured.tool} to write this artifact under its evidence rules.`);
  const further = writtenKinds().includes(args.kind);
  if (!further && args.kind !== "decision" && args.kind !== "definition") throw new VerbRefusal(`Unknown artifact kind ${quoted(args.kind)}; use ${listed(["decision", "definition", ...writtenKinds()], "or")}.`);
  const needs: readonly string[] = further ? [] : FIELDS[args.kind as keyof typeof FIELDS];
  if (further && fields === undefined) throw new VerbRefusal(`Give the required fields for a ${args.kind} in fields.`);
  if (!further && fields !== undefined) throw new VerbRefusal(`A ${args.kind} takes ${needs.join(" and ")} directly.`);
  if (fields && ["links", "frontCoverOf"].some((key) => key in fields)) throw new VerbRefusal("Give links or front_cover_of directly to name the artifact's place.");
  const given = (["text", "title", "term", "meaning"] as const).filter((field) => args[field] !== undefined);
  const missing = needs.filter((field) => args[field as keyof NoteArgs] === undefined);
  const extra = given.filter((field) => !needs.includes(field));
  if (missing.length > 0 || extra.length > 0) throw new VerbRefusal(`A ${args.kind} is written with ${needs.join(" and ")}${extra.length > 0 ? `, not ${extra.join(" or ")}` : ""}.`);
  const covers = args.front_cover_of === undefined ? [] : [args.front_cover_of].flat().flatMap((given) => given.split(",")).map((id) => id.trim()).filter((id) => id !== "");
  const decision = args.kind === "decision";
  if (covers.length > 0 && !decision) throw new VerbRefusal("Only a decision can be a front cover.");
  if (args.whole_project === true && !decision) throw new VerbRefusal("Only a decision can be about the whole project.");
  if (args.whole_project === true && covers.length > 0) throw new VerbRefusal("A decision on a shelf is not about the whole project: give front_cover_of or whole_project, not both.");
  if (args.kind !== "decision" && Object.keys(args.justifications ?? {}).length > 0) throw new VerbRefusal("Only a decision carries justifications, of the decisions it links to.");

  for (const id of links ?? []) {
    const part = await context.library.get(id);
    if (part?.type !== "story" && part?.type !== "capability") continue;
    const title = quoted((part.fields as { title: string }).title);
    throw new VerbRefusal(args.kind === "decision"
      ? `"links" takes notes, not parts. To file this decision on ${title}, pass front_cover_of: ${id}.`
      : `"links" takes notes, not parts. To file this ${args.kind} on ${title}, link a decision on its shelf (open ${id} lists them).`);
  }
  let place: Place = {
    ...(links === undefined ? {} : { links }),
    ...(covers.length === 0 ? {} : { frontCoverOf: covers }),
    ...(args.whole_project === true ? { wholeProject: true as const } : {}),
  };
  let placed = "where you named";
  let emptyShelf: string | undefined;
  const shelf = handedNoteKind(args.kind)?.note.shelf;
  if (shelf !== undefined) {
    place = { links: [...args.links] };
    placed = `on the shelf of its ${shelf} ${String((fields as Record<string, unknown> | undefined)?.[shelf])}`;
  } else if (args.whole_project === true) {
    placed = "as a whole-project decision, on no shelf";
  } else if (decision ? covers.length === 0 : links === undefined) {
    const holding = heldCapabilities(await context.claims(), context.session);
    if (holding.length > 1) {
      const titled = await Promise.all(holding.map(async (id) => `${quoted(((await context.library.get(id))?.fields as { title?: string } | undefined)?.title ?? id)} (${id})`));
      const which = decision ? "give front_cover_of with the one this decision belongs to, or whole_project when it is about the whole project" : "give links with a decision on the shelf of the one it belongs to";
      throw new VerbRefusal(`You hold ${holding.length} parts, ${titled.slice(0, -1).join(", ")} and ${titled.at(-1)}, and named none: ${which}.`);
    }
    const held = holding[0];
    if (held === undefined && decision) throw new VerbRefusal("A new decision names where it belongs: give front_cover_of with each story or capability it governs, or whole_project when it is about the whole project (ADR-0631).");
    if (held === undefined) placed = "with no place: you hold no claim, so name its links to file it";
    else if (decision) {
      place = { ...place, frontCoverOf: [held] };
      placed = `as a front cover of ${held}, the capability you hold`;
    } else {
      const shelf = await context.library.frontCovers(held);
      const cover = (await lastOpened(context, shelf)) ?? shelf[0];
      if (cover === undefined) {
        emptyShelf = held;
        placed = `with no place: the shelf of ${held}, the capability you hold, is empty. Record its founding decision with write_note (kind decision), then link artifacts inside it`;
      } else {
        place = { links: [cover.id] };
        placed = `inside ${quoted(cover.fields.title)} (${cover.id}), on the shelf of the capability you hold`;
      }
    }
  }
  const note = await write(context.library, args, fields, place, context.writer!);
  const besides = await Promise.all((place.frontCoverOf ?? []).map((shelf) => partsBeside(context.library, shelf, "edit_plan")));
  const beside = besides.filter((one) => one !== undefined).join("\n") || undefined;
  return { text: `Wrote a ${args.kind} (${note.id}) ${placed}.${beside === undefined ? "" : `\n${beside}`}`, data: { id: note.id, ...(emptyShelf === undefined ? {} : { shelf: "empty" }) } };
}

function write(library: NotesLibrary, args: NoteArgs, fields: NoteArgs["fields"] | undefined, place: Place, writer: WriteOptions): Promise<Note> {
  switch (args.kind) {
    case "decision":
      return library.recordDecision({ status: "accepted", title: args.title!, text: args.text!, ...place, ...(Object.keys(args.justifications ?? {}).length === 0 ? {} : { justifications: args.justifications as Record<string, string> }) }, writer);
    case "definition":
      return library.defineTerm({ term: args.term!, meaning: args.meaning!, ...(place.links === undefined ? {} : { links: place.links }) }, writer);
    default:
      return library.writeKnowledge(args.kind as KnowledgeKind, { ...fields, ...place } as never, writer);
  }
}

export async function partsBeside(library: Pick<NotesLibrary, "projectTree">, id: string, correct: string): Promise<string | undefined> {
  const tree = await library.projectTree();
  const story = tree.stories.find((node) => node.id === id);
  const capabilities = tree.stories.flatMap((node) => node.capabilities);
  const part = story ?? capabilities.find((node) => node.id === id);
  if (part === undefined) return undefined;
  const quote = (node: { id: string; title: string; description?: string }, contracts: readonly ContractNode[], how = "") => {
    const description = node.description?.trim() ? node.description.trim() : "no description written";
    const titles = contracts.length === 0 ? "no contracts" : `contracts ${contracts.map((contract) => quoted(contract.title)).join(", ")}`;
    return `${quoted(node.title)} (${node.id})${how}: ${description}${/[.!?]$/.test(description) ? "" : "."} It has ${titles}.`;
  };
  const out = [`It is filed on ${quote(part, "contracts" in part ? part.contracts : [])}`];
  if (story === undefined) {
    const capability = part as CapabilityNode;
    const near = capabilities.flatMap((node) => {
      if (node.id === id) return [];
      const on = capability.dependsOn.includes(node.id);
      const from = node.dependsOn.includes(id);
      if (!on && !from) return [];
      return [quote(node, node.contracts, on ? ", which it depends on" : ", which depends on it")];
    });
    if (near.length > 0) out.push("One link from it on the map:", ...near.map((line) => `- ${line}`));
  }
  out.push(`If this decision overtook any of these descriptions or contracts, correct it with ${correct}.`);
  return out.join("\n");
}

async function lastOpened(context: NoteToolContext, shelf: readonly SchemaRecord<"decision">[]): Promise<SchemaRecord<"decision"> | undefined> {
  const opened = (await context.notesRead()).filter((read) => read.read === "whole").map((read) => read.note);
  for (const note of opened.reverse()) {
    const cover = shelf.find((candidate) => candidate.id === note);
    if (cover !== undefined) return cover;
  }
  return undefined;
}

async function howFound(context: NoteToolContext, id: string): Promise<Found> {
  return (await context.notesRead()).filter((read) => read.note === id && read.read === "peek").at(-1)?.found ?? "id";
}

function quoted(title: string): string {
  return `"${title}"`;
}

function spineOf(note: Linking): string {
  return note.type === "definition" ? note.fields.term : note.fields.title;
}

function firstLineOf(note: Linking): string {
  const text = note.type === "decision" ? note.fields.text : note.type === "definition" ? note.fields.meaning : note.type === "arc" ? note.fields.intent : note.type === "increment" ? note.fields.objective : note.type === "question" ? note.fields.statement : note.fields.description ?? "";
  const line = text.split(/\r?\n/, 1)[0] ?? "";
  return line.length > 120 ? `${line.slice(0, 117)}...` : line;
}

function wholeOf(note: Note): string {
  switch (note.type) {
    case "decision":
      return `Decision ${quoted(note.fields.title)} (${note.id}):\n${note.fields.text}`;
    case "definition":
      return `Definition of ${quoted(note.fields.term)} (${note.id}):\n${note.fields.meaning}`;
    default: {
      const { title, description, ...rest } = note.fields as Record<string, unknown>;
      const fields = Object.entries(rest).flatMap(([name, value]) => (typeof value === "string" ? [`${name}: ${value}`] : []));
      return [`${artifactName(note.type)} ${quoted(String(title))} (${note.id}):`, String(description), ...fields].join("\n");
    }
  }
}

function spineText(note: Linking): string {
  const first = firstLineOf(note);
  const state = stateOf(note);
  return `${quoted(spineOf(note))} (${note.id}${state === undefined ? "" : `, ${state}`})${first === "" ? "" : `: ${first}`}`;
}

function spineLine(note: Linking): string {
  return `- ${spineText(note)}`;
}

function spineData(note: Linking): { id: string; kind: string; spine: string; firstLine: string; state?: string } {
  return { id: note.id, kind: note.type, spine: spineOf(note), firstLine: firstLineOf(note), ...(stateOf(note) === undefined ? {} : { state: stateOf(note)! }) };
}

export function labelOf(fields: Readonly<Record<string, unknown>>): string {
  const title = typeof fields.title === "string" ? fields.title : typeof fields.term === "string" ? fields.term : typeof fields.text === "string" ? fields.text : "";
  const line = title.split(/\r?\n/, 1)[0] ?? "";
  return line.length > 100 ? `${line.slice(0, 99)}…` : line;
}

export function recordLines(record: SchemaRecord): string {
  const fields = Object.entries(record.fields).filter(([key]) => key !== "pending").map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value, null, 2)}`);
  const dormant = record.dormant === true ? `  dormant: its ${isPluginKind(record.type) ? "plugin is not mounted" : "story is not connected"} on this computer` : "";
  return [`${record.id}  [${record.type}]  schema ${record.version}${dormant}`, `Created: ${record.createdAt}`, `Updated: ${record.updatedAt}`, "", ...fields].join("\n");
}

export interface PhraseHit {
  readonly record: SchemaRecord<PhraseKind>;
  readonly title: string;
  readonly fields: readonly string[];
}

export async function everyHolding(library: Pick<Knowledge, "findPhrase">, phrase: string, options: { kinds?: readonly PhraseKind[]; fields?: readonly string[] } = {}): Promise<PhraseHit[]> {
  const hits: PhraseHit[] = [];
  let after: string | undefined;
  do {
    const page = await library.findPhrase(phrase, { ...options, limit: 100, ...(after === undefined ? {} : { after }) });
    for (const record of page.records) {
      const fields = Object.entries(record.fields)
        .filter(([key, value]) => (options.fields === undefined || options.fields.includes(key)) && typeof value === "string" && value.includes(phrase))
        .map(([key]) => key)
        .sort();
      hits.push({ record, title: labelOf(record.fields), fields });
    }
    after = page.next;
  } while (after !== undefined);
  return hits;
}

export function holdingLines(phrase: string, hits: readonly PhraseHit[]): string {
  if (hits.length === 0) return `No record holds ${JSON.stringify(phrase)} exactly.`;
  const heading = `${hits.length} ${hits.length === 1 ? "record holds" : "records hold"} ${JSON.stringify(phrase)} exactly:`;
  return [heading, ...hits.map(({ record, title, fields }) => `  ${record.id}  [${record.type}]  ${title}  (${fields.join(", ")})`)].join("\n");
}
