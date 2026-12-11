import { WATCHED_HARNESSES } from "@storytree/project-and-caller/caller";

export const CLOUD_MACHINE = "cloud";

const CLOUD_HOSTNAME = "vm";

export function machineLabel(hostname: string, names?: ReadonlyMap<string, string>): string {
  return names?.get(hostname) ?? (hostname === CLOUD_HOSTNAME ? CLOUD_MACHINE : hostname);
}

const CLAUDE_FAMILIES = ["opus", "sonnet", "haiku", "fable"];

export function modelLabel(model: string): string {
  const name = model.toLowerCase();
  const family = CLAUDE_FAMILIES.find((one) => new RegExp(`(^|[^a-z])${one}([^a-z]|$)`).test(name));
  if (family !== undefined) return family;
  const generation = /^(?:kimi-)?(k\d+)(?![a-z0-9])/.exec(name);
  return generation?.[1] ?? model;
}

const LABELS: Readonly<Record<string, string>> = Object.fromEntries(WATCHED_HARNESSES.map((harness) => [harness.id, harness.label]));

export function labelOf(harness: string | undefined): string {
  return harness === undefined ? "an unnamed harness" : (LABELS[harness] ?? harness);
}
