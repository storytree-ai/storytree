import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { touchedIn } from "../mutation/edited.js";
import { copyCheckout, runTests, sweepCopies, TestPostgres, unitOf, type TestRun } from "../mutation/mutation.js";
import { BROWSER_TEST } from "../mutation/reach.js";
import type { SlotWait } from "../mutation/slot-wait.js";
import { refusingLaunchers } from "./launchers.js";
import { parseProgram, SKIPPED_KEYS, type Node } from "./syntax.js";
import { metUndefined, watchSides, type LostComparisons } from "./undefined-sides.js";
import type { Weakening } from "./weakening.js";

export const MIN_REPLAY_MS = 30_000;

export interface Replay {
  readonly rerun: () => Promise<Awaited<ReturnType<TestRun>>>;
  readonly left: () => number;
  readonly notRun: { file: string; why: string }[];
}

export interface FailsOnChange {
  readonly weakening: Weakening;
  readonly tests: { title: string; contract?: string }[];
}

type FailOnChange = (replay: Replay, file: string, before: string, own: string | undefined, result: Awaited<ReturnType<TestRun>>, mine: Awaited<ReturnType<TestRun>> | undefined, names?: readonly string[]) => Promise<FailsOnChange | undefined>;

function importSources(file: string, text: string): Node[] {
  const parsed = parseProgram(file, text);
  if (parsed === undefined) return [];
  const sources: Node[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (node === null || typeof node !== "object" || typeof (node as Node).type !== "string") return;
    const at = node as Node;
    if (at.type === "ImportDeclaration") {
      const source = at["source"] as Node;
      if (source.type === "StringLiteral") sources.push(source);
    } else if (at.type === "CallExpression" && (at["callee"] as Node).type === "Import") {
      const source = (at["arguments"] as Node[])[0];
      if (source?.type === "StringLiteral") sources.push(source);
    }
    for (const [key, value] of Object.entries(at)) if (!SKIPPED_KEYS.has(key)) visit(value);
  };
  visit(parsed.program);
  return sources;
}

const SPELLINGS: ((module: string) => string)[] = [
  (module) => module,
  (module) => module.replace(/\.([cm]?)tsx?$/, ".$1js"),
  (module) => module.replace(/\.[cm]?[jt]sx?$/, ""),
];

function specifierFrom(file: string, target: string): string {
  const to = path.posix.relative(path.posix.dirname(file), target);
  return to.startsWith("../") ? to : `./${to}`;
}

function repairRelativeImports(oldPath: string, newPath: string, before: string, after: string | undefined, moved: ReadonlyMap<string, string>): string {
  const changed = after === undefined ? [] : importSources(newPath, after);
  const replacements = importSources(oldPath, before).flatMap((source) => {
    const oldSpecifier = (source as unknown as { value: string }).value;
    if (!oldSpecifier.startsWith("./") && !oldSpecifier.startsWith("../")) return [];
    const target = path.posix.join(path.posix.dirname(oldPath), oldSpecifier);
    const [carried] = SPELLINGS.flatMap((spell) => [...moved].filter(([from]) => spell(from) === target).map(([, to]) => spell(to)));
    if (carried !== undefined) return [{ start: source.start + 1, end: source.end - 1, text: specifierFrom(newPath, carried) }];
    if (oldPath === newPath) return [];
    const match = changed.find((candidate) => {
      const newSpecifier = (candidate as unknown as { value: string }).value;
      return (newSpecifier.startsWith("./") || newSpecifier.startsWith("../")) && path.posix.join(path.posix.dirname(newPath), newSpecifier) === target;
    });
    return match === undefined ? [] : [{ start: source.start + 1, end: source.end - 1, text: after!.slice(match.start + 1, match.end - 1) }];
  });
  return replacements.sort((a, b) => b.start - a.start).reduce((text, one) => text.slice(0, one.start) + one.text + text.slice(one.end), before);
}

