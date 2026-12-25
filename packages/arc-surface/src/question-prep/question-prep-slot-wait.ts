import type { NamedAttempt, PrepRun } from "./question-prep.js";

export interface PrepSlotWaits {
  waiting(runs: readonly PrepRun[]): Promise<readonly string[]>;
  leave(run: PrepRun): Promise<void>;
  notNeeded(questions: readonly string[]): Promise<readonly string[]>;
}

export interface RunningAttempt {
  readonly named: NamedAttempt;
  readonly run: PrepRun;
}

export interface SlotWaiter extends RunningAttempt {
  readonly question: string;
}

export async function slotWaiters(slotWaits: PrepSlotWaits | undefined, running: readonly RunningAttempt[]): Promise<SlotWaiter[]> {
  if (slotWaits === undefined || running.length === 0) return [];
  let waiting: ReadonlySet<string>;
  try {
    waiting = new Set(await slotWaits.waiting(running.map(({ run }) => run)));
  } catch {
    return [];
  }
  return running
    .filter(({ run }) => waiting.has(run.name) && run.questions.length === 1)
    .map((attempt) => ({ ...attempt, question: attempt.run.questions[0]! }))
    .sort((a, b) => a.run.name.localeCompare(b.run.name, "en", { numeric: true }));
}

export async function withdraw(slotWaits: PrepSlotWaits, run: PrepRun, close: () => Promise<void>): Promise<string | undefined> {
  try {
    await slotWaits.leave(run);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  await close();
  return undefined;
}

export async function dropUnneeded(slotWaits: PrepSlotWaits | undefined, waiters: readonly SlotWaiter[], raised: readonly string[], takeOff: (waiter: SlotWaiter) => Promise<boolean>): Promise<{ readonly dropped: readonly string[]; readonly needed: readonly SlotWaiter[] }> {
  const droppable = waiters.filter(({ question }) => !raised.includes(question));
  const unneeded = new Set(droppable.length === 0 ? [] : await slotWaits!.notNeeded(droppable.map(({ question }) => question)));
  const dropped: string[] = [];
  for (const waiter of droppable) {
    if (unneeded.has(waiter.question) && await takeOff(waiter)) dropped.push(waiter.question);
  }
  return { dropped, needed: waiters.filter(({ question }) => !unneeded.has(question)) };
}
