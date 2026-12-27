import composed from "#parts/verbs";
import { readPartsOff, readStandIns } from "@storytree/project-and-caller";
import { mount, standIn, type SwitchedOff } from "@storytree/plugin-loader";
import { pluginAt, standInPlaces } from "@storytree/plugin-loader/switch";

import type { Family } from "./door.js";
import { family as mounted } from "./mount.js";
import { auth, capabilities, commandsOf, contracts, doors, learning, plan, toolsOf, tree, twinsOf } from "./commands/index.js";

export const GUESSES: Readonly<Record<string, string>> = {
  claim: "workspace <increment|capability> --reason <text>",
  board: "noticeboard",
  story: "tree [<story>]",
  sessions: "session list",
  machines: "machine list",
  "stale-claims": "workspace stale",
  owners: "workspace owners <path>",
};

export const POINTERS: Readonly<Record<string, string>> = {
  "adr show": "adr pull",
  wait: "arc increment wait",
  claims: "noticeboard",
  "session claims": "noticeboard",
  "workspace claims": "noticeboard",
  "file-owners": "workspace owners",
  "file owners": "workspace owners",
  "library owners": "workspace owners",
  "friction list": "library list friction",
  "library open": "library read",
  "capability show": "library read",
  "arc increment show": "library read",
  "plan show": "plan",
  "contract new": "library new contract",
  "contract health": "contract show",
  "story show": "tree",
  "story list": "library list story",
  "resteer list": "library list resteer",
  "library find-text": "library exact",
  "library kinds": "library list",
  "find-text": "library exact",
  "pool status": "session list",
};

export const NO_SUCH_JOB: Readonly<Record<string, { why: string; instead?: string }>> = {
  "arc close": {
    why: "an arc has no close of its own: it reads closed once none of its increments is open and none of its questions waits, so it closes when its last increment does",
    instead: "arc increment close",
  },
  "auth get": {
    why: "storytree never prints a key's value: `storytree auth connection --database <name>` prints the signed-in connection for psql, as in psql \"$(storytree auth connection --database <name>)\"",
    instead: "auth connection",
  },
  "health drain": {
    why: "health has no drain: `health worklist` lists the oldest capabilities that are not healthy, with why and who moves each",
    instead: "health worklist",
  },
  "project list": {
    why: "no command lists projects: the desktop app's Projects tab lists them",
  },
  "quality hit": {
    why: "no command reads one hit by its number: `storytree quality standing <increment>` lists the hits still standing on an increment, each with its number, file and line, and `storytree quality ledger --since <date>` lists the answered ones",
    instead: "quality standing",
  },
  "quality show": {
    why: "quality has no show: `quality standing <increment>` lists the findings standing on an increment, each with its number, file and line",
    instead: "quality standing",
  },
};

const KEPT: readonly Placed[] = [
  { order: 6, family: doors },
  { order: 15, family: tree },
  { order: 15.5, family: plan },
  { order: 19, family: capabilities },
  { order: 19.5, family: contracts },
  { order: 32, family: auth },
];

function declaredIn(home?: string) {
  let off: readonly string[];
  let standIns: ReturnType<typeof readStandIns>;
  try {
    off = readPartsOff(home);
    standIns = readStandIns(home);
  } catch {
    return composed;
  }
  const loaded = standIn(composed, "verbs", standIns);
  const places = standInPlaces(loaded.graph, off);
  const standsIn = loaded.standsIn ?? {};
  const from = loaded.owners.map((_, at) => pluginAt(loaded, at));
  const standing = new Set(from.filter((plugin) => plugin !== undefined && places.has(standsIn[plugin]!)));
  const replaced = new Set([...standing].map((plugin) => standsIn[plugin!]!));
  const keep = loaded.owners.map((owner, at) => from[at] !== undefined ? standing.has(from[at]) : !replaced.has(owner));
  const kept = <T>(list: readonly T[]) => list.filter((_, at) => keep[at]);
  return { ...loaded, parts: kept(loaded.parts), owners: kept(loaded.owners), fromPlugin: kept(from) };
}

export function familiesIn(home?: string): readonly Family[] {
  return familiesOf(home === undefined ? declared : declaredIn(home));
}

function familiesOf(mounting: ReturnType<typeof declaredIn>): Family[] {
  const placed = mounting.parts.map((family, at) => ({ order: family.order, family: learning(mounted(family), surfaces), part: mounting.owners[at]! }));
  return inOrder([...KEPT, ...joined(placed)]);
}

function groupedByName<T>(list: readonly T[], nameOf: (one: T) => string): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const one of list) grouped.set(nameOf(one), [...(grouped.get(nameOf(one)) ?? []), one]);
  return grouped;
}

function joined(placed: readonly (Placed & { readonly part: string })[]): Placed[] {
  const byName = groupedByName(placed, ({ family }) => family.name);
  return [...byName.values()].map(([first, ...more]) => {
    if (more.length === 0) return first!;
    const all = [first!, ...more];
    const verbParts = Object.fromEntries(all.flatMap(({ family, part }) => family.verbs.map((verb) => [verb.name, part] as const)));
    return { order: first!.order, family: { ...first!.family, verbs: all.flatMap(({ family }) => family.verbs), verbParts } };
  });
}

const declared = declaredIn();

export const FAMILIES: readonly Family[] = familiesOf(declared);

export const UNLOADABLE: readonly string[] = Object.values(declared.failed ?? {});

export function pluginsBehind(family: string): readonly string[] {
  return declared.parts.flatMap((part, at) => {
    const plugin = part.name === family ? pluginAt(declared, at) : undefined;
    return plugin === undefined ? [] : [plugin];
  });
}

const WAY_BACK = "settings";

function partsOff(off: readonly string[]): readonly (SwitchedOff | undefined)[] {
  const said = new Map(mount(declared, off).off.map((one) => [one.part, one]));
  return declared.parts.map((_, index) => {
    const part = declared.owners[index]!;
    const switched = pluginAt(declared, index) === undefined ? said.get(part) : undefined;
    return switched === undefined ? undefined : { ...switched, part };
  });
}

export function familiesOff(off: readonly string[]): ReadonlyMap<string, SwitchedOff> {
  const switched = partsOff(off);
  const byName = groupedByName(declared.parts.map((family, index) => ({ name: family.name, off: switched[index] })), ({ name }) => name);
  return new Map([...byName].flatMap(([name, parts]) => {
    const first = parts[0]!.off;
    return first === undefined || name === WAY_BACK || parts.some(({ off: one }) => one === undefined) ? [] : [[name, first] as const];
  }));
}

export function verbsOff(off: readonly string[]): ReadonlyMap<string, ReadonlyMap<string, SwitchedOff>> {
  const byPart = new Map(partsOff(off).flatMap((one) => one === undefined ? [] : [[one.part, one] as const]));
  return new Map(FAMILIES.flatMap((family) => {
    const away = Object.entries(family.verbParts ?? {}).flatMap(([verb, part]) => byPart.has(part) ? [[verb, byPart.get(part)!] as const] : []);
    return away.length === 0 ? [] : [[family.name, new Map(away)] as const];
  }));
}

export interface Placed {
  readonly order: number;
  readonly family: Family;
}

export function inOrder(placed: readonly Placed[]): Family[] {
  return [...placed].sort((a, b) => a.order - b.order || a.family.name.localeCompare(b.family.name)).map(({ family }) => family);
}

export async function surfaces(cwd: string) {
  const { servedTools } = await import("@storytree/mcp-server");
  const tools = toolsOf(await servedTools(cwd));
  return { commands: commandsOf(FAMILIES), tools, twins: twinsOf(declared.parts) };
}
