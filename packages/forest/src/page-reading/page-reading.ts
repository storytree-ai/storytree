import type { Change, ChangesFilter, Line } from "@storytree/library";
import type { LinesStart } from "@storytree/session-management";
import { LogFold, type LogFoldSnapshot, type LogReading } from "@storytree/session-management/readings";

import { ASK_EVERY_MS, liveReading, pageTimers, type LiveReading, type LiveReads, type News, type Timers } from "./live-reading.js";

export interface NewsListener {
  onNews(news: News): unknown;
  onClock?(now: number): void;
  onError?(error: unknown): void;
}

export interface PageReading extends LiveReading {
  subscribe(listener: NewsListener): () => void;
  held(): News & LogReading;
}

const COMMAND_SHOWN = 300;
const MISSED_AT_MOST = 10_000;

const READ_ONE_BY_ONE: ReadonlySet<Line["kind"]> = new Set(["claimed", "released", "landed", "closed", "merged", "subagent-started", "subagent-ended", "note-read"]);

const HELD_FIELDS = ["title", "term", "text", "statement", "meaning", "role", "description", "summary", "oneLine",
  "links", "supersedes", "frontCoverOf", "status", "state", "lifecycle", "story", "outcome", "arc"] as const;

const START_CHANGES: ChangesFilter = { fields: [...HELD_FIELDS, "node", "column"], healthColumns: ["reported"] };

function heldLine(line: Line): Line {
  if (line.kind === "command-run") return { ...line, command: "" };
  if (line.kind === "command-started" && typeof line.command !== "string") return { ...line, command: "" };
  if (line.kind === "command-started" && line.command.length > COMMAND_SHOWN) return { ...line, command: `${line.command.slice(0, COMMAND_SHOWN)} …` };
  return line;
}

function thinned(change: Change): Change {
  const from = (change.record as Change["record"] | undefined)?.fields as Record<string, unknown> | undefined;
  if (from === undefined) return change;
  const fields: Record<string, unknown> = {};
  for (const name of HELD_FIELDS) if (from[name] !== undefined) fields[name] = from[name];
  const outcome = fields.outcome as { disposition?: unknown } | undefined;
  if (outcome !== undefined) fields.outcome = typeof outcome === "object" && outcome !== null && "disposition" in outcome ? { disposition: outcome.disposition } : {};
  return { ...change, record: { ...change.record, fields } };
}

class Held implements News, LogReading {
  readonly changes: Change[] = [];
  readonly lines: Line[] = [];
  fold = new LogFold();
  last: Line | undefined;
  #reported = new Map<string, unknown>();

  restore({ changes, lines, fold, last }: Keeping): void {
    if (fold === undefined) {
      this.add({ changes, lines });
      return;
    }
    this.add({ changes, lines: [] });
    for (const line of lines) if (READ_ONE_BY_ONE.has(line.kind)) this.lines.push(line);
    this.fold = LogFold.fromSnapshot(fold);
    this.last = last ?? lines.at(-1);
  }

  begin(changes: readonly Change[], { lines, sessions, claims }: LinesStart): void {
    this.add({ changes: [...changes], lines: [] });
    for (const line of lines) if (READ_ONE_BY_ONE.has(line.kind)) this.lines.push(line);
    this.fold = LogFold.fromBounded(sessions.map(heldLine), claims);
    for (const line of [...lines, ...sessions, ...claims]) if (this.last === undefined || line.seq > this.last.seq) this.last = line;
  }

