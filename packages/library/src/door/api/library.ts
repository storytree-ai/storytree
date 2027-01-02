import { healthPruneMethods, healthRunMethods, type HealthPruneMethods, type HealthReactionsStep, type PlanPendingStep, type AnnotatedTree, type ChangedOnMain, type HealthRunMethods, type HealthWorkItem, type NamedOnMain, type PluginOnMain } from "../../map/index.js";
import { connect as connectServer, InheritedRecords, mediaMethods, pluginRecordMethods, SCHEMA_VERSIONS, type MediaMethods, type OpenOptions, type OwnDatabaseOptions, type PluginRecordMethods, type Project, type ProjectSnapshot, type SnapshotPage, type Reached, type Storytree as Server, type ConnectOptions } from "../../project/index.js";
import type { Pool } from "pg";
import { type Changes, type ChangesFilter, changesSince, couldBeId, DataQuestions, linkingIn, linkingInAll, naming, type Naming, type RecordStore, type RecordType, type SchemaRecord, type SchemaRecords, stepsNamed, type StoryStep, type WriteOptions } from "../../records/index.js";

import { functionDescriptionMethods, type FunctionDescriptionMethods } from "../../knowledge/search/function-descriptions.js";
import { flightOn, fyiMethods, overtakingMethods, type OvertakingMethods, type FyiNote, type SurveyOptions, type WorkInFlight, type WorkSurvey } from "../../work/index.js";
import { arcMessages as readArcMessages, type ArcMessage } from "../../work/in-flight/arc-messages.js";

export interface RetireGuardStep extends StoryStep {
  readonly step: "retire guard";
  guard(records: SchemaRecords, work: Project["work"], id: string, retire: () => Promise<void>): Promise<void>;
}

export interface Storytree {
  openProject(name: string, options?: OpenOptions): Promise<Library>;
  listProjects(): Promise<string[]>;
  projectIdentities(): Promise<Record<string, string>>;
  snapshot(name: string): Promise<ProjectSnapshot>;
  snapshotPages(name: string, options?: { readonly pageSize?: number }): AsyncIterable<SnapshotPage>;
  restore(name: string, snapshot: ProjectSnapshot): Promise<void>;
  dropProject(name: string): Promise<void>;
  ownDatabase(name: string, options?: OwnDatabaseOptions): Promise<Pool>;
  close(): Promise<void>;
}

const FROM_RECORDS = ["get", "history", "revert", "revertWrites", "writtenBy"] as const satisfies readonly (keyof Project["records"])[];
const FOR_WORK = ["create", "edit", "get", "getNote", "list", "select", "history", "retire", "inOneWrite", "check", "hasRead"] as const satisfies readonly (keyof RecordStore)[];
const FROM_WORK = [
  "addStory", "editStory", "mapStories", "importPluginPlan", "addCapability", "editCapability", "setProposed", "addContract", "editContract", "addEdge", "editEdge", "dependsOn", "moveDependsOnToEdges", "anchor", "setAnchor", "prCutover", "setPrCutover",
] as const satisfies readonly (keyof Project["work"])[];
const FROM_FLIGHT = [
  "addIncrement", "advanceIncrement", "returnIncrement", "closeIncrement", "correctIncrementClosure", "moveIncrement", "editIncrement", "pendChange", "pendChanges", "pendNew", "stalePending", "applyPending", "dropPending", "trimPending", "settleClosedPending", "openListing",
  "createArc", "editArc", "arcsFor", "parkArc", "unparkArc", "arcView", "arcViews", "boardArcs", "closedArcs",
  "addWait", "removeWait", "waitHolds", "addWaitFor", "removeWaitFor", "waitsFor", "holds", "tellUntold", "investigateFlake",
  "raiseQuestion", "settleQuestion", "questions", "heldOnQuestion", "checkQuestion", "renewQuestion", "editQuestion", "linkNamedEvidence", "moveQuestion", "lapsedQuestions",
  "predictQuestion", "questionPrediction", "scoreQuestion", "prepQuestion", "questionDeviation", "retireQuestionByRule", "questionsRetiredByRule",
] as const satisfies readonly (keyof WorkInFlight)[];
const FROM_HEALTH = ["reportHealth", "recordVerified", "recordVerifiedAll", "recordObserved", "recordUnclaimed", "markVerifiedPending", "health", "healthHistory"] as const satisfies readonly (keyof Project["health"])[];
const FROM_KNOWLEDGE = [
  "recordDecision", "setDecisionNumberFloor", "embedTexts",
  "writeKnowledge", "defineTerm", "editNote", "search", "searchEach", "rank", "rankAll", "findPhrase",
  "relatedNotes", "related", "relatedEach", "definitions", "frontCovers", "decision", "decisions", "composeStatement", "moveNarrowsToClauses", "supersessionPairs", "decisionLinkBacklog", "decisionLinkChanges", "archivedLinks", "pruneLink", "restoreLink", "refile",
] as const satisfies readonly (keyof Project["knowledge"])[];
const FROM_LINEAGE = ["factory", "markFactory", "recordFactory"] as const satisfies readonly (keyof Project["lineage"])[];
const FROM_DATA = ["counts", "latestChanges", "findByTitle", "decisionNumbered"] as const satisfies readonly (keyof DataQuestions)[];

