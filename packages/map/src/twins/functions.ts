import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { parse } from "@babel/parser";

export interface NodeFunction {
  readonly node: string;
  readonly file: string;
  readonly line: number;
  readonly endLine: number;
  readonly name: string;
  readonly tokens: number;
  readonly hash: string;
  readonly code: string;
  readonly shape: readonly string[];
  readonly calls: readonly string[];
}

export type Ast = { readonly type: string; readonly start: number; readonly end: number; readonly loc: { readonly start: { readonly line: number }; readonly end: { readonly line: number } }; readonly [key: string]: unknown };
export type Token = { readonly type: unknown; readonly value?: string; readonly start: number; readonly end: number };

const SKIPPED_FOLDERS: ReadonlySet<string> = new Set(["node_modules", "dist", "testing", "test", "tests", "__fixtures__", "fixtures"]);
const SOURCE_FILE = /\.(ts|tsx|mts|mjs|js|cjs)$/;
const NOT_SOURCE = /\.d\.ts$|\.(test|spec|config)\./;
export const FUNCTION_TYPES: ReadonlySet<string> = new Set(["FunctionDeclaration", "ArrowFunctionExpression", "FunctionExpression", "ClassMethod", "ObjectMethod", "ClassPrivateMethod"]);
const CALL_TYPES: ReadonlySet<string> = new Set(["CallExpression", "OptionalCallExpression", "NewExpression"]);
const KEYWORD_NAMES: ReadonlySet<string> = new Set(["const", "let", "return", "await", "async", "if", "else", "for", "of", "in", "new", "typeof", "null", "undefined", "true", "false", "throw", "try", "catch", "this", "as", "type", "interface"]);
const LITERALS: ReadonlySet<string> = new Set(["string", "num", "template", "regexp", "bigint"]);

export function codeHash(code: string): string {
  const stripped = code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(?<!:)\/\/[^\n]*/g, "").replace(/\s+/g, " ").trim();
  return createHash("sha256").update(stripped).digest("hex");
}

export async function sourceFiles(folder: string, within = ""): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(path.join(folder, within), { withFileTypes: true })) {
    const relative = within === "" ? entry.name : `${within}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!SKIPPED_FOLDERS.has(entry.name)) found.push(...(await sourceFiles(folder, relative)));
    } else if (SOURCE_FILE.test(entry.name) && !NOT_SOURCE.test(entry.name)) {
      found.push(relative);
    }
  }
  return found;
}

function normalised(token: Token): string {
  const type = token.type as { label?: string; keyword?: string };
  if (type.label === "name") return KEYWORD_NAMES.has(token.value ?? "") ? token.value! : "I";
  if (LITERALS.has(type.label ?? "")) return "L";
  return type.keyword ?? type.label ?? "?";
}

export function nameOf(node: Ast, parent: Ast | undefined): string {
  const id = node.id as { name?: string } | null | undefined;
  if (id?.name !== undefined) return id.name;
  const key = node.key as { name?: string; value?: string; id?: { name?: string } } | undefined;
  if (key !== undefined) return key.name ?? key.value ?? key.id?.name ?? "?";
  const holder = parent?.type === "VariableDeclarator" ? (parent.id as { name?: string; value?: string } | undefined) : parent?.type === "ObjectProperty" || parent?.type === "ClassProperty" ? (parent.key as { name?: string; value?: string } | undefined) : undefined;
  return holder?.name ?? holder?.value ?? (holder === undefined ? "<anon>" : "?");
}

function calledName(node: Ast): string | undefined {
  const callee = node.callee as { type: string; name?: string; property?: { name?: string }; computed?: boolean } | undefined;
  if (callee?.type === "Identifier") return callee.name;
  if (callee?.type === "MemberExpression" || callee?.type === "OptionalMemberExpression") return callee.computed ? undefined : callee.property?.name;
  return undefined;
}

export function parseSource(source: string, file: string): { tokens: Token[]; program: Ast } | undefined {
  try {
    const parsed = parse(source, { sourceType: "module", plugins: file.endsWith(".tsx") ? ["typescript", "jsx"] : ["typescript"], tokens: true, errorRecovery: true });
    return { tokens: (parsed.tokens as Token[]).filter(({ type }) => typeof type === "object"), program: parsed.program as unknown as Ast };
  } catch {
    return undefined;
  }
}

async function functionsIn(folder: string, node: string, file: string, minTokens: number): Promise<NodeFunction[]> {
  const source = await readFile(path.join(folder, file), "utf8");
  const parsed = parseSource(source, file);
  if (parsed === undefined) return [];
  const { tokens, program } = parsed;
  const shaped = tokens.map((token) => ({ start: token.start, end: token.end, shape: normalised(token) }));
  const found: NodeFunction[] = [];
  const visit = (value: Ast, parent: Ast | undefined, enclosing: string[][]): void => {
    let inside = enclosing;
    if (FUNCTION_TYPES.has(value.type) && value.body !== undefined && value.body !== null) {
      const body = value.body as Ast;
      const calls: string[] = [];
      inside = [...enclosing, calls];
      const shape = shaped.filter(({ start, end }) => start >= body.start && end <= body.end).map(({ shape: one }) => one);
      if (shape.length >= minTokens) {
        const code = source.slice(value.start, value.end);
        found.push({ node, file, line: value.loc.start.line, endLine: value.loc.end.line, name: nameOf(value, parent), tokens: shape.length, hash: codeHash(code), code, shape, calls });
      }
    }
    if (CALL_TYPES.has(value.type)) {
      const name = calledName(value);
      if (name !== undefined) for (const calls of inside) calls.push(name);
    }
    for (const [key, child] of Object.entries(value)) {
      if (key === "loc" || key.endsWith("Comments") || key === "comments") continue;
      for (const each of Array.isArray(child) ? child : [child]) {
        if (each !== null && typeof each === "object" && typeof (each as Ast).type === "string") visit(each as Ast, value, inside);
      }
    }
  };
  visit(program, undefined, []);
  return found;
}

export async function readNodeFunctions(folder: string, node: string, minTokens = 40): Promise<NodeFunction[]> {
  const found: NodeFunction[] = [];
  for (const file of await sourceFiles(folder)) found.push(...(await functionsIn(folder, node, file, minTokens)));
  return found;
}
