export interface IncrementLineRow {
  readonly branch: string;
  readonly body: string | null;
  readonly names: { readonly increment: string; readonly by: "branch" | "line" } | undefined;
  readonly mentionedFirst?: string;
}

const OWN = "increment_d1c0285bed2d";
const OTHER = "increment_4e8a6fe2b805";
const THIRD = "increment_0123456789ab";
const ON_BRANCH = "increment_ca8ba53211b7";

const CLOUD = "claude/compassionate-babbage-f577bu";
const NAMED = "claude/increment-ca8ba53211b7-f8f424";
const AFTER = `Follows ${OTHER}.`;

const byBranch = { increment: ON_BRANCH, by: "branch" } as const;
const byLine = (increment: string) => ({ increment, by: "line" }) as const;

export const INCREMENT_LINES: readonly IncrementLineRow[] = [
  { branch: NAMED, body: null, names: byBranch },
  { branch: NAMED, body: `Increment: ${OWN}`, names: byBranch },
  { branch: "increment_ca8ba53211b7", body: "Fixes the hand-over.", names: byBranch },
  { branch: "claude/Increment-CA8BA53211B7", body: "", names: byBranch },
  { branch: "claude/increment-ca8ba53211b7a-f8f424", body: AFTER, names: undefined, mentionedFirst: OTHER },
  { branch: "claude/preincrement-ca8ba53211b7", body: null, names: undefined },

  { branch: CLOUD, body: `Increment: ${OWN}`, names: byLine(OWN) },
  { branch: CLOUD, body: `${AFTER}\r\n\r\nIncrement: ${OWN}\r\n\r\nFixes the hand-over.`, names: byLine(OWN) },
  { branch: CLOUD, body: `${AFTER}\n   Increment: ${OWN}`, names: byLine(OWN) },
  { branch: CLOUD, body: `${AFTER}\nincrement: INCREMENT_D1C0285BED2D`, names: byLine(OWN) },
  { branch: CLOUD, body: `${AFTER}\nIncrement: ${OWN} (the hand-over).`, names: byLine(OWN) },
  { branch: CLOUD, body: `${AFTER}\nIncrement: ${OWN}\nIncrement: ${THIRD}`, names: byLine(OWN) },
  { branch: CLOUD, body: `${AFTER}\nIncrement: increment_d1c0285bed2d0\nIncrement: increment_d1c0285bed2\nIncrement: ${THIRD}`, names: byLine(THIRD) },

  { branch: CLOUD, body: null, names: undefined },
  { branch: CLOUD, body: "", names: undefined },
  { branch: CLOUD, body: "Fixes the hand-over.", names: undefined },
  { branch: CLOUD, body: `Closes ${OWN}.`, names: undefined, mentionedFirst: OWN },
  { branch: CLOUD, body: `${AFTER}\nNot this Increment: ${OWN}.`, names: undefined, mentionedFirst: OTHER },
  { branch: CLOUD, body: `${AFTER}\n- Increment: ${OWN}`, names: undefined, mentionedFirst: OTHER },
  { branch: CLOUD, body: `${AFTER}\n**Increment:** ${OWN}`, names: undefined, mentionedFirst: OTHER },
  { branch: CLOUD, body: `${AFTER}\n\tIncrement: ${OWN}`, names: undefined, mentionedFirst: OTHER },
  { branch: CLOUD, body: `${AFTER}\nIncrement ${OWN}`, names: undefined, mentionedFirst: OTHER },
  { branch: CLOUD, body: `${AFTER}\nIncrement:${OWN}`, names: undefined, mentionedFirst: OTHER },
  { branch: CLOUD, body: `${AFTER}\nIncrement:  ${OWN}`, names: undefined, mentionedFirst: OTHER },
  { branch: CLOUD, body: `${AFTER}\nIncrement:\n${OWN}`, names: undefined, mentionedFirst: OTHER },
  { branch: CLOUD, body: `${AFTER}\nIncrement: increment_d1c0285bed2d0`, names: undefined, mentionedFirst: OTHER },
];
