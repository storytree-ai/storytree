import { execFileSync } from "node:child_process";
import path from "node:path";

import type { SourceFile } from "@storytree/map";

import { TEST_CAP, unitOf } from "./mutation.js";
import { programOf } from "./probe.js";

export interface Reach {
  tests(file: string, cap?: number): string[];
  downstream(file: string, cap?: number): string[];
  downstreamFallback?(file: string, cap?: number): string[];
  damage(file: string): number;
  sources?(test: string): string[];
  candidates?(file: string): string[];
  browser?(file: string): string[];
}

export interface CommandGraph {
  readonly reaching: ReadonlyMap<string, ReadonlySet<string>>;
  readonly dependents: ReadonlyMap<string, ReadonlySet<string>>;
}

const COMMAND_DECLARATION = /\bcommand\s*:\s*\{\s*family\s*:\s*["']([^"']+)["']\s*,\s*name\s*:\s*["']([^"']+)["']/g;

export function readCommandGraph(sources: readonly SourceFile[], tests: readonly SourceFile[]): CommandGraph {
  const declarations = new Map<string, Set<string>>();
  for (const file of sources) {
    for (const match of file.text.matchAll(COMMAND_DECLARATION)) {
      const key = `${match[1]!}\0${match[2]!}`;
      declarations.set(key, (declarations.get(key) ?? new Set()).add(file.path));
    }
  }
  const reaching = new Map<string, Set<string>>();
  const dependents = new Map<string, Set<string>>();
  for (const file of tests) {
    for (const to of commandedBy(file, declarations)) {
      reaching.set(file.path, (reaching.get(file.path) ?? new Set()).add(to));
      dependents.set(to, (dependents.get(to) ?? new Set()).add(file.path));
    }
  }
  return { reaching, dependents };
}

export const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
export const BROWSER_TEST = /\.browser\.(?:mutation-old\.)?test\.ts$/;

function selectDownstream(exact: readonly string[], ordinary: readonly string[], cap: number): { selected: string[]; fallback: string[] } {
  const selected = (exact.length > 0 ? exact : ordinary).slice(0, cap);
  const exactSet = new Set(exact);
  const fallback = exact.length === 0 ? [] : ordinary.filter((test) => !exactSet.has(test)).slice(0, Math.max(0, cap - selected.length));
  return { selected, fallback };
}

const UNSEEN_LOAD = /(?<![\w$])(?:spawn|spawnSync|execFile|execFileSync|execSync|fork)\s*\(|(?<![.\w$])exec\s*\(|\bimport\s*\(\s*(?!["'][^"'`]*["']\s*[,)])/;

export function chooseTests({ files, imports, commanded, closure, measured }: {
  readonly files: readonly SourceFile[];
  readonly imports: Map<string, Set<string>>;
  readonly commanded: CommandGraph["dependents"];
  readonly closure: (file: string, edges?: Map<string, Set<string>>) => string[];
  readonly measured: (file: string) => string[];
}): Pick<Reach, "tests" | "candidates" | "browser" | "downstream" | "downstreamFallback"> {
  const runnable = (file: string): boolean => TEST.test(file) && !BROWSER_TEST.test(file);
  const tests = (file: string, cap = TEST_CAP): string[] => {
    const reached = closure(file).filter(runnable);
    const own = [...new Set([...reached.filter((one) => unitOf(one) === unitOf(file)), ...measured(file).filter(runnable)])];
    return own.length > 0 ? own : reached.slice(0, cap);
  };
  const texts = new Map(files.map((file) => [file.path, file.text]));
  const downstream = (file: string, cap = TEST_CAP) => selectDownstream(
    [...new Set([file, ...closure(file).filter((one) => unitOf(one) === unitOf(file))].flatMap((one) => [...(commanded.get(one) ?? [])]))].filter((one) => unitOf(one) !== unitOf(file) && !BROWSER_TEST.test(one)),
    closure(file).filter((one) => runnable(one) && unitOf(one) !== unitOf(file)),
    cap,
  );
  return {
    tests,
    candidates: (file) => {
      const named = new Set(tests(file));
      const segments = file.split("/");
      const naming = (test: string): boolean => {
        const text = texts.get(test) ?? "";
        return text.includes(file) || segments.every((segment) => ["\"", "'", "`"].some((quote) => text.includes(`${quote}${segment}${quote}`)));
      };
      return [...texts.keys()].filter((test) => runnable(test) && !named.has(test) && (unitOf(test) === unitOf(file) || (unitOf(file) === undefined && naming(test))))
        .filter((test) => [test, ...closure(test, imports)].some((one) => UNSEEN_LOAD.test(texts.get(one) ?? ""))).sort();
    },
    browser: (file) => [...new Set([...closure(file), ...measured(file)])].filter((one) => BROWSER_TEST.test(one)).sort(),
    downstream: (file, cap) => downstream(file, cap).selected,
    downstreamFallback: (file, cap) => downstream(file, cap).fallback,
  };
}

function commandedBy(file: SourceFile, declarations: ReadonlyMap<string, ReadonlySet<string>>): string[] {
  const program = programOf(file.path, file.text);
  if (program === undefined) return [];
  const found = new Set<string>();
  const literal = (value: unknown): string | undefined => {
    if (value === null || typeof value !== "object") return undefined;
    const node = value as { type: string; value?: unknown };
    return node.type === "StringLiteral" && typeof node.value === "string" ? node.value : undefined;
  };
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (value === null || typeof value !== "object" || !("type" in value)) return;
    const node = value as { type: string; elements?: unknown[] };
    if (node.type === "ArrayExpression") {
      const leading: string[] = [];
      for (const element of node.elements ?? []) {
        const word = literal(element);
        if (word === undefined) break;
        leading.push(word);
      }
      for (let at = 2; at <= leading.length; at++) for (const to of declarations.get(`${leading.slice(0, at - 1).join(" ")}\0${leading[at - 1]!}`) ?? []) found.add(to);
    }
    for (const [key, child] of Object.entries(value)) if (key !== "loc" && key !== "leadingComments" && key !== "trailingComments") visit(child);
  };
  visit(program);
  return [...found];
}

export function pythonTests(root: string, file: string): string[] {
  const under = unitOf(file) ?? "";
  const holding = (pattern: string): string[] => {
    try {
      return execFileSync("git", ["grep", "--no-index", "--exclude-standard", "-l", "-E", pattern, "--", "*.py", ":(exclude,glob)**/node_modules/**"], { cwd: path.join(root, under), encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };
  if (holding("subprocess|os\\.(system|popen|spawn|exec|posix_spawn)").length === 0) return [];
  return holding("").filter((one) => /(?:^|\/)(?:test_[^/]*|[^/]*_test)\.py$/.test(one)).map((one) => path.posix.join(under, one));
}

export function testsNaming(root: string, file: string): string[] {
  try {
    const found = execFileSync("git", ["grep", "--no-index", "--exclude-standard", "-l", "-F", path.posix.basename(file), "--", "*.test.*"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    return found.split("\n").map((test) => unitOf(test)).filter((unit): unit is string => unit !== undefined);
  } catch {
    return [];
  }
}
