import type { SchemaRecord } from "../../records/index.js";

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

export function numberedAs(title: string, number: string | undefined): string {
  const own = contractNumber(title);
  const words = own === undefined ? title : title.slice(own.length).replace(/^\s*·?\s*/, "");
  return number === undefined ? words : `${number} · ${words}`;
}

export function sameMembers(one: readonly string[], other: readonly string[]): boolean {
  const mine = new Set(one);
  const theirs = new Set(other);
  return mine.size === theirs.size && [...mine].every((id) => theirs.has(id));
}

export function within(inner: string, outer: string): boolean {
  return outer === "." || inner === outer || inner.startsWith(`${outer}/`);
}

export function renumberedSaid(before: string, after: string | undefined, pending: boolean): string {
  const from = contractNumber(before);
  const to = after === undefined ? undefined : contractNumber(after);
  if (to === undefined || to === from) return "";
  const when = pending ? " when the change applies" : "";
  const said = from === undefined ? `It takes number ${to}${when}` : pending ? `Its number ${from} becomes ${to}${when}` : `Renumbered ${from} to ${to}`;
  return ` ${said}: rename its tests' titles to ${to}, since a test's number is what credits its contract.`;
}
