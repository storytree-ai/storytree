import path from "node:path";

import { lookAsApp, projectFolder, openActivityLog, pruneTranscripts, readingLines, sessionLines, start, storedContextReading, storedSessionWindow, TranscriptCache, type ActivityLog } from "@storytree/session-management";
import { machineNames } from "@storytree/session-management/machines";
import { idleAfterMs, importsOf, leaveAfterMs, machineOf, storytreeHome, standingDelegations, trunkedProjects } from "@storytree/project-and-caller";
import type { ChangesFilter, FactoryLink, Library, LineKind, PluginRecordKind, SchemaRecord, Storytree } from "@storytree/library";
import { pinRecords } from "@storytree/map/pins";
import { contractHealth } from "@storytree/contract-health";
import { workRecords } from "@storytree/work-records";

const POOL_ENDED = /Cannot use a pool after calling end on the pool/;

import type { PageReadsBridge } from "./bridge.js";

type Door = ReturnType<typeof workRecords<Library>>;
type Health = ReturnType<typeof contractHealth<Library>>;
export type AnnotatedTree = Awaited<ReturnType<Health["projectTree"]>>;
export type ArcView = Awaited<ReturnType<Door["arcViews"]>>[number];
export type BoardArcView = Awaited<ReturnType<Door["boardArcs"]>>[number];
export type DayWindow = Parameters<Door["closedArcs"]>[0];
export type Holds = Awaited<ReturnType<Door["holds"]>>;

type Answers<Bridge> = { [Method in keyof Bridge]-?: NonNullable<Bridge[Method]> extends (...args: infer Args) => infer Answer ? (...args: { [At in keyof Args]: unknown }) => Answer : never };

export interface PageReads extends Answers<PageReadsBridge> {
  listProjects(): Promise<string[]>;
  projectFolder(project: unknown): Promise<string | undefined>;
  projectLineage(project: unknown): Promise<FactoryLink>;
  projectBuildsItself(project: unknown): Promise<boolean>;
  projectImports(project: unknown): Promise<{ folder: string; repository?: string }[]>;
  pins(project: unknown): Promise<SchemaRecord<"pin">[]>;
  lookAround(): Promise<void>;
  close(): Promise<void>;
}

