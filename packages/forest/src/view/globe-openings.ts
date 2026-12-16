export const GLOBE_OPENINGS = [
  { id: "whole-planet", name: "Whole planet" },
  { id: "close", name: "Close up" },
  { id: "far", name: "With room around" },
] as const;
export type GlobeOpening = (typeof GLOBE_OPENINGS)[number]["id"];
