import { judgedByLines } from "@storytree/library/verbs";

import type { DeclaredVerb, DoorLine } from "./reading.js";

export const BARS = {
  days: 28,
  longestRange: 180,
  wantRefusals: 10,
  pointerFollows: 5,
  pointerSessions: 3,
  pointerShare: 0.7,
  cutSessions: 100,
  fallbackCalls: 5,
  fallbackShare: 0.5,
} as const;

export interface Want {
  readonly where: string;
  readonly word: string;
  readonly refusals: number;
  readonly sessions: number;
  readonly followed: readonly { readonly target: string; readonly count: number }[];
}

export interface Pointer {
  readonly where: string;
  readonly word: string;
  readonly to?: string;
  readonly others: readonly string[];
  readonly at: string;
}

export interface NewPointer {
  readonly where: string;
  readonly word: string;
  readonly to: string;
  readonly others: readonly string[];
  readonly follows: number;
  readonly sessions: number;
  readonly evidence: string;
}

export interface Fallback {
  readonly where: string;
  readonly word: string;
  readonly to: string;
  readonly calls: number;
  readonly left: number;
  readonly evidence: string;
}

export interface Candidate {
  readonly command?: string;
  readonly tool?: string;
  readonly days?: number;
  readonly sessions?: number;
}

export interface CutGroup {
  readonly group: string;
  readonly verbs: readonly Candidate[];
}

export interface Gap {
  readonly unused: string;
  readonly carriedBy: string;
  readonly calls: number;
}

export interface Uncovered {
  readonly verb: string;
  readonly days: number;
}

export interface Lesson {
  readonly sessions: number;
  readonly wants: readonly Want[];
  readonly pointers: readonly NewPointer[];
  readonly fallbacks: readonly Fallback[];
  readonly cuts?: readonly CutGroup[];
  readonly monthJudged: boolean;
  readonly unused?: readonly CutGroup[];
  readonly gaps: readonly Gap[];
  readonly uncovered: readonly Uncovered[];
}

export interface Surfaces {
  readonly commands: readonly DeclaredVerb[];
  readonly tools: readonly DeclaredVerb[];
  readonly twins: readonly { readonly command: string; readonly tool: string }[];
}

export const TOOLS_ALONE = "the tools with no command";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface DoorTally {
  readonly sessions: number;
  readonly first?: string;
  readonly calls: ReadonlyMap<string, number>;
  readonly lines: readonly DoorLine[];
}

export type RangeTally = Omit<DoorTally, "lines"> & { readonly since: string };

export function judgedRanges({ commands, tools }: Surfaces): ReadonlyMap<string, number> {
  return new Map([...commands, ...tools].filter(({ consumers, baseSet }) => judgedByLines(consumers, baseSet)).map(({ verb, range }) => [verb, range?.days ?? BARS.days]));
}

export function learnDoors({ sessions, first, calls, lines }: DoorTally, surfaces: Surfaces, since: string, pointers: readonly Pointer[] = [], mounted: ReadonlyMap<string, string> = new Map(), ranged: ReadonlyMap<number, RangeTally> = new Map()): Lesson {
  const windows = new Map(ranged).set(BARS.days, { since, sessions, ...(first === undefined ? {} : { first }), calls });
  const covers = (days: number) => {
    const window = windows.get(days);
    return days <= BARS.longestRange && window?.first !== undefined && Date.parse(window.first) <= Date.parse(window.since) + DAY_MS;
  };
  const covered = [...windows].filter(([days]) => covers(days)).map(([, window]) => window);
  const { found, gaps, uncovered } = disuse(surfaces, windows, covers, mounted);
  const tools = new Set(surfaces.tools.map(({ verb }) => verb));
  const latest = new Map(pointers.map((pointer) => [JSON.stringify([pointer.where, pointer.word]), pointer] as const));
  const words = guesses(lines, tools, latest);
  return {
    sessions,
    wants: words.filter(({ key, refusals, targets }) => refusals >= BARS.wantRefusals && !clearsPointerBar(targets) && latest.get(key)?.to === undefined)
      .map(({ where, word, refusals, sessions: by, targets }) => ({ where, word, refusals, sessions: by, followed: targets.map(({ target, count }) => ({ target, count })) })),
    pointers: words.filter(({ key, targets }) => clearsPointerBar(targets) && latest.get(key)?.to === undefined).map((guess) => {
      const [lead, ...others] = guess.targets;
      return { where: guess.where, word: guess.word, to: lead!.target, others: others.map(({ target }) => target), follows: lead!.count, sessions: lead!.sessions, evidence: evidenceOf({ ...guess, followed: guess.targets }) };
    }),
    fallbacks: fallbacks(lines, pointers),
    monthJudged: covers(BARS.days) && sessions >= BARS.cutSessions,
    ...(covered.some((window) => window.sessions >= BARS.cutSessions) ? { cuts: grouped(found.filter((one) => one.sessions >= BARS.cutSessions)) } : {}),
    ...(covered.length > 0 ? { unused: grouped(found) } : {}),
    gaps,
    uncovered,
  };
}

