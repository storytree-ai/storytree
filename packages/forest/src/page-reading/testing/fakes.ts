import type { Change, Changes, ChangesFilter, Line, LineKind, LinesSince } from "@storytree/library";

import type { LinesStart } from "@storytree/session-management";
import type { LogFoldSnapshot } from "@storytree/session-management/readings";
import type { Keeping, KeptReading, LiveReads, News, Timers } from "../index.js";

export class Clock implements Timers {
  #now = Date.UTC(2026, 8, 27, 12);
  #timers: { ms: number; next: number; run: () => void }[] = [];

  now(): number {
    return this.#now;
  }

  every(ms: number, run: () => void): () => void {
    const timer = { ms, next: this.#now + ms, run };
    this.#timers.push(timer);
    return () => {
      this.#timers = this.#timers.filter((other) => other !== timer);
    };
  }

  async advance(ms: number): Promise<void> {
    const until = this.#now + ms;
    for (;;) {
      const due = this.#timers.filter((timer) => timer.next <= until).sort((a, b) => a.next - b.next)[0];
      if (due === undefined) break;
      this.#now = due.next;
      due.next += due.ms;
      due.run();
      await settle();
    }
    this.#now = until;
    await settle();
  }
}

export async function settle(): Promise<void> {
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
}

export class App implements LiveReads {
  readonly asked: string[] = [];
  readonly changes: Change[] = [];
  readonly lines: Line[] = [];
  failing = false;

  async changesSince(project: string, cursor: number): Promise<Changes> {
    this.asked.push(`changes ${project} ${cursor}`);
    if (this.failing) throw new Error("the app did not answer");
    const changes = this.changes.filter(({ seq }) => seq > cursor);
    return { changes, cursor: changes.at(-1)?.seq ?? cursor };
  }

  async linesSince(project: string, cursor: number, limit?: number): Promise<LinesSince> {
    this.asked.push(`lines ${project} ${cursor}${limit === undefined ? "" : ` at most ${limit}`}`);
    if (this.failing) throw new Error("the app did not answer");
    const lines = this.lines.filter(({ seq }) => seq > cursor).slice(0, limit);
    return { lines, cursor: lines.at(-1)?.seq ?? cursor };
  }

  claim(capability: string): void {
    const seq = this.lines.length + 1;
    this.lines.push({ kind: "claimed", session: "s1", source: "tool", capability, reason: "building it", seq, project: "shop", at: new Date(0).toISOString() });
  }

  story(title: string): void {
    const seq = this.changes.length + 1;
    const at = new Date(0).toISOString();
    this.changes.push({ seq, recordId: `story_${seq}`, type: "story", action: "created", record: { id: `story_${seq}`, type: "story", version: 1, fields: { title }, createdAt: at, updatedAt: at } });
  }
}

export class KeptStandIn implements KeptReading {
  pieces: News[] = [];
  fold: string | undefined;
  last: Line | undefined;
  async read(): Promise<Keeping | undefined> {
    if (this.pieces.length === 0) return undefined;
    return {
      changes: this.pieces.flatMap(({ changes }) => changes),
      lines: this.pieces.flatMap(({ lines }) => lines),
      ...(this.fold === undefined ? {} : { fold: JSON.parse(this.fold) as LogFoldSnapshot }),
      ...(this.last === undefined ? {} : { last: this.last }),
    };
  }
  async add({ changes, lines, fold, last }: Keeping): Promise<void> {
    this.pieces.push({ changes, lines });
    if (fold !== undefined) this.fold = JSON.stringify(fold);
    if (last !== undefined) this.last = last;
  }
  async clear(): Promise<void> { this.pieces = []; this.fold = undefined; this.last = undefined; }
}

export class StartingApp extends App {
  given: LinesStart = { lines: [], sessions: [], claims: [], cursor: 0 };
  override async changesSince(project: string, cursor: number, filter?: ChangesFilter): Promise<Changes> {
    if (filter === undefined) return super.changesSince(project, cursor);
    this.asked.push(`changes ${project} ${cursor} only ${filter.fields?.length ?? "every"} fields, health ${filter.healthColumns?.join(",") ?? "whole"}`);
    const changes = this.changes.filter(({ seq, type, record }) => seq > cursor && (type !== "health" || filter.healthColumns?.includes(record.fields.column as string) !== false));
    return { changes, cursor: this.changes.at(-1)?.seq ?? cursor };
  }
  async linesStart(project: string, kinds: readonly LineKind[]): Promise<LinesStart> {
    this.asked.push(`start ${project} ${[...kinds].sort().join(",")}`);
    return this.given;
  }
}

export class ReturningApp extends StartingApp {
  earlier: Line[] = [];
  failingSessions = false;
  async sessionLines(project: string, sessions: readonly string[]): Promise<Line[]> {
    this.asked.push(`session lines ${project} ${sessions.join(",")}`);
    if (this.failingSessions) throw new Error("the app did not answer");
    return [...this.earlier, ...this.lines].filter(({ session }) => sessions.includes(session));
  }
}
