import type { SchemaRecord, StorySurvey } from "@storytree/library";

export type ForestPin = { readonly pin: SchemaRecord<"pin">; readonly stale?: string };

export interface ForestBridge {
  codeSurvey(project: string): Promise<Readonly<Record<string, StorySurvey>>>;
  pins(project: string): Promise<readonly ForestPin[]>;
}

export { FOREST_CHANNELS, forestPageChannels } from "./page-channels.js";
