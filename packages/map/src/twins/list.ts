import type { Library } from "@storytree/library";

import { readNodeFunctions, type NodeFunction } from "./functions.js";
import { mergeTwins, type MergedTwin } from "./merge.js";
import { readNodeSteps, stepTwins } from "./steps.js";
import { twinList } from "./twins.js";

export type TwinLibrary = Pick<Library, "functionDescriptions" | "embedTexts">;

export interface TwinList {
  pairs: MergedTwin[];
  described: number;
}

export async function listTwins(library: TwinLibrary, nodeFolder: string, node: string, functions: readonly NodeFunction[]): Promise<TwinList> {
  const described = await library.functionDescriptions([...new Set(functions.map(({ hash }) => hash))]);
  const texts = [...new Set([...described.values()].map(({ description }) => description))];
  const embedded = texts.length === 0 ? [] : await library.embedTexts(texts);
  const vectors = new Map(texts.map((text, index) => [text, embedded[index]!] as const));
  const pairs = mergeTwins(twinList(functions, ({ hash }) => vectors.get(described.get(hash)?.description ?? "")), stepTwins(await readNodeSteps(nodeFolder, node)));
  return { pairs, described: functions.filter(({ hash }) => described.has(hash)).length };
}

export async function readNodeTwins(library: TwinLibrary, nodeFolder: string, node: string): Promise<MergedTwin[]> {
  return (await listTwins(library, nodeFolder, node, await readNodeFunctions(nodeFolder, node))).pairs;
}
