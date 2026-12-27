import { fileURLToPath } from "node:url";

import { testCommand } from "@storytree/base-dev-loop/test";

import { startedDirectly } from "./started-directly.mjs";
import { ALONE } from "./test.mjs";

if (startedDirectly(import.meta.url)) testCommand({ root: fileURLToPath(new URL("../../../..", import.meta.url)), alone: ALONE });
