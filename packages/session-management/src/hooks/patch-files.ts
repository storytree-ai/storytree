import path from "node:path";

import { LEADING_SPACE, TRAILING_SPACE, type PatchHunk } from "../claims/patch-hunks.js";

const PATCH_FILE = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/s;
const END_PATCH = /^\p{White_Space}*\*\*\* End Patch\p{White_Space}*$/u;
const END_OF_FILE = /^\*\*\* End of File\p{White_Space}*$/u;

type PatchEdit = { path: string; text?: string; from?: string; sections?: PatchHunk[][] };

function emptied(edit: PatchEdit): PatchEdit {
  delete edit.text;
  delete edit.from;
  delete edit.sections;
  return edit;
}

function moved(source: PatchEdit, target: PatchEdit): PatchEdit {
  const { path: at, text, from = at, sections } = source;
  const carried = { ...(text === undefined ? { from } : { text }), ...(sections === undefined ? {} : { sections }) };
  emptied(source);
  return source === target ? { path: at } : Object.assign(emptied(target), carried);
}

export function patchEdits(patch: string, folder = ""): PatchEdit[] {
  const edits: PatchEdit[] = [];
  let adding: (PatchEdit & { text: string }) | undefined;
  let updating: { edit: PatchEdit; hunks: PatchHunk[] } | undefined;
  let hunk: PatchHunk | undefined;
  let ended: boolean | undefined;
  const endHunk = () => {
    if (updating !== undefined && hunk !== undefined && hunk.lines.length > 0) {
      if (updating.hunks.length === 0) (updating.edit.sections ??= []).push(updating.hunks);
      updating.hunks.push(hunk);
    }
    hunk = undefined;
  };
  const lines = patch.split(/\r?\n/);
  const end = lines.findLastIndex((line) => END_PATCH.test(line));
  for (const [at, written] of lines.entries()) {
    const bare = written.replace(LEADING_SPACE, "");
    const line = (updating === undefined || at === end) && bare.startsWith("***") ? bare : written;
    if (bare !== "") ended = END_OF_FILE.test(line);
    if (ended) {
      if (hunk !== undefined) hunk.endOfFile = true;
      endHunk();
      continue;
    }
    if (line.startsWith("***")) {
      endHunk();
      adding = undefined;
      if (!line.startsWith("*** Move to:")) updating = undefined;
    } else if (line.startsWith("@@")) {
      endHunk();
      const under = line.slice(3).replace(TRAILING_SPACE, "");
      hunk = { lines: [], ...(under === "" ? {} : { under }) };
    } else if (adding !== undefined && line.startsWith("+")) adding.text += `${line.slice(1)}\n`;
    else if (updating !== undefined) {
      hunk ??= { lines: [] };
      if (line === "") hunk.lines.push(" ");
      else if (/^[ +-]/.test(line)) hunk.lines.push(line);
    }
    const file = PATCH_FILE.exec(line)?.[1]?.replace(TRAILING_SPACE, "").replace(/[\t\r]/g, "");
    if (!file) continue;
    let edit = edits.find((one) => path.resolve(folder, one.path) === path.resolve(folder, file));
    if (edit === undefined) edits.push((edit = { path: file }));
    if (line.startsWith("*** Add File:")) adding = Object.assign(emptied(edit), { text: "" });
    else if (line.startsWith("*** Delete File:")) emptied(edit);
    else if (line.startsWith("*** Update File:")) updating = { edit, hunks: [] };
    else if (line.startsWith("*** Move to:") && updating !== undefined) updating.edit = moved(updating.edit, edit);
  }
  endHunk();
  return edits;
}

export function patchFiles(patch: string, folder = ""): string[] {
  return patchEdits(patch, folder).map((edit) => edit.path);
}
