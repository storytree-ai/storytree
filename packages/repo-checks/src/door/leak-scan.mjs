import path from "node:path";
import { fileURLToPath } from "node:url";

import { checkLeaks, checkSecrets } from "../scans/leak-scan.mjs";
import { startedDirectly } from "./started-directly.mjs";

export * from "../scans/leak-scan.mjs";

if (startedDirectly(import.meta.url)) {
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const root = fileURLToPath(new URL("../../../..", import.meta.url));
  process.exitCode = args[0] === "--secrets" ? checkSecrets({ root }) : await checkLeaks({ root, tree: args[0] === "--tree" ? path.resolve(args[1] ?? root) : undefined });
}
