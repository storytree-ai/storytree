import type { FieldsOf, RecordType, SchemaRecord, WriteOptions } from "../../records/index.js";
import { foldFyis } from "./fyi-inbox.js";
import { beingDone, type Holds } from "../routing.js";
import { verb, VerbRefusal, type VerbContext, type VerbFamily } from "../../verbs/verb.js";
import { idList } from "../../knowledge/decisions/adr.js";
import { librariesNamed, PROJECTS_INPUT, unopenedSaid, type Reach } from "../../knowledge/notes/elsewhere.js";

interface FyiLibrary {
  readonly name: string;
  reach(project: string): Promise<FyiLibrary>;
  reachAll(): Promise<readonly Reach<FyiLibrary>[]>;
  recordFyi(fyi: Omit<FieldsOf<"fyi">, "at" | "heardAt" | "arc"> & { readonly at?: string | undefined; readonly arc?: string | undefined }, options?: WriteOptions): Promise<SchemaRecord<"fyi">>;
  offeredFyis(): Promise<SchemaRecord<"fyi">[]>;
  unplacedFyis(): Promise<SchemaRecord<"fyi">[]>;
  fyisTouching(increment: string): Promise<SchemaRecord<"fyi">[]>;
  markFyisHeard(ids: readonly string[], options?: WriteOptions): Promise<string[]>;
  markFyisUnheard(ids: readonly string[], options?: WriteOptions): Promise<string[]>;
  placeFyis(ids: readonly string[], arc: string, options?: WriteOptions): Promise<string[]>;
  get(id: string): Promise<SchemaRecord | null>;
  list<K extends RecordType>(kind: K): Promise<SchemaRecord<K>[]>;
  holds(): Promise<Holds>;
}

type FyiContext = VerbContext<FyiLibrary>;

const NO_TOOL = { absent: "FYIs are recorded and marked heard from the command line; what reads them to the owner calls the library itself" } as const;

const RED = ["Red: ", "Still red after a fix: "];

async function liveRouting(library: FyiLibrary, fyis: readonly SchemaRecord<"fyi">[]): Promise<SchemaRecord<"fyi">[]> {
  if (!fyis.some(({ fields }) => RED.some((prefix) => fields.title.startsWith(prefix)))) return [...fyis];
  const [open, holds] = await Promise.all([library.list("increment").then((all) => all.filter(({ fields }) => fields.status !== "closed")), library.holds()]);
  return Promise.all(fyis.map(async (fyi) => {
    if (!RED.some((prefix) => fyi.fields.title.startsWith(prefix))) return fyi;
    const contract = await library.get(fyi.fields.about);
    if (contract?.type !== "contract") return fyi;
    const what = fyi.fields.what.replace(/Being done: [^\n]*$/, beingDone(open, contract.id, contract.fields.capability, holds));
    return { ...fyi, fields: { ...fyi.fields, what } };
  }));
}

export function fyiLine({ id, fields }: SchemaRecord<"fyi">, placement: boolean, folds: readonly SchemaRecord<"fyi">[] = []): string {
  const placed = (!placement ? "" : fields.arc === undefined ? ", unplaced" : `, on ${fields.arc}`) + (folds.length === 0 ? "" : `, folds ${folds.map((fold) => fold.id).join(", ")}`) + (fields.answers === undefined ? "" : `, answers ${fields.answers}`);
  return `  ${fields.at.slice(0, 16).replace("T", " ")}  ${id}  ${fields.title}\n      ${fields.what.split(/\r?\n/, 1)[0]} (about ${fields.about}, by ${fields.by}${placed})`;
}

