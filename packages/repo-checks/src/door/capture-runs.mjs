import { existsSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { checkCaptureRuns, readRuns, runCaptures } from "../capture-runs/capture-runs.mjs";

if (process.argv[1] !== undefined && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../..", import.meta.url));
  const given = process.argv.find((arg) => arg.startsWith("--shard="));
  const [index, total] = given === undefined ? [] : given.slice("--shard=".length).split("/").map(Number);
  const shard = given === undefined ? undefined : { index, total };
  process.exitCode = process.argv.includes("--run")
    ? await runCaptures({ root, runs: readRuns(root), shard })
    : checkCaptureRuns({ root, runs: readRuns(root) });
}
