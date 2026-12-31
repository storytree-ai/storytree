import type { TreeForm } from "../capability-tree/capability-tree.js";

export type CapabilityWord = "proposed" | "healthy" | "unhealthy" | "untested";

export interface PlacedTree {
  capability: string | undefined;
  form: TreeForm;
  status?: CapabilityWord;
  contracts: number;
}

export interface Island {
  story: string;
  title: string;
  place: { row: number; slot: number; slots: number };
  lines?: number;
  capabilities: number;
  imported?: true;
  trees: PlacedTree[];
  land?: IslandLand;
  key: string;
}

export interface IslandLand {
  territories: readonly { capability?: string; title?: string; description?: string; status?: CapabilityWord; parked?: true; mapped?: true; lines: number }[];
  files: readonly { path: string; lines: number; capability?: string }[];
}

export interface ForestScene {
  islands: Island[];
  links?: readonly { from: string; to: string; typeOnly?: true }[];
  plumbing?: readonly Plumbing[];
  stores?: readonly Store[];
}

export interface Store {
  address: string;
  medium: string;
  tables: readonly string[];
}

export type PlumbingKind = "build step" | "cleanup" | "forwarder";

export interface Plumbing {
  from: string;
  to: string;
  kind: PlumbingKind;
  files: readonly string[];
}
