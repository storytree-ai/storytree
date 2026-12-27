const PATCH_FILE = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/s;
const END_PATCH = /^\p{White_Space}*\*\*\* End Patch\p{White_Space}*$/u;
const END_OF_FILE = /^\*\*\* End of File\p{White_Space}*$/u;
const LEADING_SPACE = /^\p{White_Space}+/u;
const TRAILING_SPACE = /(?<!\p{White_Space})\p{White_Space}+$/u;

type PatchReplacement = { old_string: string; new_string: string };
type PatchEdit = { path: string; text?: string; replacements?: PatchReplacement[] };

export function patchEdits(patch: string): PatchEdit[] {
  const edits: PatchEdit[] = [];
  let adding: (PatchEdit & { text: string }) | undefined;
  let updating: PatchEdit | undefined;
  let hunk: { old: string[]; added: string[] } | undefined;
  let ended: boolean | undefined;
  const endHunk = () => {
    if (updating !== undefined && hunk !== undefined && (hunk.old.length > 0 || hunk.added.length > 0)) {
      (updating.replacements ??= []).push({ old_string: hunk.old.join("\n"), new_string: hunk.added.join("\n") });
    }
    hunk = undefined;
  };
  const lines = patch.split(/\r?\n/);
  const end = lines.findLastIndex((line) => END_PATCH.test(line));
  for (const [at, written] of lines.entries()) {
    const bare = written.replace(LEADING_SPACE, "");
    const line = (updating === undefined || at === end) && bare.startsWith("***") ? bare : written;
    if (bare !== "") ended = END_OF_FILE.test(line);
    if (ended) continue;
    if (line.startsWith("***")) {
      endHunk();
      adding = undefined;
      if (!line.startsWith("*** Move to:")) updating = undefined;
    } else if (line.startsWith("@@")) {
      endHunk();
      hunk = { old: [], added: [] };
    } else if (adding !== undefined && line.startsWith("+")) adding.text += `${line.slice(1)}\n`;
    else if (updating !== undefined) {
      hunk ??= { old: [], added: [] };
      const rest = line.slice(1);
      if (line === "" || line.startsWith(" ")) {
        hunk.old.push(rest);
        hunk.added.push(rest);
      } else if (line.startsWith("-")) hunk.old.push(rest);
      else if (line.startsWith("+")) hunk.added.push(rest);
    }
    const file = PATCH_FILE.exec(line)?.[1]?.replace(TRAILING_SPACE, "").replace(/[\t\r]/g, "");
    if (!file) continue;
    let edit = edits.find((one) => one.path === file);
    if (edit === undefined) edits.push((edit = { path: file }));
    if (line.startsWith("*** Add File:")) {
      delete edit.replacements;
      adding = Object.assign(edit, { text: "" });
    } else if (line.startsWith("*** Update File:")) updating = edit;
  }
  endHunk();
  return edits;
}

export function patchFiles(patch: string): string[] {
  return patchEdits(patch).map((edit) => edit.path);
}
