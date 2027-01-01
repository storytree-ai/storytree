import { readFile } from "node:fs/promises";
import path from "node:path";

import { WORKSPACE_ROOTS } from "@storytree/base-dev-loop/test-scope";

import { gitFiles } from "./workflow-env.mjs";

const NAME = /[A-Za-z_$][\w$]*/g;
const TIMEOUT_SHAPED = /(?:ms|timeout)$|^grace/i;
const UNION = /"SIGTERM"\s*\|\s*"SIGKILL"/;
const SOURCE = /\.(?:m?js|tsx?)$/;
const TEST = /\.(?:test|spec)\./;
const WINDOW = 6;
const AFTER = 2;

function bounds(lines) {
  return new Set([...lines.join("\n").matchAll(NAME)].map((found) => found[0]).filter((name) => TIMEOUT_SHAPED.test(name)));
}

export function killWaitProblems(file, text) {
  const lines = text.split("\n");
  const sends = (signal) => lines.flatMap((line, index) => (line.includes(`"${signal}"`) && !UNION.test(line) ? [index] : []));
  const problems = new Set();
  for (const term of sends("SIGTERM")) {
    for (const kill of sends("SIGKILL")) {
      if (kill <= term || kill - term > WINDOW) continue;
      const graceful = bounds(lines.slice(term, kill));
      for (const name of bounds(lines.slice(kill + 1, kill + 1 + AFTER))) {
        if (graceful.has(name)) problems.add(`${file}:${kill + 1} the wait after SIGKILL reuses ${name}, the graceful-shutdown bound; give the forced kill its own wait (escape_e96183accd07)`);
      }
    }
  }
  return [...problems];
}

export async function killWaitRepoProblems(root) {
  const problems = [];
  for (const file of (await gitFiles(root, ...WORKSPACE_ROOTS)).filter((one) => SOURCE.test(one) && !TEST.test(one))) problems.push(...killWaitProblems(file, await readFile(path.join(root, file), "utf8")));
  return problems;
}
