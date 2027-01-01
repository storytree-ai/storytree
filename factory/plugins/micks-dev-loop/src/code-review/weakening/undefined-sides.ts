import { existsSync, readFileSync } from "node:fs";

import { parseProgram, SKIPPED_KEYS, type Node, type Swap } from "./syntax.js";

export interface LostComparisons {
  readonly file: string;
  readonly at: readonly number[];
}

const COMPARISONS = new Set(["equal", "strictEqual", "deepEqual", "deepStrictEqual", "partialDeepStrictEqual"]);
const HELPER = "__storytreeUndefinedSides";

const nameOf = (node: Node): string | undefined => node.type === "Identifier" ? (node as unknown as { name: string }).name : undefined;
const propertyOf = (node: Node): string | undefined => node.type === "MemberExpression" && node["computed"] !== true ? nameOf(node["property"] as Node) : undefined;

function watched(call: Node, text: string): Swap | undefined {
  const callee = call["callee"] as Node;
  const method = propertyOf(callee);
  if (method === undefined || !COMPARISONS.has(method)) return undefined;
  const object = callee["object"] as Node;
  if ((object["extra"] as { parenthesized?: boolean } | undefined)?.parenthesized === true) return undefined;
  if (nameOf(object) !== "assert" && propertyOf(object) !== "assert") return undefined;
  const lines = "\n".repeat(text.slice(callee.start, callee.end).split("\n").length - 1);
  return { start: callee.start, end: callee.end, text: `${HELPER}(${call.start}, ${text.slice(object.start, object.end)}, ${JSON.stringify(method)}${lines})` };
}

function helper(notes: string): string {
  return [
    `function ${HELPER}(id, on, name) {`,
    "  return (...given) => {",
    `    if (given[0] === undefined && given[1] === undefined) globalThis.process.getBuiltinModule("node:fs").appendFileSync(${JSON.stringify(notes)}, id + "\\n");`,
    "    return on[name](...given);",
    "  };",
    "}",
  ].join("\n");
}

function wrapped(file: string, text: string, lost: ReadonlySet<number>, notes: string): string {
  const parsed = parseProgram(file, text);
  if (parsed === undefined) return text;
  const swaps: Swap[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const one of node) visit(one);
      return;
    }
    if (node === null || typeof node !== "object" || typeof (node as Node).type !== "string") return;
    const at = node as Node;
    const swap = at.type === "CallExpression" && lost.has(at.start) ? watched(at, text) : undefined;
    if (swap !== undefined) swaps.push(swap);
    for (const [key, value] of Object.entries(at)) if (!SKIPPED_KEYS.has(key)) visit(value);
  };
  visit(parsed.program);
  if (swaps.length === 0) return text;
  const swapped = swaps.sort((a, b) => b.start - a.start).reduce((done, one) => done.slice(0, one.start) + one.text + done.slice(one.end), text);
  return `${swapped}\n${helper(notes)}\n`;
}

export async function watchSides(file: string, text: string, lost: Iterable<LostComparisons>, notes: () => Promise<string>): Promise<{ text: string; notes?: string }> {
  const at = new Set([...lost].filter((one) => one.file === file).flatMap((one) => one.at));
  if (at.size === 0) return { text };
  const into = await notes();
  return { text: wrapped(file, text, at, into), notes: into };
}

export function metUndefined(notes: string): ReadonlySet<number> {
  return new Set(existsSync(notes) ? readFileSync(notes, "utf8").split("\n").filter(Boolean).map(Number) : []);
}