  add({ changes, lines }: News): News {
    const added: News = { changes: [], lines: lines.map(heldLine) };
    for (const change of changes) {
      if (change.type !== "health") { added.changes.push(thinned(change)); continue; }
      const { node, column, state } = change.record.fields as { node?: unknown; column?: unknown; state?: unknown };
      if (change.action === "retired" || column !== "reported" || typeof node !== "string" || this.#reported.get(node) === state) continue;
      this.#reported.set(node, state);
      added.changes.push({ ...change, record: { ...change.record, fields: { node, column, state } } });
    }
    for (const change of added.changes) this.changes.push(change);
    this.fold.add(added.lines);
    for (const line of added.lines) if (this.last === undefined || line.seq > this.last.seq) this.last = line;
    for (const line of added.lines) if (READ_ONE_BY_ONE.has(line.kind)) this.lines.push(line);
    return added;
  }
}

export function heldReading(news: News): News & LogReading {
  const held = new Held();
  held.add(news);
  return held;
}

export interface Keeping extends News {
  fold?: LogFoldSnapshot;
  last?: Line;
}

export interface KeptReading {
  read(): Promise<Keeping | undefined>;
  add(piece: Keeping): Promise<void>;
  clear(): Promise<void>;
}

export interface PageReadingOptions {
  project: string;
  reads: LiveReads;
  timers?: Timers;
  kept?: KeptReading;
}

interface Ears {
  listener: NewsListener;
  owed: News | undefined;
  busy: boolean;
  failedAt: number;
}

const joined = (a: News | undefined, b: News): News => a === undefined ? b : { changes: [...a.changes, ...b.changes], lines: [...a.lines, ...b.lines] };

function sameHead(change: Change | undefined, line: Line | undefined, changes: readonly Change[], lines: readonly Line[]): boolean {
  return (change === undefined || (changes[0]?.seq === change.seq && changes[0].recordId === change.recordId))
    && (line === undefined || (lines[0]?.seq === line.seq && lines[0].session === line.session && lines[0].kind === line.kind));
}

async function untilDone(clock: Timers, stopped: () => boolean, failed: (error: unknown) => void, once: () => Promise<boolean>): Promise<void> {
  let trying = false;
  const attempt = async (): Promise<boolean> => {
    if (trying || stopped()) return stopped();
    trying = true;
    try {
      return await once();
    } catch (error) {
      failed(error);
      return false;
    } finally {
      trying = false;
    }
  };
  if (await attempt()) return;
  const stopTrying = clock.every(ASK_EVERY_MS, () => void attempt().then((done) => { if (done) stopTrying(); }));
}

class Pager {
  readonly everyone = new Set<Ears>();
  readonly held = new Held();
  readonly clock: Timers;
  readonly project: string;
  readonly reads: LiveReads;
  readonly timers: Timers | undefined;
  readonly kept: KeptReading | undefined;
  read = false;
  stopped = false;
  reading: LiveReading | undefined;
  asks = 0;

  constructor({ project, reads, timers, kept }: PageReadingOptions) {
    this.project = project;
    this.reads = reads;
    this.timers = timers;
    this.kept = kept;
    this.clock = timers ?? pageTimers;
  }

  async hand(ears: Ears): Promise<void> {
    if (ears.busy || ears.owed === undefined || this.stopped) return;
    const news = ears.owed;
    ears.owed = undefined;
    ears.busy = true;
    try {
      await ears.listener.onNews(news);
    } catch (error) {
      ears.owed = joined(news, ears.owed ?? { changes: [], lines: [] });
      ears.failedAt = this.asks;
      if (!this.stopped) ears.listener.onError?.(error);
    } finally {
      ears.busy = false;
    }
  }

  async catchUp(sessionLines: NonNullable<LiveReads["sessionLines"]>, strangers: string[], lines: readonly Line[]): Promise<void> {
    const earlier = await sessionLines.call(this.reads, this.project, strangers);
    const from = lines.reduce((earliest, { seq }) => Math.min(earliest, seq), Infinity);
    if (!this.stopped) this.held.fold.foldEarlier(earlier.filter(({ seq }) => seq < from).map(heldLine));
  }

  async heard(news: News, whole: News = news): Promise<void> {
    if (this.read && whole.changes.length === 0 && whole.lines.length === 0) return;
    const { reads, held, kept } = this;
    const strangers = reads.sessionLines === undefined ? [] : held.fold.strangers(news.lines);
    if (strangers.length > 0) await this.catchUp(reads.sessionLines!, strangers, news.lines);
    const added = held.add(news);
    this.read = true;
    if (kept !== undefined && (added.changes.length > 0 || added.lines.length > 0)) {
      const piece: Keeping = { changes: added.changes, lines: added.lines.filter(({ kind }) => READ_ONE_BY_ONE.has(kind)) };
      kept.add(added.lines.length === 0 ? piece : { ...piece, fold: held.fold.snapshot(), ...(held.last === undefined ? {} : { last: held.last }) })
        .catch(() => {});
    }
    await Promise.all([...this.everyone].map((ears) => {
      ears.owed = joined(ears.owed, whole);
      return this.hand(ears);
    }));
  }

  readonly failed = (error: unknown): void => {
    if (!this.stopped) for (const { listener } of this.everyone) listener.onError?.(error);
  };

