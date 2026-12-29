import { fileURLToPath } from "node:url";

import { lint, RULES } from "../lint/index.mjs";
import { runAloneFilesProblems } from "../lint/run-alone-files.mjs";
import { startedDirectly } from "./started-directly.mjs";
import { ALONE } from "./test.mjs";

const root = fileURLToPath(new URL("../../../..", import.meta.url));

export const rules = [...RULES, { name: "run-alone-files", problems: (root) => runAloneFilesProblems(root, ALONE) }];

export function storytreeLint(run = lint) {
  return run({ root, argv: process.argv.slice(2), rules });
}

if (startedDirectly(import.meta.url)) process.exitCode = await storytreeLint();
