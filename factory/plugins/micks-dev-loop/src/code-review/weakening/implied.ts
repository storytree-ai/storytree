import type { Pins } from "./reshaped.js";
import { normal, type Node } from "./syntax.js";

const CHECKS = new Set(["assert", "ok"]);
const EXACT = new Set(["deepEqual", "deepStrictEqual", "toEqual", "toStrictEqual"]);
const WRITTEN = new Set(["StringLiteral", "TemplateLiteral"]);

const sourceOf = (node: Node, text: string): string => normal(text.slice(node.start, node.end));
const nameOf = (node: Node | undefined): string | undefined => node?.type === "Identifier" ? node["name"] as string : undefined;

function called(node: Node | undefined, method: string): { readonly on: Node; readonly args: readonly Node[] } | undefined {
  const callee = node?.type === "CallExpression" ? node["callee"] as Node : undefined;
  if (callee?.type !== "MemberExpression" || callee["computed"] === true || nameOf(callee["property"] as Node) !== method) return undefined;
  return { on: callee["object"] as Node, args: node!["arguments"] as Node[] };
}

function sought(check: Node | undefined): { readonly list: Node; readonly text: Node; readonly whole: boolean } | undefined {
  const direct = called(check, "includes");
  if (direct !== undefined) {
    const [text, ...more] = direct.args;
    return text !== undefined && more.length === 0 && WRITTEN.has(text.type) ? { list: direct.on, text, whole: true } : undefined;
  }
  const some = called(check, "some");
  const callback = some?.args[0];
  if (callback?.type !== "ArrowFunctionExpression") return undefined;
  const [line, ...others] = callback["params"] as Node[];
  const inner = called(callback["body"] as Node, "includes");
  const [text, ...more] = inner?.args ?? [];
  if (others.length > 0 || more.length > 0 || text === undefined || nameOf(line) === undefined || nameOf(inner!.on) !== nameOf(line)) return undefined;
  return { list: some!.on, text, whole: false };
}

function unitsOf(node: Node, text: string): string[] {
  if (node.type === "StringLiteral") return (node["value"] as string).split("");
  if (node.type !== "TemplateLiteral") return [`$${sourceOf(node, text)}`];
  const expressions = node["expressions"] as Node[];
  return (node["quasis"] as Node[]).flatMap((quasi, at) => [
    ...(quasi["value"] as { cooked: string }).cooked.split(""),
    ...(expressions[at] === undefined ? [] : [`$${sourceOf(expressions[at], text)}`]),
  ]);
}

export function impliedBy(gone: Pins, now: Pins, before: string, after: string): boolean {
  if (!CHECKS.has(gone.method) || !EXACT.has(now.method)) return false;
  const check = sought(gone.parts[0]);
  const [list, expected] = now.parts;
  if (check === undefined || expected?.type !== "ArrayExpression" || sourceOf(check.list, before) !== sourceOf(list!, after)) return false;
  const wanted = unitsOf(check.text, before);
  return (expected["elements"] as (Node | null)[]).some((element) => {
    if (element === null) return false;
    const item = unitsOf(element, after);
    return item.some((_, from) => wanted.every((unit, at) => item[from + at] === unit)) && (!check.whole || item.length === wanted.length);
  });
}
