import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { cliRunner, tellHatches } from "../lint/comment-hatches.mjs";
import { commentHatches } from "../lint/oxlint.mjs";
import { startedDirectly } from "./started-directly.mjs";

if (startedDirectly(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../..", import.meta.url));
  const { project } = JSON.parse(readFileSync(path.join(root, ".storytree", "project.json"), "utf8"));
  process.exitCode = await tellHatches({ root, project, hatches: await commentHatches(root), storytree: cliRunner({ root }) });
}
