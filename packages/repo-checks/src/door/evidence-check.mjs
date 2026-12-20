import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { checkEvidence, checkStaged } from "../scans/evidence-check.mjs";

if (process.argv[1] !== undefined && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = process.argv.includes("--staged")
    ? checkStaged({ root: execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim() })
    : checkEvidence({ root: fileURLToPath(new URL("../../../..", import.meta.url)) });
}