const create = verb({
  baseSet: "process_811f4df227bc · Sweeping voice notes",
  command: {
    family: "fyi",
    name: "new",
    summary: "record something the owner should know: what happened, when, and what it is about",
    usage: "fyi new --title <t> --what <text|@file> --about <id|path|PR> [--at <ISO time>] [--by <writer>] [--replaces a,b] [--answers <note>] [--arc <arc>]",
  },
  tool: NO_TOOL,
  inputs: {
    title: { kind: "text", describe: "a short title in plain words" },
    what: { kind: "text", describe: "what happened" },
    about: { kind: "text", describe: "what it is about: a record's id, a file path or a pull request; when it is about a question, name the question's id" },
    at: { kind: "text", optional: true, describe: "when it happened, an ISO 8601 time; now when left out" },
    by: { kind: "text", optional: true, describe: "who noticed it; the caller when left out" },
    replaces: { kind: "text", optional: true, describe: "the earlier messages (FYIs, questions, voice or feedback notes) it replaces, comma-separated" },
    answers: { kind: "text", optional: true, describe: "the voice or feedback note it answers" },
    arc: { kind: "text", optional: true, describe: "the arc to place it on, also where the write lands; refused when its about places it on another arc" },
  },
  writes: true,
  async act({ title, what, about, at, by, replaces, answers, arc }, context: FyiContext) {
    const links = idList(replaces, "replaces") ?? [];
    let fyi: SchemaRecord<"fyi">;
    try {
      fyi = await context.library.recordFyi({ title, what, about, by: by ?? context.writer?.actor ?? `session:${context.session}`, ...(at === undefined ? {} : { at }), ...(links.length === 0 ? {} : { replaces: links }), ...(answers === undefined ? {} : { answers }), ...(arc === undefined ? {} : { arc }) }, context.writer);
    } catch (error) {
      throw error instanceof RangeError ? new VerbRefusal(error.message) : error;
    }
    const placed = fyi.fields.arc === undefined ? "unplaced, left for the sweep (fyi unplaced)" : `placed on ${fyi.fields.arc}`;
    return { text: `Recorded FYI ${fyi.id}: ${fyi.fields.title} (${placed})`, next: [{ command: "fyi list", why: "the FYIs the owner has not heard yet" }] };
  },
});

async function listed(library: FyiLibrary, increment: string | undefined): Promise<string> {
  if (increment !== undefined) {
    const touching = await library.fyisTouching(increment);
    if (touching.length === 0) return `No FYIs about what ${increment} touches.`;
    return [`FYIs about what ${increment} touches, newest first (${touching.length}):`, ...touching.map((fyi) => fyiLine(fyi, true))].join("\n");
  }
  const folded = foldFyis(await library.offeredFyis());
  const unheard = await liveRouting(library, folded.map(({ fyi }) => fyi));
  if (unheard.length === 0) return "No FYIs waiting to be heard.";
  return [`FYIs waiting to be heard, oldest first (${unheard.length}):`, ...unheard.map((fyi, at) => fyiLine(fyi, false, folded[at]!.folds))].join("\n");
}

async function inEachNamed(library: FyiLibrary, projects: readonly string[] = [], body: (library: FyiLibrary) => Promise<string>): Promise<string> {
  const sections: string[] = [];
  for (const reached of await librariesNamed(library, projects)) {
    if (reached.opened === undefined) {
      sections.push(unopenedSaid(reached.project, reached.unopened));
      continue;
    }
    const text = await body(reached.opened);
    sections.push(projects.length === 0 ? text : `project ${reached.project}:\n${text}`);
  }
  return sections.join("\n\n");
}

const list = verb({
  baseSet: "process_19b0741af17c · Open questions",
  command: { family: "fyi", name: "list", summary: "the FYIs the owner has not heard yet, oldest first, or with --increment the FYIs about what that increment touches", usage: "fyi list [--increment <id>] [--project <project|all>]" },
  tool: NO_TOOL,
  inputs: {
    increment: { kind: "text", optional: true, describe: "an increment's id: list, newest first, the FYIs about its capabilities and their contracts, wherever each is placed" },
    project: PROJECTS_INPUT,
  },
  async act({ increment, project }, context: FyiContext) {
    return { text: await inEachNamed(context.library, project, (library) => listed(library, increment)) };
  },
});

async function listedUnplaced(library: FyiLibrary): Promise<string> {
  const fyis = await library.unplacedFyis();
  if (fyis.length === 0) return "No FYIs are unplaced.";
  return [`Unplaced FYIs, newest first (${fyis.length}):`, ...fyis.map((fyi) => fyiLine(fyi, false))].join("\n");
}

const unplaced = verb({
  command: { family: "fyi", name: "unplaced", summary: "the FYIs placed on no arc, heard or not, newest first, for the sweep that places them", usage: "fyi unplaced [--project <project|all>]" },
  tool: NO_TOOL,
  inputs: { project: PROJECTS_INPUT },
  async act({ project }, context: FyiContext) {
    return { text: await inEachNamed(context.library, project, listedUnplaced) };
  },
});

