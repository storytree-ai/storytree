import { byCreation } from "../records/index.js";
import type { Holds } from "./in-flight/waits.js";

export type { Holds };

export type RoutedState = "running" | "held" | "waiting" | "ready";

export interface Routable {
  readonly id: string;
  readonly createdAt: string;
  readonly fields: {
    readonly title: string;
    readonly status: string;
    readonly links?: readonly string[] | undefined;
    readonly capabilities?: readonly string[] | undefined;
  };
}

export const NO_HOLDS: Holds = { waits: {}, heldOn: {} };

export function routesTo({ fields }: { readonly fields: Pick<Routable["fields"], "links" | "capabilities"> }, contract: string, capability: string | undefined): boolean {
  return fields.links?.includes(contract) === true || (capability !== undefined && fields.capabilities?.includes(capability) === true);
}

export function stateOf({ id, fields }: Routable, holds: Holds): RoutedState {
  if (fields.status === "active") return "running";
  const notes = (holds.waitsFor?.[id] ?? []).filter((wait) => wait.holds);
  if ((holds.heldOn[id]?.length ?? 0) > 0 || notes.some((wait) => wait.releaser === "owner")) return "held";
  return (holds.waits[id]?.length ?? 0) > 0 || notes.length > 0 ? "waiting" : "ready";
}

export function beingDone(open: readonly Routable[], contract: string, capability: string | undefined, holds: Holds): string {
  const routed = open.filter((increment) => routesTo(increment, contract, capability)).sort(byCreation);
  if (routed.length === 0) return "Being done: no open increment covers it, so the session manager triages it on its next run.";
  return `Being done: routed to ${routed.map((increment) => `${increment.id} (${increment.fields.title}, ${stateOf(increment, holds)})`).join(", ")}.`;
}
