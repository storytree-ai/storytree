import { fileURLToPath } from "node:url";

import { lint } from "../lint/index.mjs";
import { startedDirectly } from "./started-directly.mjs";

if (startedDirectly(import.meta.url)) {
  process.exitCode = await lint({ root: fileURLToPath(new URL("../../../..", import.meta.url)), argv: process.argv.slice(2) });
}
