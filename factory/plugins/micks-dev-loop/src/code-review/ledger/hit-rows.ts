import type { Slice } from "../checks/checks.js";
import { ownChange, type Agent, type FoundBy, type HitRow } from "./ledger.js";

export interface HitRecord {
  id: string;
  project: string;
  review: string;
  check_id: string;
  package: string;
  file: string;
  line: number;
  at: Date;
  answer: "fixed" | "rejected" | null;
  reason: string | null;
  found: string | null;
  accepted: boolean;
  accepted_why: string | null;
  claim: "no-weakening" | null;
  found_by: FoundBy;
  source: string | null;
  change: string | null;
  part: string | null;
  graduated_part: string | null;
  drill: boolean;
  slice?: Slice | "whole" | null;
  agent?: Agent | null;
}

export const HIT_COLUMNS = "id, project, review, check_id, package, file, line, at, answer, reason, found, accepted, accepted_why, claim, found_by, source, change, part, drill, slice, agent, graduated_part";

export function hitRow(row: HitRecord): HitRow {
  return {
    id: Number(row.id), project: row.project, review: row.review, check: row.check_id, package: row.package,
    file: row.file, line: row.line, at: row.at.toISOString(), answer: row.answer ?? "unanswered",
    ...(row.reason === null ? {} : { reason: row.reason }),
    ...(row.found === null ? {} : { found: row.found }),
    ...(row.source === null ? {} : { source: row.source }),
    ...(row.change === null ? {} : { change: ownChange(row.change) }),
    ...(row.part === null ? {} : { part: row.part }),
    ...(row.graduated_part === null ? {} : { graduatedPart: row.graduated_part }),
    accepted: row.accepted,
    ...(row.accepted_why === null ? {} : { acceptedWhy: row.accepted_why }),
    ...(row.claim === null ? {} : { claim: row.claim }),
    foundBy: row.found_by,
    ...(row.drill ? { drill: true as const } : {}),
    slice: row.slice ?? "whole",
    ...(row.agent === null || row.agent === undefined ? {} : { agent: row.agent }),
  };
}