export function evidenceOf(guess: Pick<Want, "where" | "word" | "refusals" | "sessions" | "followed">): string {
  const hints = guess.followed.length === 0 ? "no hint was followed" : `hints followed: ${guess.followed.map(({ target, count }) => `${target} ${count}`).join(", ")}`;
  return `"${guess.where} ${guess.word}" refused as unknown ${guess.refusals} times in ${guess.sessions} sessions; ${hints}.`;
}

export function clearsPointerBar(followed: readonly { readonly target: string; readonly count: number; readonly sessions: number }[]): boolean {
  const [lead] = followed;
  const total = followed.reduce((sum, { count }) => sum + count, 0);
  return lead !== undefined && lead.count >= BARS.pointerFollows && lead.sessions >= BARS.pointerSessions && lead.count / total >= BARS.pointerShare;
}

interface Guess {
  readonly key: string;
  readonly where: string;
  readonly word: string;
  readonly refusals: number;
  readonly sessions: number;
  readonly targets: readonly { readonly target: string; readonly count: number; readonly sessions: number }[];
}

function guesses(lines: readonly DoorLine[], tools: ReadonlySet<string>, latest: ReadonlyMap<string, Pointer>): Guess[] {
  const words = new Map<string, { where: string; word: string; refusals: number; sessions: Set<string>; followed: Map<string, { count: number; sessions: Set<string> }> }>();
  const pending = new Map<string, { key: string; next: readonly string[] }>();
  for (const line of lines) {
    const before = pending.get(line.session);
    pending.delete(line.session);
    if (before !== undefined && line.outcome === "answered" && before.next.includes(line.verb)) {
      const followed = words.get(before.key)!.followed;
      const target = followed.get(line.verb) ?? { count: 0, sessions: new Set<string>() };
      target.count += 1;
      target.sessions.add(line.session);
      followed.set(line.verb, target);
    }
    if (line.door !== "command" || line.outcome !== "unknown" || line.word === undefined || line.pointedFrom !== undefined || tools.has(line.word) || /\s/.test(line.word)) continue;
    const key = JSON.stringify([line.verb, line.word]);
    const counted = words.get(key) ?? { where: line.verb, word: line.word, refusals: 0, sessions: new Set<string>(), followed: new Map() };
    counted.refusals += 1;
    counted.sessions.add(line.session);
    words.set(key, counted);
    const since = latest.get(key)?.at;
    if (since === undefined || line.at > since) pending.set(line.session, { key, next: line.next });
  }
  return [...words].map(([key, { where, word, refusals, sessions, followed }]) => ({
    key, where, word, refusals, sessions: sessions.size,
    targets: [...followed].map(([target, by]) => ({ target, count: by.count, sessions: by.sessions.size }))
      .sort((a, b) => b.count - a.count || a.target.localeCompare(b.target)),
  })).sort((a, b) => b.refusals - a.refusals || a.where.localeCompare(b.where) || a.word.localeCompare(b.word));
}

