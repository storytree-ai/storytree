import type { Storytree } from "@storytree/library";

import { assertName, ledgerDatabase } from "./ledger.js";

export async function reviewRounds(server: Pick<Storytree, "ownDatabase">, project: string, increments: readonly string[]): Promise<Map<string, number>> {
  assertName("project", project);
  const { rows } = await (await ledgerDatabase(server)).query<{ change: string; rounds: number }>(
    "SELECT regexp_replace(change, '/(code|test|plan)$', '') AS change, count(*)::int AS rounds FROM quality_briefs WHERE project = $1 AND regexp_replace(change, '/(code|test|plan)$', '') = ANY($2::text[]) AND taken_at IS NOT NULL GROUP BY 1",
    [project, [...increments]],
  );
  const rounds = new Map(increments.map((increment) => [increment, 0]));
  for (const row of rows) rounds.set(row.change, row.rounds);
  return rounds;
}

export async function reviewSlices(server: Pick<Storytree, "ownDatabase">, project: string, increments: readonly string[]): Promise<Map<string, { code: number; test: number; plan: number }>> {
  assertName("project", project);
  const { rows } = await (await ledgerDatabase(server)).query<{ change: string; rounds: number }>(
    "SELECT change, count(*)::int AS rounds FROM quality_briefs WHERE project = $1 AND change = ANY($2::text[]) AND taken_at IS NOT NULL GROUP BY change",
    [project, increments.flatMap((increment) => [`${increment}/code`, `${increment}/test`, `${increment}/plan`])],
  );
  const slices = new Map(increments.map((increment) => [increment, { code: 0, test: 0, plan: 0 }]));
  for (const { change, rounds } of rows) {
    const [increment, slice] = [change.slice(0, change.lastIndexOf("/")), change.slice(change.lastIndexOf("/") + 1)];
    slices.get(increment)![slice as "code" | "test" | "plan"] = rounds;
  }
  return slices;
}
