import { fileURLToPath } from "node:url";

const WRITER = fileURLToPath(new URL("./bins/factory-health.ts", import.meta.url));

const STATES = ["running", "idle", "stuck"] as const;

export const HEALTH_STEP = [
  "FACTORY HEALTH, your last step: before you end, leave one line saying how the factory is, where the owner's voice reads it out:",
  "",
  `node --import tsx ${WRITER} --state <running|idle|stuck> --why "<why>" --did "<what this run did about it>"`,
  "",
  "running: sessions are working or work is in flight: a claim held by a live session, a pull request with the watcher or in the merge queue, or a cloud lane before its deadline. idle: nothing is working or in flight and nothing needs to be. stuck: nothing is working or in flight, and work is ready and nothing moves it.",
  "Say why in a few words, and what you did about it (\"nothing\" when you did nothing). It refuses a state other than those three and an empty why or did.",
].join("\n");

export interface HealthLine {
  readonly session: string;
  readonly harness: string;
  readonly source: string;
  readonly kind: string;
  readonly state: string;
  readonly why: string;
  readonly did: string;
}

function flag(args: readonly string[], name: string): string | undefined {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
}

export async function reportHealth(args: readonly string[], append: (project: string, line: HealthLine) => Promise<unknown>): Promise<HealthLine> {
  const given = flag(args, "state");
  const state = STATES.find((one) => one === given);
  if (state === undefined) throw new Error(`--state must be one of ${STATES.join(", ")}, not ${given === undefined ? "missing" : JSON.stringify(given)}`);
  const why = flag(args, "why");
  if (!why?.trim()) throw new Error("--why must say, in a few words, why the factory is in that state");
  const did = flag(args, "did");
  if (!did?.trim()) throw new Error('--did must say what this run did about it ("nothing" when it did nothing)');
  const line = { session: "session-manager", harness: "session-manager", source: "tool", kind: "manager-reported", state, why, did };
  await append("storytree", line);
  return line;
}
