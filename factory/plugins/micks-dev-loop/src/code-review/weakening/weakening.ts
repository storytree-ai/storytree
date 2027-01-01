import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { Storytree } from "@storytree/library";

import { inTransaction, ledgerDatabase, writeReview, type HitRow } from "../ledger/ledger.js";
import { takenWithSurvivors, unitOf, type TestRun } from "../mutation/mutation.js";
import { SlotWait, slotWaitText } from "../mutation/slot-wait.js";
import { packageOf, type Reviews, type Taken } from "../review/review.js";
import { amendmentsOf, foldAmended, libraryAmendmentsIn, type LibraryAmendment } from "./amendments.js";
import { confirmedNote, keptConfirmer, withReplayed, type Confirms } from "./confirms.js";
import { NUMBERED, sameWeakening, weakeningFound, type Quotes } from "./found.js";
import { countTexts, unmoved, type Lost } from "./moved.js";
import { impliedBy } from "./implied.js";
import { rewordedWords, shapeOf } from "./reworded.js";
import { declaredIn, reshapes, type Pins } from "./reshaped.js";
import { MIN_REPLAY_MS, replayEdited, type FailsOnChange, type Replay } from "./replay.js";
import { deletedNames, isSource } from "./deleted.js";
import { helpersIn, localsIn, readGathered, readThrough, throughCall, throughReturn, type Locals } from "./followed.js";
import { namesIn, parseProgram, SKIPPED_KEYS, sourceOf, UNPLACED_KEYS, type Node } from "./syntax.js";
import type { LostComparisons } from "./undefined-sides.js";
import { sameValue } from "./valued.js";

export const TEST_WEAKENING = "test-weakening";

const REPLAY_BUDGET_MS = 3 * 60_000;

export type WeakeningKind = "removed" | "loosened" | "re-pinned" | "skipped" | "deleted" | "fails-on-change" | "amended";

export interface Weakening {
  readonly file: string;
  readonly line: number;
  readonly kind: WeakeningKind;
  readonly test: string;
  readonly what: string;
  readonly contract?: string;
  readonly confirms?: Confirms;
  readonly names?: { readonly lost: readonly string[]; readonly added: readonly string[] };
  readonly reworded?: { readonly lost: readonly string[]; readonly added: readonly string[] };
  readonly reshaped?: { readonly was: string; readonly now: string };
  readonly quotes?: Quotes;
  readonly folds?: readonly { readonly file: string; readonly kind: WeakeningKind; readonly what: string; readonly quotes?: Quotes }[];
}

export type WeakeningReport =
  | {
    readonly ran: true;
    readonly weakenings: readonly Weakening[];
    readonly tests: readonly string[];
    readonly edited: number;
    readonly replayed: number;
    readonly passed?: readonly string[];
    readonly notRun: readonly { readonly file: string; readonly why: string }[];
    readonly ms: number;
    readonly waitedMs?: number;
  }
  | { readonly ran: false; readonly reason: string };

const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const TEST_CALLS = new Set(["test", "it", "describe", "suite"]);
const SUITE_CALLS = new Set(["describe", "suite"]);
const STRICT = new Set(["equal", "strictEqual", "deepEqual", "deepStrictEqual", "partialDeepStrictEqual", "throws", "rejects", "toBe", "toEqual", "toStrictEqual", "toThrow", "toHaveLength", "toBeNull", "toBeUndefined"]);
const CUTTING = new Set<unknown>(["slice", "subarray", "substring", "substr", "split"]);
const EXPECTING = new Set(["equal", "strictEqual", "deepEqual", "deepStrictEqual", "partialDeepStrictEqual", "notEqual", "notStrictEqual", "notDeepEqual", "notDeepStrictEqual", "toBe", "toEqual", "toStrictEqual", "toHaveLength"]);

interface Assertion {
  readonly method: string;
  readonly takesPromise?: boolean;
  readonly settles?: string | undefined;
  readonly subject: string;
  readonly expected?: string;
  readonly literal: boolean;
  readonly text: string;
  readonly line: number;
  readonly at: number;
  readonly names: ReadonlySet<string>;
  readonly expectedNames?: ReadonlySet<string>;
  readonly shape: string;
  readonly leaves: readonly string[];
  readonly parts: Pins["parts"];
}

interface TestCase {
  readonly file: string;
  readonly title: string;
  readonly id?: string;
  readonly contract?: string;
  readonly suite: boolean;
  readonly line: number;
  readonly declared: ReadonlySet<string>;
  readonly locals: Locals;
  skipped: boolean;
  readonly assertions: Assertion[];
}

function literal(node: Node | undefined): boolean {
  if (node === undefined) return false;
  switch (node.type) {
    case "StringLiteral": case "NumericLiteral": case "BooleanLiteral": case "NullLiteral": case "BigIntLiteral": return true;
    case "TemplateLiteral": return (node["expressions"] as Node[]).length === 0;
    case "Identifier": return (node as unknown as { name: string }).name === "undefined";
    case "UnaryExpression": return literal(node["argument"] as Node);
    case "ArrayExpression": return (node["elements"] as (Node | null)[]).every((one) => one !== null && literal(one));
    case "ObjectExpression": return (node["properties"] as Node[]).every((one) => one.type === "ObjectProperty" && literal(one["value"] as Node));
    default: return false;
  }
}

