import type { Break, Survivor } from "./mutation.js";
import { OUT_OF_TIME } from "./not-run.js";

export function unreached(file: string, planted: readonly Break[], at: { timedOut: boolean; damage: number; candidates: readonly string[]; python: () => readonly string[]; browser: readonly string[] }): { notRun: { file: string; line: number; why: string }[]; survivors: Survivor[] } {
  const unjudged = (why: string) => ({ notRun: planted.map(({ line }) => ({ file, line, why })), survivors: [] });
  if (at.timedOut) return unjudged(OUT_OF_TIME);
  const python = at.python();
  if (python.length > 0) return unjudged(`whether a test reaches the file is not known: the report cannot follow these Python tests, and Python there starts a process (${python.join(", ")})`);
  if (at.browser.length > 0) return unjudged(`only a browser test reaches the file, and the report runs none (${at.browser.join(", ")})`);
  const { damage, candidates } = at;
  return { notRun: [], survivors: planted.map(({ line, source, what, pattern }) => ({ file, line, source, what, ...(pattern === undefined ? {} : { pattern }), damage, untried: true as const, ...(candidates.length === 0 ? {} : { measured: candidates }) })) };
}

export function reachUnknown(one: Survivor): string {
  return `its reach is not known, since no test the report can follow (a JavaScript or TypeScript one, by its imports or a node child process) was seen to reach the file${one.measured === undefined ? "" : `; run to see whether they load it: ${one.measured.join(", ")}`}`;
}
