import { liveRecord, type SchemaRecord, type SchemaRecords } from "../../records/index.js";

const READ_ONLY_RULE = /^(?:read-only|library-only)/i;
const NEEDS_CLAUSE = /needs:.*?(?:\.(?=\s|$)|$)/is;

export function readOnlyReason(work: { readonly rules?: string | undefined; readonly body?: string | undefined; readonly arcRules?: string | undefined; readonly leavesOut?: readonly string[] | undefined; readonly arc?: string | undefined }): string | undefined {
  const carvedOut = work.arc !== undefined && (work.leavesOut ?? []).includes(work.arc);
  for (const text of [work.rules, carvedOut ? undefined : work.arcRules]) {
    for (const line of (text ?? "").split(/\r?\n/)) {
      const rule = line.trim().replace(/^-\s+/, "").trim();
      if (READ_ONLY_RULE.test(rule)) return rule;
    }
  }
  const clause = NEEDS_CLAUSE.exec(work.body ?? "")?.[0].replace(/\.$/, "");
  return clause !== undefined && /read-only/i.test(clause) ? clause : undefined;
}

export function readOnlyListingRefusal(reason: string, arcRule?: string): string {
  const advice = arcRule === undefined ? "" : `; or, if this increment writes code, leave the arc's rules out with --leaves-out ${arcRule} (edit_plan's leaves_out)`;
  return `read-only work lists no capabilities (${reason}): a listed capability is claimed by the lane and would block the writers of what it studies, so put what it studies on links instead${advice}`;
}

export async function checkReadOnlyListing(records: SchemaRecords, arc: string, fields: { readonly rules?: string | undefined; readonly body?: string | undefined; readonly capabilities?: readonly string[] | undefined; readonly leavesOut?: readonly string[] | undefined }): Promise<void> {
  if ((fields.capabilities ?? []).length === 0) return;
  const owner = await liveRecord(records, arc, ["arc"]);
  const own = readOnlyReason({ rules: fields.rules, body: fields.body });
  const reason = own ?? readOnlyReason({ arcRules: owner?.fields.rules, leavesOut: fields.leavesOut, arc });
  if (reason !== undefined) throw new RangeError(readOnlyListingRefusal(reason, own === undefined ? arc : undefined));
}

export async function checkArcRules(records: SchemaRecords, arc: string, rules: string): Promise<void> {
  const reason = readOnlyReason({ arcRules: rules });
  if (reason === undefined) return;
  const listing = (await records.list("increment", { where: { arc } })).filter((increment) => increment.fields.status !== "closed" && (increment.fields.capabilities ?? []).length > 0);
  if (listing.length > 0) throw new RangeError(`${readOnlyListingRefusal(reason)}; open increments listing capabilities: ${listing.map((increment) => increment.id).join(", ")}`);
}

export async function checkMovedListing(records: SchemaRecords, increment: SchemaRecord<"increment">, arc: string): Promise<void> {
  if (increment.fields.status === "closed" || (increment.fields.capabilities ?? []).length === 0) return;
  const reason = readOnlyReason({ arcRules: (await liveRecord(records, arc, ["arc"]))?.fields.rules });
  if (reason !== undefined) throw new RangeError(`${readOnlyListingRefusal(reason)}; increment: ${increment.id}`);
}
