import { normal, parseProgram, SKIPPED_KEYS, type Node } from "./syntax.js";

export interface Helper {
  readonly params: readonly string[];
  readonly body: Node;
  readonly text: string;
  readonly async: boolean;
  readonly returns?: { readonly text: string; readonly loose: boolean };
}

const LOOSE = new Set(["BinaryExpression", "ConditionalExpression", "LogicalExpression", "TSAsExpression", "TSSatisfiesExpression", "UnaryExpression"]);
const TYPED = new Set(["TSAsExpression", "TSSatisfiesExpression", "TSTypeAssertion"]);

function returnedBy(body: Node): Node | undefined {
  if (body.type !== "BlockStatement") return body;
  const [only] = body["body"] as Node[];
  return (only?.["argument"] as Node | null | undefined) ?? undefined;
}

const paramOf = (node: Node): string => node.type === "Identifier" ? node["name"] as string : node.type === "AssignmentPattern" ? paramOf(node["left"] as Node) : "";

function walk(node: unknown, found: (at: Node) => unknown): void {
  if (Array.isArray(node)) {
    for (const one of node) walk(one, found);
    return;
  }
  if (node === null || typeof node !== "object" || typeof (node as Node).type !== "string") return;
  if (found(node as Node) === false) return;
  for (const [key, value] of Object.entries(node)) if (!SKIPPED_KEYS.has(key)) walk(value, found);
}

export function helpersIn(file: string, text: string): ReadonlyMap<string, Helper> {
  const helpers = new Map<string, Helper>();
  const parsed = parseProgram(file, text);
  if (parsed === undefined) return helpers;
  const take = (name: unknown, fn: Node): void => {
    if (typeof name !== "string" || helpers.has(name)) return;
    const body = fn["body"] as Node;
    const source = (one: Node): string => normal(text.slice(one.start, one.end));
    const returned = returnedBy(body);
    helpers.set(name, { params: (fn["params"] as Node[]).map(paramOf), body, text: source(body), async: fn["async"] === true, ...(returned === undefined ? {} : { returns: { text: source(returned), loose: LOOSE.has(returned.type) } }) });
  };
  walk(parsed.program, (at) => {
    const init = at["init"] as Node | null | undefined;
    if (at.type === "FunctionDeclaration") take((at["id"] as { name?: string } | null)?.name, at);
    else if (at.type === "VariableDeclarator" && (at["id"] as Node).type === "Identifier" && init !== null && init !== undefined && (init.type === "ArrowFunctionExpression" || init.type === "FunctionExpression")) take((at["id"] as { name: string }).name, init);
  });
  return helpers;
}

export function readThrough(text: string, params: readonly string[], args: readonly string[] = []): string {
  const named = params.filter((name) => name !== "");
  if (named.length === 0) return text;
  const names = named.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return text.replace(new RegExp(`(?<![\\w$])(?<!(?<!\\.)\\.)(${names})(?![\\w$])(\\.(?=[A-Za-z_$]))?`, "g"), (_whole, name: string, dot: string | undefined) => dot !== undefined ? "" : args[params.indexOf(name)] ?? name);
}

export function throughReturn(assertion: Node, subject: Node | undefined, text: string, helpers: ReadonlyMap<string, Helper>): string | undefined {
  let read = "";
  let from = assertion.start;
  walk(subject, (at) => {
    const awaited = at.type === "AwaitExpression";
    const call = awaited ? at["argument"] as Node : at;
    const callee = call["callee"] as Node | undefined;
    const helper = helpers.get(callee?.["name"] as string);
    if (helper?.returns === undefined || helper.async !== awaited) return true;
    const returned = readThrough(helper.returns.text, helper.params, (call["arguments"] as Node[]).map((arg) => normal(text.slice(arg.start, arg.end))));
    const enclosed = /[([,]\s*$/.test(text.slice(assertion.start, at.start)) && /^\s*[)\],]/.test(text.slice(at.end, assertion.end));
    read += text.slice(from, at.start) + (helper.returns.loose && at !== subject && !enclosed ? `(${returned})` : returned);
    from = at.end;
    return false;
  });
  return from === assertion.start ? undefined : normal(read + text.slice(from, assertion.end));
}

export interface Locals {
  readonly values: ReadonlyMap<string, string>;
  readonly gathered: ReadonlyMap<string, ReadonlyMap<string, string>>;
}

export function localsIn(fn: Node | undefined, text: string): Locals {
  const values = new Map<string, string>();
  const gathered = new Map<string, ReadonlyMap<string, string>>();
  const untyped = (node: Node): Node => TYPED.has(node.type) ? untyped(node["expression"] as Node) : node;
  const source = (node: Node): string => normal(text.slice(node.start, node.end));
  walk(fn?.["body"], (at) => {
    if (at["params"] !== undefined) return false;
    if (at.type !== "VariableDeclaration") return true;
    for (const one of at["declarations"] as Node[]) {
      const id = one["id"] as Node;
      if (one["init"] === null) continue;
      const name = id["name"] as string;
      const init = untyped(one["init"] as Node);
      values.set(name, source(init));
      if (at["kind"] !== "const" || init.type !== "ObjectExpression") continue;
      const properties = (init["properties"] as Node[]).filter((property) => property.type === "ObjectProperty" && property["computed"] !== true);
      gathered.set(name, new Map(properties.map((property) => [(property["key"] as Node)["name"] as string, source(untyped(property["value"] as Node))])));
    }
    return true;
  });
  return { values, gathered };
}

export function readGathered(text: string, was: Locals, now: Locals, declared: ReadonlySet<string>): string {
  let read = text;
  for (const [object, properties] of now.gathered) {
    for (const [name, value] of properties) {
      if (declared.has(name) || was.values.get(name) !== value) continue;
      const path = `${object}.${name}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      read = read.replace(new RegExp(`${path}(?![\\w$])`, "g"), () => name);
    }
  }
  return read;
}

export function throughCall(subject: string, helpers: ReadonlyMap<string, Helper>, takesPromise: boolean): string[] {
  const wrapped = `async () => (${subject});`;
  const parsed = parseProgram("subject.js", wrapped);
  const reads: string[] = [];
  if (parsed === undefined || parsed.errors > 0) return reads;
  const awaited = new Set<unknown>();
  walk(parsed.program, (at) => {
    if (at.type === "AwaitExpression") awaited.add(at["argument"]);
    const callee = at["callee"] as Node | undefined;
    const helper = at.type === "CallExpression" && callee?.type === "Identifier" ? helpers.get(callee["name"] as string) : undefined;
    if (helper !== undefined && (!helper.async || takesPromise || awaited.has(at))) reads.push(readThrough(helper.text, helper.params, (at["arguments"] as Node[]).map((arg) => normal(wrapped.slice(arg.start, arg.end)))));
  });
  return reads;
}
