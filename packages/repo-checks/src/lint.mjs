import { fileURLToPath, pathToFileURL } from "node:url";

import { allocationProblems } from "./allocation.mjs";
import { killWaitRepoProblems } from "./kill-wait.mjs";
import { lengthReport, lengthWarnings } from "./length-rule.mjs";
import { oxlintProblems } from "./oxlint.mjs";
import { boundaryProblems } from "./package-boundaries.mjs";
import { jsonLinesReadlineRepoProblems } from "./json-lines-readline.mjs";
import { partAwaitProblems } from "./part-await.mjs";
import { pgPoolOutsideLibraryRepoProblems } from "./pg-pool-outside-library.mjs";
import { processMatchProblems } from "./process-match.mjs";
import { sqlCommentProblems } from "./sql-comments.mjs";
import { typeImportProblems } from "./type-imports.mjs";
import { workflowEnvProblems } from "./workflow-env.mjs";

export const RULES = [
  { name: "type-imports", problems: (root) => typeImportProblems(root) },
  { name: "package-boundaries", problems: boundaryProblems },
  { name: "allocation", problems: allocationProblems },
  { name: "process-match", problems: processMatchProblems },
  { name: "kill-wait", problems: killWaitRepoProblems },
  { name: "pg-pool-outside-library", problems: pgPoolOutsideLibraryRepoProblems },
  { name: "json-lines-readline", problems: jsonLinesReadlineRepoProblems },
  { name: "part-await", problems: partAwaitProblems },
  { name: "workflow-env", problems: workflowEnvProblems },
  { name: "sql-comments", problems: sqlCommentProblems },
  { name: "oxlint", problems: oxlintProblems },
  { name: "length", warnings: lengthWarnings },
];

export async function lint({ root, argv = [], rules = RULES, log = console.log }) {
  if (argv[0] === "--length") {
    for (const line of lengthReport(root, argv.slice(1))) log(line);
    return 0;
  }
  let count = 0;
  for (const rule of rules) {
    if (rule.warnings !== undefined) {
      const warnings = await Promise.resolve()
        .then(() => rule.warnings(root))
        .catch((error) => [`could not run (${error.message})`]);
      for (const warning of warnings) log(`${rule.name} (warning): ${warning}`);
      continue;
    }
    for (const problem of await rule.problems(root, { log })) {
      log(`${rule.name}: ${problem}`);
      count += 1;
    }
  }
  const names = rules.map(({ name }) => name).join(", ");
  log(count === 0 ? `lint: clean (${names})` : `lint: ${count} problem${count === 1 ? "" : "s"} (${names})`);
  return count === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await lint({ root: fileURLToPath(new URL("../../..", import.meta.url)), argv: process.argv.slice(2) });
}
