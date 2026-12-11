import type { VerbContext } from "@storytree/library/verbs";

import type { ActivityLog } from "./activity-log.js";

export interface PlacedFile {
  readonly file: string;
  readonly path: string;
  readonly story?: { readonly id: string; readonly title: string };
  readonly package?: string;
  readonly capability?: string;
  readonly inferred?: boolean;
  readonly also?: readonly string[];
}

export interface SessionVerbContext extends VerbContext {
  readonly log: ActivityLog;
  placeFiles?(paths: readonly string[]): Promise<readonly PlacedFile[]>;
}