const nameOf = (node: Node | undefined): string | undefined => node?.type === "Identifier" ? (node as unknown as { name: string }).name : undefined;
const propertyOf = (node: Node): string | undefined => node.type === "MemberExpression" && node["computed"] !== true ? nameOf(node["property"] as Node) : undefined;

function assertionIn(node: Node, text: string): Assertion | undefined {
  const source = (one: Node): string => sourceOf(one, text);
  const callee = node["callee"] as Node;
  const args = node["arguments"] as Node[];
  const names = namesIn(node);
  const form = shapeOf(node);
  if (nameOf(callee) === "assert") return { ...form, method: "assert", parts: args.slice(0, 1) as Node[], subject: args[0] === undefined ? "" : source(args[0]), literal: false, text: source(node), line: node.loc.start.line, at: node.start, names };
  const method = propertyOf(callee);
  if (method === undefined) return undefined;
  const object = callee["object"] as Node;
  if (nameOf(object) === "assert" || propertyOf(object) === "assert") {
    const expected = EXPECTING.has(method) ? args[1] : undefined;
    return { ...form, method, takesPromise: method === "rejects" || method === "doesNotReject", parts: args.slice(0, method === "ok" ? 1 : 2) as Node[], subject: args[0] === undefined ? "" : source(args[0]), ...(expected === undefined ? {} : { expected: source(expected) }), literal: literal(expected), text: source(node), line: node.loc.start.line, at: node.start, names, ...(expected === undefined ? {} : { expectedNames: namesIn(expected) }) };
  }
  let target = object;
  let negated = false;
  let settles: string | undefined;
  while (target.type === "MemberExpression" && ["not", "resolves", "rejects"].includes(propertyOf(target) ?? "")) {
    negated ||= propertyOf(target) === "not";
    if (propertyOf(target) !== "not") settles = propertyOf(target);
    target = target["object"] as Node;
  }
  if (target.type !== "CallExpression" || nameOf(target["callee"] as Node) !== "expect") return undefined;
  const subject = (target["arguments"] as Node[])[0];
  const expected = EXPECTING.has(method) ? args[0] : undefined;
  return { ...form, method: negated ? `not.${method}` : method, takesPromise: settles !== undefined, settles, parts: [subject, args[0]].filter((one): one is Node => one !== undefined), subject: subject === undefined ? "" : source(subject), ...(expected === undefined ? {} : { expected: source(expected) }), literal: literal(expected), text: source(node), line: node.loc.start.line, at: node.start, names, ...(expected === undefined ? {} : { expectedNames: namesIn(expected) }) };
}

function pinnedIn(assertion: Assertion, text: string, read: (part: string) => string = (part) => part): string {
  return JSON.stringify(assertion.parts.map((part) => read(sourceOf(part, text))));
}

function countAssertions(file: string, text: string): ReadonlyMap<string, number> {
  const parsed = parseProgram(file, text);
  if (parsed === undefined) return new Map();
  const counts = new Map(countTexts(parsed.program, SKIPPED_KEYS, (call) => assertionIn(call as Node, text)?.text));
  const helpers = helpersIn(file, text);
  const readings: ((call: Node, own: Assertion) => string | undefined)[] = [(_call, own) => own.text, (call, own) => throughReturn(call, own.parts[0], text, helpers)];
  for (const helper of helpers.values()) {
    for (const reading of readings) {
      const read = countTexts(helper.body, SKIPPED_KEYS, (call) => {
        const own = assertionIn(call as Node, text);
        const one = own === undefined ? undefined : reading(call as Node, own);
        const dropped = one === undefined ? undefined : readThrough(one, helper.params);
        return dropped === own?.text ? undefined : dropped;
      });
      for (const [assertion, times] of read) counts.set(assertion, (counts.get(assertion) ?? 0) + times);
    }
  }
  return counts;
}

function hoistedNames(file: string, before: string | undefined, after: string | undefined): ReadonlyMap<string, string> {
  const renames = new Map<string, string>();
  if (before === undefined || after === undefined) return renames;
  const old = parseProgram(file, before);
  const now = parseProgram(file, after);
  if (old === undefined || now === undefined) return renames;
  const declared = (parsed: { program: Node }, source: string): Map<string, string> => {
    const found = new Map<string, string>();
    const visit = (node: unknown): void => {
      if (Array.isArray(node)) {
        for (const one of node) visit(one);
        return;
      }
      if (node === null || typeof node !== "object" || typeof (node as Node).type !== "string") return;
      const at = node as Node;
      const name = at.type === "VariableDeclarator" ? nameOf(at["id"] as Node) : undefined;
      const init = at["init"] as Node | null | undefined;
      if (name !== undefined && init !== null && init !== undefined && !found.has(name)) found.set(name, sourceOf(init, source));
      for (const [key, value] of Object.entries(at)) if (!SKIPPED_KEYS.has(key)) visit(value);
    };
    visit(parsed.program);
    return found;
  };
  const was = declared(old, before);
  const is = declared(now, after);
  for (const [name, init] of was) {
    if (is.has(name)) continue;
    const named = [...is].find(([other, text]) => text === init && !was.has(other));
    if (named !== undefined) renames.set(name, named[0]);
  }
  return renames;
}

