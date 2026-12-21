import { fileURLToPath, pathToFileURL } from "node:url";

import { lint } from "../lint/index.mjs";

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await lint({ root: fileURLToPath(new URL("../../../..", import.meta.url)), argv: process.argv.slice(2) });
}
