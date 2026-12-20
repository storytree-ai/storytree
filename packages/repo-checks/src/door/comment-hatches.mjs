import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { cliRunner, tellHatches } from "../lint/comment-hatches.mjs";
import { commentHatches } from "../lint/oxlint.mjs";

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = fileURLToPath(new URL("../../../..", import.meta.url));
  const { project } = JSON.parse(readFileSync(path.join(root, ".storytree", "project.json"), "utf8"));
  process.exitCode = await tellHatches({ root, project, hatches: await commentHatches(root), storytree: cliRunner({ root }) });
}