function fallbacks(lines: readonly DoorLine[], pointers: readonly Pointer[]): Fallback[] {
  return pointers.flatMap(({ where, word, to, others, at }) => {
    if (to === undefined) return [];
    let calls = 0;
    let left = 0;
    const pending = new Set<string>();
    for (const line of lines) {
      if (line.at <= at || line.door !== "command") continue;
      if (pending.delete(line.session) && others.includes(line.verb)) left += 1;
      if (line.pointedFrom !== where || line.word !== word) continue;
      calls += 1;
      if (line.outcome === "answered") pending.add(line.session);
      else left += 1;
    }
    if (calls < BARS.fallbackCalls || left / calls <= BARS.fallbackShare) return [];
    return [{ where, word, to, calls, left, evidence: `"${where} ${word}" pointed to ${to} ${calls} times; ${left} of those sessions left it: the call did not answer, or the next command was another the word's hints had led to (${others.join(", ") || "none"}).` }];
  });
}

interface Found {
  readonly group: string;
  readonly candidate: Candidate;
  readonly sessions: number;
}

interface Job {
  readonly group: string;
  readonly candidate: Candidate;
  readonly doors: readonly string[];
}

function disuse(surfaces: Surfaces, windows: ReadonlyMap<number, RangeTally>, covers: (days: number) => boolean, mounted: ReadonlyMap<string, string>): { found: Found[]; gaps: Gap[]; uncovered: Uncovered[] } {
  const { commands, tools, twins } = surfaces;
  const judged = judgedRanges(surfaces);
  const declared = new Set([...commands, ...tools].map(({ verb }) => verb));
  const pairs = twins.filter(({ command, tool }) => declared.has(command) && declared.has(tool));
  const twinned = new Set(pairs.flatMap(({ command, tool }) => [command, tool]));
  const jobs: Job[] = [
    ...pairs.map(({ command, tool }) => ({ group: familyOf(command), candidate: { command, tool }, doors: [command, tool] })),
    ...commands.filter(({ verb }) => !twinned.has(verb)).map(({ verb }) => ({ group: familyOf(verb), candidate: { command: verb }, doors: [verb] })),
    ...tools.filter(({ verb }) => !twinned.has(verb)).map(({ verb }) => ({ group: TOOLS_ALONE, candidate: { tool: verb }, doors: [verb] })),
  ];
  const found: Found[] = [];
  const gaps: Gap[] = [];
  const uncovered: Uncovered[] = [];
  for (const { group, candidate, doors } of jobs) {
    const judging = doors.filter((verb) => judged.has(verb));
    if (judging.length === 0) continue;
    const days = Math.max(...judging.map((verb) => judged.get(verb)!));
    const own = days !== BARS.days;
    if (own && !covers(days)) {
      uncovered.push(...judging.map((verb) => ({ verb, days })));
      continue;
    }
    const { since, calls, sessions } = windows.get(days)!;
    const silent = judging.filter((verb) => (calls.get(verb) ?? 0) === 0);
    if (silent.length === doors.length) {
      const old = doors.some((verb) => mounted.has(verb) && Date.parse(mounted.get(verb)!) <= Date.parse(since));
      if (covers(days) && old) found.push({ group, sessions, candidate: own ? { ...candidate, days, sessions } : candidate });
    } else if (silent.length > 0) {
      const carriedBy = doors.find((verb) => verb !== silent[0])!;
      gaps.push({ unused: silent[0]!, carriedBy, calls: calls.get(carriedBy) ?? 0 });
    }
  }
  return { found, gaps: gaps.sort((a, b) => b.calls - a.calls || a.unused.localeCompare(b.unused)), uncovered };
}

function grouped(found: readonly Found[]): CutGroup[] {
  const groups = new Map<string, Candidate[]>();
  for (const { group, candidate } of found) groups.set(group, [...(groups.get(group) ?? []), candidate]);
  return [...groups].map(([group, verbs]) => ({ group, verbs })).sort((a, b) => a.group.localeCompare(b.group));
}

function familyOf(command: string): string {
  return command.split(" ").slice(0, -1).join(" ");
}
