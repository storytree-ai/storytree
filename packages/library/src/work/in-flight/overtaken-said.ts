import type { Overtake } from "./work-in-flight-types.js";

export interface Overtaking {
  readonly id: string;
  readonly title: string;
  readonly date: string;
  readonly extent: Overtake["extent"];
  readonly noLongerHolds: string;
}

export function overtakenSaid({ id, title, date, extent, noLongerHolds }: Overtaking): string {
  return `Overtaken ${extent === "whole" ? "whole" : "in part"} by ${id} "${title}", landed ${date}: ${noLongerHolds}`;
}