export async function replayEdited(root: string, found: { before: Readonly<Record<string, string>>; after: Readonly<Record<string, string>>; renamedFrom: Readonly<Record<string, string>>; moved: ReadonlyMap<string, string>; weakenings: Weakening[]; failed: Map<Weakening, { title: string; contract?: string }[]>; lost: ReadonlyMap<Weakening, LostComparisons> }, options: { run?: TestRun; scratch?: string; left: () => number; within: () => number; failsOnChange: FailOnChange; slotWait: SlotWait }): Promise<{ replayed: number; passed: ReadonlySet<string>; notRun: { file: string; why: string }[]; met: ReadonlyMap<string, ReadonlySet<number>> }> {
  const { before, after, renamedFrom, moved, weakenings, failed, lost } = found;
  const passed = new Set<string>();
  const edited = Object.keys(before);
  const notRun: { file: string; why: string }[] = [];
  const met = new Map<string, ReadonlySet<number>>();
  let replayed = 0;
  const scratch = options.scratch ?? tmpdir();
  sweepCopies(scratch);
  const run = options.slotWait.timing(options.run ?? runTests);
  const { left, within } = options;
  const units = new Set(edited.map((file) => unitOf(file) ?? file.split("/")[0]!));
  const postgres = new TestPostgres(options.run === undefined, scratch);
  let refusing: { folder: string; env: NodeJS.ProcessEnv } | undefined;
  const env = async (): Promise<NodeJS.ProcessEnv> => (refusing ??= refusingLaunchers(scratch, await postgres.env())).env;
  const notesFile = async (): Promise<string> => {
    await env();
    return path.join(refusing!.folder, `undefined-sides-${replayed}`);
  };
  const inCopy = async (file: string, text: string, limit: number, names?: readonly string[]): Promise<Awaited<ReturnType<TestRun>>> => {
    const copy = copyCheckout(root, units, scratch);
    try {
      mkdirSync(path.dirname(path.join(copy, file)), { recursive: true });
      writeFileSync(path.join(copy, file), text);
      return await run(copy, [file], limit, await env(), names === undefined ? undefined : { names });
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  };
  try {
    for (const file of edited) {
      const oldPath = renamedFrom[file] ?? file;
      if ([oldPath, file].some((one) => BROWSER_TEST.test(one))) {
        notRun.push({ file, why: "it runs on Playwright's runner, which the replay does not start" });
        continue;
      }
      const touched = after[file] === undefined ? undefined : touchedIn(file, before[file]!, after[file]);
      if (touched?.gone.length === 0 && before[file] !== after[file]) continue;
      if (left() <= 0) {
        notRun.push({ file, why: "the report's time ran out first" });
        continue;
      }
      const sides = await watchSides(file, before[file]!, lost.values(), notesFile);
      const replay = repairRelativeImports(oldPath, file, sides.text, after[file], moved);
      const names = touched === undefined || touched.gone.length === 0 ? undefined : touched.gone;
      const ownNames = names === undefined ? undefined : touched?.added;
      let mine: Awaited<ReturnType<TestRun>> | undefined;
      if (after[file] !== undefined && (ownNames === undefined || ownNames.length > 0)) {
        mine = await inCopy(file, after[file], within(), ownNames);
        if (mine.timedOut) {
          notRun.push({ file, why: "its own version's run timed out" });
          continue;
        }
      }
      const limit = mine === undefined ? within() : Math.min(Math.max(MIN_REPLAY_MS, 3 * mine.ms), within());
      if (limit <= 0) {
        notRun.push({ file, why: "the report's time ran out first" });
        continue;
      }
      const result = await inCopy(file, replay, limit, names);
      replayed++;
      if (sides.notes !== undefined) met.set(file, metUndefined(sides.notes));
      if (mine === undefined && result.timedOut) notRun.push({ file, why: "its run timed out" });
      else if (result.passed) passed.add(file);
      else {
        const fails = await options.failsOnChange({ rerun: () => inCopy(file, replay, limit, names), left: within, notRun }, file, before[file]!, after[file], result, mine, names);
        if (fails === undefined) continue;
        failed.set(fails.weakening, fails.tests);
        weakenings.push(fails.weakening);
      }
    }
  } finally {
    await postgres.stop();
    if (refusing !== undefined) rmSync(refusing.folder, { recursive: true, force: true });
  }
  return { replayed, passed, notRun, met };
}
