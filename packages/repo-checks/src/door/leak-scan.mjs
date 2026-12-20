import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { checkLeaks, checkSecrets } from "../scans/leak-scan.mjs";

export * from "../scans/leak-scan.mjs";

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const root = fileURLToPath(new URL("../../../..", import.meta.url));
  process.exitCode = args[0] === "--secrets" ? checkSecrets({ root }) : await checkLeaks({ root, tree: args[0] === "--tree" ? path.resolve(args[1] ?? root) : undefined });
}
