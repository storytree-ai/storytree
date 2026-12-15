import type { Storytree } from "@storytree/library";

import type { CiTimesDb } from "./store.js";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export interface ReviewKeeper {
  reviewSlices?(server: Pick<Storytree, "ownDatabase">, project: string, increments: readonly string[]): Promise<ReadonlyMap<string, { readonly code: number; readonly test: number }>>;
}

export interface ReviewFigure {
  readonly mean: number;
  readonly pulls: number;
  readonly most: number;
}

export interface ReviewsToMerge {
  readonly code?: ReviewFigure;
  readonly test?: ReviewFigure;
}

interface Landed {
  readonly id: string;
  readonly fields: { readonly outcome?: { readonly disposition?: unknown; readonly pr?: unknown; readonly date?: unknown } | undefined };
}

export async function reviewsToMerge(
  db: CiTimesDb,
  server: Pick<Storytree, "ownDatabase">,
  keepers: readonly ReviewKeeper[],
  project: string,
  increments: readonly Landed[],
  now: Date,
): Promise<ReviewsToMerge | undefined> {
  const keeper = keepers.find((one) => one.reviewSlices !== undefined);
  if (keeper === undefined) return undefined;
  const { rows } = await db.query<{ pull: number; ready_at: Date }>("SELECT pull, ready_at FROM ci_pulls WHERE project = $1 AND merged_at >= $2 AND merged_at < $3", [project, new Date(now.getTime() - WEEK_MS), now]);
  const readyDay = new Map(rows.map(({ pull, ready_at }) => [Number(pull), ready_at.toISOString().slice(0, 10)]));
  const pullOf = new Map<string, number>();
  for (const { id, fields } of increments) {
    const { disposition, pr, date } = fields.outcome ?? {};
    const pull = typeof pr === "string" ? Number(pr.replace(/^#/, "")) : undefined;
    if (disposition === "landed" && pull !== undefined && typeof date === "string" && date >= (readyDay.get(pull) ?? "9")) pullOf.set(id, pull);
  }
  if (pullOf.size === 0) return undefined;
  const slices = await keeper.reviewSlices!(server, project, [...pullOf.keys()]);
  const figure = (slice: "code" | "test"): ReviewFigure | undefined => {
    const perPull = new Map<number, number>();
    for (const [id, pull] of pullOf) perPull.set(pull, (perPull.get(pull) ?? 0) + (slices.get(id)?.[slice] ?? 0));
    const counts = [...perPull.values()].filter((one) => one > 0);
    return counts.length === 0 ? undefined : { mean: counts.reduce((sum, one) => sum + one, 0) / counts.length, pulls: counts.length, most: Math.max(...counts) };
  };
  const [code, test] = [figure("code"), figure("test")];
  if (code === undefined && test === undefined) return undefined;
  return { ...(code === undefined ? {} : { code }), ...(test === undefined ? {} : { test }) };
}
