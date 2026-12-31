import type { Library } from "@storytree/library";

type Plan = Awaited<ReturnType<Library["projectTree"]>>;
type PlanStory = Plan["stories"][number];
type PlanCapability = PlanStory["capabilities"][number];
type PlanContract = PlanCapability["contracts"][number];
type PlanEdge = NonNullable<PlanStory["edges"]>[number];

export type HealthState = "passing" | "failing" | "not-checked";

export type HealthSource = "local" | "ci";

export interface EarlierVerdict {
  state: "passing" | "failing";
  at: string;
}

export interface HealthColumn {
  state: HealthState;
  by?: string;
  at?: string;
  note?: string;
  skip?: "owner" | "other" | `platform:${string}`;
  was?: EarlierVerdict;
  source?: HealthSource;
  tests?: string[];
  flaky?: string[];
}

export interface NodeHealth {
  reported: HealthColumn;
  verified: HealthColumn;
  ci?: HealthColumn;
}

export type CapabilityStatus = "proposed" | "healthy" | "unhealthy" | "untested";

export type HealthReason = "not built" | "failing" | "not re-run" | "no test names it" | "no live reading" | "acceptance test not run" | "out of CI's reach" | "needs owner";

export interface CapabilityWhy {
  reason: HealthReason;
  mover: "agent" | "owner";
  contracts: string[];
  inside?: { capability: string; title: string }[];
  since?: string;
}

export type OpenWait =
  | { kind: "work"; on: string; title: string; state?: "active" | "ready" }
  | { kind: "claim"; on: string; title: string }
  | { kind: "question"; on: string }
  | { kind: "owner" | "event"; note: string };

export interface OpenIncrement {
  increment: string;
  title: string;
  active?: true;
  waits?: OpenWait[];
}

export type AnnotatedContract = PlanContract & { health: NodeHealth };

export type AnnotatedCapability = Omit<PlanCapability, "contracts"> & {
  contracts: AnnotatedContract[];
  health: NodeHealth;
  status: CapabilityStatus;
  why?: CapabilityWhy;
  unclaimed?: HealthColumn;
  reportOnly?: true;
  parkedOn?: { arc: string; title: string }[];
  openWork?: OpenIncrement[];
};

export type AnnotatedEdge = Omit<PlanEdge, "contracts"> & { contracts: AnnotatedContract[] };

export type AnnotatedStory = Omit<PlanStory, "capabilities" | "edges"> & {
  capabilities: AnnotatedCapability[];
  edges?: AnnotatedEdge[];
  health: NodeHealth;
};

export type AnnotatedTree = Omit<Plan, "stories"> & {
  stories: AnnotatedStory[];
  unverified?: true;
};
