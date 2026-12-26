import { fileURLToPath } from "node:url";

import { testCommand } from "@storytree/base-dev-loop/test";

import { startedDirectly } from "../door/started-directly.mjs";
import { ALONE } from "../door/test.mjs";

export const HELD_STORY_TESTS = ["test-run", "held-story-tests.mjs"];

if (startedDirectly(import.meta.url)) testCommand({ root: fileURLToPath(new URL("../../../..", import.meta.url)), alone: ALONE });