function renamedIn(text: string, renames: ReadonlyMap<string, string>): string {
  if (renames.size === 0) return text;
  const names = [...renames.keys()].map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return text.replace(new RegExp(`(?<![\\w$.])(?:${names})(?![\\w$])`, "g"), (name) => renames.get(name) ?? name);
}

const minus = (names: ReadonlySet<string> | undefined, other: ReadonlySet<string> | undefined): string[] => [...names ?? []].filter((name) => !other?.has(name));

function readTests(file: string, text: string): TestCase[] {
  const parsed = parseProgram(file, text);
  if (parsed === undefined) return [];
  const program = parsed.program;
  const tests: TestCase[] = [];
  const visit = (node: unknown, within: TestCase | undefined): void => {
    if (Array.isArray(node)) {
      for (const one of node) visit(one, within);
      return;
    }
    if (node === null || typeof node !== "object" || typeof (node as Node).type !== "string") return;
    const at = node as Node;
    if (at.type === "CallExpression") {
      const callee = at["callee"] as Node;
      const args = at["arguments"] as Node[];
      const base = nameOf(callee) ?? (callee.type === "MemberExpression" ? nameOf(callee["object"] as Node) : undefined);
      const modifier = callee.type === "MemberExpression" ? propertyOf(callee) : undefined;
      const title = args[0]?.type === "StringLiteral" ? (args[0] as unknown as { value: string }).value
        : args[0]?.type === "TemplateLiteral" && (args[0]["expressions"] as Node[]).length === 0 ? text.slice(args[0].start + 1, args[0].end - 1) : undefined;
      if (base !== undefined && TEST_CALLS.has(base) && (modifier === undefined || ["skip", "todo", "only"].includes(modifier)) && title !== undefined) {
        const options = args.slice(1).find((one) => one.type === "ObjectExpression");
        const flagged = (options?.["properties"] as Node[] | undefined)?.some((one) => one.type === "ObjectProperty" && ["skip", "todo"].includes(nameOf(one["key"] as Node) ?? (one["key"] as { value?: string }).value ?? "")
          && !((one["value"] as Node).type === "BooleanLiteral" && (one["value"] as unknown as { value: boolean }).value === false)) ?? false;
        const id = NUMBERED.exec(title)?.[0];
        const contract = id ?? within?.contract;
        const body = args.find((arg) => arg.type === "ArrowFunctionExpression" || arg.type === "FunctionExpression");
        const one: TestCase = {
          file, title, declared: declaredIn(body), locals: localsIn(body, text), ...(id === undefined ? {} : { id }), ...(contract === undefined ? {} : { contract }), suite: SUITE_CALLS.has(base), line: at.loc.start.line,
          skipped: modifier === "skip" || modifier === "todo" || flagged || (within?.skipped ?? false), assertions: [],
        };
        tests.push(one);
        const context = nameOf((body?.["params"] as Node[] | undefined)?.[0]);
        if (body !== undefined) visit(body["body"], one);
        if (context !== undefined && within !== one) {
          const skips = (node: unknown): boolean => {
            if (Array.isArray(node)) return node.some(skips);
            if (node === null || typeof node !== "object" || typeof (node as Node).type !== "string") return false;
            const call = node as Node;
            if (call.type === "CallExpression" && (call["callee"] as Node).type === "MemberExpression" && nameOf((call["callee"] as Node)["object"] as Node) === context && ["skip", "todo"].includes(propertyOf(call["callee"] as Node) ?? "")) return true;
            return Object.entries(call).some(([key, value]) => !SKIPPED_KEYS.has(key) && skips(value));
          };
          if (body !== undefined && skips(body["body"])) one.skipped = true;
        }
        return;
      }
      const found = within === undefined ? undefined : assertionIn(at, text);
      if (found !== undefined) within!.assertions.push(found);
    }
    for (const [key, value] of Object.entries(at)) if (!SKIPPED_KEYS.has(key)) visit(value, within);
  };
  visit(program, undefined);
  return tests;
}

function words(title: string): string {
  return title.replace(NUMBERED, "").replace(/^\s*·?\s*/, "").trim();
}

