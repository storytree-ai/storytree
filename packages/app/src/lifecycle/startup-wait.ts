import { libraryProblem, STOPPING } from "./open-where-set.js";

export const STARTUP_WAIT_MS = 120_000;

const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 15_000];

export const RETRY_EVERY_MS = 30_000;

export const KEEPS_TRYING = "The app keeps trying, and opens your project once the library answers.";

export function libraryUnreachable(error: unknown): boolean {
  for (let at: unknown = error, depth = 0; at instanceof Error && depth < 8; at = at.cause, depth += 1) {
    const { problem, unreachable } = at as Error & { problem?: unknown; unreachable?: unknown };
    if (at.name === "ConnectionError" && (problem === "unreachable" || problem === "timeout")) return true;
    if (at.name === "KeyCommandError" && unreachable === true) return true;
  }
  return false;
}

export function waitingFor(error: unknown): string {
  const why = error instanceof Error ? error.message : String(error);
  return `The library cannot be reached yet: ${why}${/\.\)?$/.test(why) ? "" : "."} The app tries again until it answers.`;
}

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export async function openPatiently<T>(options: Clock & {
  open(): Promise<T>;
  waiting(reason: string): void;
  stopped(): boolean;
  within?: number;
}): Promise<T> {
  const deadline = options.now() + (options.within ?? STARTUP_WAIT_MS);
  let failed: unknown = new Error(STOPPING);
  for (let tries = 0; !options.stopped(); tries += 1) {
    try {
      return await options.open();
    } catch (error) {
      failed = error;
      const delay = BACKOFF_MS[Math.min(tries, BACKOFF_MS.length - 1)]!;
      if (options.stopped() || !libraryUnreachable(error) || options.now() + delay > deadline) break;
      options.waiting(waitingFor(error));
      await options.sleep(delay);
    }
  }
  throw failed;
}

export async function keepTrying<T>(options: Clock & {
  open(): Promise<T>;
  opened(library: T): void;
  failed(error: unknown): void;
  stopped(): boolean;
  every?: number;
}): Promise<void> {
  for (;;) {
    await options.sleep(options.every ?? RETRY_EVERY_MS);
    if (options.stopped()) return;
    let library: T;
    try {
      library = await options.open();
    } catch (error) {
      if (options.stopped()) return;
      if (libraryUnreachable(error)) continue;
      options.failed(error);
      return;
    }
    if (options.stopped()) return;
    options.opened(library);
    return;
  }
}

export type LibraryQuery = {
  readonly problem?: string;
  readonly waiting?: string;
};

export async function openAtStartup<T>(options: Clock & {
  open(): Promise<T>;
  show(query: LibraryQuery): void;
  log(line: string): void;
  stopped(): boolean;
}): Promise<{ readonly opened: T } | { readonly problem: string; readonly unreachable: boolean } | { readonly stopped: true }> {
  try {
    const opened = await openPatiently({
      ...options,
      waiting: (reason) => {
        options.log(reason);
        options.show({ waiting: reason });
      },
    });
    return options.stopped() ? { stopped: true } : { opened };
  } catch (error) {
    if (options.stopped()) return { stopped: true };
    const unreachable = libraryUnreachable(error);
    const problem = unreachable ? `${libraryProblem(error)} ${KEEPS_TRYING}` : libraryProblem(error);
    options.log(problem);
    return { problem, unreachable };
  }
}

export function keepTryingBehind<T>(options: Clock & {
  open(): Promise<T>;
  opened(library: T): void;
  show(query: LibraryQuery): void;
  log(line: string): void;
  stopped(): boolean;
  every?: number;
}): Promise<void> {
  return keepTrying({
    ...options,
    opened: (library) => {
      options.log("library: answered after all");
      options.opened(library);
      options.show({});
    },
    failed: (error) => {
      const problem = libraryProblem(error);
      options.log(problem);
      options.show({ problem });
    },
  });
}
