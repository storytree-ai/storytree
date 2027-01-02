export interface RetireRefusal {
  readonly kind: string;
  readonly why: string;
}

const PLAN_REFUSALS = {
  dependsOn: { kind: "capability", why: "depend on it (take it off their dependsOn first)" },
  frontCoverOf: { kind: "capability", why: "name it in their frontCoverOf list (first replace it in each decision's list with the capability or story that took the work, naming the shelves to keep too: an edit of frontCoverOf replaces the whole list)" },
} as const satisfies Record<string, RetireRefusal>;

export class RetireRefusedError extends Error {
  readonly id: string;
  readonly heldBy: readonly string[];

  constructor(id: string, heldBy: readonly string[], refusal: keyof typeof PLAN_REFUSALS | RetireRefusal) {
    const { kind, why } = typeof refusal === "string" ? PLAN_REFUSALS[refusal] : refusal;
    super(`${kind} ${JSON.stringify(id)} cannot be retired: ${heldBy.map((held) => JSON.stringify(held)).join(", ")} ${why}`);
    this.name = "RetireRefusedError";
    this.id = id;
    this.heldBy = [...heldBy];
  }
}
