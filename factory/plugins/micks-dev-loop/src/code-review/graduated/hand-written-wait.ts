import { parse } from "@babel/parser";

import { argsOf, escapeRegExp, loopEnd, mask, type Span } from "./scan.js";

export type WaitHelper = "waitUntil or quietFor" | "waitUntil" | "removeTemp";

export type TimerNames = ReadonlyMap<string, { name: string; at: number }>;

export function timerNames(text: string): TimerNames {
  const found = new Map<string, { name: string; at: number }>();
  for (const head of mask(text).matchAll(/(?<![\w$.])import\s*\{([^}]*)\}\s*from\s*(["'])(_*)\2/g)) {
    const from = head.index + head[0].length - 1 - head[3]!.length;
    if (!/^(?:node:)?timers\/promises$/.test(text.slice(from, from + head[3]!.length))) continue;
    for (const part of head[1]!.split(",")) {
      const [name, as] = part.trim().split(/(?<!\s)\s+as\s+/);
      if (/^(?:setTimeout|setImmediate|scheduler)$/.test(name!)) found.set(as ?? name!, { name: name!, at: head.index });
    }
  }
  return found;
}

const knownAs = (timers: TimerNames, kind: string, ...own: string[]) => [...own, ...[...timers].flatMap(([local, { name }]) => (name === kind ? [local] : []))].map(escapeRegExp).join("|");
const sleepNames = (timers: TimerNames) => knownAs(timers, "setTimeout", "delay", "sleep", "setTimeout");
const schedulerNames = (timers: TimerNames) => knownAs(timers, "scheduler", "scheduler");

export function waitCalls(row: string, timers: TimerNames): (string | null)[] {
  const code = mask(row);
  const is = (local: string) => timers.get(local)?.name ?? local;
  return [...code.matchAll(new RegExp(String.raw`(?<![\w$.])(?:(?:[\w$]+\??\s*\.\s*)*(waitForTimeout|rmdirSync|rmSync|rmdir|rm)|(${sleepNames(timers)})|(${schedulerNames(timers)}|Atomics)\s*\.\s*wait)\s*\(`, "g"))].map((head) => {
    const call = argsOf(code, head.index + head[0].length - 1);
    if (call === null) return null;
    const literals = row.slice(head.index + head[0].length, call.end - 1).match(/(["'`])(?:\\.|(?!\1)[^\\])*\1|(?<![\w$.])\d[\w.]*/g) ?? [];
    return `${head[1] ?? (head[2] === undefined ? `${is(head[3]!)}.wait` : is(head[2]))}(${literals.join(",")})`;
  });
}

export function asImported(row: string, timers: TimerNames): string {
  let read = row;
  for (const head of [...mask(row).matchAll(/(?<![\w$.])[\w$]+(?=\s*(?:\.\s*yield\s*)?\()/g)].reverse()) {
    read = read.slice(0, head.index) + (timers.get(head[0])?.name ?? head[0]) + read.slice(head.index + head[0].length);
  }
  return read;
}

const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression", "ObjectMethod", "ClassMethod", "ClassPrivateMethod"]);

function functionRanges(text: string): Span[] {
  const found: Span[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (value === null || typeof value !== "object") return;
    const node = value as { type?: string; start?: number; end?: number };
    if (FUNCTIONS.has(node.type!)) found.push([node.start!, node.end!]);
    Object.values(value).forEach(visit);
  };
  for (const plugins of [["typescript"], ["typescript", "jsx"]] as const) {
    try {
      visit(parse(text, { sourceType: "module", errorRecovery: true, allowReturnOutsideFunction: true, plugins: [...plugins, "decorators-legacy"] }).program);
      break;
    } catch {}
  }
  return found;
}

const COMPARISON = /(?<![<>=!])(?:[<>]=?|[=!]==?)(?![<>=])/g;
const STEP = /(?:\+\+|--)\s*([\w$]+)(?![\w$.[])|(?<![\w$.])([\w$]+)\s*(?:\+\+|--|(?:[-+*/]|<<|>>>?)?=(?![=>]))/g;

const stepped = (code: string) => [...code.matchAll(STEP)].map((step) => step[1] ?? step[2]!);

function loopKind(code: string, { word, start, end }: { word: string; start: number; end: number }): "each" | "count" | "condition" {
  const from = word === "do" ? end : start + word.length;
  const opened = /^[\s;]*(?:(?:while|await)\s*)?\(/.exec(code.slice(from));
  const at = from + (opened?.[0].length ?? 0);
  const header = opened === null ? null : argsOf(code, at - 1);
  if (header === null) return "condition";
  let depth = 0;
  const parts = code.slice(at, header.end - 1).replace(/[()[\]{};]/g, (mark) => {
    if (mark === ";") return depth === 0 ? "\0" : mark;
    depth += "([{".includes(mark) ? 1 : -1;
    return mark;
  }).split("\0");
  if (word === "for" && parts.length !== 3) return "each";
  const [condition, update] = parts.length === 3 ? [parts[1]!, parts[2]!] : [parts[0]!, ""];
  if (/&&|\|\|/.test(condition) || condition.match(COMPARISON)?.length !== 1) return "condition";
  const compared: string[] = condition.match(/(?<![\w$.])[\w$]+/g) ?? [];
  const inBody = stepped(code.slice(word === "do" ? start + word.length : header.end, end));
  return stepped(`${condition};${update}`).some((name) => compared.includes(name) && !inBody.includes(name)) ? "count" : "condition";
}

export function handWrittenWaits(text: string, removalsOnly = false): { line: number; helper: WaitHelper; onlyYields: boolean; answers: number[] }[] {
  if (text.startsWith("#!")) return [];
  const code = mask(text);
  const rows = text.split("\n");
  const lineAt = (at: number) => text.slice(0, at).split("\n").length;
  const underTest = (line: number) => /^(?:[^/\n\r\u2028\u2029]|\/(?![/*]))*\/[/*].*\bunder test\b/im.test(rows[line - 1] ?? "") || /^\s*(?:\/\/|\/\*).*\bunder test\b/i.test(rows[line - 2] ?? "");
  const zero = (span: Span | undefined) => span === undefined || /^\s*0\s*$/.test(code.slice(...span));
  const sleeps: number[] = [];
  const timers = timerNames(text);
  const sleepers = sleepNames(timers);
  const schedulers = schedulerNames(timers);
  const zeroSleeps = [...code.matchAll(new RegExp(String.raw`(?<![\w$.])await\s+(?:(?:${knownAs(timers, "setImmediate", "setImmediate")})|(?:${schedulers})\s*\.\s*yield)\s*\(`, "g"))].map((head) => head.index);
  const named = new Map<number, string>();
  for (const head of code.matchAll(new RegExp(String.raw`(?<![\w$.])await\s+(${sleepers}|(?:${schedulers})(?=\.wait)|(?:[\w$]+\??\.)+waitForTimeout)(?:\.wait)?\s*\(`, "g"))) {
    const call = argsOf(code, head.index + head[0].length - 1);
    if (call !== null && !zero(call.args[0])) {
      sleeps.push(head.index);
      named.set(head.index, head[1]!);
    } else if (call !== null && new RegExp(String.raw`^(?:${sleepers})$`).test(head[1]!)) zeroSleeps.push(head.index);
  }
  for (const head of code.matchAll(/(?<![\w$.])Atomics\s*\.\s*wait\s*\(/g)) {
    const timeout = argsOf(code, head.index + head[0].length - 1)?.args[3];
    if (!zero(timeout) && code.slice(...timeout!).trim() !== "Infinity") sleeps.push(head.index);
  }
  for (const head of code.matchAll(/(?<![\w$.])await\s+new\s+Promise\s*(?:<[^]*?(?<!=)>\s*)?\(/g)) {
    const promise = argsOf(code, head.index + head[0].length - 1);
    if (promise === null) continue;
    const inner = code.slice(0, promise.end);
    if (/(?<![\w$.])set(?:Immediate(?![\w$])|Timeout\s*\()/.test(inner.slice(head.index))) zeroSleeps.push(head.index);
    const timer = /(?<![\w$.])setTimeout\s*\(/g;
    timer.lastIndex = head.index;
    for (let found = timer.exec(inner); found !== null; found = timer.exec(inner)) {
      const call = argsOf(code, found.index + found[0].length - 1);
      if (call !== null && !zero(call.args[1])) {
        sleeps.push(head.index);
        break;
      }
    }
  }
  const pauses = sleeps.filter((at) => !underTest(lineAt(at)));
  const yields = zeroSleeps.filter((at) => !underTest(lineAt(at)));
  const functions = functionRanges(text);
  const holder = (at: number) => Math.max(-1, ...functions.filter(([from, to]) => from <= at && at < to).map(([from]) => from));
  const holds = ({ start, end }: { start: number; end: number }, at: number) => start < at && at < end && holder(start) === holder(at);
  const blocks = [...code.matchAll(/(?<![\w$.])(?:for|while|do|switch)\b/g)].map((head) => ({ word: head[0], start: head.index, end: loopEnd(code, head.index + head[0].length) }));
  const exits = [...code.matchAll(/(?<![\w$.])(?:break|return)\b/g)];
  const leaves = (loop: (typeof blocks)[number]) => exits.some(({ 0: word, index }) => holds(loop, index) && (word === "return" || !blocks.some((inner) => inner.start > loop.start && holds(inner, index))));
  const pollsOnYield = (loop: (typeof blocks)[number]) => {
    if (!yields.some((at) => holds(loop, at))) return false;
    const kind = loopKind(code, loop);
    return kind === "condition" || (kind === "count" && leaves(loop));
  };
  const loops = blocks.filter((loop) => loop.word !== "switch" && !underTest(lineAt(loop.start)) && (pauses.some((at) => holds(loop, at)) || pollsOnYield(loop)));
  const polls = loops.filter((loop) => !loops.some((outer) => outer !== loop && holds(outer, loop.start)));
  const inPoll = (at: number) => polls.some((poll) => holds(poll, at));
  const found: { at: number; helper: WaitHelper; onlyYields?: boolean; answers?: number[] }[] = [
    ...polls.map((poll) => ({ at: poll.start, helper: "waitUntil" as const, onlyYields: !pauses.some((at) => holds(poll, at)) })),
    ...pauses.filter((at) => !inPoll(at)).map((at) => ({ at, helper: "waitUntil or quietFor" as const })),
  ];
  const imports = new Map<number, { at: number; answers: number[] }>();
  for (const pause of pauses.filter((at) => !inPoll(at))) {
    const timer = timers.get(named.get(pause) ?? "");
    if (timer === undefined || timer.name === "setImmediate") continue;
    const line = lineAt(timer.at);
    const sleeping = imports.get(line) ?? imports.set(line, { at: timer.at, answers: [] }).get(line)!;
    sleeping.answers.push(lineAt(pause));
  }
  for (const sleeping of imports.values()) found.push({ ...sleeping, helper: "waitUntil or quietFor" });
  const temps = new Set([...code.matchAll(/(?<![\w$.])([\w$]+)\s*=\s*(?:await\s+)?(?:(?:[\w$]+\.)?[\w$]+\s*\(\s*(?:await\s+)?)*(?:[\w$]+\.)?mkdtemp(?:Sync)?\s*\(/g)].map((made) => made[1]!));
  for (const head of code.matchAll(/(?<![\w$])(?:rmSync|rm|rmdirSync|rmdir)\s*\(/g)) {
    const call = argsOf(code, head.index + head[0].length - 1);
    const target = call?.args[0] === undefined ? "" : code.slice(...call.args[0]).trim();
    if ((temps.has(target) || /^(?:await\s+)?(?:[\w$]+\.)?mkdtemp(?:Sync)?\s*\(/.test(target)) && !underTest(lineAt(head.index))) found.push({ at: head.index, helper: "removeTemp" });
  }
  return [...new Map(found.filter(({ helper }) => !removalsOnly || helper === "removeTemp").sort((a, b) => a.at - b.at).map((find) => [lineAt(find.at), find] as const))].map(([line, { helper, onlyYields = false, answers = [line] }]) => ({ line, helper, onlyYields, answers }));
}
