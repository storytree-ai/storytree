// Capability 1 · Scene layout

import type { Pt } from './hex.js';

export interface TrailIsland {
  id: string;
  x: number;
  y: number;
  r: number;
  outline?: readonly (readonly Pt[])[];
}

export interface TrailEdgeIn {
  from: string;
  to: string;
  title?: string;
}

export interface TrailTuning {
  cellSize: number;
  clearance: number;
  falloff: number;
  falloffCost: number;
  noiseAmp: number;
  turnPenalty: number;
  reuseDiscount: number;
  discountFloor: number;
  reuseHaloRadius: number;
  reuseHaloInner: number;
  reuseHaloOuter: number;
  dockMergeGap: number;
  dockMergeSpan: number;
  reclusterOnApproach: boolean;
  approachProbe: number;
  interiorCost: number;
  meanderAmp: number;
  meanderWavelength: number;
  meanderTaper: number;
  meanderClearInner: number;
  meanderClearOuter: number;
  junctionWeld: number;
}

export interface TrailSegment {
  id: string;
  d: string;
  points: readonly { x: number; y: number }[];
  usage: number;
  hidden: boolean;
}

export interface TrailCave {
  islandId: string;
  x: number;
  y: number;
  bearing: number;
  width: number;
  edgeIds: string[];
}

export interface TrailEdgeOut {
  from: string;
  to: string;
  title?: string;
  segments: readonly { id: string; reversed: boolean }[];
}

export interface TrailNetwork {
  segments: TrailSegment[];
  edges: TrailEdgeOut[];
  caves: TrailCave[];
  dropped: { from: string; to: string }[];
}

export interface NodeRec {
  key: string;
  x: number;
  y: number;
  underOf: number;
}

export interface RoutedEdge {
  key: string;
  from: string;
  to: string;
  title: string | undefined;
  nodes: NodeRec[];
}

export const SEP = '\u0000';
export const HIDDEN_MARK = '\u0001';
export const SIG_JOIN = '\u0002';
