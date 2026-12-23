import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { WORKSPACE_ROOTS } from "@storytree/base-dev-loop/test-scope";

const POOL_CONSTRUCTION = /\bnew\s+(?:[A-Za-z_$][\w$]*\.)?Pool\s*\(/;
const SOURCE = /\.(?:m?js|tsx?)$/;
const TEST = /\.(?:test|spec)\./;

export function pgPoolOutsideLibraryProblems(file, text) {
  return text.split("\n").flatMap((line, index) => (POOL_CONSTRUCTION.test(line) ? [`${file}:${index + 1} opens a pg pool outside the library's slot-waiting pool (newPool in packages/library/src/project/shared/server.ts); a pool made elsewhere has no slot wait, and its queue timeout reads as the library unreachable (escape_3d243a739589)`] : []));
}

export async function pgPoolOutsideLibraryRepoProblems(root) {
  const { stdout } = await promisify(execFile)("git", ["ls-files", "-z", "--", ...WORKSPACE_ROOTS], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const problems = [];
  for (const file of stdout.split("\0").filter((one) => SOURCE.test(one) && !TEST.test(one))) problems.push(...pgPoolOutsideLibraryProblems(file, await readFile(path.join(root, file), "utf8")));
  return problems;
}
