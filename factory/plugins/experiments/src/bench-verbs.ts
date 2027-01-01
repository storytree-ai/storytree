import { homedir } from "node:os";
import path from "node:path";

import { verb, type VerbFamilies, type VerbPlace } from "@storytree/library/verbs";
import { poolLanes } from "@storytree/session-management/schedules/pool-record";

import type { BenchSweep } from "./benches.js";

function render(sweep: BenchSweep, apply: boolean): string {
  const lines: string[] = [];
  for (const one of sweep.benches) {
    const dates = one.closed === undefined ? "not closed" : `closed ${one.closed}, due ${one.due}`;
    const goes = one.names.length === 0 ? "nothing yet" : `${apply ? "deleted" : "would delete"} ${one.names.join(", ")}`;
    lines.push(`${one.folder}: study ${one.study}, ${dates}, ${one.bytes} bytes: ${goes}`);
  }
  for (const one of sweep.refused) lines.push(`${one.folder}: refused, ${one.reason}`);
  for (const one of sweep.unmarked) lines.push(`${one.folder}: no BENCH.json, ${one.bytes} bytes, left alone`);
  const head = apply ? "Swept study benches." : "Dry run, nothing deleted: add --apply to delete.";
  return lines.length === 0 ? `${head} No benches found.` : `${head}\n${lines.join("\n")}`;
}

const sweepVerb = verb({
  consumers: ["user"],
  command: { family: "experiment bench", name: "sweep", summary: "delete the names a study bench's BENCH.json lists once its study closed 30 days ago; a dry run unless given --apply", usage: "experiment bench sweep [--apply]" },
  tool: { absent: "a bench is swept by whoever owns the box, never by a lane" },
  inputs: { apply: { kind: "switch", describe: "delete what is due; without it, only print what would go" } },
  async act({ apply }: { apply: boolean }, context) {
    const { sweepBenches } = await import("./benches.js");
    const closedOn = async (study: string): Promise<string | undefined> => {
      const record = await context.library.get(study);
      if (record === null || record.type !== "increment") return undefined;
      const fields = record.fields as { status?: string; outcome?: { date?: string } };
      return fields.status === "closed" ? fields.outcome?.date : undefined;
    };
    const sweep = await sweepBenches({ under: [await poolLanes(), path.join(homedir(), "storytree-experiments")], now: new Date(), apply, closedOn });
    return { text: render(sweep, apply) };
  },
});

export const BENCH_FAMILY: VerbFamilies<VerbPlace> = { name: "bench", summary: "sweep the benches of closed studies", verbs: [sweepVerb] };
