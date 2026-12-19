import { readFile } from "node:fs/promises";
import path from "node:path";

import { FUNCTION_TYPES, nameOf, parseSource, sourceFiles, type Ast } from "./functions.js";

export type StepKind = "statement" | "expression" | "window";

export interface StepFunction {
  readonly file: string;
  readonly line: number;
  readonly endLine: number;
  readonly name: string;
}

export interface Step {
  readonly fn: number;
  readonly kind: StepKind;
  readonly line: number;
  readonly endLine: number;
  readonly code: string;
  readonly tokens: readonly string[];
}

export interface NodeSteps {
  readonly node: string;
  readonly functions: readonly StepFunction[];
  readonly steps: readonly Step[];
}

export interface StepPair {
  readonly a: StepFunction;
  readonly b: StepFunction;
  readonly stepA: Step;
  readonly stepB: Step;
  readonly weight: number;
  readonly overlap: number;
  readonly shared: readonly string[];
}

export interface StepTwinOptions {
  readonly minWeight?: number | undefined;
  readonly minOverlap?: number | undefined;
}

const MIN_STEP_TOKENS = 8;
const MAX_STEP_TOKENS = 400;
const MAX_WINDOW = 3;
const TEST_IMPORT = /^node:(test|assert)/;
const NOT_WALKED: ReadonlySet<string> = new Set(["loc", "comments", "typeAnnotation", "typeParameters", "returnType", "leadingComments", "trailingComments", "innerComments"]);
const STATEMENT_DECLARATIONS: ReadonlySet<string> = new Set(["VariableDeclaration", "FunctionDeclaration", "ClassDeclaration"]);
const EXPRESSION_SLOTS: ReadonlySet<string> = new Set(["expression", "init", "argument", "test", "right", "update", "discriminant"]);

type Walked = (node: Ast, parent: Ast | undefined, key: string) => void;

function children(node: Ast, visit: (child: Ast, key: string) => void): void {
  for (const [key, value] of Object.entries(node)) {
    if (NOT_WALKED.has(key)) continue;
    for (const each of Array.isArray(value) ? value : [value]) {
      if (each !== null && typeof each === "object" && typeof (each as Ast).type === "string") visit(each as Ast, key);
    }
  }
}

function walk(node: Ast, parent: Ast | undefined, key: string, visit: Walked): void {
  visit(node, parent, key);
  children(node, (child, childKey) => walk(child, node, childKey, visit));
}

function bindings(pattern: Ast | null | undefined, into: Set<string>): void {
  if (pattern === null || pattern === undefined) return;
  if (pattern.type === "Identifier") into.add(pattern.name as string);
  else if (pattern.type === "ObjectPattern") for (const property of pattern.properties as Ast[]) bindings(property.type === "RestElement" ? (property.argument as Ast) : (property.value as Ast), into);
  else if (pattern.type === "ArrayPattern") for (const element of pattern.elements as (Ast | null)[]) bindings(element, into);
  else if (pattern.type === "AssignmentPattern") bindings(pattern.left as Ast, into);
  else if (pattern.type === "RestElement") bindings(pattern.argument as Ast, into);
  else if (pattern.type === "TSParameterProperty") bindings(pattern.parameter as Ast, into);
}

function declaredIn(fn: Ast): Set<string> {
  const declared = new Set<string>();
  walk(fn, undefined, "", (node) => {
    if (FUNCTION_TYPES.has(node.type)) for (const param of node.params as Ast[]) bindings(param, declared);
    if (node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") bindings(node.id as Ast | null, declared);
    if (node.type === "VariableDeclarator") bindings(node.id as Ast, declared);
    if (node.type === "CatchClause") bindings(node.param as Ast | null, declared);
  });
  return declared;
}

function tokensOf(nodes: readonly Ast[], declared: ReadonlySet<string>): string[] {
  const found = new Set<string>();
  for (const root of nodes) {
    walk(root, undefined, "", (node) => {
      if (node.type === "Identifier" && !declared.has(node.name as string)) found.add(node.name as string);
      else if (node.type === "StringLiteral") found.add(JSON.stringify(node.value));
      else if (node.type === "NumericLiteral") found.add(String(node.value));
      else if (node.type === "BigIntLiteral") found.add(`${String(node.value)}n`);
      else if (node.type === "RegExpLiteral") found.add(`/${String(node.pattern)}/${String(node.flags)}`);
      else if (node.type === "TemplateElement") {
        const cooked = (node.value as { cooked?: string | null }).cooked;
        if (cooked !== undefined && cooked !== null && cooked !== "") found.add(JSON.stringify(cooked));
      }
    });
  }
  return [...found];
}

const isStatement = (node: Ast, key: string): boolean =>
  node.type !== "BlockStatement" && node.type !== "EmptyStatement" && (node.type.endsWith("Statement") || STATEMENT_DECLARATIONS.has(node.type)) && key !== "init" && key !== "left";

const isExpressionRoot = (node: Ast, parent: Ast | undefined, key: string): boolean => {
  if (parent === undefined || node.type === "VariableDeclaration") return false;
  if (parent.type === "ArrowFunctionExpression") return key === "body" && node.type !== "BlockStatement";
  return /(Statement|Declarator|SwitchCase)$/.test(parent.type) && EXPRESSION_SLOTS.has(key) && !isStatement(node, key);
};

function lowerBound(starts: readonly number[], at: number): number {
  let low = 0;
  let high = starts.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (starts[middle]! < at) low = middle + 1;
    else high = middle;
  }
  return low;
}