export interface Library
  extends Pick<Project["records"], (typeof FROM_RECORDS)[number]>,
    Pick<Project["work"], (typeof FROM_WORK)[number]>,
    Pick<WorkInFlight, (typeof FROM_FLIGHT)[number]>,
    Pick<Project["health"], (typeof FROM_HEALTH)[number]>,
    Pick<Project["knowledge"], (typeof FROM_KNOWLEDGE)[number]>,
    Pick<Project["lineage"], (typeof FROM_LINEAGE)[number]>,
    Pick<DataQuestions, (typeof FROM_DATA)[number]>,
    PluginRecordMethods,
    MediaMethods,
    HealthRunMethods,
    HealthPruneMethods,
    FunctionDescriptionMethods,
    OvertakingMethods {
  readonly name: string;
  readonly identity: string;
  list<K extends RecordType>(kind: K): Promise<SchemaRecord<K>[]>;
  inherited(): Promise<SchemaRecord[]>;
  naming(id: string): Promise<SchemaRecord[]>;
  linkingIn(id: string): Promise<SchemaRecord[]>;
  linkingInAll(ids: readonly string[]): Promise<ReadonlyMap<string, SchemaRecord[]>>;
  arcMessages(id: string): Promise<ArcMessage[]>;
  factoryLibrary(): Library | undefined;
  reach(name: string): Promise<Library>;
  reachAll(): Promise<Reached<Library>[]>;
  workSurvey(at?: Date, options?: Omit<SurveyOptions, "empty">): Promise<WorkSurvey>;
  projectTree(options?: { readonly pendingOf?: string | undefined }): Promise<AnnotatedTree>;
  healthWorklist(options?: { readonly changed?: ReadonlyMap<string, ChangedOnMain>; readonly named?: NamedOnMain; readonly plugins?: ReadonlyMap<string, PluginOnMain> }): Promise<HealthWorkItem[]>;
  retireQuestion(id: string, reason: string, options?: WriteOptions): Promise<string[] | null>;
  retire(id: string, reason: string, options?: WriteOptions): Promise<void>;
  inOneWrite<T>(work: () => Promise<T>, options?: { readonly signal?: AbortSignal }): Promise<T>;
  changesSince(cursor: number, filter?: ChangesFilter): Promise<Changes>;
  recordFyi(fyi: FyiNote, options?: WriteOptions): Promise<SchemaRecord<"fyi">>;
  unheardFyis(): Promise<SchemaRecord<"fyi">[]>;
  fyisWith(question: string): Promise<SchemaRecord<"fyi">[]>;
  offeredFyis(): Promise<SchemaRecord<"fyi">[]>;
  heldBackFyis(since?: string): Promise<SchemaRecord<"fyi">[]>;
  nameFyiReason(id: string, reason: string, options?: WriteOptions): Promise<SchemaRecord<"fyi">>;
  unplacedFyis(): Promise<SchemaRecord<"fyi">[]>;
  fyisTouching(increment: string): Promise<SchemaRecord<"fyi">[]>;
  markFyisHeard(ids: readonly string[], options?: WriteOptions): Promise<string[]>;
  markFyisUnheard(ids: readonly string[], options?: WriteOptions): Promise<string[]>;
  placeFyis(ids: readonly string[], arc: string, options?: WriteOptions): Promise<string[]>;
  close(): Promise<void>;
}