function holds(outer: string, inner: string): boolean {
  if (inner === "") return false;
  const escaped = inner.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w$.])${escaped}(?![\\w$])`).test(outer);
}

function unpaired(was: readonly Assertion[], now: readonly Assertion[]): { readonly added: Assertion[]; readonly removed: readonly Assertion[] } {
  const added = [...now];
  const removed: Assertion[] = [];
  for (const assertion of was) {
    const at = added.findIndex(({ text }) => text === assertion.text);
    if (at === -1) removed.push(assertion);
    else added.splice(at, 1);
  }
  return { added, removed };
}

const repins = (gone: Assertion) => ({ subject, method }: Assertion): boolean => subject === gone.subject && method === gone.method;

const loosens = (gone: Assertion) => ({ subject, text, method }: Assertion): boolean => (subject === gone.subject || holds(text, gone.subject)) && STRICT.has(gone.method) && !STRICT.has(method);

const lengthens = (gone: Assertion) => ({ method, settles, expected, parts }: Assertion): boolean => method === gone.method && settles === gone.settles
  && (expected !== undefined
    ? expected === gone.expected || (gone.expected !== undefined && sameValue(gone.parts.at(-1)!, parts.at(-1)!))
    : /^(?:not\.)?(?:match|doesNotMatch|throws|rejects|toContain|toContainEqual|toMatch|toMatchObject|toThrow)$/.test(method) && parts[1] !== undefined && sameSyntax(gone.parts[1], parts[1])
      && !((method === "throws" || method === "rejects") && (parts[1].type === "StringLiteral" || parts[1].type === "TemplateLiteral")))
  && !sameSyntax(gone.parts[0], parts[0]) && sameSyntax(gone.parts[0], parts[0], "calls");

function pairing(old: readonly TestCase[], now: readonly TestCase[]): (one: TestCase) => TestCase | undefined {
  const oldTitles = new Set(old.map(({ title }) => title));
  const paired = new Set<TestCase>();
  return (one) => {
    const free = now.filter((candidate) => !paired.has(candidate) && candidate.suite === one.suite);
    const sameFileFirst = (list: TestCase[]): TestCase | undefined => list.find(({ file }) => file === one.file) ?? list[0];
    const fresh = free.filter(({ title }) => !oldTitles.has(title));
    const match = sameFileFirst(free.filter(({ title }) => title === one.title))
      ?? sameFileFirst(fresh.filter(({ id }) => one.id !== undefined && id === one.id))
      ?? sameFileFirst(fresh.filter(({ title }) => words(title) !== "" && words(title) === words(one.title)))
      ?? sameFileFirst(fresh.filter(({ assertions }) => assertions.some(({ text }) => one.assertions.some((kept) => kept.text === text))));
    if (match !== undefined) paired.add(match);
    return match;
  };
}

export function scanWeakenings(before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>, count?: (file: string, id: string) => { before: number; after: number }, lost: Map<Weakening, LostComparisons> = new Map()): Weakening[] {
  const old = Object.entries(before).flatMap(([file, text]) => readTests(file, text));
  const now = Object.entries(after).flatMap(([file, text]) => readTests(file, text));
  const pair = pairing(old, now);
  const confirmed = keptConfirmer(before, after, countAssertions);
  const declared = new Map<string, ReturnType<typeof helpersIn>>();
  const helpersAfter = (file: string): ReturnType<typeof helpersIn> => {
    if (!declared.has(file)) declared.set(file, helpersIn(file, after[file] ?? ""));
    return declared.get(file)!;
  };
  const found: Weakening[] = [];
  const losing = (weakening: Weakening, file: string, gone: readonly Assertion[]): void => {
    found.push(weakening);
    lost.set(weakening, { file, at: gone.filter(({ parts }) => !parts.some(literal)).map(({ at }) => at) });
  };
  const unreplaced: Lost<{ match: TestCase; from: string; gone: Assertion; under: { contract?: string }; reworded?: Assertion; reshaped?: Assertion }>[] = [];
  for (const one of old) {
    const match = pair(one);
    const under = one.contract === undefined ? {} : { contract: one.contract };
    if (match === undefined) {
      if (one.suite) continue;
      const counted = one.id === undefined || count === undefined ? undefined : count(one.file, one.id);
      losing({
        file: one.file, line: one.line, kind: "deleted", test: one.title, ...under, ...confirmed(one.assertions.map(({ text }) => text)),
        what: `${one.id === undefined ? "test" : "numbered test"} "${one.title}" is deleted${counted === undefined ? "" : `: contract ${one.id} has ${counted.after} numbered test${counted.after === 1 ? "" : "s"}, ${counted.before} before`}`,
      }, one.file, one.assertions);
      continue;
    }
    if (!one.skipped && match.skipped) found.push({ file: match.file, line: match.line, kind: "skipped", test: match.title, ...under, what: `"${match.title}" is now skipped or todo` });
    const { added, removed } = unpaired(one.assertions, match.assertions);
    const gained = [...added];
    const take = (candidate: Assertion | undefined): Assertion | undefined => {
      if (candidate !== undefined) added.splice(added.indexOf(candidate), 1);
      return candidate;
    };
    const unkept = removed.filter((gone) => take(added.find(({ subject, method, expected }) => subject === gone.subject && method === gone.method && expected === gone.expected)) === undefined)
      .filter((gone) => take(added.find(({ subject, method, expected, parts }) => subject === gone.subject && method === gone.method && expected !== undefined && gone.expected !== undefined && sameValue(gone.parts.at(-1)!, parts.at(-1)!))) === undefined)
      .filter((gone) => !gained.some((now) => impliedBy(gone, now, before[one.file]!, after[match.file]!)));
    for (const gone of unkept) {
      const same = take(added.find(repins(gone)));
      if (same !== undefined) {
        if (gone.literal && same.expected !== gone.expected && !(STRICT.has(gone.method) && same.literal && onlyGains(gone.parts.at(-1)!, same.parts.at(-1)!))) losing({ file: match.file, line: same.line, kind: "re-pinned", test: match.title, ...under, ...confirmed([gone.text]), what: `\`${same.text}\` expects \`${same.expected}\` where it expected \`${gone.expected}\``, names: { lost: minus(gone.expectedNames, same.expectedNames), added: minus(same.expectedNames, gone.expectedNames) } }, one.file, [gone]);
        continue;
      }
      const looser = take(added.find(loosens(gone)));
      if (looser !== undefined) {
        losing({ file: match.file, line: looser.line, kind: "loosened", test: match.title, ...under, ...confirmed([gone.text]), what: `\`${gone.text}\` is loosened to \`${looser.text}\``, names: { lost: minus(gone.names, looser.names), added: [] } }, one.file, [gone]);
        continue;
      }
      if (take(added.find(({ subject }) => subject === gone.subject && gone.subject !== "")) !== undefined) continue;
      if (!gained.some((now) => repins(gone)(now) || loosens(gone)(now)) && take(added.find(lengthens(gone))) !== undefined) continue;
      const calls = helpersAfter(match.file);
      if (take(added.find((candidate) => candidate.method === gone.method && candidate.expected === gone.expected && throughCall(candidate.subject, calls, candidate.takesPromise === true).some((read) => holds(read, gone.subject)))) !== undefined) continue;
      const lostPins = pinnedIn(gone, before[one.file]!);
      if (take(added.find((candidate) => candidate.method === gone.method && pinnedIn(candidate, after[match.file]!, (part) => readGathered(part, one.locals, match.locals, match.declared)) === lostPins)) !== undefined) continue;
      const reworded = take(added.find(({ method, shape }) => method === gone.method && shape === gone.shape));
      const reshaped = reworded === undefined ? take(added.find((candidate) => reshapes(gone, candidate, new Set(minus(one.declared, match.declared))))) : undefined;
      unreplaced.push({ entry: { match, from: one.file, gone, under, ...(reworded === undefined ? {} : { reworded }), ...(reshaped === undefined ? {} : { reshaped }) }, file: match.file, from: one.file, text: gone.text });
    }
  }
  const hoisted = new Map<string, ReadonlyMap<string, string>>();
  const renames = (file: string): ReadonlyMap<string, string> => {
    if (!hoisted.has(file)) hoisted.set(file, hoistedNames(file, before[file], after[file]));
    return hoisted.get(file)!;
  };
  for (const { match, from, gone, under, reworded, reshaped } of unmoved(unreplaced, before, after, countAssertions, (file, text) => renamedIn(text, renames(file)))) {
    losing({ file: match.file, line: match.line, kind: "removed", test: match.title, ...under, ...confirmed([gone.text]), what: reworded === undefined ? `\`${gone.text}\` is gone, and no assertion on \`${gone.subject}\` replaces it` : `\`${gone.text}\` is reworded to \`${reworded.text}\``, names: { lost: reworded === undefined ? [...gone.names] : minus(gone.names, reworded.names), added: [] }, ...(reworded === undefined ? {} : { reworded: rewordedWords(gone, reworded) }), ...(reshaped === undefined ? {} : { reshaped: { was: gone.text, now: reshaped.text } }) }, from, [gone]);
  }
  return found.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