function stepsIn(file: string, source: string, functions: StepFunction[], steps: Step[]): void {
  const parsed = parseSource(source, file);
  if (parsed === undefined) return;
  const { tokens, program } = parsed;
  if ((program.body as Ast[]).some((node) => node.type === "ImportDeclaration" && TEST_IMPORT.test((node.source as { value: string }).value))) return;
  const starts = tokens.map(({ start }) => start);
  const add = (fn: number, kind: StepKind, from: Ast, to: Ast, nodes: readonly Ast[], declared: ReadonlySet<string>): void => {
    const count = lowerBound(starts, to.end) - lowerBound(starts, from.start);
    if (count >= MIN_STEP_TOKENS && count <= MAX_STEP_TOKENS) steps.push({ fn, kind, line: from.loc.start.line, endLine: to.loc.end.line, code: source.slice(from.start, to.end), tokens: tokensOf(nodes, declared) });
  };
  const visit = (node: Ast, parent: Ast | undefined, key: string, owner: number, declared: ReadonlySet<string>): void => {
    if (owner >= 0) {
      if (isStatement(node, key)) add(owner, "statement", node, node, [node], declared);
      if (isExpressionRoot(node, parent, key)) add(owner, "expression", node, node, [node], declared);
      const list = node.type === "SwitchCase" ? node.consequent : node.type === "BlockStatement" || node.type === "StaticBlock" ? node.body : undefined;
      if (Array.isArray(list)) {
        const run = (list as Ast[]).filter((each) => isStatement(each, "body"));
        for (let from = 0; from < run.length; from++) {
          for (let length = 2; length <= MAX_WINDOW && from + length <= run.length; length++) {
            add(owner, "window", run[from]!, run[from + length - 1]!, run.slice(from, from + length), declared);
          }
        }
      }
    }
    let inner = owner;
    let innerDeclared = declared;
    if (FUNCTION_TYPES.has(node.type) && node.body !== undefined && node.body !== null) {
      inner = functions.length;
      innerDeclared = declaredIn(node);
      functions.push({ file, line: node.loc.start.line, endLine: node.loc.end.line, name: nameOf(node, parent) });
    }
    children(node, (child, childKey) => visit(child, node, childKey, inner, innerDeclared));
  };
  visit(program, undefined, "", -1, new Set());
}

export async function readNodeSteps(folder: string, node: string): Promise<NodeSteps> {
  const functions: StepFunction[] = [];
  const steps: Step[] = [];
  for (const file of await sourceFiles(folder)) stepsIn(file, await readFile(path.join(folder, file), "utf8"), functions, steps);
  return { node, functions, steps };
}

const contains = (outer: StepFunction, inner: StepFunction): boolean => outer.file === inner.file && outer.line <= inner.line && outer.endLine >= inner.endLine;

export function stepTwins(node: NodeSteps, options: StepTwinOptions = {}): StepPair[] {
  const { minWeight = 20, minOverlap = 0.7 } = options;
  const users = new Map<string, Set<number>>();
  const postings = new Map<string, number[]>();
  node.steps.forEach((step, index) => {
    for (const token of step.tokens) {
      if (!users.has(token)) users.set(token, new Set());
      users.get(token)!.add(step.fn);
      if (!postings.has(token)) postings.set(token, []);
      postings.get(token)!.push(index);
    }
  });
  const weightOf = (token: string): number => Math.log2(node.functions.length / users.get(token)!.size);
  const total = (tokens: readonly string[]): number => tokens.reduce((sum, token) => sum + weightOf(token), 0);
  const weights = node.steps.map((step) => total(step.tokens));
  const best = new Map<string, StepPair>();
  node.steps.forEach((stepA, indexA) => {
    const common = new Map<number, string[]>();
    for (const token of stepA.tokens) {
      for (const indexB of postings.get(token)!) {
        if (indexB > indexA) common.set(indexB, [...(common.get(indexB) ?? []), token]);
      }
    }
    for (const [indexB, shared] of common) {
      const stepB = node.steps[indexB]!;
      const [a, b] = [node.functions[stepA.fn]!, node.functions[stepB.fn]!];
      if (stepA.fn === stepB.fn || contains(a, b) || contains(b, a)) continue;
      const weight = total(shared);
      const overlap = weight / (weights[indexA]! + weights[indexB]! - weight);
      if (!(weight >= minWeight && overlap >= minOverlap)) continue;
      const key = `${Math.min(stepA.fn, stepB.fn)},${Math.max(stepA.fn, stepB.fn)}`;
      if (weight > (best.get(key)?.weight ?? -1)) best.set(key, { a, b, stepA, stepB, weight, overlap, shared });
    }
  });
  const label = (pair: StepPair): string => `${pair.a.file}:${pair.a.line} ${pair.b.file}:${pair.b.line}`;
  return [...best.values()].sort((x, y) => y.weight - x.weight || label(x).localeCompare(label(y)));
}
