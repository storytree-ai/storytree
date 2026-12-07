import path from "node:path";

import { realClock, type Clock } from "./wait.js";

export interface RetryTest {
  readonly filePath?: string;
  diagnostic(message: string): void;
}

export interface RetryOptions {
  readonly retryable: (error: unknown) => boolean;
  readonly retries?: number;
  readonly clock?: Clock;
}

function firstLine(error: unknown): string {
  const message = (error as { message?: unknown } | null | undefined)?.message;
  const text = typeof message === "string" && message !== "" ? message : String(error);
  return text.split("\n")[0] ?? "";
}

function relativeFile(filePath: string | undefined): string {
  return filePath === undefined ? "" : path.relative(process.cwd(), filePath).split(path.sep).join("/");
}

export async function retryStep<T>(t: RetryTest, what: string, step: () => T | Promise<T>, options: RetryOptions): Promise<T> {
  const { retryable, retries = 1, clock = realClock } = options;
  for (let used = 0; ; used++) {
    const start = clock.now();
    try {
      return await step();
    } catch (error) {
      if (used >= retries || !retryable(error)) throw error;
      const ms = Math.round(clock.now() - start);
      t.diagnostic(`storytree test retry · ${relativeFile(t.filePath)} · ${what} · retry ${used + 1} of ${retries} after ${ms} ms · ${firstLine(error)}`);
    }
  }
}