function numbered(root: string, file: string, id: string, at?: string): number {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = `(test|it|describe)(\\.(skip|todo|only))?[[:space:]]*\\([[:space:]]*["'\`]${escaped}([^0-9.]|$)`;
  try {
    const out = execFileSync("git", ["grep", "-h", "-o", "-E", ...(at === undefined ? ["--untracked"] : []), pattern, ...(at === undefined ? [] : [at]), "--", unitOf(file) ?? "."], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    return out.split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
}

function keptInOrder<T>(was: readonly T[], now: readonly T[], same: (a: T, b: T) => boolean, mayAdd: (one: T, kept: number) => boolean = () => true): boolean {
  let at = 0;
  for (const one of now) {
    if (at < was.length && same(was[at]!, one)) at++;
    else if (!mayAdd(one, at)) return false;
  }
  return at === was.length;
}

function calledName(callee: Node): unknown {
  const at = (callee["property"] ?? callee) as { name?: unknown; value?: unknown };
  return at.name ?? at.value;
}

function sameSyntax(a: unknown, b: unknown, grows: "none" | "file" | "calls" = "none"): boolean {
  const same = (was: unknown, now: unknown): boolean => sameSyntax(was, now, grows);
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((one, at) => same(one, b[at]));
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return a === b;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)].filter((key) => !UNPLACED_KEYS.has(key)));
  const type = (a as Node).type;
  return [...keys].every((key) => {
    const was = (a as Record<string, unknown>)[key];
    const now = (b as Record<string, unknown>)[key];
    if (grows === "calls" && (type === "CallExpression" || type === "OptionalCallExpression") && key === "arguments" && !CUTTING.has(calledName((a as Node)["callee"] as Node))) return (was as unknown[]).every((one, at) => same(one, (now as unknown[])[at]));
    if (grows === "file" && ((type === "ArrayExpression" && key === "elements") || (type === "ImportDeclaration" && key === "specifiers"))) return keptInOrder(was as unknown[], now as unknown[], same);
    if (grows === "file" && type === "VariableDeclarator" && key === "init" && (was as Node | null)?.type === "ObjectExpression" && (now as Node | null)?.type === "ObjectExpression") return entriesGained((was as Node)["properties"] as Node[], (now as Node)["properties"] as Node[]);
    return same(was, now);
  });
}

