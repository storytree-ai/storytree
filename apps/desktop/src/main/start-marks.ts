import type { AppLog } from "./app-log.js";

export interface StartMarks {
  mark(name: string, at?: number): void;
}

export function processLaunchedAt(): number {
  return Date.now() - process.uptime() * 1000;
}

export function startMarks({ launchedAt, log, now = Date.now, told }: { launchedAt: number; log: AppLog; now?: () => number; told?: (name: string, ms: number) => void }): StartMarks {
  const written = new Set<string>();
  return {
    mark(name, at = now()) {
      if (written.has(name)) return;
      written.add(name);
      const ms = Math.round(at - launchedAt);
      log.write(`start mark: ${name} +${ms} ms`);
      told?.(name, ms);
    },
  };
}

export function answerStartMarks(ipc: { handle(channel: string, answer: (event: unknown, ...args: unknown[]) => void): void }, channel: string, marks: StartMarks): void {
  ipc.handle(channel, (_event, name, at) => {
    if (typeof name === "string" && typeof at === "number" && Number.isFinite(at)) marks.mark(name, at);
  });
}
