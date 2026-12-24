import path from "node:path";
import { fileURLToPath } from "node:url";

import { scrubEvidence, seedFilesFor, seedRecordProblems } from "../seed-records/seed-records.mjs";
import { startedDirectly } from "./started-directly.mjs";

if (startedDirectly(import.meta.url) && process.argv[2] === "--scrub") {
  const folder = path.resolve(process.argv[3] ?? ".");
  const changed = scrubEvidence(folder);
  console.log(`${changed.length} capture${changed.length === 1 ? "" : "s"} scrubbed under ${folder}`);
} else if (startedDirectly(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../..", import.meta.url));
  const files = seedFilesFor(root);
  const problems = seedRecordProblems(root, files);
  if (problems.length > 0) {
    console.error(`A committed seed, snapshot or capture holds what the sanitisers drop:\n${problems.map((problem) => `  ${problem}`).join("\n")}`);
    process.exitCode = 1;
  } else console.log(`${files.length} changed seed, snapshot or capture file${files.length === 1 ? "" : "s"}, each clean`);
}
