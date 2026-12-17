import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { deafIfHandingOffAtOnce, refuseUnloaded } from "@storytree/session-management/hook-start";

import { declaredCapabilities, isCode, readsCode } from "../bins/file-readings.js";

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