function entryName(entry: Node): string | undefined {
  if (entry["computed"] !== false) return undefined;
  const key = entry["key"] as { name?: string; value?: unknown };
  return key.name ?? String(key.value);
}

function entriesGained(was: readonly Node[], now: readonly Node[]): boolean {
  const names = was.map(entryName);
  return keptInOrder(was, now, (a, b) => sameSyntax(a, b, "file"), (one, kept) => {
    const name = entryName(one);
    return name !== undefined && !names.includes(name) && !names.slice(0, kept).includes(undefined);
  });
}

function listGained(was: Node, now: Node): boolean {
  if (was.type !== "ArrayExpression" || now.type !== "ArrayExpression") return false;
  const items = was["elements"] as unknown[];
  return items.length > 0 && keptInOrder(items, now["elements"] as unknown[], sameSyntax);
}

function onlyGains(was: Node, now: Node): boolean {
  if (was.type !== "ObjectExpression" || now.type !== "ObjectExpression") return listGained(was, now);
  const held = was["properties"] as Node[];
  const properties = now["properties"] as Node[];
  return held.length === properties.length && held.every((one, at) => {
    const other = properties[at]!;
    return sameSyntax(one, other) || (one.type === "ObjectProperty" && other.type === "ObjectProperty" && one["computed"] === other["computed"] && sameSyntax(one["key"], other["key"]) && listGained(one["value"] as Node, other["value"] as Node));
  });
}

function addable(node: Node): boolean {
  if (node.type === "ImportDeclaration") return true;
  const call = node["expression"] as Node | undefined;
  if (node.type !== "ExpressionStatement" || call?.type !== "CallExpression") return false;
  const callee = call["callee"] as Node;
  const base = nameOf(callee) ?? (callee.type === "MemberExpression" ? nameOf(callee["object"] as Node) : undefined);
  return base !== undefined && TEST_CALLS.has(base);
}

function grownOnly(file: string, before: string, after: string): boolean {
  const old = parseProgram(file, before);
  const now = parseProgram(file, after);
  if (old === undefined || now === undefined || old.errors > 0 || now.errors > 0) return false;
  return keptInOrder(old.program["body"] as Node[], now.program["body"] as Node[], (a, b) => sameSyntax(a, b, "file"), addable);
}

function titleOf(name: string): string {
  return /^.*?:(?:\d+|undefined):(?:\d+|undefined) ([\s\S]*)$/.exec(name)?.[1] ?? name;
}

async function failsOnChange(replay: Replay, file: string, before: string, own: string | undefined, result: Awaited<ReturnType<TestRun>>, mine: Awaited<ReturnType<TestRun>> | undefined, names?: readonly string[]): Promise<FailsOnChange | undefined> {
  if (own !== undefined && grownOnly(file, before, own)) return undefined;
  const { rerun, left, notRun } = replay;
  const held = readTests(file, before);
  const titles = (one: Awaited<ReturnType<TestRun>>): string[] => one.timedOut ? [...(names ?? held.map(({ title }) => title))] : [...new Set((one.failing ?? []).map(titleOf).filter((title) => !TEST.test(title)))];
  if (left() <= 0) {
    notRun.push({ file, why: "its replay failed, and the report's time ran out before the failure was confirmed" });
    return undefined;
  }
  const again = await rerun();
  if (again.timedOut && !result.timedOut) {
    notRun.push({ file, why: "its replay failed, and the run confirming the failure timed out" });
    return undefined;
  }
  if (again.passed) return undefined;
  const first = titles(result);
  const ownFailing = new Set(mine === undefined ? [] : titles(mine));
  const twice = new Set(titles(again));
  const pair = pairing(held, own === undefined ? [] : readTests(file, own));
  const retitledFailing = new Set(held.flatMap((one) => ownFailing.has(pair(one)?.title ?? "") ? [one.title] : []));
  const failing = first.filter((title) => twice.has(title) && !ownFailing.has(title) && !retitledFailing.has(title));
  if (first.length === 0 ? mine !== undefined && !mine.passed : failing.length === 0) return undefined;
  const numbers = new Set(failing.flatMap((title) => NUMBERED.exec(title)?.[0] ?? []));
  const weakening: Weakening = {
    file, line: 1, kind: "fails-on-change", test: failing[0] ?? "",
    what: `${file}'s origin/main version fails on the change's code${failing.length === 0 ? "" : `: ${failing.map((title) => `"${title}"`).join(", ")}`}, so the change alters what it protected`,
    quotes: { titles: failing, held: held.map(({ title }) => title).filter((title) => numbers.has(NUMBERED.exec(title)?.[0] ?? "")) },
  };
  const under = new Map(held.map(({ title, contract }) => [title, contract]));
  return {
    weakening,
    tests: (first.length === 0 ? held.map(({ title }) => title) : failing).map((title) => {
      const contract = under.get(title) ?? NUMBERED.exec(title)?.[0];
      return { title, ...(contract === undefined ? {} : { contract }) };
    }),
  };
}

