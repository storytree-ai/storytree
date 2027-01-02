import { readFileSync } from "node:fs";
import path from "node:path";

import { addedLines, onAddedLine } from "./oxlint.mjs";
import { gitFiles } from "./workflow-env.mjs";

const SQL_TOKEN = /'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\//g;

const MESSAGE = "SQL comment: put the text in a decision, the library or the package's README instead, the code carries no comments (ADR-1517)";

export async function sqlCommentProblems(root) {
  const added = addedLines(root);
  const tracked = await gitFiles(root);
  const problems = [];
  for (const file of tracked) {
    if (!file.endsWith(".sql") || (added !== null && !added.has(file))) continue;
    const text = readFileSync(path.join(root, file), "utf8");
    for (const { 0: token, index } of text.matchAll(SQL_TOKEN)) {
      if (token[0] === "'" || token[0] === '"') continue;
      const first = text.slice(0, index).split("\n").length;
      const last = first + token.split("\n").length - 1;
      if (onAddedLine(added, file, first, last)) problems.push(`${file}:${first} ${MESSAGE}`);
    }
  }
  return problems;
}
