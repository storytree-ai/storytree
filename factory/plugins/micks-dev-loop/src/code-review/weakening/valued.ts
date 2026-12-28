import { isDeepStrictEqual } from "node:util";

import type { Node } from "./syntax.js";

const ARRAY_CALLS = new Set(["map", "flatMap", "flat", "concat", "slice", "reverse", "sort", "join"]);
const STRING_CALLS = new Set(["split", "concat", "slice", "trim", "toUpperCase", "toLowerCase"]);

type Bound = ReadonlyMap<string, unknown>;

function unworked(): never {
  throw new Error("not worked out");
}

function literalValue(node: Node): unknown {
  switch (node.type) {
    case "StringLiteral": case "NumericLiteral": case "BooleanLiteral": return node["value"];
    case "NullLiteral": return null;
    case "BigIntLiteral": return BigInt(node["value"] as string);
    default: return unworked();
  }
}

function signed(node: Node): unknown {
  const on = literalValue(node["argument"] as Node) as number;
  switch (node["operator"]) {
    case "-": return -on;
    case "+": return +on;
    case "!": return !on;
    default: return unworked();
  }
}

function keyOf(property: Node): string {
  if (property.type !== "ObjectProperty" || property["computed"] !== false) return unworked();
  const key = property["key"] as { name?: string; value?: unknown };
  const name = key.name ?? String(key.value);
  return name === "__proto__" ? unworked() : name;
}

function callbackOf(node: Node, bound: Bound): (...passed: unknown[]) => unknown {
  if (node.type !== "ArrowFunctionExpression" || node["async"] === true) return unworked();
  const params = node["params"] as Node[];
  const body = node["body"] as Node;
  if (body.type === "BlockStatement" || params.some((param) => param.type !== "Identifier")) return unworked();
  return (...passed) => workedOut(body, new Map([...bound, ...params.map((param, at) => [param["name"] as string, passed[at]] as const)]));
}

function returned(node: Node, bound: Bound): unknown {
  const callee = node["callee"] as Node;
  if (callee.type !== "MemberExpression" || callee["computed"] === true) return unworked();
  const on = workedOut(callee["object"] as Node, bound);
  const method = (callee["property"] as Node)["name"] as string;
  const calls = Array.isArray(on) ? ARRAY_CALLS : typeof on === "string" ? STRING_CALLS : unworked();
  if (!calls.has(method)) return unworked();
  const args = node["arguments"] as Node[];
  const passed = method === "map" || method === "flatMap"
    ? [args.length === 1 ? callbackOf(args[0]!, bound) : unworked()]
    : args.map((one) => workedOut(one, bound));
  return (on as unknown as Record<string, (...all: unknown[]) => unknown>)[method]!(...passed);
}

function workedOut(node: Node, bound: Bound): unknown {
  switch (node.type) {
    case "ArrayExpression": return (node["elements"] as (Node | null)[]).map((one) => one === null ? unworked() : workedOut(one, bound));
    case "ObjectExpression": return Object.fromEntries((node["properties"] as Node[]).map((one) => [keyOf(one), workedOut(one["value"] as Node, bound)]));
    case "TemplateLiteral": {
      const expressions = node["expressions"] as Node[];
      return (node["quasis"] as Node[]).map((quasi, at) => `${(quasi["value"] as { cooked: string }).cooked}${at < expressions.length ? workedOut(expressions[at]!, bound) : ""}`).join("");
    }
    case "UnaryExpression": return signed(node);
    case "Identifier": return bound.has(node["name"] as string) ? bound.get(node["name"] as string) : unworked();
    case "CallExpression": return returned(node, bound);
    default: return literalValue(node);
  }
}

export function sameValue(was: Node, now: Node): boolean {
  try {
    return isDeepStrictEqual(workedOut(was, new Map()), workedOut(now, new Map()));
  } catch {
    return false;
  }
}
