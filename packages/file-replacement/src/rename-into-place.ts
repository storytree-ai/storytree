import { renameSync } from "node:fs";

export interface RenameOptions {
  readonly platform?: NodeJS.Platform;
  readonly rename?: (from: string, to: string) => void | Promise<void>;
  readonly pause?: (ms: number) => void | Promise<void>;
}

export interface RenameSyncOptions {
  readonly platform?: NodeJS.Platform;
  readonly rename?: (from: string, to: string) => void;
  readonly pause?: (ms: number) => void;
}

const HELD: ReadonlySet<string | undefined> = new Set(["EPERM", "EACCES", "EBUSY"]);
const PAUSE_MS = 50;
const LIMIT_MS = 10_000;
const BLOCKING_LIMIT_MS = 1_000;

const worthRetrying = (error: unknown, platform: NodeJS.Platform): boolean =>
  platform === "win32" && HELD.has((error as NodeJS.ErrnoException | undefined)?.code);

export async function renameIntoPlace(from: string, to: string, options: RenameOptions = {}): Promise<void> {
  const { platform = process.platform, rename: move = renameSync, pause = sleep } = options;
  for (let paused = 0; ; paused += PAUSE_MS) {
    try {
      await move(from, to);
      return;
    } catch (error) {
      if (paused >= LIMIT_MS || !worthRetrying(error, platform)) throw error;
      await pause(PAUSE_MS);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function block(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function renameIntoPlaceSync(from: string, to: string, options: RenameSyncOptions = {}): void {
  const { platform = process.platform, rename: move = renameSync, pause = block } = options;
  for (let paused = 0; ; paused += PAUSE_MS) {
    try {
      move(from, to);
      return;
    } catch (error) {
      if (paused >= BLOCKING_LIMIT_MS || !worthRetrying(error, platform)) throw error;
      pause(PAUSE_MS);
    }
  }
}