const FROM_SERVER = ["close", "dropProject", "listProjects", "ownDatabase", "projectIdentities", "restore", "snapshot", "snapshotPages"] as const satisfies readonly (keyof Server)[];

export async function connect(options: ConnectOptions): Promise<Storytree> {
  const server = await connectServer(options);
  return { ...take(server, FROM_SERVER), openProject: async (name, opened) => libraryOf(await server.openProject(name, opened)) };
}

async function emptyArcs(pool: Project["pool"], arcs: readonly string[]): Promise<ReadonlySet<string>> {
  const { rows } = await pool.query<{ id: string }>(
    "SELECT a.id FROM unnest($1::text[]) AS a(id) WHERE NOT EXISTS (SELECT 1 FROM record WHERE type = 'increment' AND fields->>'arc' = a.id)",
    [arcs],
  );
  return new Set(rows.map(({ id }) => id));
}

const openProjects = new WeakMap<Library, Project>();
const stores = new WeakMap<Project, RecordStore>();

function projectOf(library: Library): Project {
  const project = openProjects.get(library);
  if (project === undefined) throw new TypeError("recordsOf and planOf take an open library, as connect() gives it");
  return project;
}

export function recordsOf(library: Library): RecordStore {
  const project = projectOf(library);
  let store = stores.get(project);
  if (store === undefined) {
    const { records } = project;
    stores.set(project, (store = { ...take(records, FOR_WORK), current: records.current, project: records.project }));
  }
  return store;
}

export function planOf(library: Library): Project["work"] {
  return projectOf(library).work;
}