const read = verb({
  command: { family: "fyi", name: "read", summary: "one FYI whole, a red one with what is being done about it as it reads now", usage: "fyi read <id>" },
  tool: NO_TOOL,
  inputs: { id: { kind: "text", word: 0, describe: "the FYI's id" } },
  async act({ id }, context: FyiContext) {
    const found = await context.library.get(id);
    if (found?.type !== "fyi") throw new VerbRefusal(`${JSON.stringify(id)} is not an FYI`);
    const [{ fields }] = await liveRouting(context.library, [found]) as [SchemaRecord<"fyi">];
    const [fyis, questions] = await Promise.all([context.library.list("fyi"), context.library.list("question")]);
    const replacedBy = [...fyis, ...questions].filter(({ fields: one }) => one.replaces?.includes(found.id)).map(({ id: one }) => one);
    const links = [
      ...(fields.replaces === undefined || fields.replaces.length === 0 ? [] : [`Replaces: ${fields.replaces.join(", ")}`]),
      ...(fields.answers === undefined ? [] : [`Answers: ${fields.answers}`]),
      ...(replacedBy.length === 0 ? [] : [`Replaced by: ${replacedBy.join(", ")}`]),
    ];
    return { text: [fields.title, `at ${fields.at}, about ${fields.about}, by ${fields.by}`, "", fields.what, ...(links.length === 0 ? [] : ["", ...links])].join("\n") };
  },
});

const heard = verb({
  baseSet: "process_19b0741af17c · Open questions",
  command: { family: "fyi", name: "heard", summary: "mark FYIs heard, so they are not offered again", usage: "fyi heard <id> [<id> …]" },
  tool: NO_TOOL,
  inputs: { ids: { kind: "text", word: 0, many: true, describe: "the FYIs' ids" } },
  writes: true,
  async act({ ids }, context: FyiContext) {
    if (ids.length === 0) throw new VerbRefusal("this needs the id of at least one FYI", { misuse: true });
    let marked: string[];
    try {
      marked = await context.library.markFyisHeard(ids, context.writer);
    } catch (error) {
      throw new VerbRefusal((error as Error).message);
    }
    return { text: marked.length === 0 ? "Each was already heard; nothing changed." : `Marked heard: ${marked.join(", ")}` };
  },
});

const unheard = verb({
  command: { family: "fyi", name: "unheard", summary: "mark FYIs not heard, so they are offered again", usage: "fyi unheard <id> [<id> …]" },
  tool: NO_TOOL,
  inputs: { ids: { kind: "text", word: 0, many: true, describe: "the FYIs' ids" } },
  writes: true,
  async act({ ids }, context: FyiContext) {
    if (ids.length === 0) throw new VerbRefusal("this needs the id of at least one FYI", { misuse: true });
    let cleared: string[];
    try {
      cleared = await context.library.markFyisUnheard(ids, context.writer);
    } catch (error) {
      throw new VerbRefusal((error as Error).message);
    }
    return { text: cleared.length === 0 ? "None was heard; nothing changed." : `Marked not heard: ${cleared.join(", ")}` };
  },
});

const place = verb({
  command: { family: "fyi", name: "place", summary: "put FYIs on the arc they belong to, so its messages show them and the sweep no longer lists them", usage: "fyi place <id> [<id> …] --arc <arc>" },
  tool: NO_TOOL,
  inputs: {
    ids: { kind: "text", word: 0, many: true, describe: "the FYIs' ids" },
    arc: { kind: "text", describe: "the arc to place them on, which is also where the write lands" },
  },
  writes: true,
  async act({ ids, arc }, context: FyiContext) {
    if (ids.length === 0) throw new VerbRefusal("this needs the id of at least one FYI", { misuse: true });
    let placed: string[];
    try {
      placed = await context.library.placeFyis(ids, arc, context.writer);
    } catch (error) {
      throw new VerbRefusal((error as Error).message);
    }
    return { text: placed.length === 0 ? `Each was already on ${arc}; nothing changed.` : `Placed on ${arc}: ${placed.join(", ")}` };
  },
});

export const FYI_FAMILY: VerbFamily<FyiContext> = {
  name: "fyi",
  summary: "what the owner should know after the fact: new, list, unplaced, read, heard, unheard, place",
  order: 3.5,
  verbs: [create, list, unplaced, read, heard, unheard, place],
};