export async function weakeningReport(root: string, base: string, options: { run?: TestRun; scratch?: string; budgetMs?: number; deadline?: number; now?: () => number; amended?: readonly LibraryAmendment[]; slotWait?: SlotWait } = {}): Promise<WeakeningReport> {
  const now = options.now ?? Date.now;
  const started = now();
  const slotWait = options.slotWait ?? new SlotWait();
  const waitedBefore = slotWait.total;
  const ownLeft = (): number => (options.budgetMs ?? REPLAY_BUDGET_MS) - (now() - started) + slotWait.total - waitedBefore;
  const sharedLeft = (): number => (options.deadline ?? Infinity) + slotWait.total - now();
  const git = (...args: string[]): string => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const kindOf = (file: string): string => TEST.test(file) ? "test" : path.posix.basename(file);
  const listed = git("diff", "--name-status", "-M", base).split("\n").filter(Boolean).map((line) => line.split("\t") as [string, string, string | undefined]);
  const moved = new Map(listed.flatMap(([, from, to]) => to === undefined ? [] : [[from, to] as const]));
  const diff = listed
    .flatMap(([status, from, to]) => {
      if (to === undefined) return [{ status, file: from, from }];
      return kindOf(from) === kindOf(to) ? [{ status, file: to, from }] : [{ status: "D", file: from, from }, { status: "A", file: to, from: to }];
    })
    .filter(({ file }) => !file.split("/").includes("node_modules"));
  const changed = diff.filter(({ file }) => TEST.test(file));
  const amendments = diff.filter(({ status, file }) => status !== "A" && path.posix.basename(file) === "plan.json")
    .flatMap(({ status, file, from }) => amendmentsOf(file, git("show", `${base}:${from}`), status === "D" || !existsSync(path.join(root, file)) ? undefined : readFileSync(path.join(root, file), "utf8")))
    .concat(libraryAmendmentsIn(root, options.amended ?? []));
  const failed = new Map<Weakening, { title: string; contract?: string }[]>();
  const before: Record<string, string> = {};
  const after: Record<string, string> = {};
  const renamedFrom: Record<string, string> = {};
  for (const { status, file, from } of changed) {
    if (status !== "A") {
      before[file] = git("show", `${base}:${from}`);
      renamedFrom[file] = from;
    }
    if (status !== "D" && existsSync(path.join(root, file))) after[file] = readFileSync(path.join(root, file), "utf8");
  }
  const lost = new Map<Weakening, LostComparisons>();
  const weakenings = scanWeakenings(before, after, (file, id) => ({ before: numbered(root, file, id, base), after: numbered(root, file, id) }), lost);
  const edited = Object.keys(before);
  const { replayed, passed, notRun, met } = edited.length === 0 ? { replayed: 0, passed: new Set<string>(), notRun: [], met: new Map<string, ReadonlySet<number>>() } : await replayEdited(root, { before, after, renamedFrom, moved, weakenings, failed, lost }, { ...options, slotWait, left: () => Math.min(ownLeft(), sharedLeft()), within: () => options.deadline === undefined ? Math.max(ownLeft(), MIN_REPLAY_MS) : sharedLeft(), failsOnChange });
  const deleted: ReadonlySet<string> | undefined = amendments.some(({ retired }) => retired) ? deletedNames(root, base, diff.filter(({ status, from }) => status !== "A" && isSource(from)).map(({ from }) => from)) : undefined;
  return { ran: true, weakenings: foldAmended(withReplayed(weakenings, passed, lost, met), amendments, failed, deleted), tests: changed.map(({ file }) => file), edited: edited.length, replayed, passed: [...passed], notRun, ms: now() - started, ...slotWait.since(waitedBefore) };
}

