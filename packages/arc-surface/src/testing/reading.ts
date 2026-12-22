import type { Change, Line } from "@storytree/library";
import type { BoardFold } from "../agents/board-log.js";
import type { BoardReading } from "../board/live-board.js";
import { boardLog, type BoardData } from "./board-log.js";

export interface ScriptedNews {
  readonly changes?: readonly Change[];
  readonly lines?: readonly Line[];
}

export interface ScriptedReading extends BoardReading {
  fold: BoardFold;
  readonly listening: number;
  news(news?: ScriptedNews, log?: BoardData): Promise<void>;
  tick(now: number): void;
  fail(error: unknown): void;
}

type Ears = Parameters<BoardReading["subscribe"]>[0];

export function scriptedReading(log: BoardData = {}): ScriptedReading {
  const changes: Change[] = [];
  const lines: Line[] = [];
  const everyone = new Set<Ears>();
  let fold = boardLog(log).fold;
  let pushed = false;
  return {
    get fold() { return fold; },
    set fold(next: BoardFold) { fold = next; },
    get listening() { return everyone.size; },
    subscribe(ears) {
      everyone.add(ears);
      if (pushed) void ears.onNews({ changes: [...changes], lines: [...lines] });
      return () => { everyone.delete(ears); };
    },
    held() {
      return { changes: [...changes], lines: [...lines], fold };
    },
    async news(news = {}, data) {
      changes.push(...news.changes ?? []);
      lines.push(...news.lines ?? []);
      if (data) fold = boardLog(data).fold;
      pushed = true;
      await Promise.all([...everyone].map(async (ears) => {
        try { await ears.onNews({ changes: [...news.changes ?? []], lines: [...news.lines ?? []] }); } catch (error) { ears.onError?.(error); }
      }));
    },
    tick(now) {
      for (const ears of everyone) ears.onClock?.(now);
    },
    fail(error) {
      for (const ears of everyone) ears.onError?.(error);
    },
  };
}
