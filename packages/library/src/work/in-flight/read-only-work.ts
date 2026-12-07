const READ_ONLY_RULE = /^(?:read-only|library-only)/i;
const NEEDS_CLAUSE = /needs:.*?(?:\.(?=\s|$)|$)/is;

export function readOnlyReason(work: { readonly rules?: string | undefined; readonly body?: string | undefined; readonly arcRules?: string | undefined }): string | undefined {
  for (const text of [work.rules, work.arcRules]) {
    for (const line of (text ?? "").split(/\r?\n/)) {
      const rule = line.trim().replace(/^-\s+/, "").trim();
      if (READ_ONLY_RULE.test(rule)) return rule;
    }
  }
  const clause = NEEDS_CLAUSE.exec(work.body ?? "")?.[0].replace(/\.$/, "");
  return clause !== undefined && /read-only/i.test(clause) ? clause : undefined;
}

export function readOnlyListingRefusal(reason: string): string {
  return `read-only work lists no capabilities (${reason}): a listed capability is claimed by the lane and would block the writers of what it studies, so put what it studies on links instead`;
}
