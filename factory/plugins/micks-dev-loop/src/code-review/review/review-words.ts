import { createHash } from "node:crypto";

import type { Brief, BriefGuardrail } from "./review-types.js";

export const TRIAL_ENDS = "2027-01-11";

export function wordsLive(now: Date): boolean {
  return now.toLocaleDateString("en-CA", { timeZone: "Australia/Sydney" }) < TRIAL_ENDS;
}

const HEADING = "## His words to drive";

const QUOTED = /["“]\s*[^\s"“”][^"“”]*["”]/;

export function wordLines(body: string): { readonly lines: readonly { readonly line: string; readonly places: readonly string[] }[]; readonly faults: readonly string[] } {
  const said: { text: string; places: { text: string }[] }[] = [];
  const stray: string[] = [];
  let inside = false;
  let open: { text: string } | undefined;
  for (const text of body.split("\n").map((line) => line.trimEnd())) {
    if (/^##?(\s|$)/.test(text)) {
      inside = text === HEADING;
      open = undefined;
      continue;
    }
    if (!inside) continue;
    const [, indent, rest] = /^(\s*)- +(\S.*)$/.exec(text) ?? [];
    if (indent === "") {
      const line = { text: rest!, places: [] };
      said.push(line);
      open = line;
    } else if (indent !== undefined && said.length > 0) {
      open = { text: rest! };
      said.at(-1)!.places.push(open);
    } else if (indent === undefined && open !== undefined && /^\s+\S/.test(text)) {
      open.text += ` ${text.trim()}`;
    } else {
      if (text !== "") stray.push(text.trim());
      open = undefined;
    }
  }
  const faults = [
    ...said.flatMap(({ text, places }) => [
      ...(QUOTED.test(text) ? [] : [`a line with no quoted words: ${text}`]),
      ...(places.length > 0 ? [] : [`a line with no place: ${text}`]),
    ]),
    ...stray.map((text) => `text that is neither a line nor a place: ${text}`),
  ];
  return { lines: said.map(({ text, places }) => ({ line: text, places: places.map((place) => place.text) })), faults };
}

export function wordDrives(increment: { readonly id: string; readonly title: string }, body: string): BriefGuardrail[] {
  const drives = wordLines(body).lines.flatMap(({ line, places }) => places.map((place): BriefGuardrail => ({
    id: `${increment.id}#words-${createHash("sha256").update(JSON.stringify([line, place])).digest("hex").slice(0, 8)}`,
    on: { id: increment.id, title: increment.title },
    check: `His words, at ${place}: ${line}`,
    words: { line, place },
  })));
  return [...new Map(drives.map((drive) => [drive.id, drive])).values()];
}

export function keptWords<T extends { readonly brief: Brief }>(rows: readonly T[], kept: ReadonlySet<string> = new Set()): T[] {
  return rows.map((row) => (row.brief.guardrails === undefined ? row : { ...row, brief: { ...row.brief, guardrails: row.brief.guardrails.filter(({ id, words }) => words === undefined || kept.has(id)) } }));
}
