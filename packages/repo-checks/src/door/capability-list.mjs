import { fileURLToPath } from "node:url";

import * as capabilityList from "../capability-list/capability-list.mjs";
import { stopStartedLibrary, withLibrary } from "../capability-list/library-reach.mjs";
import { startedDirectly } from "./started-directly.mjs";

export * from "../capability-list/capability-list.mjs";

if (startedDirectly(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../..", import.meta.url));
  const judged = process.argv.includes("--when")
    ? capabilityList.branchDecision({ root, env: process.env, reach: withLibrary }).then(({ run, reason, stalled }) => ({ code: 0, out: [JSON.stringify({ run, reason })], err: [], stalled }))
    : import("@storytree/base-dev-loop/test-scope").then(({ changedFiles }) => capabilityList.checkBranch({ root, env: process.env, reach: withLibrary, changedFiles, options: { readText: capabilityList.textReader(root), readBase: capabilityList.baseReader(root) } }));
  judged
    .then(({ code, out, err, stalled }) => {
      for (const line of out) console.log(line);
      for (const line of err) console.error(line);
      process.exitCode = code;
      if (stalled) return capabilityList.endStalled(code, { stop: stopStartedLibrary, exit: process.exit });
    });
}
