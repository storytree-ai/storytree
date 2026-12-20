import { fileURLToPath, pathToFileURL } from "node:url";

import { reportLockfileAdditions } from "../lockfile/lockfile-additions.mjs";

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await reportLockfileAdditions({ root: fileURLToPath(new URL("../../../..", import.meta.url)) });
}