  live(from?: { changes: number; lines: number }): void {
    if (this.stopped) return;
    this.reading = liveReading({
      project: this.project,
      reads: this.reads,
      ...(this.timers ? { timers: this.timers } : {}),
      ...(from ? { from } : {}),
      onNews: (news) => this.heard(news),
      onAsked: () => {
        this.asks++;
        for (const ears of this.everyone) if (ears.failedAt < this.asks - 1) void this.hand(ears);
      },
      onClock: (now) => {
        for (const { listener } of this.everyone) listener.onClock?.(now);
      },
      onError: this.failed,
    });
  }

  async resume(): Promise<void> {
    const kept = this.kept!;
    const last = await kept.read().catch(() => undefined);
    if (this.stopped) return;
    if (last === undefined || (last.changes.length === 0 && last.lines.length === 0 && last.last === undefined)) return this.begin();
    const change = last.changes.at(-1);
    const line = last.last ?? last.lines.at(-1);
    const from = { changes: Math.max(0, (change?.seq ?? 0) - 1), lines: Math.max(0, (line?.seq ?? 0) - 1) };
    let unheard: Keeping | undefined = last;
    const bounded = this.reads.linesStart !== undefined;
    await untilDone(this.clock, () => this.stopped, this.failed, async () => {
      const [changes, lines] = await Promise.all([
        this.reads.changesSince(this.project, from.changes, bounded ? START_CHANGES : undefined),
        this.reads.linesSince(this.project, from.lines, bounded ? MISSED_AT_MOST : undefined),
      ]);
      if (this.stopped) return true;
      if (!sameHead(change, line, changes.changes, lines.lines) || (bounded && lines.lines.length >= MISSED_AT_MOST)) {
        unheard = undefined;
        await kept.clear().catch(() => {});
        void this.begin();
        return true;
      }
      if (unheard !== undefined) this.held.restore(unheard);
      unheard = undefined;
      const news = { changes: changes.changes.filter(({ seq }) => seq > (change?.seq ?? 0)), lines: lines.lines.filter(({ seq }) => seq > (line?.seq ?? 0)) };
      await this.heard(news, { changes: [...this.held.changes, ...news.changes], lines: [...this.held.lines, ...news.lines] });
      this.live({ changes: changes.cursor, lines: lines.cursor });
      return true;
    });
  }

  async begin(): Promise<void> {
    const linesStart = this.reads.linesStart;
    if (linesStart === undefined) return this.live();
    await untilDone(this.clock, () => this.stopped, this.failed, async () => {
      const { reads, project, held } = this;
      const [changes, start] = await Promise.all([reads.changesSince(project, 0, START_CHANGES), linesStart.call(reads, project, [...READ_ONE_BY_ONE])]);
      if (this.stopped) return true;
      held.begin(changes.changes, start);
      this.kept?.add({ changes: [...held.changes], lines: [...held.lines], fold: held.fold.snapshot(), ...(held.last === undefined ? {} : { last: held.last }) })
        .catch(() => {});
      await this.heard({ changes: [], lines: [] }, { changes: [...held.changes], lines: [...held.lines] });
      this.live({ changes: changes.cursor, lines: start.cursor });
      return true;
    });
  }

  subscribe(listener: NewsListener): () => void {
    const { held } = this;
    const ears: Ears = { listener, owed: this.read ? { changes: [...held.changes], lines: [...held.lines] } : undefined, busy: false, failedAt: -Infinity };
    this.everyone.add(ears);
    void this.hand(ears);
    return () => { this.everyone.delete(ears); };
  }

  stop(): void {
    this.stopped = true;
    this.everyone.clear();
    this.reading?.stop();
  }
}

export function pageReading(options: PageReadingOptions): PageReading {
  const pager = new Pager(options);
  if (options.kept === undefined) void pager.begin();
  else void pager.resume();
  return {
    subscribe: (listener) => pager.subscribe(listener),
    held: () => pager.held,
    stop: () => pager.stop(),
  };
}

export function joinedReads<T extends { projectTree(project: string): Promise<unknown> }>(reads: T): T {
  const going = new Map<string, Promise<unknown>>();
  const projectTree = (project: string): Promise<unknown> => {
    let read = going.get(project);
    if (read === undefined) {
      read = reads.projectTree(project).finally(() => going.delete(project));
      going.set(project, read);
    }
    return read;
  };
  return Object.defineProperty(Object.create(reads) as T, "projectTree", { value: projectTree, enumerable: true });
}
