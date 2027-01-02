import { fileURLToPath } from "node:url";

import { endStalled } from "../capability-list/capability-list.mjs";
import { stopStartedLibrary, withLibrary } from "../capability-list/library-reach.mjs";
import { checkNewLoops } from "../new-loops/new-loops.mjs";
import { startedDirectly } from "./started-directly.mjs";

if (startedDirectly(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../..", import.meta.url));
  checkNewLoops({ root, env: process.env, reach: withLibrary })
    .then(({ code, out, err, stalled }) => {
      for (const line of out) console.log(line);
      for (const line of err) console.error(line);
      process.exitCode = code;
      if (stalled) return endStalled(code, { stop: stopStartedLibrary, exit: process.exit });
    });
}
