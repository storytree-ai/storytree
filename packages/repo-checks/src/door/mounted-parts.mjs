import { fileURLToPath } from "node:url";

import { readPartsOff } from "@storytree/project-and-caller";

import { unmountedParts } from "../mounted-parts/mounted-parts.mjs";
import { startedDirectly } from "./started-directly.mjs";

if (startedDirectly(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../..", import.meta.url));
  const problems = unmountedParts(root, readPartsOff());
  for (const problem of problems) console.error(`check:mounted-parts: ${problem}`);
  if (problems.length === 0) console.log("check:mounted-parts: every part mounted on origin/main mounts on this branch");
  process.exitCode = problems.length === 0 ? 0 : 1;
}
