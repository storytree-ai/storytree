import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import type { AnnotatedTree } from "@storytree/library";
import { deafIfHandingOffAtOnce, refuseUnloaded } from "@storytree/session-management/hook-start";

export const declaredCapabilities = async (checkout: string, files: readonly string[], tree: AnnotatedTree, readText: (file: string) => string, readBase?: (file: string) => string | undefined): Promise<ReadonlyMap<string, string | readonly string[]>> => {
  const { capabilitiesOfFiles, isCapabilityJson } = await import("@storytree/map/code-survey");
  const placed = await capabilitiesOfFiles(checkout, files, tree, { readText, ...(readBase === undefined ? {} : { readBase }), survey: async () => ({}) });
  return new Map([...placed].flatMap(([file, { capability, inferred, also = [] }]) => (inferred ? [] : [[file, isCapabilityJson(file) ? [capability, ...also] : capability] as const])));
};

export const readsCode = async (file: string): Promise<boolean> => {
  const { languagesOf } = await import("@storytree/map/languages");
  return languagesOf([file]).read.length > 0;
};

export const isCode = async (file: string): Promise<boolean> => {
  const { languagesOf } = await import("@storytree/map/languages");
  const { read, unread } = languagesOf([file]);
  return read.length > 0 || unread.length > 0;
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  deafIfHandingOffAtOnce();
  const [{ default: hooks }, { default: storyKinds }, { useStoryKinds }, { mount }, { readPartsOff }] = await Promise.all([import("#parts/hooks"), import("#parts/storyKinds"), import("@storytree/library"), import("@storytree/plugin-loader/switch"), import("@storytree/project-and-caller")]).catch(refuseUnloaded);
  useStoryKinds(storyKinds.parts);
  for (const hookCommand of mount(hooks, partsOff(readPartsOff)).mounted) hookCommand({ declaredCapabilities, readsCode, isCode });
}

function partsOff(read: () => readonly string[]): readonly string[] {
  try {
    return read();
  } catch {
    return [];
  }
}
