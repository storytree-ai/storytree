import type { AnnotatedStory, CapabilityStatus, CapabilityWhy, EarlierVerdict, HealthSource, HealthState, OpenWait } from "@storytree/library";

export interface ContractLine {
  id: string;
  title: string;
  reported: HealthState;
  trail: string;
  verified?: HealthState;
  source?: HealthSource;
  lastSeen?: EarlierVerdict;
  ran?: { at: string; tests?: string[] };
  gear?: CheckReading;
  local?: CheckReading;
  acceptance?: AcceptanceState;
}

export interface CheckReading {
  state: HealthState;
  source?: HealthSource;
  at?: string;
}

export type AcceptanceState = "passed" | "failed" | "not-run";

export interface WhyLine {
  reason: CapabilityWhy["reason"];
  mover: CapabilityWhy["mover"];
  contracts: string[];
  since?: string;
  sources?: HealthSource[];
}

export interface CapabilityLine {
  id: string;
  title: string;
  description: string;
  parent?: string;
  inside?: string[];
  reported: HealthState;
  verified?: HealthState;
  sources?: HealthSource[];
  status: CapabilityStatus;
  contracts: ContractLine[];
  why?: WhyLine;
  reportOnly?: true;
  parkedOn?: { arc: string; title: string }[];
  openWork?: { increment: string; title: string; active?: true; waits?: OpenWait[] }[];
}

export interface EdgeLine {
  from: string;
  fromTitle: string;
  to: string;
  toTitle: string;
  description?: string;
  contracts: ContractLine[];
}

export type ScopeChild = { readonly id: string; readonly title: string; readonly lines: number; readonly opens?: string; readonly word?: CapabilityStatus; readonly parked?: true };
export type ScopeGate = { readonly name: string; readonly reaches: readonly string[] };
export type ScopeLevel = {
  readonly id: string;
  readonly path: readonly string[];
  readonly titles: readonly string[];
  readonly word?: CapabilityStatus;
  readonly parked?: true;
  readonly children: readonly ScopeChild[];
  readonly roads: readonly { readonly from: string; readonly to: string }[];
  readonly gates: readonly ScopeGate[];
};
export type Microscope = { readonly story: string; readonly levels: Readonly<Record<string, ScopeLevel>> };

export interface ExtraCheck {
  check: string;
  trigger: NonNullable<AnnotatedStory["guardrails"]>[number]["trigger"];
  capability?: string;
}

export interface StoryPanel {
  story: string;
  title: string;
  description: string;
  capabilities: CapabilityLine[];
  edges?: EdgeLine[];
  mapped?: { files?: number; lines?: number };
  checks?: ExtraCheck[];
  microscope?: Microscope;
  tops?: Readonly<Record<string, readonly string[]>>;
}
