import { handedStoryKinds } from "../../records/rules/story-kinds.js";
import { VerbRefusal, type VerbInputs } from "../../verbs/verb.js";
import { WORK_KINDS, WORK_PLACE_INPUTS } from "../../work/kinds.js";
import { sqlState } from "./connection-error.js";

export interface WhereLibrary<L> {
  readonly name: string;
  get(id: string): Promise<{ readonly type: string } | null>;
  reach(project: string): Promise<L>;
  reachAll(): Promise<readonly { readonly opened?: L | undefined }[]>;
}

const either = (nouns: readonly string[]): string => nouns.map((noun) => `the ${noun}`).join(" or ");

export const WHERE_INPUTS = {
  project: { kind: "text", optional: true, describe: `The project this write is about, whose library it lands in: this folder's own, its factory, or a project that factory builds. Name it, ${either(Object.keys(WORK_PLACE_INPUTS))}: at least one` },
  ...WORK_PLACE_INPUTS,
} as const satisfies VerbInputs;

export interface WhereNamed {
  readonly project?: string | undefined;
  readonly [kind: string]: string | undefined;
}

interface Place {
  readonly kind: string;
  readonly noun: string;
}

const places = (): Place[] => [...WORK_KINDS, ...handedStoryKinds()].flatMap(({ kind, reading }) => (reading?.place === undefined ? [] : [{ kind, noun: reading.place.noun }]));

export function whereOf(given: Readonly<Record<string, unknown>>): WhereNamed {
  const named = (value: unknown): string | undefined => typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
  return { project: named(given.project), ...Object.fromEntries(places().map(({ kind }) => [kind, named(given[kind])])) };
}

export async function writtenLibrary<L extends WhereLibrary<L>>(library: L, named: WhereNamed): Promise<L> {
  const { project } = named;
  const on = places().flatMap((place) => {
    const id = named[place.kind];
    return id === undefined ? [] : [{ ...place, id }];
  });
  if (project === undefined && on.length === 0) {
    throw new VerbRefusal(`A write names where it goes (ADR-1348 D3): give project, the project it is about (this folder's is "${library.name}"), or ${either(places().map(({ noun }) => noun))} it is on.`, { misuse: true });
  }
  let target = project === undefined ? undefined : await projectLibrary(library, project);
  for (const place of on) target = await holding(library, target, place, place.id);
  return target!;
}

async function projectLibrary<L extends WhereLibrary<L>>(library: L, project: string): Promise<L> {
  if (project === library.name) return library;
  try {
    return await library.reach(project);
  } catch (error) {
    if (error instanceof Error && (error.name === "OutsideCircleError" || error.name === "ProjectGoneError")) {
      throw new VerbRefusal(`${error.message} A write names this folder's project ("${library.name}"), its factory or a project that factory builds.`, { misuse: true });
    }
    throw error;
  }
}

async function holding<L extends WhereLibrary<L>>(library: L, within: L | undefined, { kind, noun }: Place, id: string): Promise<L> {
  const holds = async (each: L): Promise<boolean> => (await each.get(id))?.type === kind;
  if (within !== undefined) {
    if (await holds(within)) return within;
    const one = ["project", ...places().map((place) => place.noun)];
    throw new VerbRefusal(`Project "${within.name}" holds no ${noun} ${id}: name the ${one.slice(0, -1).join(", ")} and ${one.at(-1)} of one place.`, { misuse: true });
  }
  if (await holds(library)) return library;
  const memberHolds = async (each: L): Promise<boolean> => {
    try {
      return await holds(each);
    } catch (error) {
      if (sqlState(error) === "3D000") return false;
      if (sqlState(error) !== "57P01") throw error;
    }
    try {
      return await holds(each);
    } catch (error) {
      if (sqlState(error) === "3D000") return false;
      throw error;
    }
  };
  for (const each of await library.reachAll()) if (each.opened !== undefined && (await memberHolds(each.opened))) return each.opened;
  throw new VerbRefusal(`No library this folder reads holds ${noun} ${id}: check its id, or name the project it is about instead.`, { misuse: true });
}
