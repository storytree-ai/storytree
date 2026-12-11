import type { Line } from "@storytree/library";

export const ENDING_KINDS = ["released", "landed", "merged", "closed"] as const;

export type Ending =
  | { readonly by: "holder" }
  | { readonly by: "manager"; readonly holder: string; readonly reason: string }
  | { readonly by: "landing" }
  | { readonly by: "merge"; readonly holder: string; readonly branch: string; readonly pr: number }
  | { readonly by: "close"; readonly disposition: "landed" | "failed" | "withdrawn" };

export type Held = { readonly session: string; readonly under?: string | undefined };

export function ends(line: Line, id: string, held: Held): boolean {
  switch (line.kind) {
    case "released": {
      const on = line.increment ?? line.capability;
      return held.session === (line.holder ?? line.session) && (id === on || held.under === on);
    }
    case "landed":
      return held.session === line.session && id === line.capability;
    case "merged":
      return held.session === line.holder && id === (line.increment ?? line.capability);
    case "closed":
      return id === line.increment || held.under === line.increment;
    default:
      return false;
  }
}

export const ENDS_STANDING_ON_ID = `(
      (e.kind = 'released' AND coalesce(e.holder, e.session) = l.session)
      OR (e.kind = 'landed' AND e.session = l.session)
      OR (e.kind = 'merged' AND e.holder = l.session)
      OR e.kind = 'closed')`;

export const ENDS_STANDING_ON_UNDER = `(
      (e.kind = 'released' AND coalesce(e.holder, e.session) = l.session)
      OR e.kind = 'closed')`;

export const ENDING_KINDS_SQL = ENDING_KINDS.map((kind) => `'${kind}'`).join(", ");
