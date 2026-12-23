import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { importFile, pluginExport, pluginFolder } from "@storytree/plugin-loader";
import { readPartsOff, readStandIns, storytreeHome } from "@storytree/project-and-caller";

export const PART = "agent-pool";

const PACKAGE = new URL("../package.json", import.meta.url);
const own = JSON.parse(readFileSync(PACKAGE, "utf8"));

export const DECLARED = own.storytree.declares;

export function agentRunnerEntry(from, home = storytreeHome(), at) {
  if (!DECLARED.includes(from)) throw new Error(`the agent runner declares no ${JSON.stringify(from)} in its interface; it declares ${DECLARED.join(", ")}`);
  if (!readPartsOff(home).includes(PART)) return fileURLToPath(new URL(own.exports[from], PACKAGE));
  const standIns = readStandIns(home, at);
  const plugin = standIns.plugins[PART];
  if (plugin === undefined) throw new Error(`${PART} is switched off on this computer and no factory plugin stands in for it, so nothing answers its ${from}`);
  return pluginExport(pluginFolder(standIns, plugin), plugin, from);
}

export async function agentRunnerWatcher(home = storytreeHome()) {
  return importFile(agentRunnerEntry("./watch", home));
}
