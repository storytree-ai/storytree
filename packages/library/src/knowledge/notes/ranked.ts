import { noteTypes, type Findable, type Knowledge, type NarrowingDecision, type NoteType, type PlanKind, type Ranked } from "./knowledge.js";
import { VerbRefusal } from "../../verbs/verb.js";

const searchable = (): readonly string[] => [...noteTypes(), "story", "capability", "contract", "arc", "increment"];

export async function rankedSearch(library: Pick<Knowledge, "rankAll">, query: string, options: { readonly limit?: number; readonly history?: boolean; readonly kinds?: readonly string[] }): Promise<Ranked<Findable>> {
  const kinds = options.kinds ?? [];
  const ranks = searchable();
  const unknown = kinds.find((kind) => !ranks.includes(kind));
  if (unknown !== undefined) throw new VerbRefusal(`${unknown} is not a kind a search ranks; one of ${ranks.join(", ")}`, { misuse: true });
  return library.rankAll(query, {
    ...(options.limit === undefined ? {} : { limit: options.limit }),
    ...(options.history === true ? { history: true } : {}),
    ...(kinds.length === 0 ? {} : { kinds: kinds as (NoteType | PlanKind)[] }),
  });
}

export function narrowedSaid(narrowedBy: readonly NarrowingDecision[] | undefined): string {
  if (narrowedBy === undefined || narrowedBy.length === 0) return "";
  return `  (${narrowedBy
    .map(({ id, number, clauses }) => `${clauses === undefined || clauses.length === 0 ? "partly" : clauses.join(", ")} superseded by ${number === undefined ? id : `ADR-${String(number).padStart(4, "0")}`}`)
    .join("; ")})`;
}