export interface PageReadsOptions {
  readonly storytree: Storytree;
  readonly transcriptCacheHome?: string;
  readonly home?: string;
  readonly kinds?: readonly PluginRecordKind[];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
function dayWindow(window: unknown): DayWindow {
  const { from, to } = (window ?? {}) as Partial<Record<"from" | "to", unknown>>;
  if (typeof from !== "string" || typeof to !== "string" || !DAY.test(from) || !DAY.test(to)) throw new Error("a window of days needs a from and a to, each YYYY-MM-DD");
  return { from, to };
}

interface Reading {
  storytree: Storytree;
  transcriptCacheHome: string | undefined;
  home: string | undefined;
  kinds: readonly PluginRecordKind[] | undefined;
  libraries: Map<string, Promise<Library>>;
  caches: Map<string, Promise<TranscriptCache>>;
  log: Promise<ActivityLog> | undefined;
  looking: Promise<void> | undefined;
}

async function known(r: Reading, name: unknown): Promise<string> {
  if (typeof name !== "string" || !(await r.storytree.listProjects()).includes(name)) {
    throw new Error(`there is no project called ${JSON.stringify(name)}`);
  }
  return name;
}

function libraryOf(r: Reading, name: string): Promise<Library> {
  let open = r.libraries.get(name);
  if (open === undefined) {
    open = r.kinds === undefined ? r.storytree.openProject(name) : r.storytree.openProject(name, { kinds: r.kinds });
    r.libraries.set(name, open);
    open.catch(() => r.libraries.delete(name));
  }
  return open;
}

async function read<T>(r: Reading, name: unknown, use: (library: Library) => T | Promise<T>): Promise<T> {
  const project = await known(r, name);
  const open = libraryOf(r, project);
  try {
    return await use(await open);
  } catch (error) {
    if (!(error instanceof Error && POOL_ENDED.test(error.message))) throw error;
    if (r.libraries.get(project) === open) r.libraries.delete(project);
    return use(await libraryOf(r, project));
  }
}

function transcriptsOf(r: Reading, name: string): Promise<TranscriptCache> {
  let cache = r.caches.get(name);
  if (cache === undefined) {
    const home = r.transcriptCacheHome;
    cache = home === undefined
      ? Promise.resolve(new TranscriptCache())
      : r.storytree.projectIdentities().then((identities) => new TranscriptCache(path.join(home, `${name}-${identities[name] ?? "unknown"}`)));
    r.caches.set(name, cache);
    cache.catch(() => r.caches.delete(name));
  }
  return cache;
}

function activityLogOf(r: Reading): Promise<ActivityLog> {
  if (r.log === undefined) {
    const opening = openActivityLog(r.storytree);
    r.log = opening;
    opening.catch(() => {
      if (r.log === opening) r.log = undefined;
    });
    opening.then((opened) => pruneTranscripts(opened)).catch(() => {});
  }
  return r.log;
}

function libraryReads(r: Reading): Pick<PageReads, "projectTree" | "changesSince" | "inherited" | "frontCovers" | "relatedNotes" | "standingDelegations" | "arcViews" | "boardArcs" | "closedArcs" | "holds" | "prCutover" | "pins" | "projectLineage"> {
  return {
    projectTree: (name) => read(r, name, (library) => contractHealth(library).projectTree()),
    changesSince: (name, cursor, filter) => read(r, name, (library) => library.changesSince(cursor as number, (filter ?? {}) as ChangesFilter)),
    inherited: (name) => read(r, name, (library) => library.inherited()),
    frontCovers: (name, nodeId) => read(r, name, (library) => library.frontCovers(nodeId as string)),
    relatedNotes: (name, noteId) => read(r, name, (library) => library.relatedNotes(noteId as string)),
    standingDelegations: (name) => read(r, name, standingDelegations),
    arcViews: (name) => read(r, name, (library) => workRecords(library).arcViews()),
    boardArcs: (name, closed) => read(r, name, (library) => workRecords(library).boardArcs(dayWindow(closed))),
    closedArcs: (name, window) => read(r, name, (library) => workRecords(library).closedArcs(dayWindow(window))),
    holds: (name) => read(r, name, (library) => workRecords(library).holds()),
    prCutover: (name) => read(r, name, (library) => library.prCutover()),
    pins: (name) => read(r, name, (library) => pinRecords(library)),
    projectLineage: (name) => read(r, name, (library) => library.factory()),
  };
}

function logReads(r: Reading): Pick<PageReads, "linesSince" | "linesStart" | "sessionLines" | "contextReadings" | "windowReading" | "projectFolder"> {
  return {
    linesSince: async (name, cursor, limit) => {
      const project = await known(r, name);
      const opened = await activityLogOf(r);
      if (limit === undefined) return opened.since(project, cursor as number);
      const lines = await opened.lines(project, { after: cursor as number, oldest: limit as number });
      return { lines, cursor: lines.at(-1)?.seq ?? cursor as number };
    },
    linesStart: async (name, kinds) => {
      const project = await known(r, name);
      return start(await activityLogOf(r), project, { kinds: kinds as LineKind[] });
    },
    sessionLines: async (name, sessions) => {
      const project = await known(r, name);
      return sessionLines((await activityLogOf(r)).reading(project), sessions as string[]);
    },
    contextReadings: async (name, sessions) => {
      const project = await known(r, name);
      if (!Array.isArray(sessions) || !sessions.every((one) => typeof one === "string")) throw new Error("sessions must be a list of session ids");
      const opened = await activityLogOf(r);
      const lines = await readingLines(opened, project, sessions);
      const cache = await transcriptsOf(r, project);
      return Promise.all(sessions.map((session: string) => storedContextReading(opened, project, lines, session, { cache })));
    },
    windowReading: async (name, session) => {
      const project = await known(r, name);
      if (typeof session !== "string") throw new Error("session must be a session id");
      const opened = await activityLogOf(r);
      const lines = await readingLines(opened, project, [session]);
      return storedSessionWindow(opened, project, lines, session, { cache: await transcriptsOf(r, project) });
    },
    projectFolder: async (name) => projectFolder(await activityLogOf(r), await known(r, name)),
  };
}

function lookAround(r: Reading): Promise<void> {
  r.looking ??= (async () => {
    try {
      const opened = await activityLogOf(r);
      for (const name of await r.storytree.listProjects()) await lookAsApp(opened, name).catch(() => []);
    } catch {
    } finally {
      r.looking = undefined;
    }
  })();
  return r.looking;
}

async function close(r: Reading): Promise<void> {
  const opened = [...r.libraries.values(), ...(r.log === undefined ? [] : [r.log])];
  r.libraries.clear();
  r.log = undefined;
  await Promise.all(opened.map((open) => open.then((it) => it.close()).catch(() => {})));
}

export function pageReads({ storytree, transcriptCacheHome, home, kinds }: PageReadsOptions): PageReads {
  const r: Reading = { storytree, transcriptCacheHome, home, kinds, libraries: new Map(), caches: new Map(), log: undefined, looking: undefined };

  return {
    ...libraryReads(r),
    ...logReads(r),
    listProjects: () => storytree.listProjects(),
    idleAfterMs: async () => idleAfterMs(),
    leaveAfterMs: async () => leaveAfterMs(),
    machineNames: async () => Object.fromEntries(await machineNames(storytree)),
    projectBuildsItself: async (name) => (await trunkedProjects(storytree)).has(await known(r, name)),
    projectImports: async (name) => (await importsOf(storytree, await known(r, name), machineOf(home ?? storytreeHome()).id))
      .map(({ folder, repository }) => ({ folder, ...(repository === undefined ? {} : { repository }) })),
    lookAround: () => lookAround(r),
    close: () => close(r),
  };
}
