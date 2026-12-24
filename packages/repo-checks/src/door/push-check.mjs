import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { checkPush } from "../scans/push-check.mjs";
import { startedDirectly } from "./started-directly.mjs";

if (startedDirectly(import.meta.url)) {
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  // eslint-disable-next-line storytree/no-unbounded-stdin-read -- git always closes a pre-push hook's stdin once it has written the refs
  process.exitCode = checkPush({ root, remote: process.argv[2] ?? "origin", stdin: readFileSync(0, "utf8") });
}
