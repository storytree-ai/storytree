import { fileURLToPath } from "node:url";

import { reportLockfileAdditions } from "../lockfile/lockfile-additions.mjs";
import { startedDirectly } from "./started-directly.mjs";

if (startedDirectly(import.meta.url)) {
  await reportLockfileAdditions({ root: fileURLToPath(new URL("../../../..", import.meta.url)) });
}
