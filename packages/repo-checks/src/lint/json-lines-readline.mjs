import { readFile } from "node:fs/promises";
import path from "node:path";

import { WORKSPACE_ROOTS } from "@storytree/base-dev-loop/test-scope";

import { gitFiles } from "./workflow-env.mjs";

const INTERFACE_CALL = /\bcreateInterface\s*\(/;
const JSON_PARSE = /\bJSON\.parse\s*\(/;
const SOURCE = /\.(?:m?js|tsx?)$/;
const TEST = /\.(?:test|spec)\./;

export function jsonLinesReadlineProblems(file, text) {
  if (!INTERFACE_CALL.test(text)) return [];
  return text.split("\n").flatMap((line, index) => (JSON_PARSE.test(line) ? [`${file}:${index + 1} parses JSON from lines split by readline's createInterface, which also ends a line at U+2028 and U+2029 that JSON.stringify writes raw, so a record holding either is split and fails to parse; split on "\\n" only (escape_3860c1453406)`] : []));
}

export async function jsonLinesReadlineRepoProblems(root) {
  const problems = [];
  for (const file of (await gitFiles(root, ...WORKSPACE_ROOTS)).filter((one) => SOURCE.test(one) && !TEST.test(one))) problems.push(...jsonLinesReadlineProblems(file, await readFile(path.join(root, file), "utf8")));
  return problems;
}
