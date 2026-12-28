import { SKIPPED_KEYS, UNPLACED_KEYS, type Node } from "./syntax.js";

export interface Pins {
  readonly method: string;
  readonly parts: readonly Node[];
}

const bind = (node: unknown, into: Set<string>): void => {
  const at = node as { type?: string; name?: string; value?: unknown; left?: unknown; argument?: unknown; properties?: unknown[]; elements?: unknown[] } | null;
  if (at?.type === "Identifier" && at.name !== undefined) into.add(at.name);
  else if (at?.type === "ObjectPattern") for (const one of at.properties ?? []) bind((one as { type: string; value?: unknown; argument?: unknown }).type === "RestElement" ? (one as { argument: unknown }).argument : (one as { value: unknown }).value, into);
  else if (at?.type === "ArrayPattern") for (const one of at.elements ?? []) bind(one, into);
  else if (at?.type === "AssignmentPattern") bind(at.left, into);
  else if (at?.type === "RestElement") bind(at.argument, into);
};

export function declaredIn(body: unknown, into: Set<string> = new Set()): Set<string> {
  if (Array.isArray(body)) {
    for (const one of body) declaredIn(one, into);
    return into;
  }
  if (body === null || typeof body !== "object") return into;
  const at = body as Record<string, unknown>;
  if (at["type"] === "VariableDeclarator") bind(at["id"], into);
  if (Array.isArray(at["params"])) for (const one of at["params"]) bind(one, into);
  for (const [key, value] of Object.entries(at)) if (!SKIPPED_KEYS.has(key)) declaredIn(value, into);
  return into;
}

function alike(was: unknown, now: unknown, free: ReadonlySet<string>, bound: Map<string, unknown>): boolean {
  if (Array.isArray(was) || Array.isArray(now)) return Array.isArray(was) && Array.isArray(now) && was.length === now.length && was.every((one, at) => alike(one, now[at], free, bound));
  if (was === null || now === null || typeof was !== "object" || typeof now !== "object") return was === now;
  const old = was as Record<string, unknown>;
  const name = old["type"] === "Identifier" ? old["name"] as string : undefined;
  if (name !== undefined && free.has(name)) {
    if (!bound.has(name)) bound.set(name, now);
    return alike(bound.get(name), now, new Set(), bound);
  }
  const next = now as Record<string, unknown>;
  return [...new Set([...Object.keys(old), ...Object.keys(next)])].filter((key) => !UNPLACED_KEYS.has(key)).every((key) => alike(old[key], next[key], free, bound));
}

export function reshapes(gone: Pins, now: Pins, free: ReadonlySet<string>): boolean {
  const subject = gone.parts[0] as unknown as { type: string; name: string } | undefined;
  return gone.method === now.method && subject !== undefined && !(subject.type === "Identifier" && free.has(subject.name)) && alike(gone.parts, now.parts, free, new Map());
}
