export type PatchHunk = { lines: string[]; under?: string; endOfFile?: true };

export const LEADING_SPACE = /^\p{White_Space}+/u;
export const TRAILING_SPACE = /(?<!\p{White_Space})\p{White_Space}+$/u;

const trimmedEnd = (line: string): string => line.replace(TRAILING_SPACE, "");
const trimmed = (line: string): string => trimmedEnd(line).replace(LEADING_SPACE, "");
const plain = (line: string): string => trimmed(line)
  .replace(/[\u2010-\u2015\u2212]/g, "-")
  .replace(/[\u2018-\u201b]/g, "'")
  .replace(/[\u201c-\u201f]/g, '"')
  .replace(/[\u00a0\u2002-\u200a\u202f\u205f\u3000]/g, " ");

const READINGS = [(line: string): string => line, trimmedEnd, trimmed, plain];

export function patched(text: string, sections: readonly (readonly PatchHunk[])[]): string {
  return sections.reduce(withHunks, text);
}

function withHunks(text: string, hunks: readonly PatchHunk[]): string {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  const inserted = Array.from({ length: lines.length + 1 }, (): string[] => []);
  const removed = new Set<number>();
  let from = 0;
  for (const { lines: written, under, endOfFile } of hunks) {
    if (under !== undefined) {
      const at = found(lines, [under], from);
      if (at < 0) continue;
      from = at + 1;
    }
    const sides = written.map((line) => ({ text: line.slice(1), old: !line.startsWith("+"), new: !line.startsWith("-") }));
    const old = sides.filter((line) => line.old).map((line) => line.text);
    let at = old.length === 0 ? lines.length : found(lines, old, from, endOfFile);
    if (at < 0 && old.at(-1) === "") {
      old.pop();
      sides.findLast((line) => line.old)!.old = false;
      const last = sides.findLast((line) => line.new);
      if (last?.text === "") last.new = false;
      at = found(lines, old, from, endOfFile);
    }
    if (at < 0) continue;
    if (old.length > 0) from = at + old.length;
    let run = at;
    for (const line of sides) {
      if (line.old && line.new) run = ++at;
      else if (line.old) removed.add(at++);
      else if (line.new) inserted[run]!.push(line.text);
    }
  }
  return inserted.flatMap((added, at) => (at === lines.length || removed.has(at) ? added : [...added, lines[at]!])).map((line) => `${line}\n`).join("");
}

function found(lines: readonly string[], wanted: readonly string[], from: number, endOfFile?: true): number {
  if (wanted.length === 0) return from;
  const first = endOfFile ? Math.max(from, lines.length - wanted.length) : from;
  for (const read of READINGS) {
    const sought = wanted.map(read);
    for (let at = first; at + sought.length <= lines.length; at++) {
      if (sought.every((line, nth) => read(lines[at + nth]!) === line)) return at;
    }
  }
  return -1;
}
