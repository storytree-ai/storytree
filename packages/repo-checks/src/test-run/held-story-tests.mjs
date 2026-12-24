import path from "node:path";
import { fileURLToPath } from "node:url";

import { testCommand } from "@storytree/base-dev-loop/test";

import { ALONE } from "../door/test.mjs";

export const HELD_STORY_TESTS = ["test-run", "held-story-tests.mjs"];

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) testCommand({ root: fileURLToPath(new URL("../../../..", import.meta.url)), alone: ALONE });
