import { statSync } from "node:fs";
import path from "node:path";

export function runAloneFilesProblems(root, alone) {
  return alone
    .filter((entry) => !statSync(path.join(root, entry), { throwIfNoEntry: false })?.isFile())
    .map((entry) => `${entry}: the run-alone list names no file here; point the entry at the file's new path, or remove it`);
}
