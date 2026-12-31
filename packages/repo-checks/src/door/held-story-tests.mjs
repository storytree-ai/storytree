import { fileURLToPath } from "node:url";

import { testCommand } from "@storytree/base-dev-loop/test";

import { startedDirectly } from "./started-directly.mjs";
import { ALONE } from "./test.mjs";

if (startedDirectly(import.meta.url)) {
  const { browserTestCommand } = await import("@storytree/browser-pictures/runner");
  testCommand({ root: fileURLToPath(new URL("../../../..", import.meta.url)), alone: ALONE, browser: browserTestCommand });
}