export function weakeningText(report: WeakeningReport, folder?: string): string {
  const name = folder === undefined ? "Weakened-test report" : `Weakened-test report on the checkout ${folder}`;
  if (!report.ran) return `${name}: not run (${report.reason}). Nothing of it is recorded, and nothing waits on it.`;
  const replays = `${report.edited} test file${report.edited === 1 ? "" : "s"} edited or deleted, ${report.replayed} replayed from origin/main on the change's code`;
  const waited = report.waitedMs === undefined ? [] : [`The report ${slotWaitText(report.waitedMs)}.`];
  const passed = (report.passed ?? []).map((file) => `  passed  ${file}: its origin/main version passes on the change's code, so an earlier fails-on-change hit on it can be rejected as no weakening`);
  if (report.weakenings.length === 0) return [`${name}: none in the change's tests (${replays}), in ${Math.round(report.ms / 1000)} s.`, ...waited, ...passed, ...report.notRun.map(({ file, why }) => `  not run  ${file}: ${why}`)].join("\n");
  return [
    `${name}: ${report.weakenings.length} weakening${report.weakenings.length === 1 ? "" : "s"} in the change's tests (${replays}), in ${Math.round(report.ms / 1000)} s.`,
    ...waited,
    "Each is recorded as a hit with this review for the implementer to answer, or, when its earlier hit was rejected and that rejection accepted, is listed but not raised again: restore the test, or reject the hit with the reason behind it. Judge each rejection sceptically, and say why you accept one: a reason is a claim to check against the diff, not a defence. A flaky-test fix that changes what a test checks is the owner's call, raised as a question (ADR-1352 D1), never cleared by the lane's own investigation. A rejection claiming no weakening at all counts only when this report confirms it, as the lines marked confirmed below do (`quality answer <hit> rejected --no-weakening`).",
    ...report.weakenings.map(({ file, line, kind, what, confirms }) => `  ${file}:${line}  ${kind}  ${what}${confirmedNote(confirms)}`),
    ...passed,
    ...report.notRun.map(({ file, why }) => `  not run  ${file}: ${why}`),
  ].join("\n");
}

export interface KeptWeakenings {
  readonly own?: WeakeningReport;
  readonly outside: readonly { readonly folder: string; readonly report: WeakeningReport }[];
}

type Pool = Awaited<ReturnType<typeof ledgerDatabase>>;

export async function recordWeakenings(server: Pick<Storytree, "ownDatabase">, project: string, change: string, iteration: number): Promise<HitRow[]> {
  const pool: Pool = await ledgerDatabase(server);
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query<{ weakenings: KeptWeakenings | null; recorded: boolean }>(
      "SELECT report->'weakenings' AS weakenings, coalesce((report->>'weakeningsRecorded')::boolean, false) AS recorded FROM quality_mutations WHERE project = $1 AND change = $2 AND iteration = $3 FOR UPDATE",
      [project, change, iteration],
    );
    const kept = rows[0];
    if (kept === undefined || kept.weakenings === null || kept.recorded) return [];
    const reports = [
      ...(kept.weakenings.own === undefined ? [] : [{ folder: undefined as string | undefined, report: kept.weakenings.own }]),
      ...kept.weakenings.outside.map(({ folder, report }) => ({ folder: folder as string | undefined, report })),
    ].filter(({ report }) => report.ran) as { folder: string | undefined; report: Extract<WeakeningReport, { ran: true }> }[];
    const { rows: earlier } = await client.query<{ file: string; found: string }>(
      "SELECT file, found FROM quality_hits WHERE project = $1 AND change = $2 AND check_id = $3 AND answer IS DISTINCT FROM 'fixed'",
      [project, change, TEST_WEAKENING],
    );
    const recordedBefore = (one: { readonly file: string; readonly kind: string; readonly what: string; readonly quotes?: Quotes }): boolean => earlier.some(({ file, found }) => file === one.file && sameWeakening(found, one));
    const hits = reports.flatMap(({ folder, report }) => report.weakenings.filter((one) => !recordedBefore(one) && (one.folds === undefined || one.folds.length === 0 || !one.folds.every(recordedBefore)))
      .map((one) => ({ package: packageOf(one.file), file: one.file, line: one.line, found: weakeningFound(one, folder) })));
    const packages = [...new Set(reports.flatMap(({ report }) => report.tests.map(packageOf)))].sort();
    const written = packages.length === 0 ? [] : await writeReview(client, { project, review: `${change}#${iteration}`, change, packages, ran: [{ check: TEST_WEAKENING, foundBy: "weakening", hits }] });
    await client.query("UPDATE quality_mutations SET report = report || '{\"weakeningsRecorded\": true}'::jsonb WHERE project = $1 AND change = $2 AND iteration = $3", [project, change, iteration]);
    return written;
  });
}

export async function takenWithReports(server: Pick<Storytree, "ownDatabase">, reviews: Reviews, project: string, change: string, taken: Taken): Promise<Taken> {
  const withSurvivors = await takenWithSurvivors(server, reviews, project, change, taken);
  const iteration = Number(taken.review.slice(taken.review.lastIndexOf("#") + 1));
  const weakened = await recordWeakenings(server, project, change, iteration);
  if (weakened.length === 0) return withSurvivors;
  return { ...withSurvivors, hits: [...withSurvivors.hits, ...weakened], standing: await reviews.standing(project, change) };
}
