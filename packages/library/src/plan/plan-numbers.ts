// Capability 4 · The plan
import type { SchemaRecord } from "../records/index.js";

export function capabilityNumber(title: unknown): number | undefined {
  const number = typeof title === "string" ? /^(\d+) · /.exec(title)?.[1] : undefined;
  return number === undefined ? undefined : Number(number);
}

export function nextFree(capabilities: readonly SchemaRecord<"capability">[]): number {
  return Math.max(0, ...capabilities.flatMap((capability) => capabilityNumber(capability.fields.title) ?? [])) + 1;
}

export function separated(title: string): string {
  return title.replace(/^(\d+\.\d+)\s+(?!·)(?=\S)/, "$1 · ");
}

export function contractNumber(title: string): string | undefined {
  return /^(\d+\.\d+)(?![\d.])/.exec(title)?.[1];
}

export function sameMembers(one: readonly string[], other: readonly string[]): boolean {
  const mine = new Set(one);
  const theirs = new Set(other);
  return mine.size === theirs.size && [...mine].every((id) => theirs.has(id));
}

export function within(inner: string, outer: string): boolean {
  return outer === "." || inner === outer || inner.startsWith(`${outer}/`);
}

export function loopThrough(start: string, graph: ReadonlyMap<string, readonly unknown[]>): string[] | undefined {
  const dependenciesOf = (id: string): Iterator<unknown> => (graph.get(id) ?? []).values();
  const path = [{ id: start, next: dependenciesOf(start) }];
  const reached = new Set([start]);
  for (let step = path.at(-1); step !== undefined; step = path.at(-1)) {
    const next = step.next.next();
    if (next.done === true) {
      path.pop();
      continue;
    }
    const dependency = next.value;
    if (dependency === start) return [...path.map(({ id }) => id), start];
    if (typeof dependency !== "string" || reached.has(dependency)) continue;
    reached.add(dependency);
    path.push({ id: dependency, next: dependenciesOf(dependency) });
  }
  return undefined;
}
