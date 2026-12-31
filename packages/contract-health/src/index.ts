import type { Library } from "@storytree/library";

const HEALTH_METHODS = [
  "reportHealth", "recordVerified", "recordVerifiedAll", "recordObserved", "recordUnclaimed", "markVerifiedPending", "health", "healthHistory",
  "recordHealthRun", "healthRuns", "pruneHealthRepeats", "healthWorklist", "projectTree",
] as const satisfies readonly (keyof Library)[];

type FrontDoor<Held> = Pick<Held, keyof Held & (typeof HEALTH_METHODS)[number]>;

type Handed = Record<string, ((...args: unknown[]) => unknown) | undefined>;

const doors = new WeakMap<object, object>();

export function contractHealth<Held extends object>(library: Held): FrontDoor<Held> {
  let door = doors.get(library);
  if (door === undefined) doors.set(library, (door = frontDoorOf(library as Handed)));
  return door as FrontDoor<Held>;
}

function frontDoorOf(library: Handed): object {
  return Object.fromEntries(HEALTH_METHODS.filter((name) => name in library).map((name) => [name, (...args: unknown[]) => library[name]!(...args)] as const));
}