function libraryOf(project: Project): Library {
  const flight = flightOn(project.records, project.work);
  let factory: Library | undefined;
  const reached = new Map<Project, Library>();
  const beside = (opened: Project): Library => {
    const view = { ...libraryOf(opened), close: async () => undefined };
    openProjects.set(view, opened);
    return view;
  };
  const other = (opened: Project): Library => {
    if (opened === project) return library;
    let found = reached.get(opened);
    if (found === undefined) reached.set(opened, (found = beside(opened)));
    return found;
  };
  const library: Library = {
    name: project.name,
    identity: project.identity,
    ...take(project.records, FROM_RECORDS),
    ...take(project.work, FROM_WORK),
    ...take(flight, FROM_FLIGHT),
    ...take(project.health, FROM_HEALTH),
    ...take(project.knowledge, FROM_KNOWLEDGE),
    ...take(project.lineage, FROM_LINEAGE),
    ...take(new DataQuestions(project.pool), FROM_DATA),
    list<K extends RecordType>(kind: K): Promise<SchemaRecord<K>[]> {
      return project.records.list(kind);
    },
    naming: (id) => naming(project.records, Object.keys(SCHEMA_VERSIONS) as RecordType[], id),
    linkingIn: (id) => linkingIn(rawNaming(project), Object.keys(SCHEMA_VERSIONS) as RecordType[], id, project.name),
    linkingInAll: (ids) => linkingInAll(rawNaming(project), Object.keys(SCHEMA_VERSIONS) as RecordType[], ids, project.name),
    arcMessages: (id) => readArcMessages(project, id),
    inherited: async () => (project.records instanceof InheritedRecords ? project.records.inherited() : []),
    factoryLibrary: () => (project.factory === undefined ? undefined : (factory ??= beside(project.factory))),
    reach: async (name) => other(await project.reach(name)),
    reachAll: async () => (await project.reachAll()).map((each) => (each.opened === undefined ? each : { project: each.project, opened: other(each.opened) })),
    workSurvey: (at, options) => flight.workSurvey(at, { ...options, empty: (arcs) => emptyArcs(project.pool, arcs) }),
    async projectTree(options) {
      const parked = await stepsNamed<HealthReactionsStep>("health reactions")[0]?.on(project.records, project.work).parked();
      if (options?.pendingOf === undefined || !couldBeId(options.pendingOf)) return project.health.annotate(undefined, parked);
      const tree = await project.work.projectTree();
      const pending = stepsNamed<PlanPendingStep>("plan pending")[0];
      return project.health.annotate((await pending?.over(project.records, options.pendingOf, tree)) ?? tree, parked);
    },
    healthWorklist: (options) => project.health.worklist({ ...(options?.changed === undefined ? {} : { changed: options.changed }), ...(options?.named === undefined ? {} : { named: options.named }), ...(options?.plugins === undefined ? {} : { plugins: options.plugins }) }),
    ...pluginRecordMethods(project),
    inOneWrite: (work, options) => project.transactions.inOneWrite(work, options?.signal),
    async retireQuestion(id, reason, options) {
      if (!couldBeId(id)) return null;
      return flight.retireQuestion(id, reason, options);
    },
    async retire(id, reason, options) {
      if (!couldBeId(id)) return;
      const retire = () => project.work.retire(id, reason, options);
      const guard = stepsNamed<RetireGuardStep>("retire guard")[0];
      await (guard === undefined ? retire() : guard.guard(project.records, project.work, id, retire));
    },
    changesSince: (cursor, filter) => changesSince(project.records, cursor, filter),
    ...fyiMethods(project.records),
    ...mediaMethods(project),
    ...healthRunMethods(project.pool),
    ...healthPruneMethods(project.pool),
    ...functionDescriptionMethods(project.pool),
    ...overtakingMethods(project.pool),
    close: () => project.close(),
  };
  openProjects.set(library, project);
  return library;
}

function rawNaming(project: Project): Naming {
  return {
    async list(kinds, { names }) {
      const rawKinds: string[] = (kinds as readonly string[]).filter((kind) => kind === "feedback" || kind === "voice.note");
      const schemaKinds = kinds.filter((kind) => !rawKinds.includes(kind));
      const [known, raw] = await Promise.all([
        schemaKinds.length === 0 ? [] : project.records.list(schemaKinds, { names }),
        rawKinds.length === 0 ? [] : project.transactions.list(rawKinds, { names }),
      ]);
      const found = new Map<string, SchemaRecord>();
      for (const record of raw) found.set(record.id, project.records.current(record));
      for (const record of known) found.set(record.id, record);
      if (project.factory !== undefined && rawKinds.includes("voice.note")) {
        for (const record of await project.factory.transactions.list("voice.note")) {
          const elsewhere = record.fields["elsewhere"];
          if (typeof elsewhere === "object" && elsewhere !== null && !Array.isArray(elsewhere) && [names].flat().some((name) => (elsewhere as Record<string, unknown>)[name] === project.name)) {
            found.set(record.id, project.factory.records.current(record));
          }
        }
      }
      return [...found.values()].sort((one, other) => one.id.localeCompare(other.id));
    },
  };
}

function take<Part extends object, Name extends keyof Part>(part: Part, names: readonly Name[]): Pick<Part, Name> {
  return Object.fromEntries(names.map((name) => [name, (part[name] as (...args: never[]) => unknown).bind(part)])) as Pick<Part, Name>;
}
