import { fileURLToPath, pathToFileURL } from "node:url";

import { baseReader, checkBranch, textReader } from "../capability-list/capability-list.mjs";
import { stopStartedLibrary, withLibrary } from "../capability-list/library-reach.mjs";

export * from "../capability-list/capability-list.mjs";

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = fileURLToPath(new URL("../../../..", import.meta.url));
  import("@storytree/base-dev-loop/test-scope")
    .then(({ changedFiles }) => checkBranch({ root, env: process.env, reach: withLibrary, changedFiles, options: { readText: textReader(root), readBase: baseReader(root) } }))
    .then(async ({ code, out, err, stalled }) => {
      for (const line of out) console.log(line);
      for (const line of err) console.error(line);
      process.exitCode = code;
      if (!stalled) return;
      await Promise.race([stopStartedLibrary().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 3_000))]);
      process.exit(code);
    });
}
