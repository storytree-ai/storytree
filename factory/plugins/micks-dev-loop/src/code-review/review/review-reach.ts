import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { programOf } from "../mutation/probe.js";

export const UNREACHABLE = 0;
export const FAILURE = 1;
export const ORDINARY = 2;

interface Node {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly [key: string]: unknown;
}

interface Declared {
  readonly node: Node;
  readonly id: Node;
  readonly name: string;
}

const SKIPPED = new Set(["loc", "extra", "comments", "leadingComments", "trailingComments", "innerComments"]);

function nodeOf(value: unknown): Node | undefined {
  return value !== null && typeof value === "object" && typeof (value as Node).type === "string" ? (value as Node) : undefined;
}

function endsInThrow(node: Node | undefined): boolean {
  if (node === undefined) return false;
  if (node.type === "ThrowStatement") return true;
  const body = node.type === "BlockStatement" ? (node["body"] as Node[]) : [];
  return body.at(-1)?.type === "ThrowStatement";
}

function platformGate(test: Node | undefined): boolean | undefined {
  if (test?.type !== "BinaryExpression" || !["===", "==", "!==", "!="].includes(test["operator"] as string)) return undefined;
  const sides = [nodeOf(test["left"]), nodeOf(test["right"])];
  const isPlatform = (side: Node | undefined) => side?.type === "MemberExpression" && !side["computed"]
    && nodeOf(side["object"])?.["name"] === "process" && nodeOf(side["property"])?.["name"] === "platform";
  const at = sides.findIndex(isPlatform);
  const named = at < 0 ? undefined : sides[1 - at];
  if (named?.type !== "StringLiteral") return undefined;
  const same = named["value"] === process.platform;
  return (test["operator"] as string).startsWith("!") ? !same : same;
}

function reachOfText(file: string, text: string): Uint8Array | undefined {
  const program = nodeOf(programOf(file, text));
  if (program === undefined) return undefined;
  const reach = new Uint8Array(text.length).fill(ORDINARY);
  const mark = (node: Node | undefined, level: number) => {
    if (node !== undefined) for (let at = node.start; at < node.end; at++) reach[at] = Math.min(reach[at]!, level);
  };
  const names = new Map<string, Node[]>();
  const declared: Declared[] = [];
  const exported = new Set<unknown>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    const node = nodeOf(value);
    if (node === undefined) return;
    if (node.type === "Identifier") names.set(node["name"] as string, [...(names.get(node["name"] as string) ?? []), node]);
    if (node.type === "ExportNamedDeclaration" || node.type === "ExportDefaultDeclaration") exported.add(node["declaration"]);
    if (node.type === "FunctionDeclaration" && nodeOf(node["id"]) !== undefined && !exported.has(node)) declared.push({ node, id: nodeOf(node["id"])!, name: nodeOf(node["id"])!["name"] as string });
    const only = node.type === "VariableDeclaration" && (node["declarations"] as Node[]).length === 1 ? (node["declarations"] as Node[])[0] : undefined;
    if (only !== undefined && nodeOf(only["id"])?.type === "Identifier" && !exported.has(node)) declared.push({ node, id: nodeOf(only["id"])!, name: nodeOf(only["id"])!["name"] as string });
    if (node.type === "CatchClause") mark(nodeOf(node["body"]), FAILURE);
    if (node.type === "ThrowStatement") mark(node, FAILURE);
    if (node.type === "IfStatement" || node.type === "ConditionalExpression") {
      const consequent = nodeOf(node["consequent"]);
      const alternate = nodeOf(node["alternate"]);
      const gate = platformGate(nodeOf(node["test"]));
      if (gate !== undefined) mark(gate ? alternate : consequent, UNREACHABLE);
      if (node.type === "IfStatement") for (const branch of [consequent, alternate]) if (endsInThrow(branch)) mark(branch, FAILURE);
    }
    for (const [key, child] of Object.entries(node)) if (!SKIPPED.has(key)) visit(child);
  };
  visit(program);
  for (let changed = true; changed;) {
    changed = false;
    for (const { node, id, name } of declared) {
      const refs = (names.get(name) ?? []).filter((ref) => ref !== id);
      if (refs.length === 0 || reach[node.start]! < ORDINARY) continue;
      const worst = Math.max(...refs.map((ref) => reach[ref.start]!));
      if (worst < ORDINARY) {
        mark(node, worst);
        changed = true;
      }
    }
  }
  return reach;
}

function classOf(root: string, file: string, section: string): number {
  if (/^(deleted file mode|rename from|rename to)/m.test(section)) return ORDINARY;
  const before = execFileSync("git", ["cat-file", "blob", /^index ([0-9a-f]+)\./m.exec(section)![1]!], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  const after = readFileSync(join(root, file), "utf8");
  const sides = { old: { reach: reachOfText(file, before) }, new: { reach: reachOfText(file, after) } };
  const lines = { old: before.split("\n"), new: after.split("\n") };
  const starts = (side: "old" | "new") => {
    let from = 0;
    return lines[side].map((line) => {
      const at = from;
      from += line.length + 1;
      return at;
    });
  };
  const offsets = { old: starts("old"), new: starts("new") };
  const body = section.slice(section.search(/^@@/m));
  if (!body.startsWith("@@")) return ORDINARY;
  let widest = UNREACHABLE;
  for (const hunk of body.split(/^(?=@@)/m).filter((one) => one !== "")) {
    const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(hunk);
    if (head === null) return ORDINARY;
    let at = { old: Number(head[1]), new: Number(head[2]) };
    const changed: { side: "old" | "new"; line: number; text: string }[] = [];
    for (const line of hunk.split("\n").slice(1)) {
      if (line.startsWith("-")) changed.push({ side: "old", line: at.old++, text: line.slice(1) });
      else if (line.startsWith("+")) changed.push({ side: "new", line: at.new++, text: line.slice(1) });
      else if (line.startsWith(" ")) at = { old: at.old + 1, new: at.new + 1 };
    }
    const chars = new Map<"old" | "new", { char: string; level: number }[]>([["old", []], ["new", []]]);
    for (const { side, line, text } of changed) {
      const held = lines[side][line - 1];
      if (held === undefined || held.replace(/\r$/, "") !== text.replace(/\r$/, "")) return ORDINARY;
      const reach = sides[side].reach!;
      for (let column = 0; column < held.length; column++) {
        if (/\s/.test(held[column]!)) continue;
        chars.get(side)!.push({ char: held[column]!, level: reach[offsets[side][line - 1]! + column]! });
      }
    }
    const ordinary = (side: "old" | "new") => chars.get(side)!.filter(({ level }) => level === ORDINARY).map(({ char }) => char).join("");
    const all = [...chars.get("old")!, ...chars.get("new")!];
    const level = ordinary("old") === ordinary("new") && all.some(({ level: one }) => one < ORDINARY)
      ? (all.every(({ level: one }) => one === UNREACHABLE) ? UNREACHABLE : FAILURE)
      : ORDINARY;
    widest = Math.max(widest, level);
  }
  return widest;
}

export function diffSections(diff: string): Map<string, string> {
  const sections = new Map<string, string>();
  for (const section of diff.split(/^(?=diff --git )/m)) {
    const header = /^diff --git a\/\S+ b\/(\S+)$/m.exec(section);
    if (header !== null) sections.set(header[1]!, section);
  }
  return sections;
}

export function reachOfFile(root: string, file: string, section: string | undefined): number {
  if (section === undefined) return ORDINARY;
  try {
    return classOf(root, file, section);
  } catch {
    return ORDINARY;
  }
}
