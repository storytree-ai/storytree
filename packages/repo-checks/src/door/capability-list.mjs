import { fileURLToPath } from "node:url";

import { baseReader, checkBranch, endStalled, textReader } from "../capability-list/capability-list.mjs";
import { stopStartedLibrary, withLibrary } from "../capability-list/library-reach.mjs";
import { startedDirectly } from "./started-directly.mjs";

export * from "../capability-list/capability-list.mjs";

if (startedDirectly(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../..", import.meta.url));
  import("@storytree/base-dev-loop/test-scope")
    .then(({ changedFiles }) => checkBranch({ root, env: process.env, reach: withLibrary, changedFiles, options: { readText: textReader(root), readBase: baseReader(root) } }))
    .then(({ code, out, err, stalled }) => {
      for (const line of out) console.log(line);
      for (const line of err) console.error(line);
      process.exitCode = code;
      if (stalled) return endStalled(code, { stop: stopStartedLibrary, exit: process.exit });
    });
}
